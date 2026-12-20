// Steps about orders. Shared by every feature.
import { randomUUID } from 'node:crypto';
import type { NewOrder } from '@breakdesk/oms-data';
import { expect } from 'vitest';
import { Given, Then } from '../steps.ts';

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

Then('a saved order reads back with the same values, as the same types', async (world) => {
  // Text, a bigint and an enum. toStrictEqual tells the number 100 from the text '100'.
  const order: NewOrder = {
    order_id: `ORD-${randomUUID().slice(0, 8)}`,
    symbol: 'ACME',
    side: 'SELL',
    quantity: 100,
    filled_qty: 40,
  };
  expect(await world.requireOms().orders.create(order)).toStrictEqual(order);
});
