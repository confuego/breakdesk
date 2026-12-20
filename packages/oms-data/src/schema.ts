// The mock OMS tables as TypeScript types. Kysely checks every query against these at compile time.
// tables.generated.ts holds the types kysely-codegen writes from the migrated tables
// (`pnpm --filter @breakdesk/acceptance-tests table-types`); CI fails when it's out of date. This file adds only what the
// generated types can't say (docs/adr/0009-generated-database-types.md).
import type { GeneratedAlways } from 'kysely';
import type { Narrow } from '@breakdesk/migrations';
import type { Allocations, Orders } from './tables.generated.ts';

export type { AllocationStatus, Side } from './tables.generated.ts';

export type OrdersTable = Orders;

/** Postgres picks every allocation's ID, and refuses a row that sets one. */
export type AllocationsTable = Narrow<Allocations, { allocation_id: GeneratedAlways<number> }>;

export interface Database {
  orders: OrdersTable;
  allocations: AllocationsTable;
}
