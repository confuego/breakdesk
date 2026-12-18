# 9. Work that must not happen twice: inbox, outbox, or save it first

- **Status:** accepted
- **Date:** 2026-12-18

## Context

Networks drop answers and programs crash, so the same request can arrive twice. When that happens, BreakDesk mustn't
allocate the same shares twice, pay for a Claude call without counting it, or forget to tell another system about a
change.

A database transaction solves this only for work inside that database: either all of it is saved or none of it is. It
can't include a call to another system. So the answer depends on where the work happens:

| Situation                                                       | Pattern           | Where BreakDesk needs it                      |
| --------------------------------------------------------------- | ----------------- | --------------------------------------------- |
| A request may arrive twice, and the work is in our database     | **Inbox**         | Applying an approved fix to an order          |
| We change our data and must also tell another system            | **Outbox**        | Nowhere yet                                   |
| We call another system that can't tell a repeat from a new call | **Save it first** | The gateway calling Claude, which costs money |

This ADR says when to use each, and whether to write them ourselves or use an open source tool.

## The three patterns

### Inbox: remember which requests were done

The sender gives each request an ID, and reuses it when sending the same request again. The server saves the ID in the
same transaction as the work. If the ID is already there, it returns the saved result and does nothing else.

Example: the analyst applies fix `FIX-7`, which allocates 600 shares. The server saves the shares and the ID, then
crashes before it answers. The browser sends the request again. The server finds the ID and returns the saved result.

- **Protects against:** the same request doing its work twice, even when two copies of the server get it at once.
- **Costs:** a table of IDs, and a rule for how long to keep them. A repeat that arrives after its ID was deleted is
  done again. The sender must also reuse the ID: a new ID for the same request looks like new work.
- **Don't use it when** the work happens outside the database. The ID and the work can't be saved together, so after a
  crash the ID doesn't show whether the work was done.

### Outbox: save the message with the change, send it afterwards

The program saves a message in the same transaction as the change. A separate worker (a program that runs in the
background) reads the saved messages, sends each one, and marks it as sent.

Example: a fix is applied, and a settlement system must be told. If the server crashes right after saving, the message
is still in the table, and the worker sends it later.

- **Protects against:** a change that's saved while its message is lost, or a message sent about a change that was never
  saved.
- **Costs:** a table, a worker to run and watch, and a short delay. The worker can crash after sending a message and
  before marking it as sent, so **a message can be sent twice**. The receiver must be able to spot a repeat, for example
  with an inbox.
- **Don't use it when** the caller needs the other system's answer straight away, or the receiver can't spot a repeat.

### Save it first: record the call before making it

The program saves a "started" record, makes the call, then saves the result under the same ID. A "started" record with no
result is never run again by itself.

Example: the gateway saves "started", with the most the call could cost, and then calls Claude. If it crashes two seconds
later, what it finds afterwards tells it what to do:

| What we find                    | What we know                             | Safe to call Claude again? |
| ------------------------------- | ---------------------------------------- | -------------------------- |
| No record                       | Claude was never called                  | Yes                        |
| A record with the real cost     | Claude answered                          | No need to                 |
| A record that only says started | Claude may or may not have done the work | **Can't tell**             |

In the last case only Anthropic knows what happened. We looked in its API docs for a way to send an ID that stops a
repeated call from running twice, and found none. So the gateway counts the call at the most it could have cost, and
doesn't repeat it.

- **Protects against:** an outside call that nobody knows about, and paying twice for one call.
- **Costs:** an extra write before every call, so no call can be made while the database is down. A call cut off by a
  crash stays counted at its highest cost, which is likely more than the real cost. Nothing finishes the work: the
  caller has to ask again, as a new call.
- **Don't use it when** the other system accepts an ID and ignores repeats. Then send the same ID again, which is safe
  and finishes the work.

## Tools compared with writing it ourselves

Figures from npm, GitHub and Debezium's website, 2026-12-18.

