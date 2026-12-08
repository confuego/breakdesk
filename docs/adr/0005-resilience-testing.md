# 5. Resilience testing: proving recovery works before we need it

- **Status:** accepted
- **Date:** 2026-12-09

## Context

Business scenarios (ADR 0001) prove BreakDesk does the right thing when everything works. They say nothing about
what happens when something breaks: a bad migration destroys data, the Postgres primary dies, the object store
or the model API goes away, the network slows down. Recovery steps that are never exercised tend to fail on the
day they're needed: a backup that can't be restored is not a backup.

Resilience testing means breaking things on purpose, in a safe place, and checking the system recovers the way
we expect. Each test states what it breaks, what must still be true afterwards, and how long recovery may take.

## What we test

| Test                          | What breaks                                            | What must be true afterwards                                                        | Status                                                          |
| ----------------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| **Restore test**              | A bad migration drops a column after rows were written | A cluster restored to just before it has every row and the column                   | Done: nightly in CI, and `mise run backup:test-restore` by hand |
| **Failover**                  | The Postgres primary is killed (2 instances)           | A replica takes over within seconds; no committed write is lost; the app reconnects | With the Postgres high-availability module                      |
| **Object store outage**       | The backup store is unreachable for 5 minutes          | Postgres keeps WAL until it's back, then catches up; any moment in the gap restores | Chaos Mesh spike                                                |
| **Primary killed mid-backup** | The primary dies during a base backup                  | Failover happens; the next backup and a restore both succeed                        | Chaos Mesh spike                                                |
| **Model API outage**          | Calls to the model API fail or time out                | The gateway refuses cleanly, spends nothing, and agents report the outage           | With the gateway (step 4)                                       |
| **Slow network**              | 500 ms added between services                          | Timeouts fire as designed; no retry storm; requests fail fast rather than hang      | Chaos Mesh spike                                                |

## Tools

- **Scripts** for tests that need application knowledge, such as writing data, running a bad migration and
  checking what came back. The restore test is a script (`infra/local/test-restore.sh`).
- **A fault-injection tool** for tests that break infrastructure: kill pods, cut or slow the network, fail disk
  I/O, skew clocks. All three below are open source (Apache-2.0) and run inside Kubernetes:
  - **Chaos Mesh** (CNCF, 8k stars): faults described as Kubernetes resources (`PodChaos`, `NetworkChaos`,
    `IOChaos`), with workflows, schedules and a dashboard.
  - **LitmusChaos** (CNCF, 5.8k stars): a library of ready-made experiments and a web portal; heavier to run.
  - **Krkn** (Red Hat, 0.5k stars): focused on OpenShift and cluster-level scenarios.

## Decision

- **The restore test stays a script and runs every night in CI** (`.github/workflows/nightly-restore-test.yml`):
  it creates a temporary kind cluster, starts the stack with `tilt ci`, and runs `infra/local/test-restore.sh`,
  so a broken backup setup is caught within a day. A failure opens a GitHub issue (or comments on the open one),
  and the next passing run closes it. It also runs by hand (`mise run backup:test-restore`) after
  any change to backups and before risky migrations. Fault-injection tools can't write data or check it, so
  they would only wrap the script.
- **Chaos Mesh is a spike at the end of the project.** It will try the outage and slow-network tests above in
  the local cluster and decide whether Chaos Mesh earns a place in CI. Until then, failover is tested by hand in
  the high-availability module (deleting the primary pod).
- **Every resilience test is written like the table above**: what breaks, what must be true, and a time
  limit, so it passes or fails rather than being watched.
- **Not in production.** BreakDesk is only deployed to temporary clusters (and the replay demo), so these tests
  run locally or in CI, never against something people are using.

## Consequences

- The nightly run costs about 5 minutes of CI time (2 minutes to start the stack, 75 seconds for the test,
  measured on a fresh kind cluster).
- Until the Chaos Mesh spike, outages of the object store and the network are untested.
- New infrastructure (a queue, a cache, a new external API) comes with a row in this table.
