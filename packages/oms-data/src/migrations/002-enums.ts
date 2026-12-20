// A column with a fixed list of values becomes a Postgres enum, so the generated types can read the list from the
// database: see docs/adr/0009-generated-database-types.md.
// Migrations are forward-only and never edited once merged: see docs/adr/0002-forward-only-migrations.md.
// They import nothing but Kysely, so later changes elsewhere can't change what an old migration does.
//
// Why the warnings from Squawk (our migration linter) don't apply: these are small mock tables, so Postgres rewrites and
// checks them quickly. Code that sends and reads these values as text works the same on an enum, so the previous release
// keeps working.
// squawk-ignore changing-column-type: the tables are small, and the previous release works with the enum
// squawk-ignore ban-drop-constraint: the enum refuses the same values, and the other check is added back
// squawk-ignore constraint-missing-not-valid: the table is small, and already locked by the type change
import { sql, type Kysely } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.createType('side').asEnum(['BUY', 'SELL']).execute();
  await db.schema.createType('allocation_status').asEnum(['ACCEPTED', 'REJECTED']).execute();

  // The enum refuses any other value by itself, so the old checks go.
  await sql`
    ALTER TABLE orders
      DROP CONSTRAINT orders_side_check,
      ALTER COLUMN side TYPE side USING side::side`.execute(db);

  // allocations_reason_iff_rejected compares the status with text, so Postgres can't keep it while the type changes.
  // It's added back with the same rule.
  await sql`
    ALTER TABLE allocations
      DROP CONSTRAINT allocations_status_check,
      DROP CONSTRAINT allocations_reason_iff_rejected,
      ALTER COLUMN status TYPE allocation_status USING status::allocation_status,
      ADD CONSTRAINT allocations_reason_iff_rejected CHECK ((status = 'REJECTED') = (reject_reason IS NOT NULL))`.execute(
    db,
  );
}
