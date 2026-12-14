---
name: story
description: Turn a one-line request into acceptance checks written as Gherkin scenarios, plus a draft PR description. Use when the user types /story or asks to start a new feature from a user need.
---

# /story

Input: one line, e.g. `/story the analyst can see which accounts received an order's shares`.

There are no separate story documents in the repo. The story ends up in two places that ship with the code:
the `.feature` file (what must be true) and the pull request description (why, and what's out of scope).
Until the PR exists, the draft lives in `.stories/<slug>.md` (gitignored), so it survives the chat ending.

1. **Question the user until the requirements are clear.** Before asking, read what exists: the features in
   `features/`, the code they cover, and the ADRs. Then ask as many questions as it takes to remove gaps and
   contradictions, for example:
   - an existing feature or service already does this differently: which one is right?
   - who must be able to do it, and who must not?
   - what happens at the edges: nothing to show, a missing account, a partial fill, a duplicate request?
   - what is explicitly out of scope?

   Ask a few at a time, follow up on vague answers, and stop only when you could write every acceptance check
   without guessing. Don't ask what the code or the docs already answer.

2. **Write the feature file** `features/<area>/<slug>.feature`:
   - The `Feature:` block's description holds the story: "As <role> I want <capability> so that <outcome>". Roles: the analyst, the supervisor, the compliance officer, the platform owner. Name the role, never a made-up person (AGENTS.md).
   - One `Scenario` per acceptance check, or a `Scenario Outline` with `Examples` for rule tables. Include at least one permission check (who must NOT be able to do it) and one failure case.
   - Reuse step wording from `packages/acceptance-tests/src/steps/*.steps.ts`, and declare what a feature needs with the tags in `features/README.md`.
3. **Draft the PR description** in `.stories/<slug>.md`, using the headings of `.github/pull_request_template.md`:
   the story under "Why", the acceptance checks as a checklist pointing at scenario names under "How it was
   checked", out of scope under "Not in this PR", and any new steps that need step code. Run the
   `plain-language` skill over it and the feature file, then show it in the chat too.
   When the PR is opened, its body is made from this file (`gh pr create --body-file .stories/<slug>.md`), and
   the file is deleted: from then on the PR description is the record.
4. **Stop for approval** of the feature file before writing implementation code.

Rules:

- Synthetic data only: no real firms, clients or former-employer details.
- Write for the analyst: domain words (order, fill, allocation, account), not code words (row, table, endpoint).
- Don't write step code or implementation in this skill. That's the build step, test first.
