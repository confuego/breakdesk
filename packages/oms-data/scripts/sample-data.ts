// Puts a few synthetic orders and allocations into a local database, so there is something to look at in
// pgAdmin and to investigate. Tilt runs it after the migrations; it skips orders that already exist, so running
// it again changes nothing. Local only: tests use their own seeds (packages/acceptance-tests/src/seeds).
//
//   DATABASE_URL=postgresql://... pnpm --filter @breakdesk/oms-data sample-data
import { OmsData, type NewAllocation, type NewOrder } from '../src/index.ts';

interface SampleOrder {
  /** What this order shows, printed when it's added. */
  story: string;
  order: NewOrder;
  allocations: SampleAllocation[];
}

type SampleAllocation = Omit<NewAllocation, 'order_id'>;

function accepted(account_id: string, quantity: number): SampleAllocation {
  return { account_id, quantity, status: 'ACCEPTED' };
}

function rejected(account_id: string, quantity: number, reject_reason: string): SampleAllocation {
  return { account_id, quantity, status: 'REJECTED', reject_reason };
}

const SAMPLES: SampleOrder[] = [
  {
    story: '600 shares rejected for an unknown account',
    order: { order_id: 'SAMPLE-0001', symbol: 'ACME', side: 'BUY', quantity: 10_000, filled_qty: 10_000 },
    allocations: [accepted('ACCT-1001', 9_400), rejected('ACCT-9999', 600, 'unknown account')],
  },
  {
    story: 'fully allocated across two accounts',
    order: { order_id: 'SAMPLE-0002', symbol: 'BLUFN', side: 'SELL', quantity: 5_000, filled_qty: 5_000 },
    allocations: [accepted('ACCT-1001', 3_000), accepted('ACCT-1002', 2_000)],
  },
  {
    story: 'partly filled, and the filled part fully allocated',
    order: { order_id: 'SAMPLE-0003', symbol: 'CDRX', side: 'BUY', quantity: 20_000, filled_qty: 12_000 },
    allocations: [accepted('ACCT-1002', 8_000), accepted('ACCT-1003', 4_000)],
  },
  {
    story: 'filled, but nothing allocated yet',
    order: { order_id: 'SAMPLE-0004', symbol: 'DLTA', side: 'BUY', quantity: 8_000, filled_qty: 8_000 },
    allocations: [],
  },
  {
    story: '5,000 shares rejected because the account is closed',
    order: { order_id: 'SAMPLE-0005', symbol: 'EVRG', side: 'SELL', quantity: 15_000, filled_qty: 15_000 },
    allocations: [accepted('ACCT-1003', 10_000), rejected('ACCT-1004', 5_000, 'account closed')],
  },
  {
    story: 'not filled yet',
    order: { order_id: 'SAMPLE-0006', symbol: 'ACME', side: 'SELL', quantity: 2_500, filled_qty: 0 },
    allocations: [],
  },
  {
    story: '3,000 shares rejected over an account limit',
    order: { order_id: 'SAMPLE-0007', symbol: 'BLUFN', side: 'BUY', quantity: 7_000, filled_qty: 7_000 },
    allocations: [accepted('ACCT-1001', 4_000), rejected('ACCT-1005', 3_000, 'quantity exceeds account limit')],
  },
  {
    story: 'fully allocated to one account',
    order: { order_id: 'SAMPLE-0008', symbol: 'CDRX', side: 'SELL', quantity: 1_200, filled_qty: 1_200 },
    allocations: [accepted('ACCT-1002', 1_200)],
  },
];

const connectionString = process.env.DATABASE_URL;
if (connectionString === undefined || connectionString === '') {
  console.error('Set DATABASE_URL to the database to fill.');
  process.exit(2);
}

const oms = OmsData.connect({ connectionString });
try {
  let added = 0;
  for (const { story, order, allocations } of SAMPLES) {
    // summaryFor returns null when the order doesn't exist.
    if ((await oms.allocations.summaryFor(order.order_id)) !== null) continue;
    await oms.orders.create(order);
    for (const allocation of allocations) await oms.allocations.record({ order_id: order.order_id, ...allocation });
    console.log(`Added ${order.order_id} (${order.symbol} ${order.side}): ${story}`);
    added++;
  }
  console.log(added > 0 ? `${added} sample orders added.` : 'Sample orders already present.');
} finally {
  await oms.close();
}
