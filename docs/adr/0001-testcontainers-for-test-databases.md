# 1. Tests get a real Postgres from Testcontainers

- **Status:** accepted
- **Date:** 2026-12-08

## Context

BreakDesk's tests check business behaviour through real entry points, against the same database the
product runs on. In-memory stand-ins behave differently from Postgres, so tests that pass on them can fail in
production (examples under "Options considered").

Starting a container per test run is only useful if it's dependable. If start-up is flaky, PR checks
fail for reasons unrelated to the code, and red builds stop being trusted.

## Options considered

**1. PGlite (in memory).** Real Postgres compiled to WebAssembly, running inside the Node process. No Docker,
and about 1 s faster per run. What it can't catch, with examples from BreakDesk:

| Difference                  | Example that would pass on PGlite and fail in the cluster                                                                                                                                                                                                               |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **One connection only**     | Two support agents click "take next case" at the same moment, and both get the same case. Explained below.                                                                                                                                                              |
| **No real roles**           | You're effectively superuser. A migration that runs `CREATE EXTENSION vector`, or the MCP server's role (`oms_mcp`) reading a table it was never granted, passes. In CloudNativePG the app isn't superuser and the first fails. This happened while building this repo. |
| **Transactions under load** | Code that must retry when Postgres rejects a clashing write never has its retry tested. Explained below.                                                                                                                                                                |
| **Connections**             | TLS (`sslmode=require`), connection-pool exhaustion and statement timeouts aren't exercised: the driver isn't even `pg` over a socket.                                                                                                                                  |
| **Version drift**           | PGlite ships its own Postgres and pgvector builds. Sorting text (locale) or a pgvector function can differ from `pgvector/pgvector:0.8.1-pg18` in the cluster.                                                                                                          |

**One connection only, step by step.** Two support agents each click "take next case". The code finds the
oldest unclaimed case and marks it as theirs:

```sql
SELECT case_id FROM cases WHERE claimed_by IS NULL ORDER BY opened_at LIMIT 1 FOR UPDATE SKIP LOCKED;
UPDATE cases SET claimed_by = $agent WHERE case_id = $found;
```

`FOR UPDATE` locks the row it found. `SKIP LOCKED` tells a second agent's query to skip rows someone else has
locked and take the next case instead of waiting. Without `SKIP LOCKED`, both queries can find the same case,
and both agents work on it. That bug only shows up when two queries run at the same time over two connections.
PGlite has one connection, so queries run one after another, the second agent always sees the first agent's
claim, and a test of "two agents get different cases" passes with or without `SKIP LOCKED`.

**Transactions under load, step by step.** A transaction is a group of reads and writes that succeed or fail
together. Its _isolation level_ says what it sees of other transactions running at the same time:

- `READ COMMITTED` (Postgres's default): each statement sees whatever was committed when that statement started,
  so two reads in the same transaction can disagree.
- `REPEATABLE READ`: the whole transaction sees one snapshot, taken at its first statement. If it then tries to
  change a row another transaction changed after that snapshot, Postgres rejects it with a _serialization
  failure_, and the code must retry the whole transaction.

Example: the budget gateway keeps one row per month with the amount spent. For each call it reads that row,
checks "spent + this call ≤ limit", and updates the row. Two calls running at once both read "$90 of $100
spent", and both decide $8 more is fine. Under `REPEATABLE READ`, the second one to update the row gets a
serialization failure, because the first changed the row after the second's snapshot. It retries, reads $98,
and is refused. The retry is the part that needs a test, and it only runs when another transaction really
writes at the same time. With one connection, that never happens.

**2. pg-mem.** A JavaScript imitation of Postgres. It misses everything above plus much of the SQL itself: some
constraints, functions and casts (e.g. our `sum(quantity)::bigint`) behave differently or aren't supported.

**3. GitHub Actions service container.** CI starts a Postgres container _before_ the job (a `services:` block in
the workflow) and the tests connect to it. Same real Postgres, but:

- It's CI-only. Locally you'd start Postgres yourself (or with Docker Compose), so local and CI setups differ.
- It can't be configured from the test code: the image, locale, TLS certificate and roles are fixed in the
  workflow file, separately from the chart's `values.yaml`, so keeping it identical to the cluster is manual.
- It starts for every job, even when no feature asks for a database.

It's the fallback if Testcontainers proves unreliable on GitHub's runners: the tests wouldn't change, only
where the connection settings come from.

**4. Testcontainers.** The test run starts the container itself, from code, the same way locally and in CI.

## Decision

Tests start one Postgres container per run with [Testcontainers](https://testcontainers.com). The container
matches the cluster's Postgres: the same image (read from `infra/charts/breakdesk/values.yaml`), the same
locale, a non-superuser owner, the same extra roles, and TLS.

Every scenario gets its own database, cloned from a migrated template:

```
test run starts
  └─ container starts (≈2 s)
       └─ breakdesk_template: extension created, migrations applied        (once)
scenario "An allocation rejected…"
  └─ CREATE DATABASE scenario_3f9a… TEMPLATE breakdesk_template            (≈20-50 ms: a file copy)
  └─ steps insert an order and allocations, the analyst looks them up
  └─ DROP DATABASE scenario_3f9a…
scenario "A fully allocated order…"     (in parallel, in its own scenario_8c1d… database)
```

So one scenario's orders never show up in another's lookup, scenarios can run in parallel, and nothing has to
be cleaned up between them. Migrations run once per test run, not once per scenario.

**Scaling.** At ≈50 ms per clone, 1,000 scenarios add about 50 s, spread across parallel workers. If that
becomes slow, the next steps are one container per Vitest worker, then splitting the run across CI machines.

We adopted it only after a trial (`packages/acceptance-tests/scripts/testcontainers-trial.mjs`) with this bar:
**0 failed runs, and every container start under 10 seconds.**

## Results

| Where                                      | Runs | Failed | Container start p50 | p95   | Max   | Passed |
| ------------------------------------------ | ---- | ------ | ------------------- | ----- | ----- | ------ |
| Local workstation (2026-12-07)             | 200  | 0      | 1.9 s               | 2.6 s | 2.6 s | yes    |
| GitHub Actions `ubuntu-24.04` (2026-12-10) | 50   | 0      | 1.5 s               | 2.1 s | 3.4 s | yes    |

## Consequences

- Tests need Docker, locally and in CI. There is no "no database" mode.
- If a later trial misses the bar, CI switches to a GitHub Actions Postgres service container started before
  the job. The tests don't change; only the connection settings do.
- Re-run the trial (the `Testcontainers trial` workflow) after changing the CI runner image or the Postgres image.
