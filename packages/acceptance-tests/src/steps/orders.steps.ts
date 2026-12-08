// Steps about orders. Shared by every feature.
import { randomUUID } from 'node:crypto';
import { Given } from '../steps.ts';

Given('an order filled {shares} shares', async (world, filled) => {
  const order = await world.requireOms().orders.create({
    order_id: `ORD-${randomUUID().slice(0, 8)}`,
    symbol: 'ACME',
    side: 'BUY',
    quantity: filled,
    filled_qty: filled,
  });
  world.orderId = order.order_id;
});
