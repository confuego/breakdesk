// The requests Claude answered for the gateway, and what each one cost.
// Migrations are forward-only and never edited once merged: see docs/adr/0002-forward-only-migrations.md.
// They import nothing but Kysely, so later changes elsewhere can't change what an old migration does.
import { sql, type Kysely } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  // migrate() already made the schema, for its own table of which migrations have run. Saying it here too means this
  // migration's SQL is complete when read, or linted, by itself.
  await db.schema.createSchema('gateway').ifNotExists().execute();

  await db.schema
    .createTable('gateway.requests')
    .addColumn('request_id', 'bigint', (c) => c.primaryKey().generatedAlwaysAsIdentity())
    // Who made the request, which case it was for, and which model answered. Each has the length limit the gateway has for
    // a case and a model, so one request can't hold a very long text.
    .addColumn('agent', 'text', (c) => c.notNull().check(sql`length(agent) BETWEEN 1 AND 100`))
    .addColumn('case_id', 'text', (c) => c.notNull().check(sql`length(case_id) BETWEEN 1 AND 100`))
    .addColumn('model', 'text', (c) => c.notNull().check(sql`length(model) BETWEEN 1 AND 100`))
    // The tokens Claude reported. Each kind has its own price, so each is kept.
    .addColumn('input_tokens', 'bigint', (c) => c.notNull().check(sql`input_tokens >= 0`))
    .addColumn('cache_write_5m_tokens', 'bigint', (c) => c.notNull().check(sql`cache_write_5m_tokens >= 0`))
    .addColumn('cache_write_1h_tokens', 'bigint', (c) => c.notNull().check(sql`cache_write_1h_tokens >= 0`))
    .addColumn('cache_read_tokens', 'bigint', (c) => c.notNull().check(sql`cache_read_tokens >= 0`))
    .addColumn('output_tokens', 'bigint', (c) => c.notNull().check(sql`output_tokens >= 0`))
    // Millionths of a dollar, at the price on the day. Never negative, so no row can hide what another cost. At most
    // $1,000, far more than any request costs, so a wrong amount can't make the totals too large to read.
    .addColumn('cost_micros', 'bigint', (c) => c.notNull().check(sql`cost_micros BETWEEN 0 AND 1000000000`))
    // When the gateway sent the request. Its day and month, in UTC, are the ones the cost counts towards.
    .addColumn('requested_at', 'timestamptz', (c) => c.notNull())
    .execute();

  // Every total covers the requests between two moments.
  await db.schema.createIndex('requests_requested_at_idx').on('gateway.requests').column('requested_at').execute();

  // The gateway's role (infra/charts/breakdesk/values.yaml postgres.roles) starts with no rights. It can add requests
  // and read them, but not change or delete one, so it can't lower what has been spent. It can't choose a request's
  // ID either: it could take the IDs of later requests, and saving those would fail.
  await sql`GRANT USAGE ON SCHEMA gateway TO gateway`.execute(db);
  await sql`GRANT SELECT ON gateway.requests TO gateway`.execute(db);
  await sql`
    GRANT INSERT (
      agent, case_id, model, input_tokens, cache_write_5m_tokens, cache_write_1h_tokens, cache_read_tokens,
      output_tokens, cost_micros, requested_at
    ) ON gateway.requests TO gateway`.execute(db);
}
