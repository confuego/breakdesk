# The gateway

Every call an agent makes to Claude goes through the gateway. It checks who the agent is and which case the call is
for, then passes the call to Anthropic with the gateway's own API key. Agents never hold that key. Why there's a
gateway at all: [ADR 0007](../../docs/adr/0007-our-own-gateway-to-claude.md).

## Run it on your computer

```sh
export ANTHROPIC_API_KEY=...          # the gateway's own key; never commit it
export AGENTS_FILE=/path/to/agents.yaml
pnpm --filter @breakdesk/gateway start
```

It listens on port 8080. `curl localhost:8080/ready` answers `{"ready":true}` once it takes calls. Its log lines are
JSON, one per line.

To call it as an agent does, use Anthropic's SDK with the gateway as its base URL, the agent's token as the API key,
and the case in the `breakdesk-case` header:

```ts
const claude = new Anthropic({
  baseURL: 'http://localhost:8080',
  apiKey: agentToken,
  defaultHeaders: { 'breakdesk-case': 'CASE-1' },
});
```

## Settings

All come from the environment.

| Setting                                  | Required | What it is                                                                                                                         |
| ---------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `ANTHROPIC_API_KEY`                      | yes      | The key the gateway calls Anthropic with.                                                                                          |
| `AGENTS_FILE`                            | yes      | The agents file: who may call, and when each token expires (see below).                                                            |
| `ANTHROPIC_API_URL`                      | no       | Where Anthropic's API is. `https://api.anthropic.com` by default.                                                                  |
| `BUDGET_FILE`                            | no       | The spending limits, each model's prices and the largest call (see below). [`budget.yaml`](budget.yaml) in this folder by default. |
| `BUDGET_MONTHLY_USD`, `BUDGET_DAILY_USD` | no       | Limits that replace the budget file's, such as `25.00`.                                                                            |
| `PORT`                                   | no       | Where to listen. 8080 by default.                                                                                                  |
| `LOG_LEVEL`                              | no       | `trace`, `debug`, `info` (the default), `warn`, `error` or `fatal`.                                                                |
| `DEPLOYMENT_ENVIRONMENT`                 | no       | Where it runs, written on every log line. `local` by default.                                                                      |

If a required setting is missing, or a file makes no sense, the gateway logs why and doesn't start. A typo is found
when it starts, not by the first agent's call.

The gateway reads these settings once, when it starts: to change one, change it and restart the gateway. Only the
agents file is re-read while it runs (see below).

## Which calls it refuses

The gateway only makes a call if it can work out what the call costs. It refuses, with status 400, a call that:

