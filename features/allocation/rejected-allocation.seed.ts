// Seed for allocation-mismatch.feature: a filled 10,000-share order (shared seed) where 600 shares were
// rejected for an unknown account.
import { defineSeed } from '@breakdesk/acceptance-tests/seed';
import filledOrder from '@breakdesk/acceptance-tests/seeds/filled-order';

export default defineSeed(async (world) => {
  await world.seed(filledOrder);
  const oms = world.requireOms();
  const orderId = world.requireOrderId();
  await oms.allocations.record({
    order_id: orderId,
    account_id: world.account('client'),
    quantity: 9_400,
    status: 'ACCEPTED',
  });
  await oms.allocations.record({
    order_id: orderId,
    account_id: world.account('unknown'),
    quantity: 600,
    status: 'REJECTED',
    reject_reason: 'unknown account',
  });
});
