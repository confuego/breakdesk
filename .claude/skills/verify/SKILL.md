---
name: verify
description: Run the affected BreakDesk test suites and check every acceptance check has a passing scenario. Use when the user types /verify, or before saying a change is done or opening a PR.
---

# /verify

Acceptance checks come from the `.feature` files changed on this branch (`git diff --name-only main...HEAD -- features/`,
plus uncommitted ones) and, if a PR exists, its description's checklist (`gh pr view --json body`).

1. **Run affected suites:** `pnpm nx affected -t lint test` (falls back to `pnpm test` if there is no base yet). Report pass/fail per project, with failing scenario names and the first assertion message.
2. **Match checks to scenarios.** List:
   - PR checklist items with **no scenario**
   - scenarios whose steps have **no step definition** (QuickPickle reports these as undefined)
   - `@ui` scenarios that ran only at API level
3. **Check the diff against the library-or-custom skill** (its "Before opening a PR" step): new helpers,
   regular expressions, string-built formats and `child_process` calls that a library in the repo (or a new one)
   should handle. List each one as a gap. Also list each thing the diff relies on a library or tool to do, with the
   source line or experiment that shows it. One without either is a gap.
   List each new exported name and helper. For each, write what a caller would guess it does from the name alone, and
   whether it matches a well-known library, global or built-in (such as `moment`, `fetch` or `URL`). A wrong guess or a
   match is a gap.
4. **Report** as a short table: check, scenario, result. Then one line: "Verified" only if every check has a passing scenario, all affected suites pass and step 3 found no gaps. Otherwise "Not verified" plus the list of gaps.
5. **Don't fix anything in this skill.** Offer to fill the gaps; the user decides.

Never count a check as covered by a test that is skipped, `.todo`, or passes only on retry. Report retries as flaky.
