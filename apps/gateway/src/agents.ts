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
import { once } from 'node:events';
import { watch } from 'chokidar';
import { readFile } from 'node:fs/promises';
import { basename, dirname, relative, sep } from 'node:path';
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
  close: () => Promise<void>;
}>;

/** A SHA-256 hash in hex, as `sha256sum` prints it. */
const HashSchema = type(/^[0-9a-f]{64}$/u).describe('a SHA-256 hash in hex: 64 characters, each 0-9 or a-f');

const EXPIRES = 'a day such as 2027-03-01, or a date and time such as 2027-03-01T15:00Z';

/**
 * When a token stops working: a day (the start of that day, UTC), or a date and time. A time with an offset or `Z` is
 * that exact moment; a time without one is read as UTC. A bare month or year (`2027-03`, `2027`) is refused: a token's
 * expiry is a security setting, and a half-written one shouldn't quietly mean the 1st.
 */
const ExpiresSchema = type('string.date.iso')
  .describe(EXPIRES)
  .pipe((text, ctx) => expiryOf(text) ?? ctx.error(EXPIRES));

/** The moment a valid expiry stands for, or undefined for a form Temporal can't read, such as a bare month or year. */
function expiryOf(text: string): Temporal.Instant | undefined {
  try {
    return Temporal.Instant.from(text);
  } catch {
    // Not an exact moment: it has no offset or Z. Read it as a day or a time in UTC, below.
  }
  try {
    return Temporal.PlainDateTime.from(text, { overflow: 'reject' }).toZonedDateTime('UTC').toInstant();
  } catch {
    // Forms string.date.iso accepts but Temporal doesn't: a bare month or year, a week date (2027-W09-1), a day of
    // the year (2027-060) or 24:00. The caller refuses them with a message.
    return undefined;
  }
}

/** The agents file's shape. Any other key is refused, so a misspelt setting isn't silently ignored. */
const AgentsFileSchema = type({
  agents: { '[string]': type({ hash: HashSchema, expires: ExpiresSchema }).onUndeclaredKey('reject') },
}).onUndeclaredKey('reject');

/** An agent's name: lowercase letters, digits and dashes, so it's safe to write in a log line. */
const NAME = /^[a-z0-9-]{1,64}$/u;

/**
 * How long the file must stay the same before it's read, so a file still being written is read once, whole
 * (chokidar's `awaitWriteFinish`).
 */
const SETTLE_MS = 100;

/**
 * Reads the agents from the file at `path`, then keeps watching its folder with chokidar. When anything in the
 * folder changes, the gateway reads the file again. A changed file that can't be used is logged and ignored: the
 * gateway keeps the agents it had.
 */
export async function watchAgents(
  path: string,
  log: Logger,
): Promise<Result<Agents, AgentsFileUnreadable | AgentsInvalid>> {
  const first = await readAgents(path);
  if (first.isErr()) return first;
  let byHash = first.value;
  // Each read gets a number, and only the latest one started is used, so a slow read can't undo a newer one.
  let latest = 0;
  const reread = (): void => {
    latest += 1;
    const thisRead = latest;
    readAgents(path).then(
      (read) => {
        if (thisRead !== latest) return;
        if (read.isOk()) {
          byHash = read.value;
          log.info({ 'breakdesk.agents.count': byHash.size }, 'Read the changed agents file');
        } else {
          log.error({ err: read.error }, `${read.error.message}. The gateway keeps the agents it had`);
        }
      },
      // readAgents returns its failures, so this is a bug: log it, and keep the agents the gateway had.
      (err: unknown) => {
        log.error({ err }, 'Reading the changed agents file failed. The gateway keeps the agents it had');
      },
    );
  };
  // A Kubernetes Secret is updated by swapping a link in its folder, not by writing the file, so the folder is
  // watched rather than the file. Only the file itself and that link (`..data`) matter: Kubernetes first writes the
  // new version into a folder of its own, which would otherwise be read too early.
  const folder = dirname(path);
  const matters = (changed: string) => {
    const [top] = relative(folder, changed).split(sep);
    return top === basename(path) || top === '..data';
  };
  const watcher = watch(folder, {
    ignoreInitial: true,
    awaitWriteFinish: { stabilityThreshold: SETTLE_MS, pollInterval: SETTLE_MS / 4 },
  })
    .on('all', (event, changed) => {
      log.debug({ 'file.path': changed, 'file.event': event }, "The agents file's folder changed");
      if (matters(changed)) reread();
    })
    .on('error', (err) => {
      log.error({ err }, "Couldn't watch the agents file: changes to it may be missed until the gateway restarts");
    });
  // Chokidar reports changes only once it has scanned the folder; until then, a change would be missed.
  await once(watcher, 'ready');
  return Result.ok({
    named: (token) => (token === undefined ? undefined : byHash.get(sha256(token))),
    close: () => watcher.close(),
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

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}
