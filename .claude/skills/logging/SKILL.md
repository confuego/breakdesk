---
name: logging
description: How BreakDesk code logs with pino: which level to use, what fields every line and every request carries, how to write JSON lines, what never goes in a log, and how to check a diff for failures that are silently dropped. Use when writing or reviewing code that logs or catches errors, and over the diff before every PR that changes code (AGENTS.md requires it).
---

# /logging

A log is read by someone who wasn't there: a person chasing a problem, an agent reading a run it didn't watch, or
a search across thousands of lines. Each line should say what happened in plain words and carry the facts needed
to find related lines. This skill sets out how BreakDesk logs, so every service's logs read and search the same way.

Sources: [OpenTelemetry's logs data model](https://opentelemetry.io/docs/specs/otel/logs/data-model/) and
[semantic conventions](https://opentelemetry.io/docs/specs/semconv/) (standard field names), pino's
[docs](https://getpino.io), [ADR 0004](../../../docs/adr/0004-expected-failures-are-returned-as-results.md)
(expected failures are returned as `Result`s) and [ADR 0006](../../../docs/adr/0006-glitchtip-for-error-tracking.md)
(errors go to GlitchTip, our error tracker, and traces to Grafana Tempo).

## Terms

- **OpenTelemetry:** the open standard BreakDesk's services use for traces and for naming the fields they record.
- **pino:** the logging library every BreakDesk program uses. It writes one JSON object per line.
- **Child logger:** a logger made from another with `log.child({ ... })`. Every line it writes carries the fields
  it was made with, so they're set once instead of on every call.
- **JSON lines:** a file or stream with one JSON object per line, so tools can read it a line at a time.
- **Trace ID:** OpenTelemetry's ID for one request as it passes through several services. The same ID on a log
  line and a trace links the two.

## 1. Pick the level

pino has six levels. Ask the questions in order; the first yes is the level.

| Level   | Question                                                                         | Examples                                                                                         |
| ------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `fatal` | Can the program not go on, so it's about to stop?                                | The budget file makes no sense at startup; Postgres can't be reached at startup                  |
| `error` | Did something fail that the code couldn't handle, so a person may need to act?   | A bug was caught by the top-level handler; Claude's API failed after retries                     |
| `warn`  | Did something unexpected happen that was handled, but someone should look later? | A fallback was used; a setting was ignored; a file was unreadable, so the program started afresh |
| `info`  | Is it one step a person would want to see in a normal run?                       | "Call refused: it would go over the daily limit"; "Pushed 3 commits to #28"                      |
| `debug` | Is it detail for finding a problem: arguments, timings, sizes?                   | "#28 changed on GitHub at 05:30"; "Held $0.02 for 1,250 tokens"                                  |
| `trace` | Is it finer still: each item in a loop, each step inside one request?            | Each pull request the watcher looks at; each streamed event from Claude                          |

- **An expected failure is not an `error`.** ADR 0004 says every expected failure returned as a `Result` is logged
  where it's handled. Log it at the level its meaning deserves: a call refused for being over budget is `info`
  (the gateway did its job); a fallback is `warn`. `error` is for what nobody planned for.
- **`fatal`: log once, then exit** with a non-zero code. Don't log `fatal` and carry on.
- **`info` is the default level**, so it's what people see. If every line is `info`, none stands out: keep it
  to about one line per step a person cares about.
- **`debug` and `trace` are off by default** and turned on to chase a problem. Every program accepts all six
  levels in its log-level setting.

## 2. Put the right fields on every line

**On the top-level logger, made once at startup:** the fields that are the same on every line, named with
OpenTelemetry's standard names so logs, traces and GlitchTip can be matched on them:

```ts
const log = pino({
  base: {
    'service.name': 'gateway',
    'service.version': version, // from the package's package.json, where our release tool (Nx Release) writes it
    'deployment.environment.name': environment, // 'local', 'ci', later 'production'
  },
  timestamp: pino.stdTimeFunctions.isoTime,
});
```

**On a child logger, one per request or run:** the fields that stay the same for that request. Pass the child
down; don't add these fields again on each call.

```ts
const requestLog = log.child({ 'breakdesk.case.id': caseId });
```

The trace ID needs no code: OpenTelemetry's pino instrumentation adds `trace_id` and `span_id` (the step within the request) to every line
written during a traced request.

**On each line:** a message, and the facts as fields.

- **The message is a plain sentence for people:** "Call refused: it would go over the daily limit of $5.00".
- **The facts go in their own fields,** so they can be searched and counted:
  `requestLog.info({ 'gen_ai.request.model': model, cost_usd_micros: held }, 'Held the most this call could cost')`.
  Don't build them into the message only.
- **Use OpenTelemetry's name for a field when there is one** (`gen_ai.usage.input_tokens`, `http.response.status_code`,
  `error.type`). For our own fields, use `breakdesk.<thing>.<field>`.
- **Put units in the name:** `duration_ms`, `cost_usd_micros`, `size_bytes`.
- **A field name means one thing everywhere.** If `breakdesk.case.id` is a case's ID in one service, it's never
  something else in another.

## 3. Write proper JSON lines

- **One JSON object per line,** with the time in ISO format and UTC (`pino.stdTimeFunctions.isoTime`).
- **Log an error under `err`**: `log.error({ err }, "Couldn't read the pull requests")`. pino then keeps its class
  (`type`), its message and its stack trace, plus the message and stack of each error that caused it, and any
  other fields on it. An error turned into text in the message (`` `failed: ${err}` ``) loses its stack trace.
- **No line breaks inside a field.** JSON escapes them, but a value with whole files or stack traces glued into
  text is hard to read and search. Put long text at `trace`, or leave it out.
- **Services write JSON lines to stdout,** and the local Kubernetes cluster collects them. **Command-line tools** (like
  `pr-feedback`) show people a readable line on stderr and keep the JSON lines in a log file.

## 4. Never log these

- **Secrets, at any level:** API keys, tokens, passwords, private keys. pino's `redact` setting hides known field
  names as a safety net, but the real rule is: never pass them to a log call.
- **Claude's prompts and answers, except at `trace`.** `trace` is off everywhere unless someone turns it on to
  chase a problem locally.
- **Anything personal.** BreakDesk's data is synthetic, but write the code as if it weren't.

## 5. Log the right amount

- **In a loop, log each item only at `trace`.** At `debug` and `info`, log one summary after the loop: "Checked 12
  pull requests, 1 with new feedback".
- **A value that's costly to build is built even when its level is off,** because the program works out the
  arguments before pino checks the level. Guard it:

  ```ts
  if (log.isLevelEnabled('trace')) log.trace({ body: JSON.stringify(response) }, 'Claude answered');
  ```

- **Log a failure once, where it's handled,** not at every level it passes through on the way up. A function that
  returns a `Result` error doesn't log it; the code that handles it does (ADR 0004).

## 6. Check the diff for silent failures

A `catch` that does nothing, or quietly returns a default, hides a failure. The program carries on as if all were
well, and nobody finds out why something is missing:

```ts
const text = await readFile(path, 'utf8').catch(() => undefined);
```

If the file doesn't exist, that's fine. But a disk that can't be read is treated the same as "no file", and nothing
is logged.

Before opening a PR, list every new or changed `catch`, `.catch(...)`, `Result.try` and `Result.tryPromise` in the
diff (`git diff main...HEAD`). Each must do one of these:

1. **Log the error** at `warn` or above, under `err`.
2. **Return it as a `Result` error**, for the caller to handle (ADR 0004).
3. **Carry a comment saying why ignoring it is safe**, e.g. "a missing or unreadable file starts afresh (it only
   means comments may be reported again)".

Fix any that does none of these before opening the PR. Also check the lines the diff adds against sections 1 to 5:
the level, the fields, errors under `err`, and nothing from section 4.

## 7. Report

One line in the PR description: "Logging: checked N catches and M new log lines" with what was fixed ("logged a
dropped error in `readWatchFile`"), or "Logging: no catches or log lines changed".
