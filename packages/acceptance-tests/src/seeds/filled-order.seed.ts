// A 10,000-share ACME buy order, fully filled. Becomes "the order" for later steps.
import { randomUUID } from 'node:crypto';
import { defineSeed } from '../seed.ts';

export default defineSeed(async (world) => {
  const order = await world.requireOms().orders.create({
    order_id: `ORD-${randomUUID().slice(0, 8)}`,
    symbol: 'ACME',
    side: 'BUY',
    quantity: 10_000,
    filled_qty: 10_000,
  });
  world.orderId = order.order_id;
});
