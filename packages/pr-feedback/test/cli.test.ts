// Black-box tests of the pr-feedback command line: each runs the real commands through createProgram() against
// the harness's fake GitHub and fake programs.
import { http, HttpResponse } from 'msw';
import { join } from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { botToken, dir, github, keyPath, pr, repo, writeSettings } from './harness.ts';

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
      expect.stringMatching(/^credential\.https:\/\/github\.com\.helper=!.*\$PR_FEEDBACK_TOKEN/u),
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
  // Each case: the situation, what sets it up, and the message pr-feedback should print.
  test.each<[string, () => unknown, RegExp]>([
    [
      'no settings file',
      () => vi.stubEnv('PR_FEEDBACK_CONFIG', join(dir, 'missing.json')),
      /No settings file at .*\nRun `pnpm pr-feedback setup` to connect a bot to this repo\./u,
    ],
    [
      'settings that are not JSON',
      async () => writeSettings('{'),
      /is not valid JSON.*\nFix .*, or delete it and run `pnpm pr-feedback setup`\./u,
    ],
    [
      'settings that fail validation',
      async () => writeSettings({ bots: [{ name: 'Not A Slug' }] }),
      /bots\[0\]\.name/u,
    ],
    [
      'no bot for the repo',
      () => vi.stubEnv('PR_FEEDBACK_REPO', 'someone-else/other-repo'),
      /No bot in the settings file works on someone-else\/other-repo\nRun `pnpm pr-feedback setup`/u,
    ],
    [
      'an origin that is not on GitHub',
      () => {
        vi.stubEnv('PR_FEEDBACK_REPO', '');
        vi.stubEnv('FAKE_ORIGIN', 'https://gitlab.com/a/b.git');
      },
      /origin isn't a GitHub repo/u,
    ],
    ['no origin remote at all', () => vi.stubEnv('PR_FEEDBACK_REPO', ''), /origin isn't a GitHub repo/u],
    [
      'a private key that cannot be read',
      async () =>
        writeSettings({
          bots: [{ name: 'example-bot', appId: '123', privateKeyPath: join(dir, 'missing.pem'), repos: [repo] }],
        }),
      /Can't read example-bot's private key.*\nRun `pnpm pr-feedback setup` to connect a bot to this repo\. It asks for the key's path\./u,
    ],
    [
      'an app not installed on the repo',
      async () =>
        writeSettings({
          bots: [
            { name: 'example-bot', appId: '123', privateKeyPath: keyPath, repos: ['example-owner/not-installed'] },
          ],
        }).then(() => vi.stubEnv('PR_FEEDBACK_REPO', 'example-owner/not-installed')),
      /example-bot isn't installed on example-owner\/not-installed\nInstall it at https:\/\/github\.com\/apps\/example-bot\/installations\/new, choosing example-owner\/not-installed\./u,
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
    expect(stderr).toMatch(/Couldn't get a token for example-bot on example-owner\/example-repo/u);
    expect(exitCode).toBe(1);
  });

  test('an unknown command is an error', async () => {
    const { stderr, exitCode } = await pr('nope');
    expect(stderr).toMatch(/unknown command 'nope'/u);
    expect(exitCode).toBe(1);
  });
});
