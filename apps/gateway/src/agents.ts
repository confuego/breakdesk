// The agents allowed to call Claude through the gateway, and how each proves who it is. Each agent has its own
// token, which it sends as its API key (see claude.ts). The gateway never keeps the tokens themselves, only
// a SHA-256 hash of each, read from the agents file when it starts. In the cluster that file is a Kubernetes Secret.
//
// The agents file is YAML, each agent's name with the hash of its token in hex:
//
//   agents:
//     allocation-agent: 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08
//
// Make a token and its hash with:
//   token=$(openssl rand -base64 32); printf '%s' "$token" | sha256sum
import { type } from 'arktype';
import { Result } from 'better-result';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { parse } from 'yaml';
import { AgentsFileUnreadable, AgentsInvalid } from './errors.ts';

/** Finds which agent a token belongs to. */
export type Agents = Readonly<{
  /** The name of the agent whose token this is, or undefined for a missing or unknown token. */
  named: (token: string | undefined) => string | undefined;
}>;

/** A SHA-256 hash in hex, as `sha256sum` prints it. */
const Hash = type(/^[0-9a-f]{64}$/).describe('a SHA-256 hash in hex: 64 characters, each 0-9 or a-f');

/** The agents file's shape. Any key other than `agents` is refused, so a misspelt setting isn't silently ignored. */
const AgentsFile = type({ agents: { '[string]': Hash } }).onUndeclaredKey('reject');

/** An agent's name: lowercase letters, digits and dashes, so it's safe to write in a log line. */
const NAME = /^[a-z0-9-]{1,64}$/;

/** Reads the agents and their token hashes from the file at `path`. */
export async function readAgents(path: string): Promise<Result<Agents, AgentsFileUnreadable | AgentsInvalid>> {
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
    const file = AgentsFile(yaml);
    if (file instanceof type.errors) return Result.err(invalid(file.summary));
    const byHash = new Map<string, string>();
    const entries = Object.entries(file.agents);
    if (entries.length === 0) return Result.err(invalid('it must name at least one agent'));
    for (const [name, hash] of entries) {
      if (!NAME.test(name)) {
        return Result.err(invalid(`${JSON.stringify(name)} must be a name of lowercase letters, digits and dashes`));
      }
      const other = byHash.get(hash);
      // Two agents with one token couldn't be told apart, so their spending couldn't be either.
      if (other !== undefined) return Result.err(invalid(`${other} and ${name} have the same token`));
      byHash.set(hash, name);
    }
    const agents: Agents = { named: (token) => (token === undefined ? undefined : byHash.get(sha256(token))) };
    return Result.ok(agents);
  });
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}
