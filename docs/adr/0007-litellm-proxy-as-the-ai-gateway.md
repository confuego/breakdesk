# 7. LiteLLM's proxy as the gateway to Claude

- **Status:** accepted
- **Date:** 2026-12-11

## Context

Every Claude call BreakDesk makes (from agents, evals and the factory) must go through one gateway, so that:

- spending is counted, and calls stop once the monthly or daily limit is reached;
- each call names the case it's for (one investigation, such as why an order's shares never reached client
  accounts), so spending can later be counted per case;
- in week 7, a call over the limit can wait for someone to approve it, and nobody approves their own.

Agents call the gateway with Anthropic's normal SDK, pointed at the gateway's address instead of Anthropic's, so
the gateway must accept Anthropic's own request format. Everything runs in the local Kubernetes cluster and in CI.

## Options

| Option                    | Runs in our cluster?     | Limits per day and month              | Refuses a call with no case     | Licence                           |
| ------------------------- | ------------------------ | ------------------------------------- | ------------------------------- | --------------------------------- |
| **Our own small gateway** | Yes                      | What we build                         | What we build                   | Ours                              |
| **LiteLLM's proxy**       | Yes (container and Helm) | Yes, reset at midnight UTC by default | Yes, with a header rule (below) | MIT, apart from its `enterprise/` |
| **Cloudflare AI Gateway** | No: a hosted service     | Yes, counted after each call          | No                              | Proprietary service               |
| **Portkey**               | Hosted; open-source core | Budgets only on the Enterprise plan   | No                              | MIT core, paid budgets            |

[Cloudflare's docs](https://developers.cloudflare.com/ai-gateway/features/spend-limits) say a burst of calls
can go over its limit, and [Portkey's budgets](https://portkey.ai/docs/product/ai-gateway/virtual-keys/budget-limits)
expire the key at the cap. Both also send every prompt through a third party's servers.

## What we found when we tried LiteLLM

We ran LiteLLM v1.112.4 in containers, with Postgres and Redis, in front of a fake Anthropic API (a stand-in that
answers with fixed replies and costs nothing):

- **Daily and monthly limits work.** Two `budget_limits` entries (`1d` and `1mo`) reset at midnight UTC and on
  the first of the month. Once spending reaches a limit, the next call is refused with a 422 error and Claude
  isn't called.
- **A call with no case is refused.** With `general_settings.request_tag_mappings` and `required: true`,
  LiteLLM reads the case from a `baggage: case=…` header and labels the call with it. A call without the header
  is refused with a 400 error. This arrived in v1.109, so the older long-term-support line (1.108) can't be used.
- **It doesn't hold back the worst case.** [Its docs](https://docs.litellm.ai/docs/proxy/budget_reservation) say
  it adds the most a call could cost to the spending before the call, so calls at once can't all fit under the
  limit. In our trial it didn't: a call that could cost $0.021 went through with $0.01 left, and four calls at
  once all went through with $0.0025 left. We saw the same with Redis, with a plain `max_budget`, and on both
  Anthropic's and OpenAI's request formats.
- **It retries a failed call 3 times** by default, so one call from an agent can reach Claude up to four
  times. The gateway's first slice sets this number on purpose.
- **It releases several times a day.**

## Decision

- **LiteLLM's proxy is the gateway**, pinned to an exact version (v1.112.4 or later), with its own database in
  our Postgres cluster.
- **A call can end just over a limit.** LiteLLM learns a call's real cost only when Claude answers. A call that
  starts under a limit is made, even if it ends over it, and the next call is refused. Calls running at the same
  time can each go over in this way.
- **The spend limit set on Anthropic's website (the Console) is the last line of defence.** Anthropic refuses
  every call past it, whatever the gateway does. The repo owner sets it there; it needs to be above the gateway's
  monthly limit, or the gateway's own limit never comes into play.
- **Every call must name its case**, through the header rule above.
- **Our own small service sits beside LiteLLM from week 7**, for approvals and per-case budgets: the parts that
  are BreakDesk's own rules. It's not built before then.
- **We upgrade LiteLLM on purpose, not automatically**, reading its release notes first. A new version is first
  run against the gateway's scenarios (`features/gateway/`), which catch a change in how limits behave.

## Consequences

- We don't build or maintain budget counting, price lists or Anthropic's request format ourselves: LiteLLM's
  price list comes with each release, so a new model needs a LiteLLM upgrade.
- Spending can go a few cents over a limit, more when many calls run at once. That's acceptable at our budgets
  ($5 a day, $50 a month), with the Console limit above it.
- One more service to run: a Python program with its own database tables.
- If a later LiteLLM version holds back the worst case as its docs describe, the gateway's scenarios will show
  it, and the decision above about going over can be tightened.
- Switching to our own gateway later doesn't change agents: they already use Anthropic's request format.
