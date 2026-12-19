# 9. Table types are generated from the migrated database

- **Status:** accepted
- **Date:** 2026-12-19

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
3. keep the stricter types we write on purpose, such as `'BUY' | 'SELL'` for a text column;
4. work with TypeScript 7, and without `as`, which AGENTS.md doesn't allow.

## Options

Figures are from GitHub and npm on 2026-12-19. All are MIT-licensed. "Downloads" is npm's count for 11 to 17 December.

| Option                          | Finds a difference | An ID the database sets can't be inserted | Our stricter types                  | Stars, downloads | Latest release |
| ------------------------------- | ------------------ | ----------------------------------------- | ----------------------------------- | ---------------- | -------------- |
| Keep writing types by hand      | no                 | yes, if we remember                       | in TypeScript                       |                  |                |
| kysely-codegen 0.20.0           | yes                | only with a setting for each column       | as text in its settings             | 1,247, 3,392,581 | February 2026  |
| Kanel 4.0.6, kanel-kysely 4.0.1 | yes                | yes                                       | in TypeScript, checked by `extends` | 1,183, 480,096   | November 2026  |
| kysely-typegen 2.1.0            | yes                | no                                        | not tried                           | 3, 1,655         | October 2026   |

- **By hand:** no new dependency, and fine while the tables are few and rarely change. We have three. It relies on
  whoever writes a migration to update a second file correctly, and the gateway's types show how that goes wrong.
- **kysely-codegen:** the most used, and the first that Kysely's own docs list. It's one command with a `--verify`
  option that fails when the types are out of date. It would be the choice if we had no stricter types to add.
- **Kanel:** generates types for Postgres only, and its kanel-kysely add-on writes them for Kysely. It writes several
  files, and has no `--verify`, so CI has to generate the files again and compare them. It needs a short script.
- **kysely-typegen:** small, with no dependencies of its own, but too little used to rely on.

## What we tested, and what we only read

Tested on 2026-12-19, on Postgres 18.2 with our own migrations, Kysely 0.29.9 and TypeScript 7.1.2:

- **Today's checks miss a difference.** We declared a column that doesn't exist, and said that another could be empty when
  it can't. The type check and all 99 tests passed.
- **All three tools read both our schemas**, `public` and `gateway`. None turns a `CHECK (side IN ('BUY', 'SELL'))` into
  `'BUY' | 'SELL'`: each says `string`.
- **kysely-codegen** let a query insert `request_id`, which the database refuses. Its `--date-parser string` option
  changed nothing for our `timestamptz` column, though `--type-mapping` did. With TypeScript 7 installed, its
  `--overrides` option printed an error for each of our stricter types, then wrote the right types and reported success.
  With TypeScript 6 the same command printed no error.
- **`kysely-codegen --verify`** failed after we added a column by hand, as it should.
- **Kanel** marked both generated IDs as impossible to insert or update. An interface that extends its output can make a
  column stricter. The compiler refused one with the wrong kind of value, and one that could be empty when the column
  can't. It accepted a column that doesn't exist, so the Decision uses a small helper type that refuses that too.
- **Kanel gives each ID a type of its own by default**, such as `string & { __brand: 'public.orders' }`. Making one from
  plain text needs `as`. A setting turns this off.
- **A `timestamptz` can be read as text**, and `Temporal.Instant.from` accepts that text.

Only read: that Kysely's docs recommend generating types for production
([Generating types](https://kysely.dev/docs/generating-types)). Not checked: how either tool handles views, Postgres
enums or arrays, which we don't have.

## Decision

- **Kanel generates each data package's table types** from a database that has only our migrations applied. The files are
  committed, so a reviewer sees what a migration changed, and nobody needs a database to run the type check.
- **That database is a throwaway one**, started and migrated for the purpose on the same machine, as the tests already do.
  The generator never connects to a shared database or one with real data, so it needs no secret.
- **`schema.ts` stays, and holds only what the database can't say:** allowed values, and which columns may be set when a
  row is added or changed. It builds on the generated types, through a helper that refuses a column that doesn't exist
  or a type that isn't stricter:

  ```ts
  type Narrow<Table, Stricter extends { [C in keyof Stricter]: C extends keyof Table ? Table[C] : never }> = Omit<
    Table,
    keyof Stricter
  > &
    Stricter;

  type OrdersTable = Narrow<GeneratedOrders, { side: ColumnType<Side> }>;
  ```

- **Kanel's settings say what each package's connection returns.** A package that reads `bigint` as a number says so in
  both places. A time is read as text and turned into a `Temporal.Instant`, because AGENTS.md doesn't allow `Date`.
- **Kanel's own type for each ID is turned off**, because using one needs `as`.
- **CI generates the files again and fails if they differ from the committed ones.** This is its own CI step, not a
  scenario. CI also runs main's scenarios on each PR's new tables, and there main's types are meant to be older.

This ADR changes no code. A PR of its own adds Kanel, the script and the CI step, and moves both packages over.

## Consequences

- A migration and its regenerated types go in the same PR. Forgetting them fails CI instead of passing unnoticed.
- We gain two development dependencies, which bring about 30 packages in all. They never run in production.
- The generated files are left out of linting and formatting, and nobody edits them.
- Two branches that each add a migration can conflict in the generated files. Generate them again after merging main.
- The generator can't see a wrong setting: if a connection's setup changes and Kanel's settings don't, the types are
  wrong and CI still passes. A scenario in each package must read back a row with every kind of column it has.
- A `CHECK` and the TypeScript type beside it can still differ, such as when a migration allows a new status. Neither
  tool finds that.

## What would change this decision

- kysely-codegen turns `CHECK` constraints into types ([issue 293](https://github.com/RobinBlomberg/kysely-codegen/issues/293))
  and works fully with TypeScript 7. Most of our stricter types would then need no code, and it needs no script.
- Kanel goes a year without a release, or doesn't support the Postgres version we move to.
- We stop using Kysely.
