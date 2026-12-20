// What every pr-feedback test runs against: a fake GitHub (msw answers at the HTTP level, so Octokit's real code
// runs), fake `gh` and `git` programs first on PATH that record the arguments and environment they were given, a
// throwaway private key and a settings file. Importing it registers the setup and clean-up hooks.
import { type } from 'arktype';
import { CommanderError } from 'commander';
import { http, HttpResponse } from 'msw';
import { graphql } from 'msw/graphql';
import { setupServer } from 'msw/node';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PassThrough, Writable } from 'node:stream';
import { afterAll, afterEach, beforeAll, beforeEach, vi } from 'vitest';
import { createProgram } from '../src/cli.ts';

export const botToken = 'ghs_bot_installation_token';
export const repo = 'example-owner/example-repo';

// The fake GitHub: an app installed on `repo`, which gets a token, and its bot user.
export const github = setupServer(
  http.get('https://api.github.com/repos/:owner/:repo/installation', ({ params }) =>
    `${String(params['owner'])}/${String(params['repo'])}` === repo
      ? HttpResponse.json({
          id: 1001,
          html_url: 'https://github.com/settings/installations/1001',
          permissions: { contents: 'write', pull_requests: 'write' },
        })
      : HttpResponse.json({ message: 'Not Found' }, { status: 404 }),
  ),
  http.post('https://api.github.com/app/installations/1001/access_tokens', () =>
    HttpResponse.json(
      {
        token: botToken,
        expires_at: Temporal.Now.instant().add({ hours: 1 }).toString(),
        permissions: { contents: 'write', pull_requests: 'write' },
        repository_selection: 'selected',
      },
      { status: 201 },
    ),
  ),
  http.get('https://api.github.com/users/:username', ({ params }) =>
    HttpResponse.json({ id: 4242, login: String(params['username']) }),
  ),
  // No access to event streams, as for most accounts. event-streams.test.ts turns them on.
  http.get('https://api.github.com/event-subscriptions', () =>
    HttpResponse.json({ message: 'Event subscriptions are not enabled for this account' }, { status: 403 }),
  ),
  // No CI or review status for any pull request. statuses.test.ts has some.
  graphql
    .link('https://api.github.com/graphql')
    .query('PullRequestStatuses', () => HttpResponse.json({ data: { repository: { pullRequests: { nodes: [] } } } })),
);

/** What a fake `gh` or `git` was called with. */
export const CallSchema = type({
  program: "'gh' | 'git'",
  args: 'string[]',
  env: {
    'GH_TOKEN?': 'string',
    'PR_FEEDBACK_TOKEN?': 'string',
    'GIT_AUTHOR_NAME?': 'string',
    'GIT_AUTHOR_EMAIL?': 'string',
    'GIT_COMMITTER_NAME?': 'string',
  },
});

// A fake program: `git remote get-url origin` answers with $FAKE_ORIGIN (what pr-feedback asks to find the
// repo); every other call is appended to $FAKE_CALLS as one JSON line.
const fakeProgram = (name: string) => `#!/bin/sh
if [ "$1 $2 $3" = "remote get-url origin" ]; then
  if [ -n "$FAKE_ORIGIN" ]; then echo "$FAKE_ORIGIN"; exit 0; fi
  echo "error: No such remote 'origin'" >&2; exit 2
fi
exec node -e '
  const keys = ["GH_TOKEN", "PR_FEEDBACK_TOKEN", "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME"];
  const env = Object.fromEntries(keys.filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]));
  require("node:fs").appendFileSync(process.env.FAKE_CALLS, JSON.stringify({ program: "${name}", args: process.argv.slice(1), env }) + "\\n");
' -- "$@"
`;

/** Keys to type into the setup screen, each once its question appears: [question, keys]. Reset before each test. */
let answers: [question: string, keys: string][] = [];
export function willAnswer(...pairs: [question: string, keys: string][]): void {
  answers = pairs;
}
/** This test's own state folder (XDG_STATE_HOME), set before each test. */
let stateHome = '';
/** A file in pr-feedback's state folder for this test, e.g. `stateFile('watch.json')`. */
export const stateFile = (...parts: string[]): string => join(stateHome, 'pr-feedback', ...parts);

export const key = { enter: '\r', ctrlC: '\u0003', backspace: '\u007F' };

export let dir = '';
export let settingsPath = '';
export let keyPath = '';

