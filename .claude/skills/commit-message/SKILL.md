---
name: commit-message
description: Choose the Conventional Commits type, scope and wording for a BreakDesk commit message or PR title, and say what it will release. Use before every commit and every PR (AGENTS.md requires it), and when the user asks which type a change should be.
---

# /commit-message

The PR title becomes the squash commit on `main`, and Nx Release reads that commit to decide versions and
changelogs. So the type is not a label: it decides whether a package gets a new version. Choose it from what the
change does, not from the folder it's in.

Sources: [Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/), Angular's
[commit message guidelines](https://github.com/angular/angular/blob/main/contributing-docs/commit-message-guidelines.md)
(where the types come from) and commitlint's `config-conventional`, which CI enforces (`commitlint.config.mjs`).

## 1. Look at the change

- `git diff --stat main...HEAD` (plus uncommitted changes, for a commit): which files and Nx projects it touches.
- Released packages are the Nx projects matching `@breakdesk/*` without the `type:test` tag (`nx.json` →
  `release.projects`). Today that's `@breakdesk/oms-data`. `@breakdesk/acceptance-tests` is never released.
- If the change does two unrelated things (a fix and a refactor, a feature and a dependency update), split it into
  two commits or PRs. The spec's advice for a change that fits two types is to split it, not to pick one.

## 2. Pick the type: the first question that answers yes

| #   | Question                                                                                                                                                 | Type       | Releases                              |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ------------------------------------- |
| 1   | Does it undo an earlier commit?                                                                                                                          | `revert`   | as the reverted change, reversed      |
| 2   | Does it add a capability a user of a released package can use (a new repository method, a new tool, new behaviour in a feature file)?                    | `feat`     | minor bump of each package it touches |
| 3   | Does it correct wrong behaviour of product code that already shipped (a released package, a chart, a service)?                                           | `fix`      | patch bump of each package it touches |
| 4   | Does it make product code faster or lighter without changing behaviour?                                                                                  | `perf`     | patch bump                            |
| 5   | Does it restructure product code without changing behaviour?                                                                                             | `refactor` | patch bump of each package it touches |
| 6   | Is it only tests or test tooling: `features/`, step code, seeds, `packages/acceptance-tests` (including its scripts, like the Testcontainers trial)?     | `test`     | none                                  |
| 7   | Is it only dependencies or build and tool configuration: `package.json` versions, the lockfile, `mise.toml`, `nx.json`, `tsconfig`, oxlint, oxfmt, knip? | `build`    | none                                  |
| 8   | Is it only CI: `.github/workflows/`, `.github/scripts/`?                                                                                                 | `ci`       | none                                  |
| 9   | Is it only documentation: ADRs, README, AGENTS.md, `features/README.md`, code comments?                                                                  | `docs`     | none                                  |
| 10  | Is it only formatting, with no change in meaning?                                                                                                        | `style`    | none                                  |
| 11  | Anything else: repo maintenance, `.gitignore`, Claude skills, local-only tooling (Tiltfile, `infra/local/`)                                              | `chore`    | none                                  |

A **breaking change** to a released package adds `!` after the type or scope (`feat(oms-data)!: ...`) and a
`BREAKING CHANGE: <what breaks and how to migrate>` footer, whatever the type. It's a major bump, even before 1.0: a
breaking change to a 0.x package releases 1.0.0 (`adjustSemverBumpsForZeroMajorVersion` is off in `nx.json`). A migration that the previous release can't run on is breaking; see ADR 0002 before writing one.

A `refactor` releases a patch even though behaviour doesn't change: the code that ships is different, so the
running version should say so, and a refactor that breaks something can be traced to its own release.

Traps:

- **"It fixes something" is not enough for `fix`.** Fixing a test, a CI script or a build setting is `test`, `ci` or
  `build`: `fix` is for behaviour of product code. Example: making the Testcontainers trial print its summary once is
  `test(acceptance-tests)`, not `fix`.
- **Dependency and lockfile changes are never `fix` or `feat`.** Nx counts a package as touched when its own
  dependencies change in the lockfile (`projectsAffectedByDependencyUpdates: "auto"` in `nx.json`), so
  `fix(deps): ...` would bump each of those packages with an empty changelog. Use `build` (or `build(deps)`).
  The exception: upgrading a library _to fix a bug users hit_ in a released package is `fix(<package>)`, and says so.
- **CI checks that guard the product are still `ci`**, even when they catch real bugs.
- When two rows fit, the earlier row wins (the table is ordered by release effect), but first ask whether it should
  be two PRs.

## 3. Scope

Optional, one lowercase noun, the part of the repo the change is about:

- a package without `@breakdesk/`: `oms-data`, `acceptance-tests`;
- otherwise an area: `adr`, `chart`, `ci`, `deps`, `local` (the Tilt stack), `backup`, `release`.

Leave it out when the change spans the repo (`docs: fix typos across adrs` is fine).

## 4. Write it

- **Header:** `type(scope): summary`, all lowercase (CI checks), at most 100 characters, no full stop.
- **Summary:** imperative and present tense, saying what the change does for someone reading the changelog:
  "refuse calls over the monthly budget", not "budget changes" or "fixed bug".
- **Body** (commits; for a PR, its description): why the change was needed and anything surprising. Wrap at about 80
  characters; commitlint rejects lines over 100.
- **Footers:** `BREAKING CHANGE: ...` when breaking; `Refs: #12` or `Closes #12` for issues.

## 5. Check before committing or opening the PR

1. Run [the `plain-language` skill](../plain-language/SKILL.md) over the staged text and the message (for a PR,
   its title and description), and fix what it finds.
2. `printf '%s' "<header>" | pnpm exec commitlint`: must pass, or the `PR title` check fails.
3. Say which type you chose and why in one line, and what it releases (from the table, or from the PR report's
   release preview once CI has run). If the preview shows a version you didn't expect, change the type or split
   the PR before merging.
4. A PR whose scope changed while it was open gets its title updated to match: the title, not the first commit,
   becomes the commit on `main`.
5. **Check the other answer** (AGENTS.md) when two types were close: say which other type fits and what it would
   release instead, for example "`test(acceptance-tests)` (no release), though `fix` would also fit and bump `oms-data`".
6. Check every claim in the message, the PR description and new code comments. Read each number from the diff or a
   command's output. For each "can't", "stops", "fixed" or "no change", name the scenario or the line of code that
   shows it. If there isn't one, reword it.
7. Last thing before each commit, once every fix is staged: read `git diff --cached` in full. It shows every line
   the commit will contain, so you can catch lines that a script or a copy and paste changed by mistake. If the person
   approved a plan or exact wording, compare the diff with it step by step. Ask them about anything left out, added or
   changed before you commit it.

A wrong type on `main` can't be edited (commits on `main` are never rewritten). If it released a version it
shouldn't have, explain it in the next release's notes; don't try to undo the version.
