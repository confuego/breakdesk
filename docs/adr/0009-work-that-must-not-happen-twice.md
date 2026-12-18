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

The sender gives each request an ID, and reuses it when sending the same request again. For every request, repeats
included, the server:

1. Checks who is asking, and that they're allowed to, before it looks up the ID. Someone who has lost access since the
   first request must not get its result.
2. Saves the ID in the same transaction as the work, with who sent it, the request (or a hash, a short fingerprint of it)
   and the result.
3. Looks for the ID among that sender's own IDs only. If it's there with the same request, the server returns the saved
   result and does nothing else. If it's there with a different request, the server refuses. Two senders can use the same
   ID without affecting each other, so nobody can read or block someone else's request by guessing its ID.

Example: the analyst applies a fix that allocates 600 shares, and the request has the ID `REQ-7`. The server saves the
shares and the ID, then crashes before it answers. The browser sends the request again. The server finds the ID and
returns the saved result.

- **Protects against:** the same request doing its work twice, even when two copies of the server get it at once.
- **Costs:** a table of IDs, and a rule for how long to keep them. A repeat that arrives after its ID was deleted is
  done again. The sender must also reuse the ID: a new ID for the same request looks like new work. So the inbox can't be
  the only protection: the work needs its own check too (see Decision).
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

The program saves a "started" record, makes the call, then saves the result as a second record with the same ID. From
then on the second record counts instead of the first. The program adds a record instead of changing the first, so its
database login never needs the right to change or delete what was saved. A "started" record with no result is never run
again by itself.

A result can lower the total, because the real cost is usually less than the most the call could cost. So the database
itself must enforce these rules, whatever the program does:

- A result belongs to a "started" record that exists, and each "started" record gets one result at most. The first is
  final.
- A cost is never negative.
- The cost counts on the day of the "started" record, so a result can't move it to another day.

Example: the gateway saves "started", with the most the call could cost, and then calls Claude. If it crashes two seconds
later, what it finds afterwards tells it what to do:

| What we find                   | What we know                             | Safe to call Claude again? |
| ------------------------------ | ---------------------------------------- | -------------------------- |
| No record                      | Claude was never called                  | Yes                        |
| A second record, the real cost | Claude answered                          | No need to                 |
| Only the "started" record      | Claude may or may not have done the work | **Can't tell**             |

In the last case only Anthropic knows what happened. We looked in its API docs for a way to send an ID that stops a
repeated call from running twice, and found none. So the gateway counts the call at the most it could have cost, and
doesn't repeat it. The same goes for every call that ends without a clear answer: a crash, a timeout or a lost connection.

- **Protects against:** an outside call that nobody knows about, and the gateway itself running a call again.
- **Doesn't protect against:** the agent asking again. Anthropic's SDK, which agents use, repeats a call up to two more
  times after a timeout, a lost connection or a server error, unless told otherwise. The gateway treats each one as a new
  call, with its own record, and checks it against the limits.
- **Doesn't protect against a stolen gateway login either.** It could save a false, low result for a call that has none
  yet, because the gateway must be able to save results. The limit set on Anthropic's website still applies (see [ADR
  0007](0007-our-own-gateway-to-claude.md)).
- **Costs:** an extra write before every call, so no call can be made while the database is down. A call with no
  clear answer stays counted at its highest cost, which is likely more than the real cost. Nothing finishes the work: the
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

Tested the same day with Postgres 18, the version BreakDesk runs: two requests at once, with room for only one.

| How the limit is checked                                   | Requests let through |
| ---------------------------------------------------------- | -------------------- |
| No lock                                                    | 2: over the limit    |
| Advisory lock, then the sum, at `READ COMMITTED`           | 1                    |
| Row lock, then the sum, at `READ COMMITTED`                | 1                    |
| Advisory lock, then the sum, at `REPEATABLE READ`          | 2: over the limit    |
| Row lock and the sum in one statement, at `READ COMMITTED` | 2: over the limit    |

We didn't test two senders using the same ID, an ID reused with a different request, the checks on applying a fix, or
the rules for results in "save it first". Their scenarios come with the code (see Consequences).

Everything said about the other four tools comes from their docs. We didn't run them.

## Decision

- **Choose by where the work happens,** using the table under Context. No service has to have all three.
- **Inbox: write it ourselves,** in the data package that owns the work. It's one table where the sender and the ID are
  unique together, and an `INSERT ... ON CONFLICT DO NOTHING`, in the same transaction as the work. The tools that
  offer an inbox make the work run in the background, or as their workflow, while the analyst is waiting for the
  result.
- **The work must be safe without the inbox too,** because a request with a new ID, or one whose ID was deleted, is
  done again. For a fix, one transaction first locks the fix and its order, so a second request, or another fix to the
  same order, waits. Then it checks that the fix is approved and not yet applied, and that the order's allocated shares
  stay within its filled shares. Last, it saves the shares and marks the fix as applied. That mark is never deleted.
- **Save it first: write it ourselves.** One transaction takes a lock that every call shares, such as
  `pg_advisory_xact_lock`, then adds up the spending and checks the limits, then saves the "started" record. An
  advisory lock (one that Postgres holds for a number the program picks) needs no right to change saved records. This
  is how the gateway will do what [ADR 0007](0007-our-own-gateway-to-claude.md) calls holding back the worst case.
- **In both, take the locks first, check in a separate statement, and stay at `READ COMMITTED`,** Postgres's default
  isolation level (what a transaction sees of others running at the same time). Each statement then sees what was saved
  before it started, so the check sees what the request before it saved. At `REPEATABLE READ`, or with the lock and the
  sum in one statement, the check uses a view of the data from before the wait, and both requests get through. The
  example in [ADR 0001](0001-testcontainers-for-test-databases.md) uses `REPEATABLE READ` safely only because it
  updates one shared row. Here each call adds its own record.
- **Outbox: build nothing yet,** because nothing in BreakDesk sends messages to another system. When something does, try
  pg-boss first, and don't write our own worker: retries, crashed workers and failed messages are easy to get wrong.

## Consequences

- Each inbox must say how long it keeps its IDs.
- Each inbox needs a scenario for an ID reused with a different request, which is refused, and for two senders using the
  same ID, where neither sees or blocks the other's request.
- The work behind an inbox needs a scenario for the same work sent with a new ID. It must not be done twice.
- Each pattern needs a scenario for its crash: the request sent again, or the call cut off halfway.
- "Save it first" needs a scenario for two calls at once with room for only one, and for a second result for the same
  call. The database refuses the second result.
- An outbox message holds the IDs of what changed, not secrets or personal details, because messages are kept and sent on.
- Spending totals can be higher than the real cost, because a call with no clear answer counts at its most.
- Adding pg-boss later means deciding who runs its migrations, and allowing its tables to use Postgres's clock.

## What would change this decision

- **Anthropic accepts an ID that stops a repeated call from running twice.** The gateway could then repeat a cut-off call
  safely.
- **BreakDesk has to tell another system about a change.** Then we need the outbox.
- **Several systems need every change.** Debezium would then be worth what it takes to run.
- **A task has many steps that must carry on after a crash,** such as a long investigation. Compare DBOS Transact again.
