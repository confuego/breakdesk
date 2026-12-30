---
name: pr-scope
description: Decide how to split a BreakDesk change into the smallest pull requests that are each worth merging on their own, and in what order. Use before starting a branch, before opening a PR, and whenever a branch grows or picks up an unrelated fix (AGENTS.md requires it).
---

# /pr-scope

A pull request should do one thing, and be worth merging even if nothing after it ever lands. Small PRs are
reviewed faster and more carefully, have fewer bugs, are easy to revert, and give each change its own commit
type and changelog entry. They also keep branches short-lived: in trunk-based development a branch lives a couple
of days at most, review time included.

Sources: Google's [Small CLs](https://google.github.io/eng-practices/review/developer/small-cls.html), DORA's
[Working in small batches](https://dora.dev/capabilities/working-in-small-batches/), and
[Trunk Based Development](https://trunkbaseddevelopment.com/short-lived-feature-branches/).

## 1. List what the change does

From the request (before starting) or the branch (`git diff --stat main...HEAD`, plus uncommitted changes): write
one line per thing it does, e.g. "add `AllocationRepository.byAccount`", "rename the trial script", "update
Vitest". Each line is a candidate PR.

For each line that acts on a value from outside the program (a library's log levels, GitHub's answer about a PR, a
file), list every value it can take, from the source's own type or docs, plus "no answer", and say what the code does
with each. Put the list in the plan, so the person can see it was done.

## 2. Group the lines

Merge two lines into one PR only if one can't land without the other:

- **Together:** a change and the scenarios that test it; a migration and the code that needs it (and nothing
  else); a fix and the docs it makes wrong; a new repository method and the first code or scenario that uses it
  (a method nobody calls can't be reviewed, and fails the coverage bar).
- **Apart, and first:** a refactor the feature needs; a dependency or tooling change (`build`); a test helper or
  step the feature will use; a fix found while doing something else.
- **Apart, any order:** anything else that could merge alone, even if it was found in the same session.

**Choose the libraries for the whole plan up front.** Slice the code, not the decisions: if a later slice will
need a library for something this slice already does by hand (parsing command-line arguments, building
markdown, calling an API), use the library in this slice, so no slice writes code the next one replaces. Run
the library-or-custom skill against the whole plan, not only the first slice. Example: `pr-feedback`'s first PR
had three commands that only passed their arguments through, but later slices add commands with options, so
it adopted Commander straight away rather than hand-parsing and switching later.

Each group must leave `main` working after it merges: checks pass, and the previous release still runs on the
schema (ADR 0002).

## 3. Check each PR's size

- **Aim for about 100 changed lines**, not counting the lockfile, generated files or deleted files. Google treats
  ~100 lines as normal and ~1,000 as too large; files count too (200 lines in one file is easier than 200 lines
  across 30).
- **Over about 400 lines:** split further (step 4), or say in the PR description why it can't be split. That's
  rare: a mechanical change (a repo-wide rename, a formatter upgrade) is fine large, on its own.
- **More than a couple of days of work:** it's too big, however few lines.
- **When in doubt, smaller.**

## 4. Ways to split

- **Refactor first:** reshape the code so the feature becomes a small change, and merge that alone.
- **Vertical slices:** one behaviour per PR, each with its own scenario: "The analyst sees rejected allocations",
  then "The analyst sees which accounts received shares".
- **Layers, each with a use:** the migration and repository method with a scenario that exercises it, then the
  service tool that calls it, then the UI.
- **Stacked PRs:** branch the second PR off the first and set its base to the first's branch, so each diff shows
  only its own change. Keep branches current by merging `main` (or the base branch) into them, not by rebasing:
  rebasing a pushed branch needs a force push. When the first PR merges, change the second's base to `main`.
- **Landing part of a feature:** code that nothing reaches yet is safe to merge (a repository method before the
  tool that calls it, a tool not yet given to the agent). If a half-built feature would be reachable, put it behind
  a setting that's off by default, note it in the PR, and remove the setting within a month of finishing.

## 5. Say how it could be misused

The security review reads a finished diff, so it finds mistakes only after the code is written. A plan can be
checked earlier. If a planned PR handles money (budgets, spending), tokens or keys, secrets, a route or tool that
something outside the service can call, `pr-feedback`'s access to GitHub, or CI checks, list the ways it could be
misused under **How it could be misused** in the plan. One line each: who, what they try, and what stops them. For
example, for the gateway's route to Claude:

- someone in the cluster with no token calls the gateway: it refuses before calling Claude;
- an agent's token leaks: the gateway passes on only a few named headers, so the token never reaches Anthropic,
  and the agents file keeps only a hash of it;
- a call tries to reach a host other than Anthropic: the gateway builds the address itself and takes only the
  query string from the call.

For each thing that comes from outside (a request, an event, another service's answer, a number or date), add a
line: who can send it, how often, how big and how slow, and the limit that stops each.

If nothing stops one of them, the plan changes before any code is written. Each answer then needs a scenario that
shows it, so a later change can't quietly undo it.

Give the list to the `security-reviewer` agent before each push. Keep it in the plan (the Inbox or the chat), never on
GitHub: this repo is public, and a line that isn't fully stopped would show an attacker where to try. The scenarios
keep the public record of what's refused.

## 6. Report the plan before splitting

Show the user the PRs in merge order, one line each: title (type chosen with the `commit-message` skill), what it
does, rough size, and what it depends on. Add the misuse list from step 5 under each PR it applies to.
**Check the other answer** (AGENTS.md) first: a split the size guide asks for can cost more than it saves, for
example two PRs that would each break `main` without the other. Then say which way you chose and why. Then make one branch per PR. If a branch picks up an unrelated change
while in review, move it to its own branch instead of growing the PR.

Before sending the plan, check each thing it says about how the code works today. Find the line of code or the command
output that shows it. If there isn't one, reword it or take it out.
