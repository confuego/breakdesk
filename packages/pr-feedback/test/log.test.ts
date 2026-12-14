// What pr-feedback logs: each step on stderr (as much as PR_FEEDBACK_LOG asks for), and a log file that keeps
// them, never with the bot's token.
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { type } from 'arktype';
import { describe, expect, test, vi } from 'vitest';
import { botToken, dir, pr, repo } from './harness.ts';

const workingAs = `pr-feedback: Working on ${repo} as example-bot[bot]\n`;

/** A log file's path: the shared one, or one pull request's, e.g. `example-owner/example-repo/pr-27.log`. */
const logAt = (...file: string[]) => join(process.env['XDG_STATE_HOME'] ?? '', 'pr-feedback', ...file);
const sharedLog = () => logAt('pr-feedback.log');

/** A log file's entries, as pino wrote them. */
/** One line of a log file, as pino writes it. */
const LogLine = type('string.json.parse').to({ level: 'number', msg: 'string', time: 'string' });

async function logFile(path = sharedLog()): Promise<(typeof LogLine.infer)[]> {
  const text = await readFile(path, 'utf8');
  return text
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => LogLine.assert(line));
}

/**
 * One line as a terminal shows it. Node's terminal codes: 1 bold, 22 not bold; 33 yellow, 90 grey, 39 back to normal.
 */
const line = (colour: number, icon: string, text: string) =>
  `\u001B[${colour}m${icon}\u001B[39m \u001B[1m\u001B[${colour}mpr-feedback:\u001B[39m\u001B[22m ` +
  `\u001B[${colour}m${text}\u001B[39m\n`;

describe('on stderr', () => {
  test('each step shows by default', async () => {
    const { stderr } = await pr('git', 'status');
    expect(stderr).toBe(`${workingAs}pr-feedback: Running git status as example-bot[bot]\n`);
  });

  test("on a terminal, each line has its level's icon and colour, and a bold pr-feedback:", async () => {
    vi.stubEnv('FAKE_TERMINAL', '1');
    vi.stubEnv('PR_FEEDBACK_LOG', 'loud');
    const { stderr } = await pr('git', 'status');
    expect(stderr).toBe(
      line(33, '⚠', 'warning: PR_FEEDBACK_LOG is "loud", so using info: it can be debug, info, warn or error') +
        line(90, '›', `Working on ${repo} as example-bot[bot]`) +
        line(90, '›', 'Running git status as example-bot[bot]'),
    );
  });

  test('errors are red, with a cross, on a terminal', async () => {
    vi.stubEnv('FAKE_TERMINAL', '1');
    vi.stubEnv('PR_FEEDBACK_CONFIG', join(dir, 'missing.json'));
    const { stderr } = await pr('token');
    const red =
      '\u001B[31m✖\u001B[39m \u001B[1m\u001B[31mpr-feedback:\u001B[39m\u001B[22m \u001B[31mNo settings file at ';
    expect(stderr.slice(0, red.length)).toBe(red);
  });

  test('PR_FEEDBACK_LOG=warn hides the steps', async () => {
    vi.stubEnv('PR_FEEDBACK_LOG', 'warn');
    const { stderr, exitCode } = await pr('git', 'status');
    expect({ stderr, exitCode }).toEqual({ stderr: '', exitCode: 0 });
  });

  test('errors show at every level', async () => {
    vi.stubEnv('PR_FEEDBACK_LOG', 'error');
    vi.stubEnv('PR_FEEDBACK_CONFIG', join(dir, 'missing.json'));
    const { stderr, exitCode } = await pr('token');
    expect(stderr).toMatch(/^pr-feedback: No settings file at .*missing\.json\nRun `pnpm pr-feedback setup`/u);
    expect(exitCode).toBe(1);
  });

  test('PR_FEEDBACK_LOG=debug adds detail, with each step its fields', async () => {
    vi.stubEnv('PR_FEEDBACK_LOG', 'debug');
    const { stderr } = await pr('git', 'push', 'origin', 'a-branch');
    expect(stderr).toContain("pr-feedback: Finding example-bot's installation on example-owner/example-repo\n");
    expect(stderr).toContain('pr-feedback: git arguments {"args":["push","origin","a-branch"]}\n');
  });

  test('an unknown PR_FEEDBACK_LOG is reported, and the steps still show', async () => {
    vi.stubEnv('PR_FEEDBACK_LOG', 'loud');
    const { stderr } = await pr('git', 'status');
    expect(stderr).toMatch(
      /^pr-feedback: warning: PR_FEEDBACK_LOG is "loud", so using info: it can be debug, info, warn or error\n/u,
    );
    expect(stderr).toContain(workingAs);
  });
});

describe('the log file', () => {
  test('keeps each step and error with its time, readable only by you, whatever stderr shows', async () => {
    vi.stubEnv('PR_FEEDBACK_LOG', 'error');
    await pr('git', 'status');
    vi.stubEnv('PR_FEEDBACK_CONFIG', join(dir, 'missing.json'));
    await pr('token');
    const entries = await logFile();
    const firstLines = entries.map(({ level, msg }) => ({ level, msg: msg.split('\n')[0] ?? '' }));
    expect(firstLines.slice(0, 2)).toEqual([
      { level: 30, msg: `Working on ${repo} as example-bot[bot]` },
      { level: 30, msg: 'Running git status as example-bot[bot]' },
    ]);
    expect(firstLines).toHaveLength(3);
    expect(firstLines[2]?.level).toBe(50);
    expect(firstLines[2]?.msg).toMatch(/^No settings file at /u);
    for (const { time } of entries) expect(time).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u);
    expect((await stat(sharedLog())).mode & 0o777).toBe(0o600);
  });

  test("never holds the bot's token, even at debug", async () => {
    vi.stubEnv('PR_FEEDBACK_LOG', 'debug');
    const { stdout, stderr } = await pr('token');
    expect(stdout).toBe(botToken);
    const file = await readFile(sharedLog(), 'utf8');
    expect(file).not.toContain(botToken);
    expect(stderr).not.toContain(botToken);
  });

  test("a run for one pull request writes to that pull request's own file, and nothing to the shared one", async () => {
    await pr('--pr', '27', 'git', 'status');
    await pr('--pr', '28', 'git', 'log');
    const [owner = '', name = ''] = repo.split('/');
    const messages = async (file: string) => (await logFile(logAt(owner, name, file))).map(({ msg }) => msg);
    expect(await messages('pr-27.log')).toEqual([
      `Working on ${repo} as example-bot[bot]`,
      'Running git status as example-bot[bot]',
    ]);
    expect(await messages('pr-28.log')).toContain('Running git log as example-bot[bot]');
    await expect(stat(sharedLog())).rejects.toThrow(/ENOENT/u);
  });
});
