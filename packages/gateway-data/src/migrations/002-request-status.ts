// A request is saved before Claude is called, at the most it could cost, and updated once Claude has answered.
// Migrations are forward-only and never edited once merged: see docs/adr/0002-forward-only-migrations.md.
// They import nothing but Kysely, so later changes elsewhere can't change what an old migration does.
import { sql, type Kysely } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('gateway.requests')
    // How far the request has got:
    // - started: Claude hasn't answered yet. The cost is the most it could be.
    // - finished: Claude answered. The cost is the real one.
    // - api_rejected: Claude's API said no before doing the work, which costs nothing.
    // - api_failed: Claude's API, or the connection to it, failed. Nobody can tell what it cost, so the most still counts.
    // - gateway_stopped: the gateway crashed or gave up. The most still counts, until the real cost turns up.
    .addColumn('status', 'text', (c) =>
      c
        .notNull()
        .defaultTo('started')
        .check(sql`status IN ('started', 'finished', 'api_rejected', 'api_failed', 'gateway_stopped')`),
    )
    // Anthropic's ID for the request, which its support team can look up. Claude sends it with its answer.
    .addColumn('claude_request_id', 'text')
    .execute();

  // Nobody knows the tokens until Claude has answered, and a request that failed never gets any. So these columns can
  // always be empty, not only for now. Squawk warns because code that counts on a value could break on an empty one.
  // squawk-ignore ban-drop-not-null: no code reads the tokens yet, and their types in schema.ts include null
  await db.schema
    .alterTable('gateway.requests')
    .alterColumn('input_tokens', (c) => c.dropNotNull())
    .alterColumn('cache_write_5m_tokens', (c) => c.dropNotNull())
    .alterColumn('cache_write_1h_tokens', (c) => c.dropNotNull())
    .alterColumn('cache_read_tokens', (c) => c.dropNotNull())
    .alterColumn('output_tokens', (c) => c.dropNotNull())
    .execute();

  // This replaces what 001-requests.ts says about the gateway's login: it can now change a request, not only add one.
  // The gateway finds a request by its ID, and only updates it if its status allows: RequestRepository.end() has those
  // rules. The login still can't choose the status of a new request, which always starts as 'started', or change who
  // made one, for which case, or when.
  await sql`GRANT SELECT (request_id, status) ON gateway.requests TO gateway`.execute(db);
  await sql`
    GRANT UPDATE (
      status, claude_request_id, input_tokens, cache_write_5m_tokens, cache_write_1h_tokens, cache_read_tokens,
      output_tokens, cost_micros
    ) ON gateway.requests TO gateway`.execute(db);
}
