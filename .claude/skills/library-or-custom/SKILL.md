---
name: library-or-custom
description: Decide whether a BreakDesk change should use Node's standard library, a library already in the repo, a new library, or hand-written code, and check a new library before adding it. Also decides whether a new skill, command or agent workflow is needed, or one already exists. Use before writing a helper or utility, before adding a dependency, before writing a skill, and when a review finds hard-to-read hand-rolled code (string-built markdown, hand-parsed formats, home-made retries). AGENTS.md requires it.
---

# /library-or-custom

Hand-written code for a solved problem is code we must read, test, document and fix forever, and it usually
misses edge cases a library has already met (escaping, encodings, time zones, retries). A library is code we
must trust, update and audit. This skill picks the cheaper of the two, and makes the choice visible in the PR.

## 1. Name the problem

One sentence, in general terms: "build a markdown table", "parse CLI flags", "retry a call with backoff",
"compare two versions". Then ask: is this **BreakDesk's own logic** (allocations, budgets, approvals, what the
analyst sees) or a **general problem** many programs share?

- **Our own logic:** write it, in the package it belongs to. Stop here.
- **A general problem:** continue.

## 2. Look for what we already have, in this order

1. **Node's standard library.** It covers more than people expect: `util.parseArgs` (CLI flags),
   `util.styleText` (terminal colours), `fs.glob`, `fetch`, `AbortSignal.timeout`, `structuredClone`,
   `crypto.randomUUID`, `Intl` (numbers, dates, plurals), `URL`.
2. **A library already in the repo** for the job: ArkType (validation), `yaml`, Kysely (SQL), `simple-git`
   (running git from code), `@nx/devkit`, Testcontainers. Check `package.json`
   files before adding a second library for the same job. **Once the repo has a library for a job, use it
   everywhere that job is done**, even where the hand-written version would be one line: one way to do a thing
   is easier to read and to change. The only exception is when the library can't do it (e.g. running a person's
   own `git` command with its output streaming to the terminal), and the code says so.
3. **A new library.** Continue to step 3.

### For a skill, command or agent workflow

The same rule applies to instructions for AI agents: a skill someone else maintains is one we don't have to.
Before writing a new skill, look in this order:

1. **This repo's skills** (`.claude/skills/`): extend one that covers part of the job instead of adding a second.
2. **Claude Code's built-in commands and skills** (the `/` menu and [the docs](https://code.claude.com/docs)):
   many repo-level jobs (reviewing, opening and watching PRs) already exist, and some can be customised from a
   file in the repo.
3. **Plugins:** Anthropic's official ones first, then community plugins. Judge a community plugin with the
   step 3 checks (maintainer, recent releases, usage, licence). Most are one person's project: borrow their
   ideas rather than depend on them.

Use or customise what exists unless it can't do something the job needs. If you still write your own, say in
the PR what you looked at and what each one couldn't do (for example: "`/steward` fixes comments straight away
and only a person can start it; we need a plan approved first and a watcher that starts by itself").

## 3. Check a candidate library

All of these, **for every package you add, including type packages and anything that arrives with it as a new
dependency**, and note the answers in the PR description:

| Check                 | Where                                                                 | Good enough                                                                                                                  |
| --------------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Maintainer            | the repo, npm page                                                    | a known organisation, a well-known author, or an active team; not an abandoned fork                                          |
| Recent releases       | npm versions, GitHub releases                                         | a release in the last year, and issues answered                                                                              |
| Usage                 | weekly downloads, dependents                                          | widely used for this job                                                                                                     |
| Licence               | `package.json`                                                        | MIT, Apache-2.0, BSD, ISC, BlueOak-1.0.0 or the Unlicense (public domain). Ask before anything else (AGPL, source-available) |
| Types                 | the package                                                           | ships its own TypeScript types, or has maintained `@types/*`                                                                 |
| Size and dependencies | `pnpm view <pkg> dependencies`, the repo                              | few dependencies; no native build step                                                                                       |
| Security              | [OpenSSF Scorecard](https://scorecard.dev), `pnpm audit` after adding | no open advisories; a reasonable Scorecard                                                                                   |
| Provenance            | `pnpm view <pkg>@<version> dist.attestations`                         | published with npm provenance (built by CI from its public repo), or say why not                                             |
| Fit                   | its README                                                            | does the job without wrappers or workarounds; ESM                                                                            |

If two libraries pass, prefer the one with fewer dependencies and the smaller API. If none passes, write it
yourself (step 5) and say which libraries you rejected and why.

## 4. Decide

**Use a library** when any of these is true:

- the problem has edge cases that are easy to get wrong (escaping, quoting, encodings, dates and time zones,
  money, concurrency, retries and backoff, parsing any real format);
- the hand-written version would be more than about 20 lines, or need its own comments to explain;
- the same thing is (or will be) done in more than one place.

**Write it yourself** when all of these are true:

- the standard library does almost all of it, and ours is a few obvious lines;
- no library passes step 3, or the best one is far bigger than the problem;
- it's in one place, and reads clearly without a comment explaining how it works;
- writing, testing and keeping it is clearly less work than adding and updating the library. Being in one place
  isn't enough: our own code still has to be read, tested and fixed for as long as it lives.

Example: building one line of markdown with a template string is fine. Building tables, escaping cell text, or
assembling whole documents from arrays of strings is a solved problem: use a library (for example
`markdown-table`, or `mdast-util-to-markdown` for whole documents) once it appears in more than one place.

**Check the other answer** (AGENTS.md) before reporting the verdict. The rules above fit most cases, not every
one: a library that fails one check in step 3 can still be far better than 200 hard lines of our own, and a
library that passes every check can still be too much for a job that one standard-library call does. If the
other answer is close, say so: "Write it yourself (the best library has 12 dependencies). Against that, it
handles time zones we'd likely get wrong, and our version would need its own tests and fixes for as long as it
lives. Your call."

## 5. If you write it yourself

- One named function, in the package that uses it (or a shared package once two need it), never copied.
- A doc comment with an example of input and output.
- Covered by the business scenarios like any other product code (80% bar).

## 6. Before opening a PR

Skills only run when someone runs them, so it's easy to write a helper without stopping to check. Before every
PR, run this skill over the diff (`git diff main...HEAD`): every new function, regular expression, string-built
format, and every `child_process` call. Anything that should have used a library gets fixed on the branch.

For each thing the diff relies on a library to do (an option left out, a hook, a cancelled request), name the line of
its source, or the experiment, that shows it. If there isn't one, find out before you commit.

## 7. If you add a library

- Add it to the package that imports it, pinned exactly: `pnpm --filter <package> add --save-exact <pkg>@<version>`.
  knip fails CI if it's declared in the wrong place or unused.
- Versions released less than a day ago are blocked (pnpm `minimumReleaseAge`); pick the previous release rather
  than adding an exception.
- In the PR description, under "Why": the problem, what step 2 found, the library's step 3 answers, and what it
  replaces. A library that shapes how much of the code is written (a framework, an ORM, a result type) gets an
  ADR instead ([the `adr` skill](../adr/SKILL.md)).
- A dependency added by itself is a `build(deps)` PR; added with the code that uses it, the PR takes that code's
  type (commit-message skill).
