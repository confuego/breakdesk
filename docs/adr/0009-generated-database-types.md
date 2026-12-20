# 9. Table types are generated from the migrated database

- **Status:** accepted
- **Date:** 2026-12-20

## Context

Kysely checks every query against TypeScript types that describe our tables. We write those types by hand, in each data
package's `src/schema.ts`, beside the migrations that make the real tables. Nothing compares the two. A comment in
`schema.ts` says that the scenarios fail when they differ, but that only happens when a scenario uses the wrong part.

They differ today. In `packages/gateway-data`, `input_tokens` is declared a `number`, but reading it returns text.
`requested_at` is declared text, but reading it returns a `Date`. No code reads those columns yet, so nothing is broken,
but the first query that does will pass the type check and then get the wrong kind of value.

An answer must:

1. fail CI when the types and the migrated tables differ;
2. match what our database connection really returns. Each data package sets that up itself: `oms-data` reads a `bigint`
   (Postgres's large whole number) as a number, and `gateway-data` reads it as text;
3. keep the stricter types we write on purpose, such as `'BUY' | 'SELL'` for an order's side;
4. work with TypeScript 7, and without `as`. Lint refuses `as`: oxlint's `typescript/consistent-type-assertions` is set
   to `never` in `.oxlintrc.json`.

## Options

| Option                          | Does CI notice when the types are out of date? | Does the compiler stop code from setting an ID that Postgres picks? | Where do our stricter types go?             |
| ------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------- |
| Keep writing types by hand      | No                                             | If we remember to say so                                            | In the same file                            |
| kysely-codegen 0.20.0           | Yes, with its `--verify` option                | Only if we add a line for that ID                                   | In `schema.ts`, on top of the generated one |
| Kanel 4.0.6, kanel-kysely 4.0.1 | Yes, if CI generates again and compares        | Yes                                                                 | In `schema.ts`, on top of the generated one |
| kysely-typegen 2.1.0            | Yes                                            | No                                                                  | Not tried                                   |

How widely each tool is used, from GitHub and npm on 2026-12-19. All are MIT-licensed. Downloads are for 11 to 17 December.

| Tool           | Stars | Downloads in a week | Latest release |
| -------------- | ----- | ------------------- | -------------- |
| kysely-codegen | 1,247 | 3,392,581           | February 2026  |
| Kanel          | 1,183 | 480,096             | November 2026  |
| kysely-typegen | 3     | 1,655               | October 2026   |

The examples below are for our `orders` table, with `side` already an enum (a Postgres type that allows only a fixed
list of values).

**By hand.** No new dependency, and fine while the tables are few and rarely change. Whoever writes a migration has to
update this second file correctly, and the gateway's types show how that goes wrong.

```ts
export type Side = 'BUY' | 'SELL'; // the same list is written again in the migration
export interface OrdersTable {
  order_id: string;
  symbol: string;
  side: Side;
  quantity: number;
  filled_qty: Generated<number>;
}
```

**kysely-codegen.** The most used, and the first that Kysely's own docs list. It's one command, and it writes one file
for each package. `Generated` means that code may leave the column out, because Postgres fills it in.

```ts
export type Side = 'BUY' | 'SELL'; // read from the database

export interface Orders {
  filled_qty: Generated<number>;
  order_id: string;
  quantity: number;
  side: Side;
  symbol: string;
}
```

**Kanel.** Generates types for Postgres only, and its kanel-kysely add-on writes them for Kysely. It writes one file for
each table and each enum. The three types in `ColumnType` are for reading, adding and updating a row. It would be the
choice if we had many IDs that Postgres picks, because it protects each one by itself.

```ts
import type { default as Side } from './Side.ts';

export default interface OrdersTable {
  order_id: ColumnType<OrdersOrderId, OrdersOrderId, OrdersOrderId>;
  symbol: ColumnType<string, string, string>;
  side: ColumnType<Side, Side, Side>;
  quantity: ColumnType<number, number, number>;
  filled_qty: ColumnType<number, number | undefined, number>;
}
```

**kysely-typegen.** Small, with no dependencies of its own, but too little used to rely on.

### IDs that Postgres picks

Postgres numbers `allocation_id` and `request_id` itself, and refuses a row that brings its own number. The two tools
differ in when a programmer who sets one finds out:

```ts
allocation_id: Generated<number>; // kysely-codegen: it compiles, and Postgres refuses it when it runs
allocation_id: ColumnType<AllocationsAllocationId, never, never>; // Kanel: it doesn't compile
```

### What each package and CI would have

|                                                           | kysely-codegen                             | Kanel                                       |
| --------------------------------------------------------- | ------------------------------------------ | ------------------------------------------- |
| Generated files in `oms-data`, with enums                 | 1                                          | 5: two tables, one enum, two that list them |
| Generated files in `gateway-data`, with enums             | 1                                          | 4: one table, one enum, two that list them  |
| CI step 1: start a throwaway Postgres, run our migrations | a script of ours                           | a script of ours                            |
| CI step 2: compare with the committed types               | `--verify` fails and prints the difference | generate again, then `git diff`             |

## What we tested, and what we only read

Tested on 2026-12-19 and 2026-12-20, on Postgres 18 with our own migrations, Kysely 0.29.9 and TypeScript 7.1.2:

- **Today's checks miss a difference.** We declared a column that doesn't exist, and said that another could be empty when
  it can't. The type check and all 99 tests passed.
- **An enum becomes the exact list of values**, in kysely-codegen and in Kanel. A text column with
  `CHECK (side IN ('BUY', 'SELL'))` becomes `string` in all three tools.
- **`kysely-codegen --verify`** passed when nothing had changed. It failed after we added a column, and after we added a
  value to an enum.
- **kysely-codegen's types can be made stricter in TypeScript**, with the helper in the Decision. The compiler refused
  code that set `request_id` or a new request's `status`, a column that doesn't exist, and a column of the wrong type.
- **`--type-mapping` sets the type for a kind of column**, such as `number` for `bigint`. `--date-parser string` changed
  nothing for our `timestamptz` column. `--overrides`, which makes single columns stricter, printed errors with
  TypeScript 7, though it wrote the right types. We don't need either of those two.
- **A `timestamptz` can be read as text**, and `Temporal.Instant.from` accepts that text.
- **A value can't be removed from an enum.** Postgres answers "dropping an enum value is not implemented".
- **A new enum value can't be used in the transaction that adds it.** Postgres answers "New enum values must be committed
  before they can be used". The exception is an enum made in that same transaction, as happens in a new database.

Only read: that Kysely's docs recommend generating types for production
([Generating types](https://kysely.dev/docs/generating-types)). Not checked: how either tool handles views or arrays,
which we don't have, and whether the code on `main` keeps working once our text columns become enums.

## Decision

- **kysely-codegen generates each data package's table types** from a database that has only our migrations applied. The
  file is committed, so a reviewer sees what a migration changed, and nobody needs a database to run the type check.
- **That database is a throwaway one**, started and migrated for the purpose on the same machine, as the tests already do.
  The generator never connects to a shared database or one with real data, so it needs no secret.
- **A column with a fixed list of values is a Postgres enum**, not text with a `CHECK`. The list is then written once, in
  a migration, and the generated types follow it. An enum goes in the same schema as its table.
- **`schema.ts` stays, and holds only what the generated types don't say:** which columns may be set when a row is added
  or changed. Every ID that Postgres picks gets a line there. It builds on the generated types, through a helper that
  refuses a column that doesn't exist, or one that reads as a different type:

  ```ts
  type Narrow<
    Table,
    Stricter extends {
      [C in keyof Stricter]: C extends keyof Selectable<Table>
        ? ColumnType<Selectable<Table>[C], unknown, unknown>
        : never;
    },
  > = Omit<Table, keyof Stricter> & Stricter;

  type AllocationsTable = Narrow<Allocations, { allocation_id: GeneratedAlways<number> }>;
  ```

- **kysely-codegen's settings say what each package's connection returns.** A package that reads `bigint` as a number says
  so in both places. A time is read as text and turned into a `Temporal.Instant`, because AGENTS.md doesn't allow `Date`.
- **CI runs `kysely-codegen --verify` for each package.** This is its own CI step, not a scenario. CI also runs main's
  scenarios on each PR's new tables, and there main's types are meant to be older.

This ADR changes no code. Later PRs turn `side` and the two `status` columns into enums, add kysely-codegen and the CI
step, and move both packages over. The rule about enums goes into AGENTS.md with them.

## Consequences

- A migration and its regenerated types go in the same PR. Forgetting them fails CI instead of passing unnoticed.
- We gain one development dependency, which brings 36 others. They never run in production.
- The generated files are left out of linting and formatting, and nobody edits them.
- Two branches that each add a migration can conflict in the generated file. Generate it again after merging main.
- If someone forgets the line for an ID that Postgres picks, code that sets the ID compiles. Postgres refuses the row when
  the code runs, so the cost is an error, not wrong data.
- Removing a value from an enum takes a new type, and a migration that moves the column to it.
- A migration that uses a new enum value, such as one that fills in old rows, must wait for the release after the one that
  adds it, because `migrate()` runs all waiting migrations in one transaction. The tests don't catch this: they start
  from a new database, where it works. In the cluster the deploy would fail, and change nothing.
- The generator can't see a wrong setting: if a connection's setup changes and kysely-codegen's settings don't, the types
  are wrong and CI still passes. A scenario in each package must read back a row with every kind of column it has.

## What would change this decision

- kysely-codegen goes a year without a release, or doesn't support the Postgres or TypeScript version we move to.
- We get many IDs that Postgres picks, and the line for one is forgotten more than once. Kanel needs no such line.
- We often need to remove values from a list. Text with a `CHECK` is easier to shorten.
- We stop using Kysely.
