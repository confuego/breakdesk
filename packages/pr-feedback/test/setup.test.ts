// `pr-feedback setup`: typed into as a person would, against the fake GitHub, where the app is installed on `repo`.
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { http, HttpResponse } from 'msw';
import { describe, expect, test, vi } from 'vitest';
import { dir, github, key, keyPath, pr, repo, settingsPath, willAnswer, writeSettings } from './harness.ts';

const question = {
  repo: 'Which repo should the bot work on?',
  hasApp: 'Do you already have a GitHub App for the bot?',
  name: "The app's name",
  appId: 'Its App ID',
  key: 'The path to its private key',
};

type Answers = { name?: string; appId?: string; key?: string; hasApp?: 'y' | 'n' };

/**
 * Answers every question, accepting the suggested repo. `hasApp` is the key pressed when asked about an app; setup
 * only asks that when no bot is set up for the repo.
 */
const answerAll = ({ name = 'example-bot', appId = '123', key: path = keyPath, hasApp }: Answers = {}) => {
  willAnswer(
    [question.repo, key.enter],
    ...(hasApp === undefined ? [] : [[question.hasApp, hasApp] satisfies [string, string]]),
    [question.name, `${name}${key.enter}`],
    [question.appId, `${appId}${key.enter}`],
    [question.key, `${path}${key.enter}`],
  );
};

const savedSettings = async (): Promise<unknown> => JSON.parse(await readFile(settingsPath, 'utf8'));

describe('connecting an app', () => {
  test('checks the app can work on the repo, then saves it', async () => {
    const fresh = join(dir, `fresh-${crypto.randomUUID()}`, 'config.json');
    vi.stubEnv('PR_FEEDBACK_CONFIG', fresh);
    answerAll({ hasApp: 'y' });
    const { stdout, exitCode } = await pr('setup');
    expect(exitCode).toBe(0);
    expect(stdout).toContain(`example-bot can work on ${repo} as example-bot[bot]`);
    expect(stdout).toContain(`Saved to ${fresh}`);
    expect(JSON.parse(await readFile(fresh, 'utf8'))).toEqual({
      bots: [{ name: 'example-bot', appId: '123', privateKeyPath: keyPath, repos: [repo] }],
    });
  });

  test("suggests the current bot's answers, so pressing Enter keeps them", async () => {
    willAnswer(
      [question.repo, key.enter],
      [question.name, key.enter],
      [question.appId, key.enter],
      [question.key, key.enter],
    );
    const { exitCode } = await pr('setup');
    expect(exitCode).toBe(0);
    expect(await savedSettings()).toEqual({
      bots: [{ name: 'example-bot', appId: '123', privateKeyPath: keyPath, repos: [repo] }],
    });
  });

  test('a new bot takes the repo over; the old one keeps its other repos', async () => {
    await writeSettings({
      bots: [{ name: 'old-bot', appId: '9', privateKeyPath: keyPath, repos: [repo, 'example-owner/other'] }],
    });
    answerAll({ name: 'new-bot' });
    const { exitCode } = await pr('setup');
    expect(exitCode).toBe(0);
    expect(await savedSettings()).toEqual({
      bots: [
        { name: 'old-bot', appId: '9', privateKeyPath: keyPath, repos: ['example-owner/other'] },
        { name: 'new-bot', appId: '123', privateKeyPath: keyPath, repos: [repo] },
      ],
    });
  });
});

describe('without a GitHub App yet', () => {
  test('setup shows how to create one, then carries on with its questions', async () => {
    const fresh = join(dir, `fresh-${crypto.randomUUID()}`, 'config.json');
    vi.stubEnv('PR_FEEDBACK_CONFIG', fresh);
    answerAll({ hasApp: 'n' });
    const { stdout, exitCode } = await pr('setup');
    expect(exitCode).toBe(0);
    const links = [...stdout.matchAll(/https:\/\/github\.com\/\S*settings\/apps\/new\S*/gu)].map(
      ([link]) => new URL(link),
    );
    expect(links.map((link) => link.pathname)).toEqual([
      '/settings/apps/new',
      '/organizations/example-owner/settings/apps/new',
    ]);
    // The app asks for no more than this, so a stolen key can do no more either.
    for (const link of links) {
      expect(Object.fromEntries(link.searchParams)).toEqual({
        name: 'example-owner-bot',
        url: `https://github.com/${repo}`,
        public: 'false',
        webhook_active: 'false',
        contents: 'write',
        pull_requests: 'write',
      });
    }
    expect(stdout).toContain('⚠️ You need a GitHub App first');
    expect(stdout).toContain('⚠️ Anyone who has this key can act as the bot');
    expect(stdout).toContain(`mv -i <the downloaded file> ${dirname(fresh)}/`);
    expect(stdout).toContain(`pick ${repo}`);
    expect(stdout).toContain(`Saved to ${fresh}`);
  });

  test('no name is suggested when it would be longer than GitHub allows', async () => {
    const owner = 'an-owner-with-a-very-long-account-name';
    willAnswer([question.repo, `${owner}/app${key.enter}`], [question.hasApp, 'n'], [question.name, key.ctrlC]);
    const { stdout } = await pr('setup');
    expect(stdout).toContain(`/organizations/${owner}/settings/apps/new`);
    expect(stdout).not.toContain('name=');
  });

  test("the steps aren't shown to someone who has an app", async () => {
    vi.stubEnv('PR_FEEDBACK_CONFIG', join(dir, `fresh-${crypto.randomUUID()}`, 'config.json'));
    answerAll({ hasApp: 'y' });
    const { stdout, exitCode } = await pr('setup');
    expect(exitCode).toBe(0);
    expect(stdout).not.toContain('You need a GitHub App first');
  });
});

