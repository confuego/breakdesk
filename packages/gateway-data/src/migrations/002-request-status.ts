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
    // - turned_away: Claude refused to take the request, which costs nothing.
    // - claude_failed: Claude, or the connection to it, failed. Nobody can tell what it cost, so the most still counts.
    // - gateway_stopped: the gateway crashed or gave up. The most still counts, until the real cost turns up.
    .addColumn('status', 'text', (c) =>
      c
        .notNull()
        .defaultTo('started')
        .check(sql`status IN ('started', 'finished', 'turned_away', 'claude_failed', 'gateway_stopped')`),
    )
    // Anthropic's ID for the request, which its support team can look up. Claude sends it with its answer.
    .addColumn('claude_request_id', 'text')
    .execute();

  // Nobody knows the tokens until Claude has answered.
  // squawk-ignore ban-drop-not-null: nothing reads the tokens, and the gateway's login isn't allowed to
  await db.schema
    .alterTable('gateway.requests')
    .alterColumn('input_tokens', (c) => c.dropNotNull())
    .alterColumn('cache_write_5m_tokens', (c) => c.dropNotNull())
    .alterColumn('cache_write_1h_tokens', (c) => c.dropNotNull())
    .alterColumn('cache_read_tokens', (c) => c.dropNotNull())
    .alterColumn('output_tokens', (c) => c.dropNotNull())
    .execute();

  // The gateway's login must be able to update a request, so these rules are all that stops a bug, or someone who stole
  // the login, from rewriting what was spent. A trigger is a function Postgres runs on every change. This one refuses to
  // change a request that has ended, except that a gateway_stopped one can become finished. It refuses to change one in
  // progress without ending it. Both give the same kind of error as a missing right. It also refuses a finished request
  // with no cost or with tokens missing, and one turned away that cost something. It sets its own search_path (where
  // Postgres looks up names), so nobody can swap in their own version of a comparison such as <>.
  await sql`
    CREATE FUNCTION gateway.check_request_update() RETURNS trigger LANGUAGE plpgsql
    SET search_path = pg_catalog, pg_temp AS $$
    BEGIN
      IF NOT (
        (OLD.status = 'started' AND NEW.status <> 'started')
        OR (OLD.status = 'gateway_stopped' AND NEW.status = 'finished')
      ) THEN
        RAISE EXCEPTION 'permission denied: a % request can''t become %', OLD.status, NEW.status
          USING ERRCODE = 'insufficient_privilege';
      END IF;
      IF NEW.status IN ('claude_failed', 'gateway_stopped') AND NEW.cost_micros <> OLD.cost_micros THEN
        RAISE EXCEPTION 'permission denied: a request that ends as % keeps its cost', NEW.status
          USING ERRCODE = 'insufficient_privilege';
      END IF;
      IF NEW.status = 'turned_away' AND NEW.cost_micros <> 0 THEN
        RAISE EXCEPTION 'a request Claude turned away costs nothing' USING ERRCODE = 'check_violation';
      END IF;
      IF NEW.status = 'finished' AND (
        NEW.cost_micros = 0
        OR num_nulls(NEW.input_tokens, NEW.cache_write_5m_tokens, NEW.cache_write_1h_tokens, NEW.cache_read_tokens,
                     NEW.output_tokens) > 0
      ) THEN
        RAISE EXCEPTION 'a finished request has a cost and all its tokens' USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END
    $$`.execute(db);
  await sql`
    CREATE TRIGGER check_request_update BEFORE UPDATE ON gateway.requests
    FOR EACH ROW EXECUTE FUNCTION gateway.check_request_update()`.execute(db);

  // The gateway finds a request by its ID, and only updates it if its status allows. It still can't choose the status
  // of a new request, which always starts as 'started', or change who made one, for which case, or when.
  await sql`GRANT SELECT (request_id, status) ON gateway.requests TO gateway`.execute(db);
  await sql`
    GRANT UPDATE (
      status, claude_request_id, input_tokens, cache_write_5m_tokens, cache_write_1h_tokens, cache_read_tokens,
      output_tokens, cost_micros
    ) ON gateway.requests TO gateway`.execute(db);
}