| Option                      | Inbox                                          | Outbox                               | Save it first                          | What else we'd run                                  | Licence    | Downloads a week | Latest release      |
| --------------------------- | ---------------------------------------------- | ------------------------------------ | -------------------------------------- | --------------------------------------------------- | ---------- | ---------------- | ------------------- |
| **Our own table**           | Yes                                            | The table is small; the worker isn't | Yes                                    | Nothing; a worker for an outbox                     | Ours       | n/a              | n/a                 |
| **pg-boss**                 | Only for work done in the background           | Yes, inside a Kysely transaction     | No: calls again unless retries are off | A worker                                            | MIT        | 6.4 million      | 12.43.0, 2026-12-17 |
| **Graphile Worker**         | No: forgets a job once it's done               | Yes, with a SQL function             | No: calls again unless retries are off | A worker                                            | MIT        | 1.4 million      | 0.18.1, 2026-12-01  |
| **pg-transactional-outbox** | Yes, for messages                              | Yes                                  | No                                     | A worker                                            | MIT        | 8,800            | 0.7.0, 2026-12-11   |
| **DBOS Transact**           | Yes, if the work is written as a DBOS workflow | Yes, as a step of a workflow         | No: repeats an unfinished step         | Nothing                                             | MIT        | 0.9 million      | 5.8, 2026-12-15     |
| **Debezium**                | No                                             | Yes                                  | No                                     | Debezium Server (Java), or Kafka with Kafka Connect | Apache-2.0 | not on npm       | 3.8.0, 2026-12-17   |

- **pg-boss** is a job queue: it keeps a list of work in Postgres, and workers do it in the background. It's the best
  fit for an outbox: a job is added in the same Kysely transaction as our change, and it handles retries and failed
  jobs. Against it: one person maintains it. It creates and changes its own tables, outside our migrations. Those tables
  fill in times from Postgres's own clock, which AGENTS.md doesn't allow for ours. It remembers a finished job for 7
  days unless told otherwise.
- **Graphile Worker** is also a job queue in Postgres, and could be an outbox too. Its docs say a job whose worker was
  killed stays locked for at least 4 hours, and that a new 0.x version may need small code changes.
- **pg-transactional-outbox** is the only one made for exactly these two patterns. One person wrote nearly all of it, and
  few people use it. Its examples use a message broker (a program that passes messages between systems), which we don't
  have.
- **DBOS Transact** saves each step of a longer task, so the task carries on after a crash. It supports Kysely. But code
  has to be written as its workflows and steps, and it repeats a step that was cut off, which is wrong for a Claude call.
- **Debezium** reads changes from Postgres's write-ahead log (the file Postgres writes every change to first) and sends
  them on. It suits many systems that all need the same changes. We have none. Postgres also needs `wal_level=logical` and
  a login that can read that log.

None of them gives us "save it first". That isn't a gap in the tools: they're made to finish work, so they repeat it. For
Claude, repeating is what we must avoid.

## What we tested, and what we only read

Tested on 2026-12-18 with Postgres 17, pg-boss 12.43.0 and Kysely 0.29, in a throwaway script:

- **Inbox, two at once:** two requests with the same ID ran at the same moment. One did the work. The other waited for it,
  then returned the saved result.
- **Inbox, crash:** a connection dropped before the transaction was saved left neither the ID nor the work behind.
  Sending the request again did the work once.
- **pg-boss as an outbox:** a job added in a Kysely transaction was gone after the transaction was undone, and there after
  it was saved.
- **pg-boss for an outside call:** we killed the worker right after it made the call. With pg-boss's default of 2
  retries, the call was made a second time. With `retryLimit: 0` it wasn't, and the job was marked as failed.

Everything said about the other four tools comes from their docs. We didn't run them.

## Decision

- **Choose by where the work happens,** using the table under Context. No service has to have all three.
- **Inbox: write it ourselves,** in the data package that owns the work. It's one table with a unique ID and an
  `INSERT ... ON CONFLICT DO NOTHING`, in the same transaction as the work. The tools that offer an inbox make the work run
  in the background, or as their workflow, while the analyst is waiting for the result.
- **Save it first: write it ourselves.** This is how the gateway will do what
  [ADR 0007](0007-our-own-gateway-to-claude.md) calls holding back the worst case.
- **Outbox: build nothing yet,** because nothing in BreakDesk sends messages to another system. When something does, try
  pg-boss first, and don't write our own worker: retries, crashed workers and failed messages are easy to get wrong.

## Consequences

- Each inbox must say how long it keeps its IDs. It must refuse an ID that's reused for a different request, rather than
  return the wrong result.
- Each pattern needs a scenario for its crash: the request sent again, or the call cut off halfway.
- After a crash, spending totals can be higher than the real cost, because a cut-off call counts at its most.
- Adding pg-boss later means deciding who runs its migrations, and allowing its tables to use Postgres's clock.

## What would change this decision

- **Anthropic accepts an ID that stops a repeated call from running twice.** The gateway could then repeat a cut-off call
  safely.
- **BreakDesk has to tell another system about a change.** Then we need the outbox.
- **Several systems need every change.** Debezium would then be worth what it takes to run.
- **A task has many steps that must carry on after a crash,** such as a long investigation. Compare DBOS Transact again.
