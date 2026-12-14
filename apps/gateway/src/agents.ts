// The agents allowed to call Claude through the gateway, and how each proves who it is. Each agent has one token,
// which it sends as its API key (see claude.ts). The gateway never keeps the tokens themselves, only a SHA-256 hash
// of each, read from the agents file. In the cluster that file is a Kubernetes Secret.
//
// The agents file is YAML: each agent's name, the hash of its token in hex, and the day the token stops working:
//
//   agents:
//     allocation-agent:
//       hash: 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08
//       expires: 2027-03-01
//
// The gateway re-reads the file when it changes, so a new token works without restarting the gateway. The README
// says how to make a token and how to swap one.
import { type } from 'arktype';
import { Result } from 'better-result';
import { createHash } from 'node:crypto';
import { readFile, watch } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parse } from 'yaml';
import { AgentsFileUnreadable, AgentsInvalid } from './errors.ts';
import type { Logger } from './log.ts';

/** An agent the gateway knows, found from its token. */
export type Agent = Readonly<{ name: string; expires: Temporal.Instant }>;

/** Finds which agent a token belongs to, from the agents file as it was last read. */
export type Agents = Readonly<{
  /** The agent whose token this is, or undefined for a missing or unknown token. */
  named: (token: string | undefined) => Agent | undefined;
  /** Stops watching the agents file for changes. */
  close: () => void;
}>;

/** A SHA-256 hash in hex, as `sha256sum` prints it. */
const HashSchema = type(/^[0-9a-f]{64}$/u).describe('a SHA-256 hash in hex: 64 characters, each 0-9 or a-f');

/** A day, written like 2027-03-01. The token stops working at the start of that day, in UTC. */
const ExpiresSchema = type(/^\d{4}-\d{2}-\d{2}$/u)
  .describe('a day written like 2027-03-01')
  .narrow((day, ctx) => isRealDay(day) || ctx.mustBe('a day that exists, such as 2027-03-01'))
  .pipe((day) => Temporal.PlainDate.from(day).toZonedDateTime('UTC').toInstant());

/** The agents file's shape. Any other key is refused, so a misspelt setting isn't silently ignored. */
const AgentsFileSchema = type({
  agents: { '[string]': type({ hash: HashSchema, expires: ExpiresSchema }).onUndeclaredKey('reject') },
}).onUndeclaredKey('reject');

/** An agent's name: lowercase letters, digits and dashes, so it's safe to write in a log line. */
const NAME = /^[a-z0-9-]{1,64}$/u;

/** Waits this long after the file changes before reading it, so a file still being written is read once, whole. */
const SETTLE_MS = 100;

/**
 * Reads the agents from the file at `path`, then keeps watching its folder. When the file changes, the gateway reads
 * it again. A changed file that can't be used is logged and ignored: the gateway keeps the agents it had.
 */
export async function watchAgents(
  path: string,
  log: Logger,
): Promise<Result<Agents, AgentsFileUnreadable | AgentsInvalid>> {
  const first = await readAgents(path);
  if (first.isErr()) return first;
  let byHash = first.value;
  const stop = new AbortController();
  // A Kubernetes Secret is updated by swapping a link in its folder, not by writing the file, so the folder is
  // watched rather than the file.
  const changes = watch(dirname(path), { signal: stop.signal });
  void (async () => {
    try {
      for await (const change of changes) {
        log.debug({ 'file.name': change.filename }, "The agents file's folder changed");
        // Every change in the next SETTLE_MS is covered by the one read below.
        await sleep(SETTLE_MS, undefined, { signal: stop.signal });
        const read = await readAgents(path);
        if (read.isOk()) {
          byHash = read.value;
          log.info({ 'breakdesk.agents.count': byHash.size }, 'Read the changed agents file');
        } else {
          log.error({ err: read.error }, `${read.error.message}. The gateway keeps the agents it had`);
        }
      }
    } catch (err) {
      // Stopping the watch ends the loop with an AbortError: that's `close`, not a failure.
      if (!stop.signal.aborted) log.error({ err }, 'Stopped watching the agents file: changes to it are ignored');
    }
  })();
  return Result.ok({
    named: (token) => (token === undefined ? undefined : byHash.get(sha256(token))),
    close: () => {
      stop.abort();
    },
  });
}

/** Reads the agents file once: each token's hash, with the agent it belongs to. */
async function readAgents(path: string): Promise<Result<Map<string, Agent>, AgentsFileUnreadable | AgentsInvalid>> {
  const invalid = (problem: string) =>
    new AgentsInvalid({ path, problem, message: `The agents file can't be used: ${problem} (agents file: ${path})` });
  return Result.gen(async function* () {
    const text = yield* Result.await(
      Result.tryPromise({
        try: () => readFile(path, 'utf8'),
        catch: (cause) => new AgentsFileUnreadable({ path, cause, message: `Couldn't read the agents file ${path}` }),
      }),
    );
    const yaml = yield* Result.try({
      try: (): unknown => parse(text),
      catch: (cause) => invalid(`it isn't valid YAML: ${cause instanceof Error ? cause.message : String(cause)}`),
    });
    const file = AgentsFileSchema(yaml);
    if (file instanceof type.errors) return Result.err(invalid(file.summary));
    const byHash = new Map<string, Agent>();
    const entries = Object.entries(file.agents);
    if (entries.length === 0) return Result.err(invalid('it must name at least one agent'));
    for (const [name, { hash, expires }] of entries) {
      if (!NAME.test(name)) {
        return Result.err(invalid(`${JSON.stringify(name)} must be a name of lowercase letters, digits and dashes`));
      }
      const other = byHash.get(hash);
      // Two agents with one token couldn't be told apart, so their spending couldn't be either.
      if (other !== undefined) return Result.err(invalid(`${other.name} and ${name} have the same token`));
      byHash.set(hash, { name, expires });
    }
    return Result.ok(byHash);
  });
}

/** Whether a day written like 2027-03-01 exists: 2027-02-31 doesn't. */
function isRealDay(day: string): boolean {
  try {
    Temporal.PlainDate.from(day, { overflow: 'reject' });
    return true;
  } catch {
    // Temporal throws a RangeError for a day that doesn't exist; that's the answer, not a failure to log.
    return false;
  }
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}
