// `pr-feedback setup`: typed into as a person would, against the fake GitHub, where the app is installed on `repo`.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { dir, key, keyPath, pr, repo, settingsPath, willAnswer, writeSettings } from './harness.ts';

const question = {
  repo: 'Which repo should the bot work on?',
  name: "The app's name",
  appId: 'Its App ID',
  key: 'The path to its private key',
};

/** Answers every question, accepting the suggested repo. */
const answerAll = ({ name = 'example-bot', appId = '123', key: path = keyPath } = {}) => {
  willAnswer(
    [question.repo, key.enter],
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
    answerAll();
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

describe('nothing is saved', () => {
  test('when the app is not installed on the repo, and it says where to install it', async () => {
    willAnswer(
      [question.repo, `example-owner/elsewhere${key.enter}`],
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
    answerAll();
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
