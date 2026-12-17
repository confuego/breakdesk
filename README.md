# BreakDesk

AI-assisted investigation of trade breaks (allocation mismatches, rejected and stuck orders),
built with the controls a regulated firm needs: approvals, apply-once changes, audit, budget limits.
Synthetic data only. Contribution rules: [AGENTS.md](AGENTS.md). Design decisions: [docs/adr](docs/adr).

## Setup

Needs Docker (a system package) and [mise](https://mise.jdx.dev).

```sh
mise install    # pinned tools (Node, pnpm, Python, uv, kubectl, Helm, minikube, Tilt, ...), then pnpm install and uv sync
```

VS Code suggests the extensions this repo uses (Cucumber for `.feature` files, oxc, TypeScript 7).

## Tests

Business tests are Gherkin `.feature` files in `features/`, run by Vitest through QuickPickle.
Features tagged `@postgres` get a real Postgres (Testcontainers), one database per scenario.
No API key or cluster needed.

```sh
pnpm format                               # format with oxfmt
pnpm nx run-many -t lint typecheck test   # everything (tests fail under 80% coverage)
pnpm nx affected -t lint typecheck test   # only what changed
```

## Local cluster

```sh
mise run up     # creates the minikube cluster if needed (infra/local/cluster.yaml), then starts Tilt
mise run down   # removes everything, including the cluster
mise run backup:test-restore  # proves backups work: breaks a table, restores to just before (docs/adr/0002)
```

Tilt's dashboard is at http://localhost:10350. It runs the CloudNativePG operator with its backup plugin,
BreakDesk's chart (`infra/charts/breakdesk`) and local tools:

- **pgAdmin:** http://localhost:5050, no login, already connected to the database as the app user.
- **Backups:** continuous, to a local S3-compatible store (SeaweedFS, `infra/local/object-store.yaml`).
- **Migrations:** the `oms-migrations` and `gateway-migrations` resources apply them at start-up and whenever one
  changes.
- **Sample data:** `oms-sample-data` adds 8 synthetic orders with their allocations, a few with rejections
  to investigate. It only adds what's missing.
- **Postgres:** `localhost:5432` for other tools. The **Connection settings** button on the `breakdesk-pg`
  resource prints the host, user and password for each role (or run `infra/local/connection-settings.sh`).

Secrets such as `ANTHROPIC_API_KEY` live outside the repo, in `~/.config/breakdesk.env`.
