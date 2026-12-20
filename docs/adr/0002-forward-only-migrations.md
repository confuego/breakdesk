# 2. Migrations are forward-only

- **Status:** accepted
- **Date:** 2026-12-08

## Context

Releases must be safe to roll back: if version 2 misbehaves and we go back to version 1, users should see no
errors and no data that version 1 needs should be lost.

Down migrations seem to offer that, but they work against it:

- A `down()` that undoes a new column or table deletes the data written to it since the release.
- It runs before the old code starts, so for a moment the running code meets a schema it doesn't expect.
- It is rarely tested, so it tends to fail on the one day it's needed.

## Decision

Migrations only move forward. There is no `down()`, and rolling back means running the previous version of the
app on the newer schema. That works because every migration keeps the previous version working:

**Which changes need more than one release.** Every migration is forward-only: no `down()`, never edited once
merged. Only changes that would break the version still running need expand-then-contract:

| Change                                             | Breaks the previous version?               | Releases needed                 |
| -------------------------------------------------- | ------------------------------------------ | ------------------------------- |
| Add a table, an optional column, an index, a grant | No: old code ignores it                    | 1                               |
| Add a required column                              | Yes: old code doesn't fill it              | 2 (add optional, then require)  |
| Remove a column or table                           | Yes: old code still uses it                | 2 (stop using, then drop)       |
| Rename a column, change its type                   | Yes                                        | up to 4 (example below)         |
| Change text to an enum of the same values          | No: old code sends and reads the same text | 1                               |
| Tighten a constraint (e.g. a new check)            | It can: old code may write rows it rejects | 2 (code first, then constraint) |

**Expand, then contract.** Say we want to rename `orders.symbol` to `ticker`. Today, version 1 of the app
reads and writes `symbol`.

The one-step way breaks rollback. Version 2 ships a migration that renames the column. If version 2 misbehaves
and we roll back to version 1, version 1 asks for `symbol`, which no longer exists, and every order lookup
fails.

So the rename is spread over releases, each of which the release before it can still run on:

| Release | Migration                                                                 | Code                           | Rolling back to the release before                                       |
| ------- | ------------------------------------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------ |
| 2       | **Expand:** add `ticker`, copy `symbol` into it                           | reads `symbol`, writes both    | Safe: version 1 ignores `ticker`                                         |
| 3       | Copy `symbol` into `ticker` again (rows version 1 wrote after a rollback) | reads `ticker`, writes both    | Safe: version 2 reads `symbol`, which version 3 kept writing             |
| 4       | make `symbol` nullable, since this version stops filling it               | reads and writes only `ticker` | Safe: version 3 reads `ticker`, and `symbol` still exists for its writes |
| 5       | **Contract:** drop `symbol`                                               | unchanged                      | Safe: version 4 never touches `symbol`                                   |

This guarantees rolling back one release at a time. Combining steps saves releases, but check every
rollback in the table still works.

Version 5 ships only once nothing running still reads or writes `symbol` ("Before a contract step" below shows
how that is checked). The waiting is easy to forget, so when version 2 ships we open an issue, "drop
`orders.symbol` once no running version uses it". The contract PR closes it.

The same pattern covers other breaking changes:

- **Removing a column:** stop reading it in one release, drop it in the next.
- **Adding a required column:** add it as optional with a default, fill it in, then make it required.

**A bad migration is fixed with a new one.** A migration that has reached `main` is never edited, renamed or
deleted: production has already run it, and Kysely never runs a migration twice, so an edit would only reach
new databases. If version 2 was rolled back and is redone differently, keep its migration and add another
that reshapes the schema or the data.

**Migrations run in order, once.**

- Names are a sequence number and lowercase words (`002-add-notes.ts`), and Kysely applies them in name order. CI
  refuses other names and files in subfolders, because some of them got past its checks. If a PR added these, for
  example:

  ```
  packages/oms-data/src/migrations/
  ├── 001-orders-allocations.ts
  ├── 002-add-notes.ts           accepted
  ├── 003-drop[a].ts             refused: Squawk reads [a] as a pattern and skips the file
  └── drafts/
      └── 003-drop-symbol.ts     refused: Kysely doesn't look in subfolders, so it would never run
  ```

- Kysely refuses to run a migration whose name sorts before one already applied, so an out-of-order deploy
  fails before it changes anything.
- Kysely takes a lock in the database before each migration (a Postgres advisory lock), so when two deploys start
  together, each migration still runs once. The other deploy waits for the lock for up to an hour, then fails.
- `migrate()` runs each pending migration in its own transaction (changed on 2026-12-20; before that, one
  transaction held them all). A migration can then use an enum value that the one before it added, which Postgres
  refuses in a single transaction, and locks on tables are held for less time. The cost: if the third of three
  fails, the first two stay, and the next deploy starts at the third. So every migration, not only the last one in a
  release, must keep the previous version working. CI runs `main`'s code only after all of a PR's migrations, so when a PR
  adds several, a reviewer checks the steps in between.
