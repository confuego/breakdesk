# Working on BreakDesk

Rules for anyone changing this repo, people and AI agents alike.

## Git and pull requests

- Every change goes through a pull request; nothing is pushed to `main` directly.
- Keep each PR as small as it can be while still being worth merging on its own: one fix, one slice of a
  feature, one dependency update, one decision. If two changes could merge separately, they go in separate PRs,
  even when found together; open the second as its own branch rather than adding it to the first. Small PRs are
  quicker to review, easier to revert, and give each change its own entry in the changelog.
- What has to land together stays together: a change and the scenarios that test it, a migration and the code
  that needs it, a fix and the docs it makes wrong. A refactor or tooling change that a feature depends on goes
  first, in its own PR. [The `pr-scope` skill](.claude/skills/pr-scope/SKILL.md) has the size guide and ways to
  split; AI agents run it before starting a branch and before opening a PR.
- AI agents never approve or merge a PR; a person does. Where the repo owner has set one up, agents push and
  open PRs under their own GitHub identity (a GitHub App or a machine account), so the owner can approve them:
  GitHub never lets a PR's author approve it.
- AI agents address review comments with [the `pr-feedback` skill](.claude/skills/pr-feedback/SKILL.md): a plan
  the person approves first, then fixes, replies, and threads left for the person to resolve.
- AI agents get a security review before every push to a PR branch, the first push and every later one, with one
  exception (below). It comes from [the `security-reviewer` agent](.claude/agents/security-reviewer.md), which checks
  the branch's changes for security problems, such as a secret written to a log or a route anyone can call. Fix what it
  finds before pushing, or say in the PR why a finding doesn't apply.
  - A tool that can't start this agent runs its own security review instead (in Claude Code, `/security-review`), and
    the PR says which one ran and why. A review that failed or stopped early doesn't count.
  - The exception is an update from `main` that `pr-feedback sync` makes. Find your push in this table, whatever `sync`
    itself says about a review:

    | What's being pushed                                                                                                                           | Review?                      | Why                                        |
    | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | ------------------------------------------ |
    | New or changed work                                                                                                                           | Yes                          | Nobody has checked it yet                  |
    | A merge made by hand, such as one that fixes a conflict                                                                                       | Yes                          | The fix itself is new                      |
    | An update where `pr-feedback sync <pr>` says `ready` and logs `main merges into #<pr>`, and `sync <pr> --reviewed <tree>` then says `updated` | No                           | It's already on `main`, through its own PR |
    | An update where `sync` names a branch other than `main`                                                                                       | Yes                          | That branch may not have been reviewed     |
    | An update where `sync --reviewed` fails                                                                                                       | Yes, of what's now on the PR | The PR may not hold what `sync` showed     |

    `<tree>` is the `tree` the first `sync` printed. `ready` means there's no conflict. git may still have joined changes
    to the same file; that's accepted.

  - Get the review last, once the tests, `/verify` and the wording checks pass and everything is committed. A change made
    after it, even to one sentence, needs another review.
  - The first review of a PR is a full one: it covers the whole branch. A later one can be a follow-up, which covers only
    the commits since the last review. Get a full one again if the commits since the last full review, taken together:
    - change who may do what (a database grant, a login, a token's rights, a workflow's `permissions:`) or a migration;
    - remove or loosen a check or a limit, such as a CI check or a spending limit;
    - include a conflict fixed by hand;
    - or add and remove more than about 100 lines, not counting lockfiles and generated files.
  - Get a full review too if you don't have what a follow-up needs: the last reviewed commit, that review's report, and
    the commit of the last full review. Don't guess them: commits before a wrong guess would never be reviewed.
  - If a follow-up says a full review is needed, the follow-up doesn't count: get the full one before pushing.
  - The `description` at the top of the agent's file says which model to start it on, and what to give it.
- AI agents run [the `introspect` skill](.claude/skills/introspect/SKILL.md) at the end of every PR and whenever
  the person corrects them. It finds why each mistake happened, and turns a cause seen twice into a lasting fix
  (a lint rule, a line in a skill, or a memory note) that the person approves.
- PRs are squash-merged, and the PR title becomes the commit on `main`.
- PR descriptions follow [the PR template](.github/pull_request_template.md): why, what changed, how it was
  checked, and what's left for later. GitHub fills it in on the web; with `gh pr create`, start from it
  (`--template .github/pull_request_template.md`, or a `--body-file` written to its headings).