- **uses a model with no price.** [`budget.yaml`](budget.yaml) lists each model's prices. To let agents use another
  model, add its prices from [Anthropic's pricing page](https://platform.claude.com/docs/en/about-claude/pricing).
- **uses an option that can cost extra,** such as fast mode (`speed`) or running only in the US (`inference_geo`). The
  options it allows are listed in [`priced-call.ts`](src/priced-call.ts).
- **uses one of Anthropic's own tools,** such as web search. Tools the agent runs itself are fine.
- **uses a beta feature** (the `anthropic-beta` header), because those can add options that cost extra.

The refusal lists everything that's wrong with the call, up to five problems, so it can be fixed in one go. A call
that's badly formed, such as one that isn't JSON, gets one fixed message instead. The gateway's log says exactly what
was wrong with it.

It also refuses a call that's too large, with status 413, because it holds each call in memory while it checks it. The
largest size is `max_call_mb` in `budget.yaml`: 8 MB, twice the most text Claude can read in one call. To let one
model take larger calls, such as ones with images, give it its own:

```yaml
max_call_mb: 8
anthropic:
  models:
    claude-opus-5-5:
      max_call_mb: 16 # replaces the 8 above, for this model
      prices_usd_per_million_tokens:
        input: 4.00
        # and its other prices
```

It also refuses, with status 429, a call from an agent that has already made `calls_a_minute_per_agent` calls in
the last minute (60 in [`budget.yaml`](budget.yaml)), so one agent sending calls in a loop can't crowd out the others.
The refusal's `retry-after` header says how many seconds until the agent's minute is up, and Anthropic's SDK waits
that long and tries again by itself. Each gateway counts in its own memory, so with two gateways an agent could make
twice as many calls; the limit is for fairness between agents, not to save money.

When Anthropic changes a price, change it in `budget.yaml` too, or the gateway counts the wrong cost. Claude's answers
say how many tokens a call used, not what it cost, so the gateway can't notice a price change by itself.

The gateway doesn't start with a price over $100 per million tokens, because that's most likely a typo, such as 2000 for
20.00. It can't spot a smaller mistake, such as 40 for 4.00.

## Remove a wrong cost

The gateway doesn't save what calls cost yet. The table for it, `gateway.requests`, is ready, and these steps are for
when it does. The gateway only changes a call's cost when the call ends, and its login can't delete a call, so this takes
the login of the database's owner, `breakdesk`.

1. If a price in `budget.yaml` caused it, correct the price and restart the gateway first. Otherwise the next call's
   cost is wrong too.
2. Find the row. This lists the 20 highest costs; costs are in millionths of a dollar, so 4990000 is $4.99:

   ```sql
   SELECT request_id, status, agent, case_id, model, cost_micros, requested_at
   FROM gateway.requests ORDER BY cost_micros DESC LIMIT 20;
   ```

   Leave a `started` call alone. It's still in progress, and it already counts towards the day and the month, at the
   most it could cost. When it ends, the gateway puts in the real cost if it knows it. If it doesn't, the most still counts.

3. If the call was real, put in what it should have cost, so it still counts towards the day and the month:

   ```sql
   UPDATE gateway.requests SET cost_micros = 4990000 WHERE request_id = 123;
   ```

   If there was no such call, delete the row:

   ```sql
   DELETE FROM gateway.requests WHERE request_id = 123;
   ```

## The agents file

```yaml
agents:
  allocation-agent:
    hash: 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08
    expires: 2027-03-01
```

- **One token per agent.** The file holds a SHA-256 hash of each token, never the token itself, so anyone reading the
  file can't call Claude with it.
- **`expires`:** a day (`2027-03-01`), when the token stops working at the start of that day, UTC; or a date and
  time (`2027-03-01T15:00Z`, `2027-03-01T15:00+05:00`), when it stops at that moment. A time without `Z` or an
  offset is read as UTC. A bare month or year (`2027-03`) is refused. For the 14 days before, the gateway logs a
  warning on each of the agent's calls, so someone renews it in time.
- **Names** are lowercase letters, digits and dashes.

The gateway re-reads the file when it changes. If the changed file can't be used, the gateway logs an error and keeps
the agents it had.

### Give an agent a token

1. Make the token and its hash:

   ```sh
   token=$(openssl rand -base64 32)
   printf '%s' "$token" | sha256sum
   ```

2. Add the agent to the agents file with the hash and an `expires` day.
3. Give the agent the token, in its own Secret. Don't write it anywhere else, and don't keep it once the agent has it.

### Swap a token before it expires

An agent has one token at a time, so swapping it means a short gap:

1. Make a new token and hash, as above.
2. Put the new hash, and a new `expires` day, in place of the old ones.
3. Give the agent its new token and restart it.

Between steps 2 and 3, about a minute, the agent's calls are refused with status 401. Swap at a quiet time.

## Where the secrets are kept

- **Agent tokens:** only their hashes are in the agents file. Each agent holds its own token.
- **The Anthropic key:** in the cluster, a Kubernetes Secret given to the gateway as `ANTHROPIC_API_KEY`. On your
  computer, export it in your shell or keep it in a file only you can read (`chmod 600`). Never commit it.
- **Encryption:** Kubernetes keeps Secrets unencrypted in its database (etcd) unless the cluster turns on
  [encryption at rest](https://kubernetes.io/docs/tasks/administer-cluster/encrypt-data/). That's a setting of the
  cluster, not of the gateway. Turn it on in any cluster that holds the real key.
