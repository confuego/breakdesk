---
name: introspect
description: Look back at how an AI agent worked on a BreakDesk pull request, find the cause of each mistake, and turn a cause seen twice into a lasting fix (a lint rule, a line in a skill, or a memory note) that the person approves. Use at the end of every PR, whenever the person corrects the agent, and when the user types /introspect (AGENTS.md requires it).
---

# /introspect

A mistake an agent makes on one pull request tends to come back on the next, because nothing turns it into a
lasting rule. This skill looks back at the agent's own work, finds why each mistake happened, and proposes a fix
where the next agent will meet it. The person decides which fixes are made.

It looks at how the agent worked, never at the person or at reviewers.

## Terms

- **Miss:** a place where the agent's work and the right answer differed, found by anyone: the person, a check,
  a reviewer, or the agent itself on a reread.
- **Cause:** why a miss happened, in one line, general enough to happen again. "Wrote a count from memory instead
  of reading it from the diff" is a cause. "Wrote 10 instead of 9" is only the miss.
- **Introspect note:** a memory note that records one cause and the misses it led to, so the next run can see it
  came back.

## 1. List the misses

Look through this PR's work for:

- corrections from the person, in the chat, the Inbox or on GitHub;
- checks that failed and had to be run again after a fix (lint, typecheck, tests, CI);
- commits or amends that fix the agent's own earlier work on this branch;
- review comments the agent addressed;
- anything the agent caught itself on a reread, such as a wrong number in a commit message.

For each, write what happened and what it cost: a re-run, the person's time, or a wrong message that went out.

If there are none, report "Introspect: no misses" and stop.

## 2. Find each cause

For each miss, ask why it happened until the answer is about a way of working, not about this one case. Common
causes:

- guessed a library's behaviour instead of reading its docs or source;
- wrote a fact (a count, a name, a path) from memory instead of from the file or the diff;
- ran a check on part of the change instead of all of it;
- changed something without checking what else used it;
- took an answer that asked something back as a yes.

## 3. Look for a repeat

Search the agent's memory for an introspect note with the same cause.

- **Not seen before:** write an introspect note (cause, misses, date). Nothing more this time.
- **Seen before:** the cause came back, so it needs a lasting fix (step 4). Add this miss to the note.

Agents without memory treat every cause as seen before, and say so in the report.

## 4. Propose a fix where it will be used

One fix per repeated cause, the costliest misses first. Prefer, in this order:

1. **A lint rule or CI check:** free on every change, and nobody can forget it.
2. **A line in the skill that runs at that moment:** for example, in the `verify` skill, "check every number in a
   commit message against the diff".
3. **A memory note** that the agent reads at the start of each session.

Never propose "be more careful" or "double-check": nobody can tell whether it was followed. A fix says what to
do, at which step, and how to tell it was done.

## 5. Ask before changing anything

Send the proposals to the person in one message, one decision per fix (in the Inbox, a `:::question` block each).
Don't change skills, memory, lint settings or CI until they say yes to that fix.

- A change to a skill, lint setting or CI check goes in its own PR, like any other change (AGENTS.md).
- A memory note is written once approved.
- Never change AGENTS.md, workflows or permissions from this skill without the person asking for that exact
  change: those affect everyone working on the repo.

## 6. Report

One line in the PR's summary to the person: "Introspect: N misses, M causes, K fixes proposed" with the main
cause, or "Introspect: no misses".
