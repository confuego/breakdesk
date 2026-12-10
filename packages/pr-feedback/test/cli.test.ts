// Black-box tests of the pr-feedback command line. Each test runs the real commands through createProgram(),
// against a fake GitHub (msw answers at the HTTP level, so Octokit's real code runs) and fake `gh` and `git`
// programs first on PATH, which record the arguments and environment they were given.
import { type } from 'arktype';
import { CommanderError } from 'commander';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { generateKeyPairSync } from 'node:crypto';
import { chmod, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { createProgram } from '../src/cli.ts';

const botToken = 'ghs_bot_installation_token';
const repo = 'example-owner/example-repo';

// The fake GitHub: an app installed on `repo`, which gets a token, and its bot user.
const github = setupServer(
  http.get('https://api.github.com/repos/:owner/:repo/installation', ({ params }) =>
    `${String(params['owner'])}/${String(params['repo'])}` === repo
      ? HttpResponse.json({ id: 1001 })
      : HttpResponse.json({ message: 'Not Found' }, { status: 404 }),
  ),
  http.post('https://api.github.com/app/installations/1001/access_tokens', () =>
    HttpResponse.json(
      {
        token: botToken,
        expires_at: new Date(Date.now() + 3_600_000).toISOString(),
        permissions: { contents: 'write', pull_requests: 'write' },
        repository_selection: 'selected',
      },
      { status: 201 },
    ),
  ),
  http.get('https://api.github.com/users/:username', ({ params }) =>
    HttpResponse.json({ id: 4242, login: String(params['username']) }),
  ),
);

/** What a fake `gh` or `git` was called with. */
const Call = type({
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

let dir = '';
let settingsPath = '';
let keyPath = '';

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
afterAll(() => github.close());

beforeEach(async () => {
  settingsPath = join(dir, `settings-${crypto.randomUUID()}.json`);
  await writeSettings({ bots: [{ name: 'example-bot', appId: '123', privateKeyPath: keyPath, repos: [repo] }] });
  vi.stubEnv('PATH', `${dir}:${process.env['PATH'] ?? ''}`);
  vi.stubEnv('PR_FEEDBACK_CONFIG', settingsPath);
  vi.stubEnv('PR_FEEDBACK_REPO', repo);
  vi.stubEnv('FAKE_CALLS', join(dir, `calls-${crypto.randomUUID()}.jsonl`));
  vi.stubEnv('FAKE_ORIGIN', '');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  github.resetHandlers();
  process.exitCode = undefined;
});

async function writeSettings(settings: unknown): Promise<void> {
  await writeFile(settingsPath, typeof settings === 'string' ? settings : JSON.stringify(settings));
}

/** Runs `pr-feedback <argv>` and returns what it printed, its exit code, and the fake programs' calls. */
async function pr(...argv: string[]) {
  let stdout = '';
  let stderr = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    stdout += String(chunk);
    return true;
  });
  vi.spyOn(console, 'error').mockImplementation((message) => {
    stderr += `${String(message)}\n`;
  });
  process.exitCode = undefined;
  const program = createProgram()
    .exitOverride()
    .configureOutput({ writeErr: (message) => (stderr += message), writeOut: (message) => (stdout += message) });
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
    .map((line) => Call.assert(JSON.parse(line)));
  return { stdout, stderr, exitCode, calls };
}

describe('running gh and git as the bot', () => {
  test('gh gets the bot token, and its arguments untouched', async () => {
    const { exitCode, calls } = await pr('gh', 'pr', 'create', '--title', 'a title', '--draft');
    expect(exitCode).toBe(0);
    expect(calls).toEqual([
      { program: 'gh', args: ['pr', 'create', '--title', 'a title', '--draft'], env: { GH_TOKEN: botToken } },
    ]);
  });

  test("git gets the bot token through its own credential helper, never the person's", async () => {
    const { exitCode, calls } = await pr('git', 'push', '--force-with-lease', '-u', 'origin', 'a-branch');
    expect(exitCode).toBe(0);
    const [call] = calls;
    // `credential.helper=` first clears every helper from the person's git config, so theirs can't answer.
    expect(call?.args.slice(0, 4)).toEqual([
      '-c',
      'credential.helper=',
      '-c',
      expect.stringMatching(/^credential\.https:\/\/github\.com\.helper=!.*\$PR_FEEDBACK_TOKEN/),
    ]);
    expect(call?.args.slice(4)).toEqual(['push', '--force-with-lease', '-u', 'origin', 'a-branch']);
    expect(call?.env.PR_FEEDBACK_TOKEN).toBe(botToken);
    // The token never appears on the command line, where other processes could read it.
    expect(call?.args.join(' ')).not.toContain(botToken);
  });

  test('git commits are authored and committed by the bot user', async () => {
    const { calls } = await pr('git', 'commit', '-m', 'a message');
    expect(calls[0]?.env).toMatchObject({
      GIT_AUTHOR_NAME: 'example-bot[bot]',
      GIT_AUTHOR_EMAIL: '4242+example-bot[bot]@users.noreply.github.com',
      GIT_COMMITTER_NAME: 'example-bot[bot]',
    });
  });

  test('git --version reaches git instead of pr-feedback', async () => {
    const { calls } = await pr('git', '--version');
    expect(calls.map((call) => call.args.slice(4))).toEqual([['--version']]);
  });

  test('gh --help reaches gh instead of pr-feedback', async () => {
    const { calls } = await pr('gh', '--help');
    expect(calls.map((call) => call.args)).toEqual([['--help']]);
  });

  test('token prints the bot token', async () => {
    const { stdout, exitCode } = await pr('token');
    expect(exitCode).toBe(0);
    expect(stdout).toBe(botToken);
  });

  test('the repo comes from the origin remote when PR_FEEDBACK_REPO is not set', async () => {
    vi.stubEnv('PR_FEEDBACK_REPO', '');
    vi.stubEnv('FAKE_ORIGIN', `git@github.com:${repo}.git`);
    const { stdout, exitCode } = await pr('token');
    expect(exitCode).toBe(0);
    expect(stdout).toBe(botToken);
  });
});

describe('failures', () => {
  test.each([
    [
      'no settings file',
      async () => vi.stubEnv('PR_FEEDBACK_CONFIG', join(dir, 'missing.json')),
      /No settings file at/,
    ],
    ['settings that are not JSON', async () => writeSettings('{'), /is not valid JSON/],
    ['settings that fail validation', async () => writeSettings({ bots: [{ name: 'Not A Slug' }] }), /bots\[0\]\.name/],
    [
      'no bot for the repo',
      async () => vi.stubEnv('PR_FEEDBACK_REPO', 'someone-else/other-repo'),
      /No bot in the settings file works on someone-else\/other-repo/,
    ],
    [
      'an origin that is not on GitHub',
      async () => {
        vi.stubEnv('PR_FEEDBACK_REPO', '');
        vi.stubEnv('FAKE_ORIGIN', 'https://gitlab.com/a/b.git');
      },
      /origin isn't a GitHub repo/,
    ],
    ['no origin remote at all', async () => vi.stubEnv('PR_FEEDBACK_REPO', ''), /origin isn't a GitHub repo/],
    [
      'a private key that cannot be read',
      async () =>
        writeSettings({
          bots: [{ name: 'example-bot', appId: '123', privateKeyPath: join(dir, 'missing.pem'), repos: [repo] }],
        }),
      /Can't read example-bot's private key/,
    ],
    [
      'an app not installed on the repo',
      async () =>
        writeSettings({
          bots: [
            { name: 'example-bot', appId: '123', privateKeyPath: keyPath, repos: ['example-owner/not-installed'] },
          ],
        }).then(() => vi.stubEnv('PR_FEEDBACK_REPO', 'example-owner/not-installed')),
      /example-bot isn't installed on example-owner\/not-installed/,
    ],
  ])('%s: says why, exits 1, and runs nothing', async (_situation, arrange, message) => {
    await arrange();
    const { stderr, exitCode, calls } = await pr('git', 'push');
    expect(stderr).toMatch(message);
    expect(exitCode).toBe(1);
    expect(calls).toEqual([]);
  });

  test('GitHub refusing the token request is reported, not thrown', async () => {
    github.use(
      http.post('https://api.github.com/app/installations/1001/access_tokens', () =>
        HttpResponse.json({ message: 'Bad credentials' }, { status: 401 }),
      ),
    );
    const { stderr, exitCode } = await pr('token');
    expect(stderr).toMatch(/Couldn't get a token for example-bot on example-owner\/example-repo/);
    expect(exitCode).toBe(1);
  });

  test('an unknown command is an error', async () => {
    const { stderr, exitCode } = await pr('nope');
    expect(stderr).toMatch(/unknown command 'nope'/);
    expect(exitCode).toBe(1);
  });
});