- Commit messages and PR titles are [Conventional Commits](https://www.conventionalcommits.org), with the
  first line all lowercase: `feat(gateway): refuse calls over the monthly budget`. The `PR title` check enforces it.
- Versions and changelogs come from those commit types (Nx Release); don't edit versions by hand.
- Choose the type with the rules in [the `commit-message` skill](.claude/skills/commit-message/SKILL.md): the type
  decides whether a package gets a new version. AI agents run that skill before every commit and every PR, and
  say which type they chose and what it releases.
- Anything written for people (docs, skills, feature files, code comments, commit messages, PR descriptions,
  replies on GitHub) is in plain words a newcomer can follow. AI agents and bots run
  [the `plain-language` skill](.claude/skills/plain-language/SKILL.md) over it before every commit and before
  posting it; the `commit-message` skill does this as one of its steps.
- A decision that would cost a lot to change later gets an ADR (architecture decision record) in `docs/adr/`. AI agents
  use [the `adr` skill](.claude/skills/adr/SKILL.md) to decide whether one is needed, and to write or replace one.
- A skill's verdict (use a library or not, how to split a PR, which commit type) is advice with its reasons, not
  a final answer. Before reporting one, AI agents **check the other answer**: does each rule's own reason fit
  this case? If it doesn't, or the other answer is close, they give the verdict, the case for the other answer
  and what each costs, and the person decides. Checks that measure something (tests, linters, the security review)
  don't get this: a failing test isn't a matter of opinion.

## CI

- Every workflow, job and step has a plain-English `name:` that says what it does or checks,
  e.g. "Run business tests against real Postgres", never just `test` or the action's name.
- Prefer a pinned CLI from the repo's own dependencies (run with `pnpm exec`) over a third-party action.
- Before adding a third-party action, check and note in the PR: who maintains it (GitHub, a verified creator,
  or a well-known project), that it's actively released, its usage, its OpenSSF Scorecard
  (`https://scorecard.dev/viewer/?uri=github.com/<owner>/<repo>`), and the permissions and secrets it needs.
  Grant it the least `permissions:` that work.
- Third-party actions are pinned to a full commit SHA, with the version in a comment.
- Untrusted input (PR titles, branch names, comments) reaches scripts through `env:`, never `${{ }}` inside `run:`.

## Code

- TypeScript is strict. No type assertions (`as`), no non-null assertions (`!`) and no `any`: narrow types with
  checks instead. oxlint enforces all three (`pnpm nx run-many -t lint`); type-checking uses TypeScript 7 (`-t typecheck`).
- Mark a private class member with TypeScript's `private`, never `#name`, so there's one way to do it. oxlint blocks `#`
  (`no-restricted-syntax`).
- Code is formatted by oxfmt (`pnpm format`); CI fails on unformatted files.
- Log following [the `logging` skill](.claude/skills/logging/SKILL.md), in every language: the level, the fields
  every line carries, and no secrets. AI agents run it over the diff before every PR that changes code: every
  `catch` or `except` must log the error, return it, or say why ignoring it is safe.
- Validate data from outside the program (requests, tool inputs, files) at the boundary with ArkType. Name each
  check with a `Schema` ending, apart from the type it produces: `SettingsSchema` checks a `Settings`.
- Use `Temporal` for dates and times, never `Date`: `Date` turns a wrong day such as 2027-02-31 into 3 March
  without an error, and mixes up time zones. oxlint blocks `Date` (`no-restricted-globals`, `no-restricted-types`).
- Times in the database come from the program, never from Postgres's own clock: a time column is
  `timestamptz NOT NULL` with no default, and code passes the value in (`Temporal.Now.instant()`). Don't use `now()`,
  `CURRENT_TIMESTAMP` or plain `timestamp`. That way a scenario's time reaches what's stored, and every time is kept
  in UTC: Postgres stores a `timestamptz` as UTC. A scenario checks every column
  (`features/database/time-columns.feature`).
- `timestamptz` keeps the moment but drops the zone it was written in. Where local time matters (a trade's market
  day, a person's working hours), keep the zone's name in a column beside it, `<column>_zone text`, holding a name
  such as `America/New_York` (not an offset like `-05:00`, which doesn't say which daylight-saving rules apply).
  Read the pair back as a `Temporal.ZonedDateTime`. Machine events (a token expired, a call was made) store UTC only.
- Expected failures (not found, over budget, a migration failing) are returned as a `Result`, not thrown
  ([ADR 0004](docs/adr/0004-expected-failures-are-returned-as-results.md)). Throw only for bugs and broken infrastructure.
- Database access goes through a data package (e.g. `packages/oms-data`): schema types, Kysely migrations and
  one repository class per aggregate (`OrderRepository`, `AllocationRepository`). Other code connects with the
  package's entry class (`OmsData.connect(...)`) and calls repositories; it never imports Kysely or writes SQL.
  oxlint blocks `kysely` imports outside `packages/*-data` and `packages/migrations`, which runs every data
  package's migrations. A new query is a new repository method.
- A data package's table types are generated from its migrations by kysely-codegen, into `src/tables.generated.ts`
  ([ADR 0009](docs/adr/0009-generated-database-types.md)). After changing a migration, run
  `pnpm --filter @breakdesk/acceptance-tests table-types` and commit the file; CI fails when it's out of date. The
  command needs Docker already running: it starts a throwaway Postgres container, not Docker itself. Nobody edits the
  file by hand. `src/schema.ts` adds only what the generated types can't say, with `Narrow`: every ID that Postgres
  picks gets a line there, so the compiler refuses code that sets one.
- A column with a fixed list of values is a Postgres enum, in the same schema as its table, not text with a `CHECK`:
  the list is then written once, and the generated types follow it. Adding a value and using it takes two migrations,
  because Postgres can't use a new value in the transaction that adds it.
- Migrations are forward-only ([ADR 0002](docs/adr/0002-forward-only-migrations.md)): no `down()`, and a
  migration on `main` is never edited, renamed or deleted; fix it with a new one. Keep the previous release
  working on the new schema: rename or remove over several releases (expand, then contract; see the ADR's
  example). CI checks both. A migration imports only Kysely, so later code changes can't alter it. `migrate()`
  sets `lock_timeout` and `statement_timeout` before each one, and new ones must pass Squawk (see the ADR).
- Each package declares every dependency it imports, and nothing it doesn't; `pnpm exec knip` checks this in CI.
- Pin dependency versions exactly. Prefer Node's standard library, then a maintained library, over hand-written
  code for solved problems (markdown, parsing, dates, retries): hand-rolled versions are hard to read and miss
  edge cases. The same goes for skills: use or customise this repo's skills, Claude Code's built-in ones or a
  plugin before writing a new one. [The `library-or-custom` skill](.claude/skills/library-or-custom/SKILL.md)
  has the checks; AI agents run it before writing a helper, adding a dependency or writing a skill.
- Keep related files together: a script lives in the package it serves.
- A file holds at most 300 lines of code (comments and blank lines don't count; oxlint's `max-lines`). When one
  goes over, first move its types and schemas into a file beside it named `<name>-types.ts`
  (`cleanup.ts` → `cleanup-types.ts`): types are easy to find there, and the code keeps its order. Split the code
  itself only if that isn't enough.

## Tests

- Business behaviour is tested with Gherkin `.feature` files in `features/`, run by Vitest through QuickPickle,
  against real Postgres (Testcontainers). No isolated unit tests of internals.
- A feature declares what it needs with tags, e.g. `@postgres` for a database. There are no global hooks.
  Every tag is listed in [`features/README.md`](features/README.md); add a new tag there when you add its hook.
- Each scenario gets its own database, cloned from a migrated template, so scenarios never see each other's data.
- Feature files describe things by role ("an order", "an unknown account"), not by ID. Steps generate IDs
  and keep them on the World. People are named by their job ("the analyst", "the platform owner"), never by a
  made-up name, in feature files, skills, docs and code comments.
- The scenarios must exercise at least 80% of product code (lines, branches, functions); CI fails below that.
  Cover a gap with a scenario for the behaviour, not a test of the internals.
- Developer tooling (packages tagged `type:tooling`, such as `packages/pr-feedback`) isn't product code: it has
  no scenarios and is left out of the coverage figure. It's tested with its language's default test setup
  (Vitest for TypeScript, pytest for Python) in the package's own `test/` folder, by behaviour: run its commands
  as a user would, faking only what's outside the program (GitHub with `msw`, other programs with fakes on
  `PATH`). It's still versioned and gets a changelog (its new commands are `feat`), but a release of it never
  triggers a deployment.
- Shared steps live in `packages/acceptance-tests/src/steps/`, one file per domain.
- A scenario sets the time with "Given the time is 2027-02-20T09:00Z" and moves it with "When 15 days pass" (any unit
  from seconds to years). Everything in the test process sees it (`Temporal.Now`, `Date.now()`, the gateway), so code
  reads the time as usual. Postgres keeps its own clock, which scenarios can't set (see Code).

## Data

- Synthetic data only. No real firms, clients, accounts or former-employer material.
