---
name: adr
description: Decide whether a BreakDesk decision needs an ADR (architecture decision record, a short document in docs/adr that says what was decided and why), then write it, check it, or replace an old one. Use when choosing a framework, service, pattern or rule that later code must follow, when library-or-custom says to write an ADR, when a change goes against an accepted ADR, and when the user asks for one.
---

# /adr

An ADR (architecture decision record) tells someone who wasn't there what we decided, what else we could have done,
and why we didn't. Later code copies its advice, so a mistake in an ADR is repeated in every change that follows it.

## 1. Decide whether it needs one

Write an ADR when all three are true:

1. **Changing our mind later would cost a lot:** many files, stored data, or a service to replace.
2. **A newcomer would ask why.** The code shows what we did, but not the reason.
3. **There was a real choice:** at least two options that could have worked.

| Needs an ADR                                                   | Doesn't: where to put it                                          |
| -------------------------------------------------------------- | ----------------------------------------------------------------- |
| A framework, or a library that shapes how much code is written | Any other library: the PR description (`library-or-custom` skill) |
| A service we have to run, or an outside company we depend on   | A setting or a limit: a comment beside it                         |
| A pattern that several packages must follow                    | A choice inside one file: a code comment                          |
| Deciding not to do what most people would expect               | A rule with no real alternative: a line in AGENTS.md              |

Then look through `docs/adr/` for one that already covers it. If there is one, go to step 5.

**Check the other answer** (AGENTS.md) before you report the verdict. The person decides.

## 2. Find the facts first

- **Start from the problem.** Write down what the answer must do before looking at tools, so that the list isn't shaped
  by a favourite.
- **Include the plain options:** doing nothing yet, and writing it ourselves.
- **Compare the open source tools that do the job,** using the checks in step 3 of
  [the `library-or-custom` skill](../library-or-custom/SKILL.md). Look each figure up today; don't recall it.
- **Test the claims the decision depends on,** in a throwaway script against the real thing, at the version BreakDesk
  runs. Always test what happens when two requests arrive at once, or when a program crashes halfway, if the decision
  depends on it: reading the docs isn't enough to get those right.
- **Run each serious option on something of ours,** such as our `orders` table, and keep what it printed or generated.
  Readers compare options faster from real output than from a description. If an option isn't worth running, write down why.
  Run it in a throwaway container, with made-up data and no real passwords or keys: a package you're only trying
  out can read whatever it can reach.
- **List what each option would change here:** the files in each package, the steps in CI, and anything new to run.
- **Ask the person** about anything that turns on their taste, money or risk. Don't write a guess down as a decision.

## 3. Write it

The file is `docs/adr/<number>-<short-name>.md`, with the next free four-digit number. Check open PRs too: one of them
may have taken that number. Use these parts, in this order:

```markdown
# 9. The decision in a few words

- **Status:** accepted
- **Date:** 2026-12-18
- **How sure we are:** high, medium or low, and the main reason

## In short

Two to four sentences: what we chose, the main reason, and the main cost. Someone who stops here knows the decision.

## Context

The problem, who has it, and what an answer must do.

## Options

A table with one row for each option and one column for each thing that matters. Write each column header as a question
that the cells answer, such as "Does CI notice when the types are out of date?". Say where the figures come from, and the
date. Below it, for each option: what it's good at, what it costs, when not to use it, and its real output, cut down to
the lines that differ. Use the same example for every option.

If the options change our repo in different ways, add a second table: what each one changes in each package and in CI.

## What we tested, and what we only read

What was run, with which versions, and the result. Then what comes only from docs, and what nobody checked.

## Decision

Each part of what we'll do, with its reason. Also what we won't do yet.

## Consequences

What gets harder as well as what gets easier, and what later code must do, such as scenarios it must have.

## How we'll check it's followed

For each rule in the Decision: the lint rule, CI step or scenario that fails when someone breaks it. Say which of them
exist today and which a later PR adds. If only a reviewer can notice, say that.

## What would change this decision

Facts that would make another option better, each specific enough to notice when it happens.
```