beforeAll(async () => {
  github.listen({ onUnhandledFrame: 'error' });
  dir = await mkdtemp(join(tmpdir(), 'pr-feedback-test-'));
  for (const name of ['gh', 'git']) {
    await writeFile(join(dir, name), fakeProgram(name));
    await chmod(join(dir, name), 0o755);
  }
  keyPath = join(dir, 'bot.pem');
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  await writeFile(keyPath, privateKey);
});
afterAll(() => {
  github.close();
});

beforeEach(async () => {
  answers = [];
  settingsPath = join(dir, `settings-${crypto.randomUUID()}.json`);
  await writeSettings({ bots: [{ name: 'example-bot', appId: '123', privateKeyPath: keyPath, repos: [repo] }] });
  vi.stubEnv('PATH', `${dir}:${process.env['PATH'] ?? ''}`);
  vi.stubEnv('PR_FEEDBACK_CONFIG', settingsPath);
  vi.stubEnv('PR_FEEDBACK_REPO', repo);
  vi.stubEnv('FAKE_CALLS', join(dir, `calls-${crypto.randomUUID()}.jsonl`));
  vi.stubEnv('FAKE_ORIGIN', '');
  // The log file goes in this test's own folder, never the real ~/.local/state.
  stateHome = join(dir, `state-${crypto.randomUUID()}`);
  vi.stubEnv('XDG_STATE_HOME', stateHome);
  vi.stubEnv('PR_FEEDBACK_LOG', undefined);
  // As if a person ran it, even when Claude runs the tests. worked-on.test.ts sets one.
  vi.stubEnv('CLAUDE_CODE_SESSION_ID', undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
  github.resetHandlers();
  process.exitCode = undefined;
});

export async function writeSettings(settings: unknown): Promise<void> {
  await writeFile(settingsPath, typeof settings === 'string' ? settings : JSON.stringify(settings));
}

/** Runs `pr-feedback <argv>` and returns what it printed, its exit code, and the fake programs' calls. */
export async function pr(...argv: string[]) {
  let stdout = '';
  let stderr = '';
  const input = new PassThrough();
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    stdout += String(chunk);
    // Type the next answer once its question is on screen; typed any sooner, the question before would take it.
    const next = answers[0];
    if (next !== undefined && String(chunk).includes(next[0])) {
      answers.shift();
      setImmediate(() => {
        input.write(next[1]);
      });
    }
    return true;
  });
  vi.spyOn(console, 'error').mockImplementation((message) => {
    stderr += `${String(message)}\n`;
  });
  process.exitCode = undefined;
  const stderrStream = new Writable({
    write(chunk, _encoding, done) {
      stderr += String(chunk);
      done();
    },
  });
  // A terminal when the test says so: on one, pr-feedback colours its stderr lines.
  Object.assign(stderrStream, { isTTY: process.env['FAKE_TERMINAL'] === '1' });
  const program = createProgram(input, stderrStream);
  // Commander copies these settings only to commands created after them, so set them on every command.
  const output = {
    writeErr: (message: string) => {
      stderr += message;
    },
    writeOut: (message: string) => {
      stdout += message;
    },
  };
  for (const command of [program, ...program.commands]) command.exitOverride().configureOutput(output);
  let exitCode = 0;
  try {
    await program.parseAsync(argv, { from: 'user' });
    exitCode = process.exitCode ?? 0;
  } catch (error) {
    if (!(error instanceof CommanderError)) throw error;
    exitCode = error.exitCode;
  }
  const log = await readFile(process.env['FAKE_CALLS'] ?? '', 'utf8').catch(() => '');
  const calls = log
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => CallSchema.assert(JSON.parse(line)));
  return { stdout, stderr, exitCode, calls };
}

/** Which Claude session worked on which branch, as pr-feedback saved it (see worked-on.ts). */
export function workedOn(): { branch: string; session: string }[] {
  const path = stateFile(...repo.split('/'), 'worked-on.db');
  if (!existsSync(path)) return [];
  const file = new DatabaseSync(path, { readOnly: true });
  try {
    const rows = file.prepare('SELECT branch, session_id AS session FROM worked_on ORDER BY branch, session_id').all();
    return type({ branch: 'string', session: 'string' })
      .array()
      .assert(rows.map((row) => ({ ...row })));
  } finally {
    file.close();
  }
}
