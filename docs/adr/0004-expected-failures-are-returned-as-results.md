# 4. How code reports failure: exceptions, results, or both

- **Status:** accepted; the library is chosen while building the gateway (see Decision)
- **Date:** 2026-12-09

## Context

Every function that can fail has to tell its caller somehow. TypeScript offers two ways, and the choice affects
both how safe the code is and how much we can see when something goes wrong in production.

**Throwing an exception.** The failure jumps up the call stack until a `catch` handles it, or the program's
top-level handler logs it.

```ts
const order = await orders.get(id); // may throw OrderNotFound; nothing in the type says so
```

**Returning a result.** The function returns a value that says whether it worked, and the caller has to look.

```ts
const found = await orders.get(id); // Result<Order, OrderNotFound>
if (!found.ok) return showNotFound(found.error); // found.value is only reachable after this check
```

BreakDesk has both kinds of failure:

- **Expected failures**, part of normal operation, where the caller must choose what happens: an order isn't
  found, a call is over budget, a FIX message doesn't parse, a migration fails.
- **Defects**: bugs and broken infrastructure that no caller can sensibly handle: an impossible state, the
  database vanishing mid-query, running out of memory.

## What each gives us in production

What matters most in production is that every failure is **seen** (logged, traced, counted) with enough
context to fix it, and that expected failures are **handled** rather than crashing a request. We'll trace with
OpenTelemetry (spans for each request and database call, exported to a tracing backend) and log with pino.

| Concern                         | Exceptions                                                                                                                                           | Results                                                                                     |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Caller forgets to handle it     | Compiles fine; found at runtime, often in production                                                                                                 | Doesn't compile: the value can't be used without checking                                   |
| Which failures a function has   | Invisible: read the code or the docs                                                                                                                 | In the return type: `Result<Order, OrderNotFound \| OrderLocked>`                           |
| Stack trace                     | Always                                                                                                                                               | Only if the error object is an `Error` (or carries one as its cause)                        |
| Tracing (OpenTelemetry)         | Automatic: instrumentation marks the span as failed and records the exception when it passes through an instrumented call (an HTTP handler, a query) | Not automatic: a returned failure looks like success to instrumentation unless we record it |
| Error trackers (Sentry etc.)    | Uncaught exceptions are captured automatically                                                                                                       | Must be reported explicitly                                                                 |
| Control flow                    | Implicit: any line might jump out                                                                                                                    | Explicit: every exit is visible in the code                                                 |
| Chaining several fallible steps | Free: write the steps in order                                                                                                                       | Needs `if (!r.ok)` after each step, or a library's chaining helpers                         |
| Code we don't control           | Libraries (pg, fetch, ArkType's `assert`) throw anyway                                                                                               | Has to be wrapped at the boundary                                                           |

So neither wins outright. Exceptions are better for **visibility of defects** (automatic stack traces, spans and
error reports). Results are better for **handling expected failures** (the compiler makes sure). The usual
answer, and ours, is to use each for what it's good at, and to close the visibility gap of results on purpose.

## Options considered

1. **Exceptions only.** Simplest, best automatic visibility, but nothing stops a caller forgetting that
   "over budget" can happen, which for the budget gateway means real money.
2. **Results for expected failures, exceptions for defects, with our own few-line `Result` type.** No
   dependency. Chaining and recording failures on spans would be hand-written as they come up.
3. **The same split, with a result library.**
   - **neverthrow** (7.8k stars, MIT; last code change February 2026): `map`, `andThen`, `ResultAsync`,
     `combine`, `safeTry`, `fromThrowable`. Mature but quiet for ten months.
   - **better-result** (2k stars, MIT; v3, August 2026; one main maintainer): the same ideas, plus
     `Result.gen` to write multi-step workflows in order (`yield*` stops at the first failure), `TaggedError`
     classes (named, typed errors that are real `Error`s, so they keep stack traces), `tapError` to observe a
     failure without changing it (the natural place to record it on the current span and log it), retries, and
     `panic` for defects.
4. **Effect** (17.9k stars, MIT, very active): a whole framework in which every operation's type lists its
   errors, with tracing (OpenTelemetry), structured logging, retries, timeouts and dependency injection built
   in. Failures, typed or not, are recorded on spans automatically, so it closes the visibility gap completely.
   The cost is a different way of writing all code, which every contributor must learn, and which spreads
   through every package that touches it.

## Decision

- **Expected failures are returned as results; defects are thrown.** A function that can fail in an expected
  way says so in its return type.
- **Error values are `Error` objects with a name** (e.g. `class OrderNotFound extends Error`), so they keep
  stack traces and show up by name in logs and traces.
- **Every returned failure is made visible where it's handled**: logged, and recorded on the active
  OpenTelemetry span (an event with the error's name and message, and the span's status set to error).
  This happens in one shared helper, so it's one line at each handling site.
- **Throwing is allowed at an edge that can only stop by throwing**, such as Vitest's global setup, with a
  comment saying why. Uncaught exceptions are logged and recorded by the top-level handler and the
  instrumentation.
- **Library: chosen while building the gateway**, trying better-result first. The gateway (step 4 of the
  plan) is the first code with several fallible steps in a row, so it's where a library starts to pay off and
  can be judged on real code; `migrate()` is too small to show the difference. Until then, our own type
  (option 2) is used. This ADR is updated with the outcome: better-result, our own type, or Effect.
- **Trial first:** better-result 3 is tried in `packages/pr-feedback` (developer tooling: settings file, GitHub
  App tokens) before the gateway, where a poor fit costs little. Notes from that trial go here, and feed the
  gateway decision.
  - **Style:** a function that runs two or more steps that can fail, one after another, uses `Result.gen`,
    so each step is `const x = yield* step()` and the first failure ends the function. One step that can fail,
    followed by work on its value, uses `result.andThen(...)` (or `.map` when that work can't fail).

## Consequences

- Callers can't ignore an expected failure, and defects still get automatic stack traces, spans and reports.
- Returned failures are only as visible as the shared recording helper makes them; a code review checks it's
  used where failures are handled.
- Library calls that throw on expected failures (e.g. a unique-constraint violation from pg) are caught at the
  boundary and turned into results.
- `Result` lives in `packages/oms-data/src/result.ts` for now; when a second package needs it (or the library
  replaces it), it moves to a shared package.
