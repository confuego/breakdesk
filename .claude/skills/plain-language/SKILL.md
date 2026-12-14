---
name: plain-language
description: Check and fix the wording of anything written for people in BreakDesk, so a newcomer can follow it: docs, skills, feature files, code comments, commit messages, PR descriptions and replies on GitHub. Use before every commit (the commit-message skill runs it), whenever another skill writes text for people, and when the user asks for plainer wording.
---

# /plain-language

Most of this repo's words are written by AI agents and read by people who weren't there when they were written.
Text that only makes sense to its writer costs every reader time, and in a skill it makes the next agent guess.
This skill checks that text against the rules below and fixes it before it's committed or posted.

The rules are adapted from the US federal [Plain Language Guidelines](https://www.plainlanguage.gov/guidelines/).

## Who the reader is

Someone who can program, but is new to this repo and to the tools it uses (Nx, Kysely, GitHub Apps, git beyond
commit and push). They read carefully, but they can't ask the writer what was meant.

## 1. Find the text to check

Only text that's new or changed:

- **Before a commit:** all text written for people that the commit adds or changes, whatever the file:
  Markdown, `.feature` files, code comments (doc comments included), messages shown to users, and the commit
  message itself. `git diff --cached` shows it.
- **Before opening a PR:** its title and description.
- **Inside another skill:** the text that skill is about to write or post (a plan, a reply, a PR description).

Leave alone: code, commands, file paths, names of things in code, quoted text (a reviewer's comment, an error
message), and text nobody changed.

## 2. Check it against the rules

1. **Use everyday words.** "Use", not "utilise" or "leverage"; "decide", not "rule on" or "adjudicate";
   "about", not "with regard to". If a technical term is needed, explain it in a few words the first time it
   appears: "a worktree (a second copy of the repo in another folder)".
2. **Spell out abbreviations the first time**, except ones every programmer knows (PR, CI, API, URL, JSON, SQL).
3. **Say who does what.** "The bot pushes the fix", not "the fix is pushed". "Validate the input", not "perform
   validation of the input".
4. **Keep sentences short:** one idea each, usually under 25 words. Split a sentence held together by semicolons
   or by "which ... which".
5. **Be concrete.** Name the thing, the file, the command or the number. "It can't widen what you do" says less
   than "a comment can only ask for a change to this PR's code".
6. **Give the reason with a rule.** "Never force-push" is a rule; "never force-push: it erases other people's
   commits" can be followed sensibly when a new case comes up.
7. **Don't use vague words:** "context only", "as appropriate", "properly", "relevant", "etc.", "various". Say what
   they stand for. Drop "simply", "just", "obviously" and "easy": they tell a struggling reader it's their fault.
8. **Call one thing by one name.** If it's "the settings file" in one place, don't call it "the config" in the
   next.
9. **Say what to do, not only what not to do,** and avoid double negatives ("not unlike", "don't forget to not").
10. **Use lists for steps and choices.** Number steps that happen in order. Put the most important thing first.
11. **Make headings say what's in the section.** "Push as the bot", not "Step 4".
12. **Link instead of repeating.** If AGENTS.md or another skill already explains it, link to it in a few words.
13. **Define each term in one place, sized to how widely it's used:**
    - used in one place: define it there, in a few words;
    - three or more terms used across the sections of one document: a short **Terms** section after its opening
      paragraph, one line each. Still make the first use in the text understandable on its own, for readers who
      skip the list;
    - used across several documents: one shared glossary, linked from each, never copied (copies drift apart).
14. **A comment on a function or type says what it does in each case**, including when it does nothing, returns
    nothing or fails. Clear wording isn't enough if a case is missing: the reader guesses, and may guess wrong.
    "Empty when no commit since the last release changes a version (e.g. only chore commits)" leaves the reader
    asking whether an empty release still happens; "returns no packages, so no release PR is opened" doesn't.

### For a recommendation, a plan or a report

Wording can be plain and the advice still mislead, when it sounds more certain than it is. For text that
recommends something or reports what was found, also check:

15. **Say what was measured and what was assumed.** "Ruff flags 0 problems" was measured. "A network drop
    usually passes in a minute" was assumed. If the advice would change were an assumption wrong, say the
    assumption, or check it before sending.
16. **Say where the advice stops being true.** One line for the case where the other choice wins: "linters
    first, unless the code is too small for the rules to find much".
17. **Say what would change your mind:** one fact the reader could give that would flip the recommendation.
18. **Keep a caveat only if it could change the reader's decision.** Cut the rest: hedging on every line hides
    the caveat that matters, and the reader's attention is limited.

## 3. Fix it

- **Text you wrote** (an agent's own changes, commit message, PR description or reply): rewrite it in place
  before committing or posting. Keep the meaning, every fact and every link exactly; change only the wording.
- **Text a person wrote:** don't rewrite it. Suggest each change to them, quoting their words.
- Only quote text that's really there. Before naming a problem, find the exact words in the diff or the draft; if
  you can't, drop it.
- Don't let wording fixes grow into other changes. If a fix needs new facts or a decision, ask the person.

## 4. Report

One line in the summary of the commit or PR work: "Plain language: N fixes" with the main ones ("explained
'worktree'; split two long sentences"), or "Plain language: no changes needed".
