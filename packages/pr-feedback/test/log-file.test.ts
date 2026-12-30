// The shared log: one file per day, each kept for 14 days. A process that runs on past midnight moves to the new day's
// file, and a log that can't be written or deleted never stops a run.
import { chmod, mkdir, readdir, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createLogger } from '../src/log.ts';
import { pr, sharedLog, stateFile } from './harness.ts';

/** The single log file that pr-feedback wrote before it had one per day. */
const oldSharedLog = () => stateFile('pr-feedback.log');

/** Writes files that pr-feedback didn't write. */
async function write(...paths: string[]): Promise<void> {
  await mkdir(dirname(sharedLog()), { recursive: true });
  for (const path of paths) await writeFile(path, '{"msg":"an older line"}\n');
}

/** The names in pr-feedback's folder that start with `pr-feedback.`, sorted. */
async function logs(): Promise<string[]> {
  const names = await readdir(dirname(sharedLog()));
  return names.filter((name) => name.startsWith('pr-feedback.')).toSorted();
}

/** Sets a file's last-written time to `days` ago. */
async function writtenDaysAgo(path: string, days: number): Promise<void> {
  const seconds = Temporal.Now.instant().subtract({ hours: days * 24 }).epochMilliseconds / 1000;
  await utimes(path, seconds, seconds);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the shared log', () => {
  test("each run adds its lines to today's file, and leaves yesterday's as it was", async () => {
    await write(sharedLog(1));
    await pr('git', 'status');
    await pr('git', 'log');
    const today = await readFile(sharedLog(), 'utf8');
    expect(today).toContain('Running git status');
    expect(today).toContain('Running git log');
    expect(await readFile(sharedLog(1), 'utf8')).toBe('{"msg":"an older line"}\n');
  });

  test("a process that runs on past midnight writes to the new day's file, and deletes the logs that are now old", async () => {
    await write(sharedLog(14));
    const [today, tomorrow] = [sharedLog(), sharedLog(-1)];
    const log = createLogger(undefined);
    log.info('before midnight');
    expect(await logs()).toContain(basename(sharedLog(14)));
    const old = basename(sharedLog(14));
    vi.spyOn(Temporal.Now, 'plainDateISO').mockReturnValue(Temporal.Now.plainDateISO().add({ days: 1 }));
    log.info('after midnight');
    expect(await readFile(today, 'utf8')).not.toContain('after midnight');
    expect(await readFile(tomorrow, 'utf8')).toContain('after midnight');
    expect((await stat(tomorrow)).mode & 0o777).toBe(0o600);
    expect(await logs()).not.toContain(old);
  });

  test('logs of days more than 14 days ago are deleted; newer ones and other files are kept', async () => {
    const others = ['pr-feedback.notes.log', 'pr-feedback.2020-01-01.log.gz'].map((name) => stateFile(name));
    await write(sharedLog(400), sharedLog(15), sharedLog(14), ...others);
    await pr('git', 'status');
    expect(await logs()).toEqual([sharedLog(14), sharedLog(), ...others].map((path) => basename(path)).toSorted());
  });

  test.each([
    { days: 16, kept: false },
    { days: 13, kept: true },
  ])('the old single log, last written $days days ago, is kept: $kept', async ({ days, kept }) => {
    await write(oldSharedLog());
    await writtenDaysAgo(oldSharedLog(), days);
    await pr('git', 'status');
    expect((await logs()).includes('pr-feedback.log')).toBe(kept);
  });

  test("when today's file can't be written, the run goes on and says so once", async () => {
    // A folder where the file should be.
    await mkdir(sharedLog(), { recursive: true });
    const { stderr, exitCode } = await pr('git', 'status');
    expect(exitCode).toBe(0);
    expect(stderr).toContain('Running git status');
    expect(stderr.match(/warning: Couldn't write to the log file, so it misses lines: EISDIR/gu)).toHaveLength(1);
  });

  test('PR_FEEDBACK_LOG=error still shows problems with the log file', async () => {
    vi.stubEnv('PR_FEEDBACK_LOG', 'error');
    // Folders where today's file and an old one should be.
    for (const path of [sharedLog(), sharedLog(15)]) await mkdir(path, { recursive: true });
    const { stderr } = await pr('git', 'status');
    expect(stderr).toContain("warning: Couldn't write to the log file");
    expect(stderr).toContain("warning: Couldn't delete some old log files");
    expect(stderr).not.toContain('Running git status');
  });

  test('once a file that could not be written can be, the lines that follow are kept', async () => {
    await write(sharedLog());
    await chmod(sharedLog(), 0o400);
    const log = createLogger(new PassThrough());
    log.info('while it is read-only');
    await chmod(sharedLog(), 0o600);
    log.info('once it is not');
    const text = await readFile(sharedLog(), 'utf8');
    expect(text).not.toContain('while it is read-only');
    expect(text).toContain('once it is not');
  });

  test("when an old log can't be deleted, the run says so and still writes its lines", async () => {
    await write(sharedLog(15), sharedLog());
    const folder = dirname(sharedLog());
    await chmod(folder, 0o500);
    try {
      const { stderr } = await pr('git', 'status');
      expect(stderr.match(/warning: Couldn't delete some old log files: EACCES/gu)).toHaveLength(1);
    } finally {
      await chmod(folder, 0o700);
    }
    expect(await readFile(sharedLog(), 'utf8')).toContain('Running git status');
  });

  test("when some old logs can't be deleted, the others still are, and there's one warning", async () => {
    // Folders with a log's name, which come before and after the real log in the list.
    const folders = [sharedLog(30), sharedLog(16)];
    await Promise.all(folders.map((path) => mkdir(path, { recursive: true })));
    await write(sharedLog(20));
    const { stderr, exitCode } = await pr('git', 'status');
    expect(exitCode).toBe(0);
    expect(stderr.match(/warning: Couldn't delete some old log files/gu)).toHaveLength(1);
    expect(await logs()).toEqual([...folders, sharedLog()].map((path) => basename(path)).toSorted());
  });
});
