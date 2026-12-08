# 6. GlitchTip for error tracking, Grafana Tempo for traces

- **Status:** accepted
- **Date:** 2026-12-09

## Context

ADR 0004 relies on errors being visible in production: every bug thrown and every expected failure returned is
logged and recorded on the current OpenTelemetry span. Logs and traces show _what happened in one request_.
An error tracker answers different questions: which errors are new, how often each one happens, since which
release, and who has been told. It groups identical errors into one issue with its stack trace and alerts on new
ones.

Sentry is the best-known error tracker, and its Node SDK is built on OpenTelemetry. Everything must run in the
local Kubernetes cluster (16 GB in total) and in CI's temporary cluster, using synthetic data only.

## Options

| Option                      | Runs in our cluster? | Size                                                                 | Licence                                          | Covers                                      |
| --------------------------- | -------------------- | -------------------------------------------------------------------- | ------------------------------------------------ | ------------------------------------------- |
| **Self-hosted Sentry**      | Not officially       | 4 cores, 16 GB RAM + 16 GB swap (Kafka, ClickHouse and ~15 services) | Source-available (FSL, Apache-2.0 after 2 years) | Errors, traces, profiling, replays          |
| **Sentry's hosted service** | No                   | Nothing to run; free tier for one user                               | Proprietary service                              | Errors and traces; events leave the machine |
| **GlitchTip**               | Yes (Helm chart)     | About 512 MB, on an existing Postgres                                | MIT                                              | Errors, uptime checks, basic performance    |

Self-hosted Sentry alone needs as much memory as the whole cluster; its Kubernetes chart
(sentry-kubernetes/charts) is maintained by the community, not by Sentry.

## Decision

- **GlitchTip, in the cluster, for errors.** It accepts Sentry's SDKs unchanged, so services use
  `@sentry/node` and report to GlitchTip. Its database lives in our CloudNativePG cluster, backed up like the
  rest.
- **Traces go to Grafana Tempo through OpenTelemetry**, as the plan already has for week 8. GlitchTip's
  performance data is basic, so we don't rely on it for traces.
- **Added with the first service** (the gateway, step 4), not before: there is nothing to report until then.
- **One shared helper** reports an error to GlitchTip and records it on the current span (ADR 0004), so the two
  never disagree.

## Consequences

- Moving to Sentry later (hosted or self-hosted) is a change of the DSN setting, not of code.
- One more service and database to run locally, about 512 MB.
- No session replays or profiling; we don't need them for a backend without a browser UI.
