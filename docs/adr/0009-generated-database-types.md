# 9. Table types are generated from the migrated database

- **Status:** accepted
- **Date:** 2026-12-20
- **How sure we are:** high. We ran the tools on our own tables, and our scenarios on enum columns.

## In short

kysely-codegen, an open source tool, writes the TypeScript types for our tables from a database that has only our
migrations applied, and CI fails when they're out of date. A column with a fixed list of values becomes a Postgres enum (a
type that allows only those values), so the list is written once.

The main cost is about IDs. Postgres picks the ID of each new allocation and each new gateway request, by counting up. Our
code must leave that ID out: if it sets one, Postgres refuses the row. kysely-codegen only marks such an ID as optional, so
code that sets it still compiles, and the mistake shows up when it runs. To make the compiler catch it, we add one line to
`schema.ts` for each of these IDs. There are two today: `allocation_id` and `request_id`.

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

### Where the types come from

| Option                          | Does CI notice when the types are out of date? | Does the compiler stop code from setting an ID that Postgres picks? | Can it match what each connection returns? |
| ------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------ |
| Keep writing types by hand      | No                                             | If we remember to say so                                            | If we write it correctly                   |
| kysely-codegen 0.20.0           | Yes, with its `--verify` option                | Only if we add a line for that ID                                   | Yes, with a setting                        |
| Kanel 4.0.6, kanel-kysely 4.0.1 | Yes, if CI generates again and compares        | Yes                                                                 | Yes, with a setting                        |
| kysely-typegen 2.1.0            | Yes, if CI generates again and compares        | Only if we add a line for that ID                                   | Only with code of ours: it has no settings |

How widely each tool is used, from GitHub and npm on 2026-12-19. All are MIT-licensed. Downloads are for 11 to 17 December.

| Tool           | Stars | Downloads in a week | Latest release |
| -------------- | ----- | ------------------- | -------------- |
| kysely-codegen | 1,247 | 3,392,581           | February 2026  |
| Kanel          | 1,183 | 480,096             | November 2026  |
| kysely-typegen | 3     | 1,655               | October 2026   |

Each example is our `orders` table, with `side` already an enum. The tools' output is real, cut down to that table.

**By hand.** No new dependency, and fine while the tables are few and rarely change. Whoever writes a migration has to
update this second file correctly, and the gateway's types show how that goes wrong. Don't use it once several people
change the tables.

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
for each package. `Generated` means that code may leave the column out, because Postgres fills it in. Don't use it when
many IDs are picked by Postgres, because each needs a line of ours.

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
choice if we had many IDs that Postgres picks, because it protects each one by itself. We have two, `allocation_id` and
`request_id`, which doesn't make up for the extra files and a comparison step of our own.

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

**kysely-typegen.** Small, with no dependencies of its own. Don't use it here: too few people use it for us to rely on it,
and it types a `bigint` as text, which is wrong for `oms-data`. Changing that means extending its code.

```ts
export type Int8 = ColumnType<string, bigint | number | string, bigint | number | string>;
export type side = 'BUY' | 'SELL';

export interface orders {
  filled_qty: Generated<Int8>;
  order_id: string;
  quantity: Int8;
  side: side;
  symbol: string;
}
```

The two main tools differ in when a programmer who sets one of those IDs finds out:

```ts
allocation_id: Generated<number>; // kysely-codegen: it compiles, and Postgres refuses it when it runs
allocation_id: ColumnType<AllocationsAllocationId, never, never>; // Kanel: it doesn't compile
```

What each package and CI would have:

|                                                           | By hand      | kysely-codegen                             | Kanel                                       |
| --------------------------------------------------------- | ------------ | ------------------------------------------ | ------------------------------------------- |
| Generated files in `oms-data`, with enums                 | none         | 1                                          | 5: two tables, one enum, two that list them |
| Generated files in `gateway-data`, with enums             | none         | 1                                          | 4: one table, one enum, two that list them  |
| What `schema.ts` holds                                    | every column | only our stricter types                    | only our stricter types                     |
| CI step 1: start a throwaway Postgres, run our migrations | no           | a script of ours                           | a script of ours                            |
| CI step 2: compare with the committed types               | no           | `--verify` fails and prints the difference | generate again, then `git diff`             |

### How the types work with ArkType

ArkType checks data from outside the program, such as a request. Our own rows don't need it: Postgres and Kysely's types
cover them. No ArkType schema repeats a table's columns or lists today, so this didn't decide between the tools.

|                                                                  | kysely-codegen       | Kanel                                                 |
| ---------------------------------------------------------------- | -------------------- | ----------------------------------------------------- |
| Does it write schemas that check data when the program runs?     | No                   | Only for Zod, another checking library, with a plugin |
| Does an ID that ArkType checked as a string fit the column type? | Yes, it's a `string` | No, each table's ID has a type of its own             |

When a schema does need a list that the database has, ArkType can compare the two. This doesn't compile if a value is
missing or extra:

```ts
const SideSchema = type.declare<Side>().type("'BUY' | 'SELL'"); // Side is the generated type
```

