# 8. Hono for TypeScript web services, FastAPI for Python

- **Status:** proposed
- **Date:** 2026-12-12

## Context

The gateway (ADR 0007) serves HTTP with Node's built-in `node:http`, and matches a route by comparing text such as
`"GET /ready"`. That breaks on the first query string (`/ready?x=1` is a 404), can't tell a wrong method from a
missing route, and leaves reading bodies, streaming and errors to hand-written code. Its next routes need all of
that: `POST /v1/messages` takes Anthropic's request format, checks a token per agent, and streams Claude's answer
back. BreakDesk's own API will need the same, so this ADR picks one web framework for each language the repo uses,
rather than one per service.

What a framework must do here:

- **Routes:** match method and path, with path parameters and query strings, and answer 404 and 405 itself.
- **Streaming:** pass a streamed answer (server-sent events, the format Anthropic's API streams in) through
  without holding it in memory.
- **Checking requests at the boundary** (AGENTS.md): with ArkType in TypeScript, so one library does that job.
- **GraphQL for the UI:** the Next.js UI (`apps/ui`) will query BreakDesk's API (`apps/api`) with GraphQL, so the
  framework must be able to serve it. Which GraphQL server, and how the schema is written, is its own ADR when the
  API starts.
- **Tests in the test process:** the scenarios start the service in Vitest's process (as `startGateway` does), so
  its code counts toward coverage.
- **The library-or-custom checks:** maintained, widely used, few dependencies, a permissive licence, its own types.

## What other gateways use

- **Portkey's gateway** (TypeScript, open source): Hono, with `@hono/node-server` to run on Node.
- **LiteLLM's proxy** (Python): FastAPI, on Starlette and the Uvicorn server.
- Others (Envoy AI Gateway, Kong, Helicone's gateway) are written in Go, Lua or Rust, so they don't help pick a
  TypeScript or Python framework.

## Options: TypeScript

Figures from npm and the OpenSSF Scorecard, 2026-12-12.

| Option                           | Dependencies | Downloads a week | Requests and answers             | Checking requests                             | Scorecard  |
| -------------------------------- | ------------ | ---------------- | -------------------------------- | --------------------------------------------- | ---------- |
| **Hono** 5 + `@hono/node-server` | 0 and 0      | 125 million      | fetch's `Request` and `Response` | Any Standard Schema library, ArkType included | not scored |
| **Fastify** 5                    | 15           | 25 million       | Its own, on top of Node's        | JSON Schema; others through "type providers"  | 8.4        |
| **Express** 5                    | 28           | 225 million      | Node's, with helpers             | None built in                                 | 8.9        |

- **Hono:** small, and built on the web's standard `Request` and `Response`, the same objects `fetch` uses. Passing
  Claude's streamed answer through is returning the upstream `Response`'s body. Its validator package
  (`@hono/standard-validator`) takes any library that implements Standard Schema, a shared interface for
  validation libraries, which ArkType does. GraphQL: GraphQL Yoga (3.6 million downloads a week) also runs on
  `Request` and `Response`, so it mounts as one route:
  `app.on(['GET', 'POST'], '/graphql', (c) => yoga.fetch(c.req.raw))`. Hono 5 came out on 2026-12-08, so
  it's new; Hono 4 still gets releases.
- **Fastify:** fast, mature and well run, with a large plugin set. Its request checking is built around JSON
  Schema, so ArkType would sit beside it rather than in it. More to learn than the job needs. GraphQL: Mercurius,
  its own plugin.
- **Express:** the most used and the most familiar, but the most dependencies, and nothing built in for checking
  requests or for types. Much of what we'd need comes from plugins. GraphQL: Apollo Server's Express integration.

## Options: Python

Python in this repo today is the investigator quality scorer (week 5), a script with no web server. This choice is
for the first Python service that needs one.

| Option        | Downloads a week | Built on               | Checking requests          |
| ------------- | ---------------- | ---------------------- | -------------------------- |
| **FastAPI**   | 137 million      | Starlette and Pydantic | Pydantic, from type hints  |
| **Litestar**  | 0.5 million      | Its own                | Several, Pydantic included |
| **Starlette** | 189 million      | (itself)               | None built in              |

- **FastAPI:** the usual choice, and what LiteLLM uses. Requests are checked from the type hints on each route.
- **Litestar:** well designed, but far less used, so fewer answers when something goes wrong.
- **Starlette:** what FastAPI is built on; using it directly means writing request checking ourselves.

## Decision (proposed)

- **TypeScript services use Hono**, run on Node with `@hono/node-server`, and check requests with ArkType through
  Hono's Standard Schema validator. The gateway moves to it first.
- **Python services use FastAPI**, when the first one needs a web server.

## Consequences

- Every service's routes look the same, and a newcomer learns one framework per language.
- Services built on Hono can be started in the test process: the scenarios call the app directly, or start it on
  port 0, as they do now.
- Hono 5 is days old: we pin it exactly, take its patch releases, and say so in the PR if a bug sends us back to 4.
- The library-or-custom checks for Hono, `@hono/node-server` and the validator go in the PR that adds them.
