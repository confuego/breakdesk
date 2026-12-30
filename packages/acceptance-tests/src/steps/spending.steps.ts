// Steps about what calls to Claude cost, as saved in the database. Shared by every feature.
import type { RequestEnd, StartedRequest, Tokens } from '@breakdesk/gateway-data';
import { Client } from 'pg';
import { expect, inject } from 'vitest';
import { connectionConfig } from '../test-postgres.ts';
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
  return world.requireGatewayData().requests.end(world.requireRequestId(), end);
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
  world.requestId = await world.requireGatewayData().requests.start(callUpTo(micros));
  expect(await endCall(world, finishedAt(micros))).toBe(true);
});

Given('a call to Claude has started that could cost up to {dollars}', async (world, micros) => {
  world.requestId = await world.requireGatewayData().requests.start(callUpTo(micros));
});

When('Claude answers, and the call really cost {dollars}', async (world, micros) => {
  world.answer = finishedAt(micros);
  expect(await endCall(world, world.answer)).toBe(true);
});

When('the gateway saves the same answer again', async (world) => {
  expect(await endCall(world, world.requireAnswer())).toBe(false);
});

When("Claude's API rejects the call", async (world) => {
  expect(await endCall(world, { status: 'api_rejected' })).toBe(true);
});

When("Claude's API fails during the call", async (world) => {
  expect(await endCall(world, { status: 'api_failed' })).toBe(true);
});

When('the gateway gives up on the call', async (world) => {
  expect(await endCall(world, { status: 'gateway_stopped' })).toBe(true);
});

When('the gateway saves twice at once that the call really cost {dollars}', async (world, micros) => {
  const saved = await Promise.all([endCall(world, finishedAt(micros)), endCall(world, finishedAt(micros))]);
  expect(saved.filter(Boolean)).toHaveLength(1);
});

When('the gateway then tries to save {dollars}, the cost of the part that arrived', async (world, micros) => {
  expect(await endCall(world, finishedAt(micros))).toBe(false);
});

Then('saving that the finished call cost nothing is refused', async (world) => {
  await expect(endCall(world, finishedAt(0))).rejects.toThrow(/must cost more than \$0/u);
});

Then('saving that the finished call had a negative cost is refused', async (world) => {
  await expect(endCall(world, finishedAt(-1))).rejects.toThrow(/must cost more than \$0/u);
});

Then('saving the finished call without its output tokens is refused', async (world) => {
  const tokens = { ...SOME_TOKENS };
  Reflect.deleteProperty(tokens, 'output_tokens');
  await expect(endCall(world, { status: 'finished', tokens, cost_micros: 30_000 })).rejects.toThrow(/output_tokens/u);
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

// A number holds whole numbers exactly up to 2^53, about $9 billion in millionths of a dollar. Each call here fits, but
// their total doesn't, so reading it must fail instead of rounding it.
Then('adding up calls that together could cost over $9 billion fails', async (world) => {
  const requests = world.requireGatewayData().requests;
  const half = 2 ** 52 + 1;
  await requests.start(callUpTo(half));
  await requests.start(callUpTo(half));
  await expect(requests.spendingAt(Temporal.Now.instant())).rejects.toThrow(/too large for a JavaScript number/u);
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

Then('reading a whole call back is refused', async (world) => {
  const requests = world.requireGatewayData().requests;
  const requestId = await requests.start(callUpTo(100_000));
  await expect(requests.byId(requestId)).rejects.toThrow(PERMISSION_DENIED);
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

Then('a saved and finished request reads back with the same values, as the same types', async (world) => {
  // Text, bigints, an enum and a moment with microseconds. toStrictEqual tells the number 1000 from the text '1000'.
  const requests = world.requireGatewayData().requests;
  const requestedAt = Temporal.Instant.from('2027-02-20T09:00:00.123456Z');
  const requestId = await requests.start({ ...callUpTo(400_000), requested_at: requestedAt });
  await requests.end(requestId, finishedAt(250_000));

  const saved = await requests.byId(requestId);
  if (saved === null) throw new Error('The saved request was not found');
  const { requested_at: savedAt, ...rest } = saved;
  expect(rest).toStrictEqual({
    request_id: requestId,
    agent: 'investigator',
    case_id: 'CASE-1',
    model: 'claude-haiku-5-5',
    status: 'finished',
    claude_request_id: 'req_synthetic',
    input_tokens: 1000,
    cache_write_5m_tokens: 0,
    cache_write_1h_tokens: 0,
    cache_read_tokens: 0,
    output_tokens: 100,
    cost_micros: 250_000,
  });
  expect(savedAt).toBeInstanceOf(Temporal.Instant);
  expect(savedAt.equals(requestedAt)).toBe(true);
  expect(await requests.byId(0)).toBeNull();
});
