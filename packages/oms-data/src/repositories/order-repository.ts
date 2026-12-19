import type { Insertable, Kysely, Selectable } from 'kysely';
import type { Database, OrdersTable } from '../schema.ts';

export type Order = Selectable<OrdersTable>;
export type NewOrder = Insertable<OrdersTable>;

/** Orders in the mock OMS. */
export class OrderRepository {
  private readonly db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.db = db;
  }

  async create(order: NewOrder): Promise<Order> {
    return this.db.insertInto('orders').values(order).returningAll().executeTakeFirstOrThrow();
  }
}
