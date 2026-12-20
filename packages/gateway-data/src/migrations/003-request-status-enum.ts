// The request's status becomes a Postgres enum, so the generated types can read its list of values from the database:
// see docs/adr/0009-generated-database-types.md. 002-request-status.ts explains each value.
// Migrations are forward-only and never edited once merged: see docs/adr/0002-forward-only-migrations.md.
// They import nothing but Kysely, so later changes elsewhere can't change what an old migration does.
//
// Why the warnings from Squawk (our migration linter) don't apply: the gateway doesn't save requests yet, so the table is
// empty. Code that sends and reads the status as text works the same on an enum, so the previous release keeps working.
// squawk-ignore changing-column-type: the table is empty, and the previous release works with the enum
// squawk-ignore ban-drop-constraint: the enum refuses the same values
// squawk-ignore ban-drop-default: the same default is added back in the same statement
import { sql, type Kysely } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createType('gateway.request_status')
    .asEnum(['started', 'finished', 'api_rejected', 'api_failed', 'gateway_stopped'])
    .execute();

  // The enum refuses any other value by itself, so the old check goes. The default is text, so it has to go before the
  // type changes, and is then added back. The gateway's rights on the column stay as they were.
  await sql`
    ALTER TABLE gateway.requests
      DROP CONSTRAINT requests_status_check,
      ALTER COLUMN status DROP DEFAULT,
      ALTER COLUMN status TYPE gateway.request_status USING status::gateway.request_status,
      ALTER COLUMN status SET DEFAULT 'started'`.execute(db);
}