- Until a migration's transaction commits, tables it altered are locked against the app's queries. So
  `migrate()` runs `SET LOCAL lock_timeout = '5s'` before every migration (give up rather than wait more than 5 s for a table
  lock, while every app query queues behind the wait) and `SET LOCAL statement_timeout = '60s'` (no single
  statement runs longer than a minute). A migration that hits either fails and changes nothing; it's then
  retried at a quieter time or split up. Indexes on large tables (`CREATE INDEX CONCURRENTLY`) can't run in a
  transaction, and big backfills shouldn't; we'll decide how to run them when the first large table appears.
- Deploys run the migrations once, from a single job, before the new version of the app starts.
- Two PRs can both add a `002-...`. The CI check below fails the one that sorts too early against the latest
  `main`, so its author renames it.

## Before a contract step: checking which app versions are connected

A contract step is only safe once every running copy of the app has moved past the version that still used the
old column. Nothing in a merge or a deploy guarantees that on its own.

**What goes wrong.** Take the rename above. The OMS MCP server runs as three pods, and version 4 (the one that
stops writing `symbol`) is rolling out:

- two pods are on version 4;
- one pod is still on version 3, because the new pod that should replace it failed its readiness check, and
  Kubernetes keeps an old pod until its replacement is ready;
- a nightly reconciliation job still uses the version 3 image.

Version 5 deploys and its migration drops `symbol`. The next insert from the version 3 pod fails with
`column "symbol" of relation "orders" does not exist`, and so does the nightly job. Users see failed
allocations until someone notices.

Three guards stop this. They come with the deploy job (week 8 of the plan); this section is the design.

```mermaid
sequenceDiagram
    participant Deploy as Deploy job
    participant K8s as Kubernetes
    participant Migrate as Migration job
    participant PG as Postgres
    participant Old as App (an older version)

    Deploy->>K8s: kubectl rollout status (guard 2)
    K8s-->>Deploy: version 4 finished: no version 3 pods left
    Deploy->>Migrate: run version 5's migrations
    Migrate->>PG: who is connected? (pg_stat_activity, guard 1)
    alt every connection is version 4 or newer
        PG-->>Migrate: oms-mcp@4.0.0 x3
        Migrate->>PG: drop symbol, raise the minimum app version to 4.0.0
        Deploy->>K8s: roll out version 5
    else something older is still connected
        PG-->>Migrate: oms-mcp@3.2.0 (the nightly job)
        Migrate-->>Deploy: refuse, nothing changed
    end
    Note over Old,PG: Later, someone rolls back to version 3 by mistake
    Old->>PG: read the minimum app version (guard 3)
    PG-->>Old: 4.0.0
    Old-->>K8s: exits before serving traffic, so the version 5 pods stay
```

**Guard 1: every connection says which version it is, and a contract migration checks them.** Each app sets
Postgres's `application_name` when it connects (`OmsData.connect` will take it from the package version), for
example `oms-mcp@4.0.0`. Postgres lists every open connection in `pg_stat_activity`:

```sql
SELECT application_name, count(*) FROM pg_stat_activity
WHERE datname = current_database() AND application_name LIKE 'oms-mcp@%'
GROUP BY 1;
```

| application_name | count |
| ---------------- | ----: |
| oms-mcp@4.0.0    |     2 |
| oms-mcp@3.2.0    |     1 |

A contract migration declares the oldest version allowed to be connected (here 4.0.0). Its first step runs this
query and throws if any connection is older, so the migration stops before dropping anything and the deploy
fails with a message naming the version still connected. The migration role needs `pg_read_all_stats` to see
other roles' connections. That shows connection details and query text (our queries send values as parameters,
so no data appears), not table contents.

**Guard 2: the deploy waits for the previous rollout to finish.** The deploy job runs `kubectl rollout status`
for every service before running migrations, so old pods are normally gone by the time guard 1 looks. Guard 2
alone isn't enough: it doesn't see CronJobs, pods stuck terminating, or another tool connected to the database.
Guard 1 sees all of them.

**Guard 3: the database records the oldest app version it supports, and older apps refuse to start.** The
contract migration also raises a minimum app version, kept in a one-row table per service. On startup, the app
reads it and exits if it's older, before passing its readiness check. So rolling back from version 5 to version
3 by mistake fails safely: version 3 never serves a request, and Kubernetes keeps the version 5 pods running.
This also enforces "roll back one release at a time" from the table above.

## Being explored: pgroll, which automates expand-then-contract

