// What pr-feedback logs: each step on stderr (as much as PR_FEEDBACK_LOG asks for), and a log file that keeps
// them, never with the bot's token.
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { botToken, dir, pr, repo } from './harness.ts';

const workingAs = `pr-feedback: Working on ${repo} as example-bot[bot]\n`;

/** The log file's entries, as pino wrote them. */
async function logFile(): Promise<{ level: number; msg: string; time: string }[]> {
  const text = await readFile(join(process.env['XDG_STATE_HOME'] ?? '', 'pr-feedback', 'pr-feedback.log'), 'utf8');
  return text
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line));
}

describe('on stderr', () => {
  test('each step shows by default', async () => {
    const { stderr } = await pr('git', 'status');
    expect(stderr).toBe(`${workingAs}pr-feedback: Running git status as example-bot[bot]\n`);
  });

  test('on a terminal, steps are grey and warnings yellow, so results stand out', async () => {
    vi.stubEnv('FAKE_TERMINAL', '1');
    vi.stubEnv('PR_FEEDBACK_LOG', 'loud');
    const { stderr } = await pr('git', 'status');
    const [warning, ...steps] = stderr.split('\n');
    expect(warning).toBe(
      '\u001b[33mpr-feedback: warning: PR_FEEDBACK_LOG is "loud", so using info: it can be debug, info, warn or ' +
        'error\u001b[39m',
    );
    expect(steps).toEqual([
      `\u001b[90m${workingAs.trim()}\u001b[39m`,
      '\u001b[90mpr-feedback: Running git status as example-bot[bot]\u001b[39m',
      '',
    ]);
  });

  test('errors are red on a terminal', async () => {
    vi.stubEnv('FAKE_TERMINAL', '1');
    vi.stubEnv('PR_FEEDBACK_CONFIG', join(dir, 'missing.json'));
    const { stderr } = await pr('token');
    const red = '\u001b[31mpr-feedback: No settings file at ';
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
    expect(stderr).toMatch(/^pr-feedback: No settings file at .*missing\.json\nRun `pnpm pr-feedback setup`/);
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
      /^pr-feedback: warning: PR_FEEDBACK_LOG is "loud", so using info: it can be debug, info, warn or error\n/,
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
    expect(entries.map(({ level, msg }) => ({ level, msg: msg.split('\n')[0] }))).toEqual([
      { level: 30, msg: `Working on ${repo} as example-bot[bot]` },
      { level: 30, msg: 'Running git status as example-bot[bot]' },
      { level: 50, msg: expect.stringMatching(/^No settings file at /) },
    ]);
    for (const { time } of entries) expect(time).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    const path = join(process.env['XDG_STATE_HOME'] ?? '', 'pr-feedback', 'pr-feedback.log');
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  test("never holds the bot's token, even at debug", async () => {
    vi.stubEnv('PR_FEEDBACK_LOG', 'debug');
    const { stdout, stderr } = await pr('token');
    expect(stdout).toBe(botToken);
    const file = await readFile(join(process.env['XDG_STATE_HOME'] ?? '', 'pr-feedback', 'pr-feedback.log'), 'utf8');
    expect(file).not.toContain(botToken);
    expect(stderr).not.toContain(botToken);
  });
});
