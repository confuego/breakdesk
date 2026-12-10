<!--
The PR title becomes the commit on main: a lowercase conventional commit saying what the change does,
e.g. "feat(gateway): refuse calls over the monthly budget". Pick the type with the commit-message skill.
Write for a reviewer who hasn't seen the conversation, and for someone reading this in a year.
Delete these comments, and any section that would only say "n/a".
-->

## Why

<!-- The problem or need, and any context a reviewer needs: who hit it, what it blocks, the issue it closes
(Closes #12). Why this approach, if there were others. -->

## What changed

<!-- What a reviewer will see in the diff, grouped by part: one bullet each, plain words.
Anything surprising, or left out on purpose, goes here too. -->

## How it was checked

<!-- The scenarios that cover the change, commands run and their results, what you looked at by hand.
Say what couldn't be checked, and why. -->

## Not in this PR

<!-- Follow-up work, and related changes split into their own PRs (pr-scope skill). Delete if none. -->

## Checklist

- [ ] Small enough to review in one sitting, and does one thing (pr-scope skill)
- [ ] New or changed behaviour has a scenario in `features/`
- [ ] Docs and ADRs that this change makes wrong are updated
- [ ] Synthetic data only; no secrets, real firms or personal details
