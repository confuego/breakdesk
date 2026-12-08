// The mock OMS tables as TypeScript types. Kysely checks every query against these at compile time.
// Keep them in step with src/migrations/; the acceptance tests run the real migrations, so a drift fails there.
// Whole numbers are bigint in Postgres and number here: OmsData.connect reads them back as numbers (see there).
import type { Generated } from 'kysely';

export type Side = 'BUY' | 'SELL';
export type AllocationStatus = 'ACCEPTED' | 'REJECTED';

export interface OrdersTable {
  order_id: string;
  symbol: string;
  side: Side;
  quantity: number;
  filled_qty: Generated<number>;
}

export interface AllocationsTable {
  allocation_id: Generated<number>;
  order_id: string;
  account_id: string;
  quantity: number;
  status: AllocationStatus;
  reject_reason: string | null;
}

export interface Database {
  orders: OrdersTable;
  allocations: AllocationsTable;
}
