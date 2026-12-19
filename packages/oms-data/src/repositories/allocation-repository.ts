import { sql, type Insertable, type Kysely, type NotNull } from 'kysely';
import type { AllocationsTable, Database } from '../schema.ts';

export type NewAllocation = Insertable<AllocationsTable>;

export interface RejectedAllocation {
  accountId: string;
  quantity: number;
  reason: string;
}

export interface AllocationSummary {
  orderId: string;
  filled: number;
  allocated: number;
  unallocated: number;
  rejected: RejectedAllocation[];
}

/** Allocations: how an order's filled shares are moved into client accounts. */
export class AllocationRepository {
  private readonly db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.db = db;
  }

  async record(allocation: NewAllocation): Promise<void> {
    await this.db.insertInto('allocations').values(allocation).execute();
  }

  /** What the analyst sees first: how many filled shares reached client accounts, and what bounced. */
  async summaryFor(orderId: string): Promise<AllocationSummary | null> {
    const order = await this.db
      .selectFrom('orders')
      .select('filled_qty')
      .where('order_id', '=', orderId)
      .executeTakeFirst();
    if (!order) return null;

    const { allocated } = await this.db
      .selectFrom('allocations')
      // sum() of a bigint column is numeric, which pg returns as a string; cast back to bigint, which
      // OmsData's pool reads as a number.
      .select(sql<number>`coalesce(sum(quantity), 0)::bigint`.as('allocated'))
      .where('order_id', '=', orderId)
      .where('status', '=', 'ACCEPTED')
      .executeTakeFirstOrThrow();

    const rejected = await this.db
      .selectFrom('allocations')
      .select(['account_id as accountId', 'quantity', 'reject_reason as reason'])
      .where('order_id', '=', orderId)
      .where('status', '=', 'REJECTED')
      .orderBy('allocation_id')
      // The table's check constraint guarantees a rejected allocation has a reason.
      .$narrowType<{ reason: NotNull }>()
      .execute();

    return { orderId, filled: order.filled_qty, allocated, unallocated: order.filled_qty - allocated, rejected };
  }
}
