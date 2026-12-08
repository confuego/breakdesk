// Mock OMS: orders, and the allocations that move filled shares into client accounts.
// Migrations are forward-only and never edited once merged: see docs/adr/0002-forward-only-migrations.md.
// They import nothing but Kysely, so later changes elsewhere can't change what an old migration does.
import { sql, type Kysely } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('orders')
    .addColumn('order_id', 'text', (c) => c.primaryKey())
    .addColumn('symbol', 'text', (c) => c.notNull())
    .addColumn('side', 'text', (c) => c.notNull().check(sql`side IN ('BUY', 'SELL')`))
    .addColumn('quantity', 'bigint', (c) => c.notNull().check(sql`quantity > 0`))
    .addColumn('filled_qty', 'bigint', (c) => c.notNull().defaultTo(0))
    .addCheckConstraint('orders_filled_within_quantity', sql`filled_qty >= 0 AND filled_qty <= quantity`)
    .execute();

  await db.schema
    .createTable('allocations')
    .addColumn('allocation_id', 'bigint', (c) => c.primaryKey().generatedAlwaysAsIdentity())
    .addColumn('order_id', 'text', (c) => c.notNull().references('orders.order_id'))
    .addColumn('account_id', 'text', (c) => c.notNull())
    .addColumn('quantity', 'bigint', (c) => c.notNull().check(sql`quantity > 0`))
    .addColumn('status', 'text', (c) => c.notNull().check(sql`status IN ('ACCEPTED', 'REJECTED')`))
    .addColumn('reject_reason', 'text')
    // A rejected allocation always says why; an accepted one never has a reason.
    .addCheckConstraint('allocations_reason_iff_rejected', sql`(status = 'REJECTED') = (reject_reason IS NOT NULL)`)
    .execute();

  await db.schema.createIndex('allocations_order_id_idx').on('allocations').column('order_id').execute();

  // The OMS MCP server's role (infra/charts/breakdesk/values.yaml postgres.roles) starts with no rights.
  // Its lookups read both tables. Neither holds personal data.
  await sql`GRANT SELECT ON orders, allocations TO oms_mcp`.execute(db);
}
