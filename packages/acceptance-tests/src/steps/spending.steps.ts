// Steps about what calls to Claude cost, as saved in the database. Shared by every feature.
import type { RequestEnd, StartedRequest, Tokens } from '@breakdesk/gateway-data';
import { Client } from 'pg';
import { expect, inject } from 'vitest';
import { connectionConfig } from '../postgres.global-setup.ts';
import { Given, Then, When } from '../steps.ts';
import type { BreakdeskWorld } from '../world.ts';

const PERMISSION_DENIED = /permission denied/u;

/** A call made now, at the scenario's time, that could cost at most this much. Only its cost matters here. */
function callUpTo(micros: number): StartedRequest {
  return {
    agent: 'investigator',
    case_id: 'CASE-1',
    model: 'claude-haiku-5-5',
    cost_micros: micros,
    requested_at: Temporal.Now.instant(),
  };
}

const SOME_TOKENS: Tokens = {
  input_tokens: 1000,
  cache_write_5m_tokens: 0,
  cache_write_1h_tokens: 0,
  cache_read_tokens: 0,
  output_tokens: 100,
};

/** Claude answered, and the call really cost this much. */
function finishedAt(micros: number): RequestEnd {
  return { status: 'finished', tokens: SOME_TOKENS, cost_micros: micros, claude_request_id: 'req_synthetic' };
}

/** Saves how the scenario's call ended. Returns false if it had already ended. */
function endCall(world: BreakdeskWorld, end: RequestEnd): Promise<boolean> {
  return world.requireGatewayData().requests.end(world.requireCallId(), end);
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
  world.callId = await world.requireGatewayData().requests.start(callUpTo(micros));
  expect(await endCall(world, finishedAt(micros))).toBe(true);
});

Given('a call to Claude has started that could cost up to {dollars}', async (world, micros) => {
  world.callId = await world.requireGatewayData().requests.start(callUpTo(micros));
});

When('Claude answers, and the call really cost {dollars}', async (world, micros) => {
  expect(await endCall(world, finishedAt(micros))).toBe(true);
});

When('Claude turns the call away', async (world) => {
  expect(await endCall(world, { status: 'turned_away' })).toBe(true);
});

When('Claude fails during the call', async (world) => {
  expect(await endCall(world, { status: 'claude_failed' })).toBe(true);
});

When('the gateway gives up on the call', async (world) => {
  expect(await endCall(world, { status: 'gateway_stopped' })).toBe(true);
});

When('two answers for the call are saved at once, at {dollars} and {dollars}', async (world, one, other) => {
  const saved = await Promise.all([endCall(world, finishedAt(one)), endCall(world, finishedAt(other))]);
  expect(saved.filter(Boolean)).toHaveLength(1);
});

Then('saving that it really cost {dollars} changes nothing', async (world, micros) => {
  expect(await endCall(world, finishedAt(micros))).toBe(false);
});

Then('saving that the finished call cost nothing is refused', async (world) => {
  await expect(endCall(world, finishedAt(0))).rejects.toThrow(/a finished request has a cost/u);
});

Then('saving that the finished call had a negative cost is refused', async (world) => {
  await expect(endCall(world, finishedAt(-1))).rejects.toThrow(/cost_micros_check/u);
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
  await expect(world.requireGatewayData().requests.start(callUpTo(-1))).rejects.toThrow(/cost_micros_check/u);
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

// Each one tries every status, because someone who stole the login could pick any.
const STATUSES = ['started', 'finished', 'turned_away', 'claude_failed', 'gateway_stopped'];

Then('changing what the call cost is refused', async (world) => {
  await expect(runAsGateway(world, 'UPDATE gateway.requests SET cost_micros = 0')).rejects.toThrow(PERMISSION_DENIED);
  for (const status of STATUSES) {
    const update = `UPDATE gateway.requests SET status = '${status}', cost_micros = 1`;
    await expect(runAsGateway(world, update)).rejects.toThrow(PERMISSION_DENIED);
  }
});

Then('lowering its cost without finishing it is refused', async (world) => {
  for (const status of STATUSES.filter((name) => name !== 'finished' && name !== 'turned_away')) {
    const update = `UPDATE gateway.requests SET status = '${status}', cost_micros = 1`;
    await expect(runAsGateway(world, update)).rejects.toThrow(PERMISSION_DENIED);
  }
});

Then('saving that it was turned away, but still cost something, is refused', async (world) => {
  const update = "UPDATE gateway.requests SET status = 'turned_away', cost_micros = 1";
  await expect(runAsGateway(world, update)).rejects.toThrow(/turned away costs nothing/u);
});

// Asks Postgres about every column, so a right added to any other one fails here.
Then('changing who made the call, its case, its model or its time is refused', async (world) => {
  const changeable = await runAsGateway(
    world,
    `SELECT attname AS name FROM pg_attribute
     WHERE attrelid = 'gateway.requests'::regclass AND attnum > 0 AND NOT attisdropped
       AND has_column_privilege(attrelid, attnum, 'UPDATE')
     ORDER BY attname`,
  );
  expect(changeable).toEqual(
    [
      'cache_read_tokens',
      'cache_write_1h_tokens',
      'cache_write_5m_tokens',
      'claude_request_id',
      'cost_micros',
      'input_tokens',
      'output_tokens',
      'status',
    ].map((name) => ({ name })),
  );
});

Then('saving a new call as already finished is refused', async (world) => {
  const insert = `
    INSERT INTO gateway.requests (agent, case_id, model, status, cost_micros, requested_at)
    VALUES ('investigator', 'CASE-1', 'claude-haiku-5-5', 'finished', 1, '2027-02-20T09:00Z')`;
  await expect(runAsGateway(world, insert)).rejects.toThrow(PERMISSION_DENIED);
});

Then('deleting the call is refused', async (world) => {
  await expect(runAsGateway(world, 'DELETE FROM gateway.requests')).rejects.toThrow(PERMISSION_DENIED);
});

// Asks Postgres about every column, so a right to read any other one fails here.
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
  await expect(world.requireGatewayData().requests.start(callUpTo(100_000))).rejects.toThrow(PERMISSION_DENIED);
});
