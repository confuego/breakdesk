# 7. Our own gateway to Claude, in TypeScript

- **Status:** accepted
- **Date:** 2026-12-12

## Context

Every Claude call BreakDesk makes (from agents, evals and the factory) must go through one gateway, so that:

- spending is counted, and a call that would go over the monthly or daily limit is refused before it's made;
- each call names the case it's for (one investigation, such as why an order's shares never reached client
  accounts), so spending can later be counted per case;
- in week 7, a call over the limit can wait for someone to approve it, and nobody approves their own.

Agents call the gateway with Anthropic's normal SDK, pointed at the gateway's address instead of Anthropic's, so
the gateway must accept Anthropic's own request format. Everything runs in the local Kubernetes cluster and in CI.

## Options

| Option                    | Runs in our cluster?     | Refuses a call that _would_ go over  | Refuses a call with no case | Language   | Licence                       |
| ------------------------- | ------------------------ | ------------------------------------ | --------------------------- | ---------- | ----------------------------- |
| **Our own gateway**       | Yes                      | What we build                        | What we build               | TypeScript | Ours                          |
| **LiteLLM's proxy**       | Yes (container and Helm) | No: only once spending is over       | Yes, with a header rule     | Python     | MIT, apart from `enterprise/` |
| **Portkey's gateway**     | Yes                      | No: budgets only in the paid product | No                          | TypeScript | MIT; budgets paid             |
| **Cloudflare AI Gateway** | No: a hosted service     | No: counted after each call          | No                          | Hosted     | Proprietary service           |

## What we found

**LiteLLM** (v1.112.4, tried in containers with Postgres and Redis, in front of a fake Anthropic API):

- Daily and monthly limits per key work, and reset at midnight UTC and on the first of the month.
- A header rule (`request_tag_mappings` with `required: true`, v1.109 and later) refuses a call with no case.
- **It doesn't hold back the most a call could cost**, although
  [its docs](https://docs.litellm.ai/docs/proxy/budget_reservation) say it does. A call that could cost $0.021 went
  through with $0.01 left, and four calls at once all went through with $0.0025 left. So a call can end over a
  limit, and several calls at once can each go over.
- Its refusal reads `ExceededBudget: Key over 1mo budget`, with amounts rounded to cents. Our own wording would
  need Python code inside LiteLLM.
- Tests can't move its clock, so setting up "spent earlier this month" means writing into its own tables.

**Portkey's open-source gateway** has a slot for a budget check before each call ("for virtual key budgets"), but
nothing in the open-source code fills it, and the limits in its settings file are never read. Budgets come from
Portkey's paid product. Its main branch last changed in May 2026.

**Cloudflare's** [docs](https://developers.cloudflare.com/ai-gateway/features/spend-limits) say a burst of calls can
go over its limit, and it sends every prompt through a third party's servers.

## Decision

**We build our own gateway, in TypeScript**, as a service in this repo. It does only what BreakDesk needs:

- **The same request format as Anthropic's API.** Agents use Anthropic's SDK with `baseURL` set to the gateway,
  and name the case in a header. The gateway passes the request on unchanged and returns Anthropic's answer
  unchanged, streamed answers included. A call with no case is refused.
- **Hold back the worst case first.** Before calling Claude, the gateway works out the most the call could cost:
  the question's tokens, counted with Anthropic's free token-counting endpoint, plus `max_tokens` of answer, at the
  model's price. Thinking tokens are billed as answer tokens and fall within `max_tokens`. The count is an
  estimate, so the gateway adds a small margin. In one Postgres transaction, it checks that amount fits under both
  limits and records it as held. Two calls at once can't both take the last of the budget. A call that doesn't fit
  is refused, and Claude is never called.
- **Settle when Claude answers.** Claude's answer reports the tokens it used, in `usage`. For a streamed answer,
  the first and last events carry them. The gateway counts the real cost and gives back the rest of the hold. A
  call Claude fails is not charged.
- **Settle cut-off calls on startup.** A call still held when the gateway stopped counts as the most it could have
  cost, since Anthropic may have charged for it. The gateway only says it's ready once those are settled.
- **Prices live in the budget file.** No Anthropic API returns prices, so the budget file lists each model's price
  per million input and output tokens, including a higher price for long prompts where a model has one (Claude
  Haiku 5.5 charges more above 100,000 prompt tokens). We update it when Anthropic's prices change. A model with no price is
  refused, so a missing price can't make a call look free.
- **A day starts at midnight UTC.** The gateway reads the time from one clock it's given, so tests can move it.
- **Spending is stored in our Postgres**, through a data package (`packages/gateway-data`), like other data
  (AGENTS.md).
- **The spend limit set on Anthropic's website (the Console) stays above it all.** Anthropic refuses every call
  past it, whatever the gateway does. The repo owner sets it there, above the gateway's monthly limit.

## Consequences

- We write and maintain request passing, cost counting and the price list ourselves. The price list must be
  updated by hand when Anthropic changes prices. A wrong price means a wrong spending total.
- Week 7's approvals go into the same service, at the point where a call is refused today.
- Tests are business scenarios against our own code and real Postgres, with a fake Anthropic API. The clock can be
  moved, so "yesterday's spending" scenarios need no tricks.
- Refusals use our own wording, e.g. "the call would go over the daily limit of $5.00".
- If we later need many providers, routing or caching, LiteLLM's proxy can sit behind our gateway. Agents don't
  change: they already use Anthropic's request format.