- "Accepted" is right from the start, because the ADR only reaches `main` when the person merges its PR.
- Leave a part out only if it would be empty. If nothing was tested, say so under that heading instead.
- **Choose how sure we are from the evidence:** high if we tested the claims the decision depends on, medium if some of
  them are only read, low if the main one is a guess. For medium or low, say what would make us surer.
- Give one concrete example for each pattern or rule, with made-up data.
- Keep it as short as the decision allows. Most of ours are 40 to 115 lines. Instructions for doing something, such as how
  to restore a backup, go on their own page in `docs/`, with a link from the ADR.
- **Before you paste output, take out** passwords, keys, connection strings, and the names of real people and computers
  (a path such as `/home/<name>` has one). This repo is public.
- **Never describe a security gap that's still open,** for the same reason. Tell the person instead. That includes "How
  we'll check it's followed": if a security rule has no check yet, leave that out of the ADR.

## 4. Check it

1. **Follow the advice as the next programmer would.** For each rule in the Decision, ask what happens with two requests
   at once, a crash halfway, the same request sent again, and a caller who isn't allowed. Fix any rule that gives a wrong
   result. After a fix, check the new text the same way, because a fix can add a new gap.
2. **Check every claim.** A number, a "can't" or a "never" needs a test result, a link, or a line of code. If it has
   none, reword it or move it under "what we only read".
3. **Check it against the other ADRs and AGENTS.md.** If they disagree, say which one is right, and fix the other in the
   same PR.
4. **Check that "In short" still matches the Decision,** since the Decision often changes during review.
5. If the decision is a rule that everyone must follow, add one line to AGENTS.md that links to the ADR.
6. Run [the `plain-language` skill](../plain-language/SKILL.md), rules 15 to 18 included.

An ADR gets its own PR, before the code that follows it: `docs(adr): <the decision>`.

## 5. Change or replace an old one

- **The decision stays the same** (a wrong fact, a clearer sentence, a result the ADR said would be added, or parts put
  in the order of step 3): edit it in place.
- **The decision changes:** write a new ADR. Its Context says what the old one decided and what has changed since. In
  the old one, change only the status line: `superseded by [ADR 12](0012-new-name.md)`. Then search for links to the old
  number (`git grep -nE "ADR 0*9\b|adr/0009"`), and update the rules and comments that no longer hold.
- **Only part of it changes:** do the same, but write `accepted; <which part> superseded by [ADR 12](0012-new-name.md)`.
- **Never delete an ADR or reuse its number:** code and other docs link to it, and its reasons stop us from trying the
  same thing twice.

## Where this comes from

We compared four published skills on 2026-12-18: Anthropic's `architecture`, and those of Addy Osmani, Matt Pocock and
wshobson. None asks the writer to separate what was tested from what was only read, so we wrote our own. The three
questions in step 1 are adapted from
[Matt Pocock's ADR format](https://github.com/mattpocock/skills/blob/main/skills/engineering/domain-modeling/ADR-FORMAT.md)
(MIT licence). That one deletes an old ADR when the decision changes. We keep it and mark it as superseded, a status that
[MADR](https://github.com/adr/madr), an ADR template, also has.

On 2026-12-20 we added parts from four guides:

- [Martin Fowler](https://martinfowler.com/bliki/ArchitectureDecisionRecord.html): the most important thing comes first,
  and the ADR says how sure we are.
- [Microsoft](https://learn.microsoft.com/en-us/azure/well-architected/architect-role/architecture-decision-record): also
  how sure we are, and an ADR isn't a design guide, so instructions go on another page.
- [AWS](https://docs.aws.amazon.com/prescriptive-guidance/latest/architectural-decision-records/adr-process.html):
  reviewers check code against the ADRs.
- [MADR's template](https://github.com/adr/madr/blob/develop/template/adr-template.md): a "Confirmation" part, which is
  our "How we'll check it's followed".

Fowler, Microsoft and AWS say never to edit an accepted ADR. We do edit one while its decision stays the same, because git
keeps the old text. Showing real output for each option is our own rule: a reviewer asked for it on the ADR about generated
table types.
