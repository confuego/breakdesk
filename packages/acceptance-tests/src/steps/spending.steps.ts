// Steps about what calls to Claude cost, as saved in the database. Shared by every feature.
import type { AnsweredRequest } from '@breakdesk/gateway-data';
import { Client } from 'pg';
import { expect, inject } from 'vitest';
import { connectionConfig } from '../postgres.global-setup.ts';
import { Given, Then } from '../steps.ts';
import type { BreakdeskWorld } from '../world.ts';

const PERMISSION_DENIED = /permission denied/u;

/** A call made now, at the scenario's time. Only its cost matters to these scenarios. */
function callCosting(micros: number): AnsweredRequest {
  return {
    agent: 'investigator',
    case_id: 'CASE-1',
    model: 'claude-haiku-5-5',
    input_tokens: 1000,
    cache_write_5m_tokens: 0,
    cache_write_1h_tokens: 0,
    cache_read_tokens: 0,
    output_tokens: 100,
    cost_micros: micros,
    requested_at: Temporal.Now.instant(),
  };
}

/**
 * Runs SQL as the gateway's login and returns the rows, for what its data package has no method for. Someone who stole
 * the login wouldn't be limited to our methods.
 */
async function runAsGateway({ dbName }: BreakdeskWorld, sql: string): Promise<unknown[]> {
  const postgres = inject('postgres');
  if (!postgres || dbName === undefined) throw new Error('No database: tag the feature @postgres');
  const client = new Client(connectionConfig(postgres, 'gateway', dbName));
  await client.connect();
  try {
    const { rows } = await client.query<Record<string, unknown>>(sql);
    return rows;
  } finally {
    await client.end();
  }
}

Given('a call to Claude cost {dollars}', async (world, micros) => {
  await world.requireGatewayData().requests.insert(callCosting(micros));
});

Then('{dollars} has been spent today and {dollars} this month', async (world, todayMicros, thisMonthMicros) => {
  const spending = await world.requireGatewayData().requests.spendingAt(Temporal.Now.instant());
  expect(spending).toEqual({ todayMicros, thisMonthMicros });
});

Then('{dollars} was spent last month', async (world, micros) => {
  const aMonthAgo = Temporal.Now.zonedDateTimeISO('UTC').subtract({ months: 1 }).toInstant();
  const spending = await world.requireGatewayData().requests.spendingAt(aMonthAgo);
  expect(spending.thisMonthMicros).toBe(micros);
});

Then('saving a call with a negative cost is refused', async (world) => {
  await expect(world.requireGatewayData().requests.insert(callCosting(-1))).rejects.toThrow(/cost_micros_check/u);
});

// OVERRIDING SYSTEM VALUE is how SQL sets an ID that Postgres would otherwise generate.
Then('saving a call with an ID of its own choosing is refused', async (world) => {
  const insert = `
    INSERT INTO gateway.requests (request_id, agent, case_id, model, input_tokens, cache_write_5m_tokens,
                               cache_write_1h_tokens, cache_read_tokens, output_tokens, cost_micros, requested_at)
    OVERRIDING SYSTEM VALUE
    VALUES (2, 'investigator', 'CASE-1', 'claude-haiku-5-5', 0, 0, 0, 0, 0, 0, '2027-02-20T09:00Z')`;
  await expect(runAsGateway(world, insert)).rejects.toThrow(PERMISSION_DENIED);
});

Then('changing what the call cost is refused', async (world) => {
  await expect(runAsGateway(world, 'UPDATE gateway.requests SET cost_micros = 0')).rejects.toThrow(PERMISSION_DENIED);
});

Then('deleting the call is refused', async (world) => {
  await expect(runAsGateway(world, 'DELETE FROM gateway.requests')).rejects.toThrow(PERMISSION_DENIED);
});

// Asks Postgres about every column, so a right to read any other one fails here. The ID and status aren't readable yet:
// the migration that adds the status needs both, and CI runs main's scenarios on a pull request's migrations.
Then('it can read nothing about a call except its ID, status, cost and time', async (world) => {
  const readable = await runAsGateway(
    world,
    `SELECT attname AS name FROM pg_attribute
     WHERE attrelid = 'gateway.requests'::regclass AND attnum > 0 AND NOT attisdropped
       AND has_column_privilege(attrelid, attnum, 'SELECT')
       AND attname NOT IN ('request_id', 'status', 'cost_micros', 'requested_at')
     ORDER BY attname`,
  );
  expect(readable).toEqual([]);
});

Then('looking up the allocations for the order is refused', async (world) => {
  await expect(world.requireOms().allocations.summaryFor(world.requireOrderId())).rejects.toThrow(PERMISSION_DENIED);
});

Then('looking up what has been spent is refused', async (world) => {
  await expect(world.requireGatewayData().requests.spendingAt(Temporal.Now.instant())).rejects.toThrow(
    PERMISSION_DENIED,
  );
});

Then('saving what a call cost is refused', async (world) => {
  await expect(world.requireGatewayData().requests.insert(callCosting(100_000))).rejects.toThrow(PERMISSION_DENIED);
});