The table above takes four releases to rename a column, and the guards in the previous section to make them
safe. [pgroll](https://github.com/xataio/pgroll) (Xata, Apache-2.0) does the same job with one migration, by
giving each version of the app its own view of the tables. A spike after the first push will decide whether to
adopt it; until then, the rules above apply.

**How it works: each app version reads the tables through views made for its migration version.** Postgres
looks up table names through a list of _schemas_ (namespaces) called the `search_path`. For each migration,
pgroll creates a schema of _views_: saved queries that look and behave like tables, including for writes.

```mermaid
flowchart LR
    v1["App version 1<br/>search_path = public_001_initial"] --> s1["Schema public_001_initial<br/>view orders: symbol"]
    v2["App version 2<br/>search_path = public_002_rename"] --> s2["Schema public_002_rename<br/>view orders: ticker"]
    s1 --> t[("Real table orders<br/>columns symbol and ticker,<br/>kept in sync by triggers")]
    s2 --> t
```

Renaming `symbol` to `ticker` with pgroll:

1. **`pgroll start`** (expand): adds the `ticker` column, copies `symbol` into it, and adds triggers so a write
   to either column updates the other. It creates the schema `public_002_rename`, whose `orders` view shows
   `ticker`. The old schema `public_001_initial` is untouched and still shows `symbol`.
2. **Deploy:** version 2 connects with `search_path=public_002_rename`, version 1 keeps
   `public_001_initial`. Both run side by side, each seeing the column names it expects. If version 2 is
   bad, **`pgroll rollback`** removes what step 1 added; version 1 never noticed. This cancels a migration
   that is still in progress, which is different from undoing a finished one (which we never do).
3. **`pgroll complete`** (contract), once no version 1 is left: drops `symbol`, the triggers and the old
   schema. From here, as with every migration, the only way is forward.

Costs: migrations are written as pgroll operations (JSON or YAML, or TypeScript with Xata's `@xata.io/pgroll`
types) instead of Kysely code; every app must set its `search_path` when it connects; and pgroll is one more
tool to run in deploys. Kysely would still be used for queries.

## How it's checked

On every PR, CI runs these checks besides the normal tests:

- **No migration on `main` changed, and new ones sort after all of `main`'s**
  (`.github/scripts/check-migrations.mjs`).
- **New migrations pass [Squawk](https://squawkhq.com)**, a linter for Postgres migrations. It flags statements
  that break the running app or lock busy tables: dropping or renaming a column, adding a required column or a
  constraint the wrong way, a missing timeout, a blocking index. Squawk reads SQL, so
  `packages/migrations/scripts/to-migration-sql.ts` compiles the TypeScript migrations to SQL first, without a
  database. A contract step that has to drop a column says so in the migration, with the reason:
  `// squawk-ignore ban-drop-column: no running version reads symbol any more`.
- **`main`'s code still works on this PR's schema.** CI checks out `main`, copies in the PR's migrations and
  chart values, and runs `main`'s business scenarios. This is the rollback: last release's code on the new
  database.

The `main` ruleset requires a PR to be up to date with `main` before it merges, so these checks compare against
what is really there.

## When data is lost anyway

If a migration or a bug destroys data, forward fixes can't bring it back. That's what backups are for.

**How backups work.** CloudNativePG's Barman Cloud plugin copies every completed WAL file (Postgres's log of
every change) to object storage as soon as it's written, and takes a base backup (a full copy) every day at
03:00. Restoring to a moment means starting from the last base backup before it and replaying the WAL up to that
moment, so any point in the 7-day retention window can be restored, to the second. Locally the object storage is
SeaweedFS (`infra/local/object-store.yaml`); in production it's a cloud bucket. Settings are under
`postgres.backup` in the chart's values.

**The restore test** (`mise run backup:test-restore`, script in `infra/local/test-restore.sh`) checks this works:

1. Write 100 orders, take a base backup, write 50 more (these exist only in the WAL).
2. Note the time, then run a bad migration that drops the `symbol` column, and write 20 rows after it.
3. Restore a new cluster to the noted time, and check it has all 150 orders, with `symbol`, and none of the 20.

It uses its own table, so it never touches application data, and removes everything it made. Results:

| Date       | Result | Base backup | Restore | Whole test |
| ---------- | ------ | ----------- | ------- | ---------- |
| 2026-12-09 | passed | 10 s        | 47 s    | 64 s       |

The restore creates a new cluster next to the damaged one rather than overwriting it, so nothing more is lost if
the chosen time is wrong. Switching the app over to the restored cluster is a separate step, designed with the
deploy job. CI also runs it every night in a temporary cluster ([ADR 0005](0005-resilience-testing.md)). Run it by hand after
any change to the backup setup, and before relying on backups for a risky migration.

## Further reading

- Pramod Sadalage and Martin Fowler, [Evolutionary Database Design](https://martinfowler.com/articles/evodb.html):
  migrations as code, and splitting database changes so old and new code both keep working.
- Prisma, [The expand and contract pattern](https://www.prisma.io/dataguide/types/relational/expand-and-contract-pattern):
  the rename example done step by step with an ORM.
- GitLab, [Avoiding downtime in migrations](https://docs.gitlab.com/development/database/avoiding_downtime_in_migrations/):
  how a large Rails and Postgres codebase removes, renames and changes columns over several releases.
- Stripe, [Online migrations at scale](https://stripe.com/blog/online-migrations): the four steps (dual write,
  change reads, change writes, remove old data) on very large tables.
- Postgres, [Explicit locking](https://www.postgresql.org/docs/current/explicit-locking.html): which statements
  take which table locks.

## Consequences

- Removing a column takes two releases, and renaming one up to four.
- The schema briefly holds old columns. The open issues list what is still waiting to be removed.
- A PR that adds a migration may need renaming after another one merges.
- A local experiment that went wrong is undone by recreating the database (`mise run down`, then
  `mise run up`), not by a `down()`. Test databases are new for every scenario anyway.
