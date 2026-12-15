# Business features

Each `.feature` file describes one piece of behaviour in plain English (Gherkin). Vitest runs them through
QuickPickle with `pnpm nx run @breakdesk/acceptance-tests:test`. Step definitions are in
`packages/acceptance-tests/src/steps/`, one file per domain.

## Tags

A feature or scenario declares what it needs with tags. A tag on `Feature:` applies to every scenario in it.

| Tag                 | What it does                                                                                                                                                                         | Example                            |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------- |
| `@postgres`         | Gives each scenario its own empty, migrated database, connected as the owner (`breakdesk`). Without it, steps that need a database fail with "No database".                          | `@postgres` on the `Feature:` line |
| `@db-seed:<name>`   | Loads a shared seed, `packages/acceptance-tests/src/seeds/<name>.seed.ts`, before the steps run. Repeat the tag to load several, in order.                                           | `@db-seed:reference-accounts`      |
| `@db-seed:./<name>` | Loads a seed that belongs to this feature: `<name>.seed.ts` in the feature file's folder.                                                                                            | `@db-seed:./rejected-allocation`   |
| `@db-role:<name>`   | After seeding, connects as this role instead of the owner. Roles are defined once in `infra/charts/breakdesk/values.yaml` (`postgres.roles`) for the cluster and tests.              | `@db-role:oms_mcp`                 |
| `@gateway`          | Stops the gateway after each scenario that started it ("When the gateway starts"), and deletes the scenario's files, such as its budget file. Without it, the gateway keeps running. | `@gateway` on the `Feature:` line  |
| `@concurrent`       | Runs the scenarios in parallel with each other (QuickPickle built-in).                                                                                                               |                                    |
| `@sequential`       | Runs the scenarios one at a time (QuickPickle built-in).                                                                                                                             |                                    |
| `@skip`, `@todo`    | Skips the scenario, or marks it as not written yet (QuickPickle built-in).                                                                                                           |                                    |

The `@db-*` tags need `@postgres` too; a tag on the `Feature:` line counts. Without it, the first step that needs the
database fails with "No database: tag the feature or scenario with @postgres".

## Seeds

A seed puts data in place before a scenario's steps, written through the data package's repositories so it's
type-checked against the schema. Seeds run as the database owner, even when `@db-role` then connects as a role
that can't write.

Seeds compose: a seed loads others with `await world.seed(...)`. Each seed runs at most once per scenario,
however many seeds or tags ask for it.

```ts
// packages/acceptance-tests/src/seeds/filled-order.seed.ts (shared: @db-seed:filled-order)
export default defineSeed(async (world) => {
  const order = await world.requireOms().orders.create({
    order_id: `ORD-${randomUUID().slice(0, 8)}`, // generated: feature files never name IDs
    symbol: 'ACME',
    side: 'BUY',
    quantity: 10_000,
    filled_qty: 10_000,
  });
  world.orderId = order.order_id; // so later steps ("the order") know which order
});

// features/allocation/rejected-allocation.seed.ts (this feature's own: @db-seed:./rejected-allocation)
import { defineSeed } from '@breakdesk/acceptance-tests/seed';
import filledOrder from '@breakdesk/acceptance-tests/seeds/filled-order';

export default defineSeed(async (world) => {
  await world.seed(filledOrder); // builds on the shared seed
  await world.requireOms().allocations.record({
    order_id: world.requireOrderId(),
    account_id: world.account('unknown'),
    quantity: 600,
    status: 'REJECTED',
    reject_reason: 'unknown account',
  });
});
```

Prefer Given steps for data the reader needs to see to understand the scenario. Use a seed for background the
scenario depends on but isn't about, or when the scenario connects as a role that can't insert.

## Time

A scenario can set the time, and move it forward:

```gherkin
Given the time is 2027-02-20T09:00Z
When 15 days pass
```

The time is any ISO 8601 day or time: `2027-02-20` (the start of that day, UTC), `2027-02-20T09:00Z`, or
`2027-02-20T09:00+05:00`. A time without `Z` or an offset is read as UTC. Without "Given the time is", a scenario runs
at the real time, and "When 15 days pass" counts from now.

Time can pass in seconds, minutes, hours, days, weeks, months or years: "When 90 minutes pass", "When 1 month passes".
To move by several units in one step, name all seven, with 0 for the ones that don't change:

```gherkin
When 0 years, 1 month, 0 weeks, 2 days, 3 hours, 0 minutes and 0 seconds pass
```

- **Moves build on each other:** each "When … pass" counts from the time the scenario is at. "The time is …" starts
  over: it jumps to exactly that time.
- **Months and years follow the calendar**, in UTC, so they aren't always the same length: 1 month after 31 January is
  28 February (29 in a leap year). So from 31 January, "When 1 month passes" twice gives 28 March, but "When 2 months
  pass" gives 31 March.
- **What sees it:** everything in the test process: `Temporal.Now`, `Date.now()`, and the gateway, which runs there.
  Vitest fakes `Date` and `Temporal` (`vi.useFakeTimers`), and `vi.setSystemTime` sets the time.
- **What doesn't:** Postgres's own clock. Code passes times to the database instead (AGENTS.md, Code).
- **The clock stands still** at the set time until the next time step. Timers such as `setTimeout` stay real.
- **Not in `@concurrent` scenarios:** the clock is shared by the whole test process, so the step refuses to run there.
- Each scenario starts on the real clock again.

## Writing scenarios

- Describe things by role ("an order", "an unknown account"), never by ID. Steps generate IDs.
- One behaviour per scenario, written in the user's words (the analyst's), not the database's.
- People are named by their job ("the analyst", "the platform owner"), never by a made-up name: a role says what
  the person can do and why they care, and a name only has to be learned.
