// Steps about allocations: moving filled shares into client accounts. Shared by every feature.
import { expect } from 'vitest';
import { Given, When, Then } from '../steps.ts';

Given('{shares} shares were allocated to a client account', async (world, quantity) => {
  await world.requireOms().allocations.record({
    order_id: world.requireOrderId(),
    account_id: world.account('client'),
    quantity,
    status: 'ACCEPTED',
  });
});

Given('{shares} shares were rejected for an unknown account', async (world, quantity) => {
  await world.requireOms().allocations.record({
    order_id: world.requireOrderId(),
    account_id: world.account('unknown'),
    quantity,
    status: 'REJECTED',
    reject_reason: 'unknown account',
  });
});

When('the analyst looks up the allocations for the order', async (world) => {
  world.summary = await world.requireOms().allocations.summaryFor(world.requireOrderId());
});

When("the analyst looks up the allocations for an order that doesn't exist", async (world) => {
  world.summary = await world.requireOms().allocations.summaryFor('ORD-does-not-exist');
});

Then('the analyst is told the order was not found', (world) => {
  expect(world.summary).toBeNull();
});

Then('{shares} of {shares} shares are allocated', (world, allocated, filled) => {
  const s = world.requireSummary();
  expect({ allocated: s.allocated, filled: s.filled }).toEqual({ allocated, filled });
});

Then('{shares} shares are unallocated', (world, unallocated) => {
  expect(world.requireSummary().unallocated).toBe(unallocated);
});

Then('the rejection names the unknown account with reason {string}', (world, reason) => {
  expect(world.requireSummary().rejected).toContainEqual(
    expect.objectContaining({ accountId: world.account('unknown'), reason }),
  );
});

Then('there are no rejected allocations', (world) => {
  expect(world.requireSummary().rejected).toEqual([]);
});

Then('recording another allocation for the order is refused', async (world) => {
  await expect(
    world.requireOms().allocations.record({
      order_id: world.requireOrderId(),
      account_id: world.account('client'),
      quantity: 1,
      status: 'ACCEPTED',
    }),
  ).rejects.toThrow(/permission denied/u);
});
