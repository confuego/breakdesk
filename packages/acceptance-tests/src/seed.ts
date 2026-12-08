// Seeds: data a feature asks for with @db-seed tags, loaded into each scenario's database before its steps run.
//
//   // features/allocation/rejected-allocation.seed.ts
//   import { defineSeed } from '@breakdesk/acceptance-tests/seed';
//   export default defineSeed(async (world) => {
//     const order = await world.requireOms().orders.create({ ... });
//     world.orderId = order.order_id;
//   });
//
// Seeds compose: a seed can load others with `await world.seed(otherSeed)`. Each seed runs at most once per
// scenario, however many seeds or tags ask for it, so shared background is written once.
//
// Seeds run as the database owner, even in scenarios that then connect as another role (@db-role),
// and write through the data package's repositories, so they're type-checked against the schema.
import type { BreakdeskWorld } from './world.ts';

export class Seed {
  constructor(readonly run: (world: BreakdeskWorld) => Promise<void>) {}
}

/** Use `world.seed(...)` to load a seed, never `seed.run(...)`, so it runs only once. */
export function defineSeed(run: (world: BreakdeskWorld) => Promise<void>): Seed {
  return new Seed(run);
}
