---
name: logging
description: How to log in any language and with any logging library: which level to use, what fields every line and every request carries, how to write structured (JSON) logs, what never goes in a log, and how to check a diff for failures that are silently dropped. Use when writing or reviewing code that logs or catches errors, and over the diff before every PR that changes code (AGENTS.md requires it).
---

# /logging

A log is read by someone who wasn't there: a person chasing a problem, an agent reading a run it didn't watch, or
a search across thousands of lines. Each line should say what happened in plain words and carry the facts needed
to find related lines. These rules hold for any language and any logging library. They come from widely used
guidance, cited where each rule is used:

- [OpenTelemetry's log data model](https://opentelemetry.io/docs/specs/otel/logs/data-model/) and its
  [semantic conventions](https://opentelemetry.io/docs/specs/semconv/) (level names and standard field names);
- [The Twelve-Factor App: Logs](https://12factor.net/logs) (where a service writes its logs);
- [OWASP's Logging Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html) (what
  never to log);
- Google's [Site Reliability Engineering book, "Monitoring Distributed Systems"](https://sre.google/sre-book/monitoring-distributed-systems/)
  (keep alerts and errors for what needs a person);
- [Python's logging guide](https://docs.python.org/3/howto/logging.html) (when to use each level);
- Stripe's [canonical log lines](https://stripe.com/blog/canonical-log-lines) (one summary line per request).

## Terms

- **Structured log:** each line is a record with named fields (usually one JSON object per line), not only a
  sentence, so tools can search and count by field.
- **Startup fields:** fields set once when the program starts, which every line it writes carries.
- **Request context:** fields attached once for one request or job, which every line written for it carries.
- **OpenTelemetry:** an open standard for traces, metrics and logs, with standard names for common fields.
- **Trace ID:** OpenTelemetry's ID for one request as it passes through several services. The same ID on a log
  line and a trace links the two.

## 1. Use the library the code already uses

- **The package already logs:** use its logger, set up the way the rest of the package sets it up.
- **The package doesn't log yet:** use the library other packages in the same language use. If there is none, run
  [the `library-or-custom` skill](../library-or-custom/SKILL.md) to pick one. It must write structured logs.

## 2. Pick the level

The six levels below are OpenTelemetry's severity names. Ask the questions in order; the first yes is the level.

| Level   | Question                                                                         | Examples                                                                                                |
| ------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `fatal` | Can the program not go on, so it's about to stop?                                | The settings file makes no sense at startup. The database can't be reached at startup.                  |
| `error` | Did something fail that the code couldn't handle, so a person may need to act?   | A bug was caught by the top-level handler. A payment provider kept failing after retries.               |
| `warn`  | Did something unexpected happen that was handled, but someone should look later? | A fallback was used. A setting was ignored. A cache file was unreadable, so the program started afresh. |
| `info`  | Is it one step a person would want to see in a normal run?                       | "Payment refused: card expired". "Imported 3 files".                                                    |
| `debug` | Is it detail for finding a problem: arguments, timings, sizes?                   | "Retrying in 2s (attempt 2 of 3)". "Query took 140 ms".                                                 |
| `trace` | Is it finer still: each item in a loop, each step inside one request?            | Each file looked at. Each event received from a stream.                                                 |

- **Map them to the library you're using.** Where it has no level with that name, use the nearest one. For
  example, Python's `logging` has no `trace` (use `debug`) and calls `fatal` `CRITICAL`.
- **An expected failure is not an `error`.** A failure the code expects and handles (not found, over a limit,
  refused) is logged where it's handled, at the level its meaning deserves. A request refused for being over a
  limit is `info`: the program did its job. `error` is for what nobody planned for. Google's SRE book makes the
  same point about alerts: one that needs no action trains people to ignore the rest.
- **`fatal`: log once, then exit** with a non-zero code. Don't log `fatal` and carry on.
- **`info` is the default level**, so it's what people see. If every line is `info`, none stands out: keep it
  to about one line per step a person cares about.
- **`debug` and `trace` are off by default,** and turned on to chase a problem. A program's log-level setting
  accepts every level its library has.

## 3. Put the right fields on every line

**Startup fields,** set once when the program starts, however the library sets fields for every line. Use
OpenTelemetry's names, so logs, traces and error reports can be matched on them:

- `service.name`: the program's name;
- `service.version`: its version, read from its package file (`package.json`, `pyproject.toml`), not typed in;
- `deployment.environment.name`: where it runs, such as `local`, `ci` or `production`.

**Request context, one per request or job:** the fields that stay the same for it, like the ID of the customer,
case or job it's for. Attach them once, when the request starts, so every line written for it carries them.
Libraries do this in different ways:

- a child or bound logger, made from the main one with the fields added, and passed down;
- a filter or adapter that adds the current request's fields to each line (Python's `logging`);
- a context map the library reads on each line (Java's MDC, "mapped diagnostic context").

If the library has none of these, build the fields in one place and pass them with each call. Never retype them
by hand in each log call: they drift apart. If
OpenTelemetry tracing is set up, its logging integration adds `trace_id` and `span_id` (the step within the
request) to each line, so no code is needed for them.

**On each line:** a message, and the facts as fields.

- **The message is a plain sentence for people:** "Payment refused: card expired".
- **The facts go in their own fields,** so they can be searched and counted: the amount, the provider, the
  duration. Don't build them into the message only.
- **Use OpenTelemetry's name for a field when there is one** (`http.response.status_code`, `error.type`,
  `gen_ai.usage.input_tokens`). For a field of your own, use `<project>.<thing>.<field>`, e.g.
  `breakdesk.case.id`.
- **Put units in the name:** `duration_ms`, `cost_usd_micros`, `size_bytes`.
- **A field name means one thing everywhere.** If `breakdesk.case.id` is a case's ID in one service, it's never
  something else in another.
- **End a request with one summary line** (Stripe's "canonical log line"): what was asked, the outcome, the
  duration and the main counts, all as fields. It answers most questions about a request on its own.

## 4. Write structured logs

- **One JSON object per line,** with the time in ISO 8601 format and UTC (`2026-12-12T05:30:00.000Z`).
- **Log an error as the error object, in the library's error field** (the `err` field, or the `exc_info` argument
  in Python's `logging`), not as text in the message. Then the line keeps its type, message and stack trace, and
  most libraries also keep the errors that caused it. An error turned into text (`` `failed: ${err}` ``,
  `f"failed: {e}"`) loses its stack trace.
- **No line breaks inside a field.** JSON escapes them, but a value with whole files or stack traces glued into
  text is hard to read and search. Put long text at `trace`, or leave it out.
- **A service writes its logs to stdout as a stream,** and whatever runs it (here, Kubernetes) collects them
  (Twelve-Factor). It doesn't open its own log files, or rotate them (start a new file when one gets big). **A command-line tool** shows people readable lines on stderr, and may also
  keep structured lines in a log file.

## 5. Never log these

From OWASP's cheat sheet:

- **Secrets, at any level:** API keys, tokens, passwords, private keys, session IDs. Most libraries can hide known
  field names (often called redaction) as a safety net, but the real rule is: never pass them to a log call.
- **Personal data:** names, emails, account numbers. BreakDesk's data is synthetic, but write the code as if it
  weren't.
- **Whole requests and answers, including prompts sent to an AI model and its replies, except at `trace`.** `trace`
  is off everywhere unless someone turns it on to chase a problem locally.
- **Text from outside the program, unescaped.** A structured library escapes field values. Never paste outside text
  straight into a log line as raw text: someone could forge a fake line.

## 6. Log the right amount

- **In a loop, log each item only at `trace`.** At `debug` and `info`, log one summary after the loop: "Checked 12
  files, 1 changed".
- **Pass values to the logger, not text built from them.** A logger checks the level before it turns a line into
  text, so a line whose level is off costs almost nothing. But the language works out a call's arguments first, so
  text you build yourself is built even when the line is never written:

  ```ts
  log.trace({ body: JSON.stringify(response) }, 'Got a response'); // builds the text every time
  log.trace({ response }, 'Got a response'); // the logger turns it into text only if trace is on
  ```

  ```python
  log.debug(f"Got {response}")  # builds the text every time
  log.debug("Got %s", response)  # logging builds it only if debug is on
  ```

- **Check the level yourself only when working out the value costs real work,** such as a database query or
  reading a file, not when it's text built from a value you already have. When you do:
  - write a comment beside the check saying what it saves;
  - show a measurement in the PR description: how long the code takes with and without the check, with that level
    off. Without numbers, leave the check out: it's code that has to be read and kept for no proven gain.

  ```ts
  // Counting the queue is a database query. Skip it when debug is off: saves ~40 ms a request (see PR).
  if (log.isLevelEnabled('debug')) log.debug({ 'breakdesk.queue.size': await queue.count() }, 'Queue size');
  ```

- **Log a failure once, where it's handled,** not at every level it passes through on the way up. A function that
  returns the failure to its caller doesn't log it; the code that handles it does.

## 7. Check the diff for silent failures

A `catch` (or `except`) that does nothing, or quietly returns a default, hides a failure. The program carries on as
if all were well, and nobody finds out why something is missing:

```ts
const text = await readFile(path, 'utf8').catch(() => undefined);
```

If the file doesn't exist, that's fine. But a disk that can't be read is treated the same as "no file", and nothing
is logged.

Before opening a PR, run the `silent-failure-hunter` agent (a separate Claude run with its own review
instructions) over the diff (`git diff main...HEAD`). It comes from
Anthropic's pr-review-toolkit plugin, which this repo turns on in `.claude/settings.json`. It finds empty or
too-broad catches, fallbacks that hide a problem, optional chaining (`?.`) that skips a failing step, and retries
that give up without saying so. Tell it these rules for what counts as handled. Each error caught must do one of
these:

1. **Log the error** at `warn` or above, as the error object.
2. **Return it** for the caller to handle (in TypeScript here, as a `Result`: see
   [ADR 0004](../../../docs/adr/0004-expected-failures-are-returned-as-results.md)). Returning an expected failure
   is handling it, not hiding it.
3. **Carry a comment saying why ignoring it is safe**, e.g. "a missing or unreadable cache starts afresh (it only
   means some work is done again)".

Also tell it to skip its checks that assume another project's tools: a `logError` function, error IDs in
`constants/errorIds.ts`, and Sentry. Fix each finding that breaks these rules before opening the PR. Then check the
lines the diff adds against sections 2 to 6: the level, the fields, errors as error objects, and nothing from
section 5.

## 8. Report

One line in the PR description: "Logging: N silent failures found and fixed, M new log lines checked", with what was
fixed ("logged a dropped error when reading the cache"), or "Logging: no catches or log lines changed".

**Check the other answer** (AGENTS.md) for each judgement call, such as a level or a `catch` left without a log:
if a rule here points one way but the case points the other (an error that's expected and happens every minute
may be `debug`, not `error`), say which you chose and why.