We could write an ArkType plugin for Kanel. Its Zod plugin is about 600 lines, and Kanel's author
[expects one for ArkType to be fairly trivial](https://github.com/kristiandupont/kanel/issues/771). We'd have to look
after it, and nothing would use its schemas yet.

### Whether kysely-codegen is still looked after

Its last release, and the last change merged into it, were on 16 February 2026. We found no reason given. One person, its
author, makes every release, and the two before that were in May and September 2025. They're still active: on 11 December
2026 they opened [a large pull request of fixes](https://github.com/RobinBlomberg/kysely-codegen/pull/332). Fixes from other
people are waiting.

If it stops for good, the version we pin keeps working until a new Postgres or TypeScript breaks it. Moving to Kanel would
then mean new settings and changes to `schema.ts`, but no change to the tables.

### How a column with a fixed list of values is stored

| Option                     | Do the generated types have the list? | How do we add a value?                                | How do we remove one?               |
| -------------------------- | ------------------------------------- | ----------------------------------------------------- | ----------------------------------- |
| Text with a `CHECK`, today | No, we write it again in `schema.ts`  | Replace the `CHECK`                                   | Replace the `CHECK`                 |
| A Postgres enum            | Yes                                   | `ALTER TYPE ... ADD VALUE`, used by a later migration | Make a new type and move the column |
| A table of allowed values  | No, the column is still text          | Add a row                                             | Delete the row                      |

What kysely-codegen writes for `side`:

```ts
side: string; // text with CHECK (side IN ('BUY', 'SELL'))
side: Side; // an enum, with: export type Side = 'BUY' | 'SELL'
```

**Text with a `CHECK`** is better when values are often removed. **A table of allowed values** is better when people add
values while the program runs. Our lists change only together with the code that uses them. We didn't run the table of
allowed values, because its column stays text.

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
- **`--type-mapping` sets the type for a kind of column**, such as `number` for `bigint`. Two others don't work well
  for us, and we don't need them: `--date-parser string` changed nothing for our `timestamptz` column, and `--overrides`
  printed errors with TypeScript 7.
- **A settings file in TypeScript crashes kysely-codegen** with TypeScript 7 ("typescript.findConfigFile is not a
  function"). A `.json` one works.
- **`--runtime-enums` isn't usable here.** It writes TypeScript `enum`s, which would exist when the program runs, but Node
  refuses to run that file the way we start the gateway ("TypeScript enum is not supported in strip-only mode").
- **`type.declare` catches a list that differs**, with ArkType 3.0.5: leaving out `SELL` and adding `HOLD` both failed to
  compile.
- **Our code works on enum columns as it is.** We turned `side` and both `status` columns into enums in a copy of `main`,
  and all 113 tests passed.
- **A `timestamptz` can be read as text**, and `Temporal.Instant.from` accepts that text.
- **A value can't be removed from an enum.** Postgres answers "dropping an enum value is not implemented".
- **A new enum value can't be used in the transaction that adds it.** Postgres answers "New enum values must be committed
  before they can be used". The exception is an enum made in that same transaction, as happens in a new database.

Only read: that Kysely's docs recommend generating types for production
([Generating types](https://kysely.dev/docs/generating-types)). Not checked: how the tools handle views or arrays, which
we don't have.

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

- **kysely-codegen's settings are in a `.json` file**, because a `.ts` one crashes it with TypeScript 7.
- **Those settings say what each package's connection returns.** A package that reads `bigint` as a number says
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
- Forgetting the line for an ID that Postgres picks costs an error when the code runs, not wrong data.
- Adding an enum value and using it, such as to fill in old rows, takes two migrations. Both can go in one release once
  `migrate()` gives each migration its own transaction. Today it runs all waiting ones in one, so a PR that changes this
  comes before the first enum. If the previous release can't handle the new value, the migration that uses it waits for the
  release after ([ADR 2](0002-forward-only-migrations.md)).
- The generator can't see a wrong setting: if a connection's setup changes and kysely-codegen's settings don't, the types
  are wrong and `--verify` still passes. A scenario in each package must read back a row with every kind of column it has.

## How we'll check it's followed

None of these checks exist yet. The PRs that move the packages over add the first three.

| Rule                                                          | What fails when it's broken                                              |
| ------------------------------------------------------------- | ------------------------------------------------------------------------ |
| The types match the migrations, and nobody edits them by hand | The CI step that runs `kysely-codegen --verify`                          |
| The settings match what the connection returns                | The scenario that reads back every kind of column                        |
| Our stricter types only name columns that exist               | The type check, through `Narrow`                                         |
| Every ID that Postgres picks has a line in `schema.ts`        | Nothing before the code runs, so a reviewer looks for it                 |
| A fixed list of values is an enum, in the schema of its table | Nothing, so a reviewer looks for it. AGENTS.md will have a line about it |

## What would change this decision

- kysely-codegen goes a year without a release, which would be on 16 February 2027, or doesn't support the Postgres or
  TypeScript version we move to.
- We get many IDs that Postgres picks, and the line for one is forgotten more than once. Kanel needs no such line.
- We need to check outside data that has the same shape as our tables, such as imported orders. Kanel with an ArkType
  plugin could generate those schemas.
- We often need to remove values from a list. Text with a `CHECK` is easier to shorten.
- We stop using Kysely.