describe('nothing is saved', () => {
  test('when the app is not installed on the repo, and it says where to install it', async () => {
    willAnswer(
      [question.repo, `example-owner/elsewhere${key.enter}`],
      [question.hasApp, 'y'],
      [question.name, `example-bot${key.enter}`],
      [question.appId, `123${key.enter}`],
      [question.key, `${keyPath}${key.enter}`],
    );
    const before = await readFile(settingsPath, 'utf8');
    const { stdout, exitCode } = await pr('setup');
    expect(exitCode).toBe(1);
    expect(stdout).toContain("example-bot isn't installed on example-owner/elsewhere");
    expect(stdout).toContain('https://github.com/apps/example-bot/installations/new');
    expect(await readFile(settingsPath, 'utf8')).toBe(before);
  });

  test.for([
    { has: { contents: 'write', pull_requests: 'read' }, missing: 'Pull requests' },
    { has: { contents: 'read', pull_requests: 'write' }, missing: 'Contents' },
    // Every app can read a repo's name and description (metadata), so this is an app with nothing the bot needs.
    { has: { metadata: 'read' }, missing: 'Contents and Pull requests' },
  ])('when the app needs permission for $missing, and it says how to give it', async ({ has, missing }) => {
    const installationUrl = 'https://github.com/settings/installations/1001';
    github.use(
      http.get('https://api.github.com/repos/:owner/:repo/installation', () =>
        HttpResponse.json({ id: 1001, html_url: installationUrl, permissions: has }),
      ),
    );
    answerAll({ name: 'new-bot' });
    const before = await readFile(settingsPath, 'utf8');
    const { stdout, exitCode } = await pr('setup');
    expect(exitCode).toBe(1);
    expect(stdout).toContain(`new-bot needs "Read and write" permission for ${missing} on ${repo}`);
    expect(stdout).toContain('https://github.com/settings/apps/new-bot.');
    expect(stdout).toContain(`set ${missing} to`);
    expect(stdout).toContain(installationUrl);
    expect(await readFile(settingsPath, 'utf8')).toBe(before);
  });

  test("when the private key can't be read", async () => {
    answerAll({ key: join(dir, 'missing.pem') });
    const before = await readFile(settingsPath, 'utf8');
    const { stdout, exitCode } = await pr('setup');
    expect(exitCode).toBe(1);
    expect(stdout).toContain('missing.pem');
    expect(await readFile(settingsPath, 'utf8')).toBe(before);
  });

  test("when the settings file is broken; it's left for you to fix", async () => {
    await writeSettings('{ not json');
    answerAll({ hasApp: 'y' });
    const { stdout, exitCode } = await pr('setup');
    expect(exitCode).toBe(1);
    expect(stdout).toContain('is not valid JSON');
    expect(await readFile(settingsPath, 'utf8')).toBe('{ not json');
  });

  test('when you press Ctrl+C', async () => {
    willAnswer([question.repo, key.ctrlC]);
    const before = await readFile(settingsPath, 'utf8');
    const { stdout, exitCode } = await pr('setup');
    expect(exitCode).toBe(1);
    expect(stdout).toContain('Setup cancelled; nothing was saved.');
    expect(await readFile(settingsPath, 'utf8')).toBe(before);
  });
});

test('a wrong answer is refused, and the question asked again', async () => {
  willAnswer(
    [question.repo, key.enter],
    [question.name, `example-bot${key.enter}`],
    [question.appId, `abc${key.enter}`],
    ['Expected a number', `${key.backspace.repeat(3)}123${key.enter}`],
    [question.key, `${keyPath}${key.enter}`],
  );
  const { exitCode } = await pr('setup');
  expect(exitCode).toBe(0);
  expect(await savedSettings()).toMatchObject({ bots: [{ appId: '123' }] });
});
