// pr-feedback.log stays under 1 MB: a full one becomes a dated copy, copies go after 14 days, and a process that runs
// on (the watcher) follows a rename made by another.
import { chmod, mkdir, readdir, readFile, rename, utimes, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { describe, expect, test } from 'vitest';
import { createLogger } from '../src/log.ts';
import { ROTATE_AT_BYTES } from '../src/log-file.ts';
import { pr, stateFile } from './harness.ts';

const sharedLog = () => stateFile('pr-feedback.log');

/** The names in pr-feedback's folder that are copies of the shared log, e.g. `pr-feedback.2026-12-21T15-04-05Z.log`. */
async function copies(): Promise<string[]> {
  const names = await readdir(dirname(sharedLog()));
  return names.filter((name) => /^pr-feedback\..+\.log$/u.test(name)).toSorted();
}

/** Writes a shared log of `bytes` lines that pr-feedback didn't write, so they're easy to tell apart. */
async function fullLog(bytes = ROTATE_AT_BYTES): Promise<string> {
  await mkdir(dirname(sharedLog()), { recursive: true });
  const text = '{"msg":"an older line"}\n'.repeat(Math.ceil(bytes / 24));
  await writeFile(sharedLog(), text, { mode: 0o600 });
  return text;
}

/** Sets a file's last-written time to `days` ago. */
async function writtenDaysAgo(path: string, days: number): Promise<void> {
  const seconds = Temporal.Now.instant().subtract({ hours: days * 24 }).epochMilliseconds / 1000;
  await utimes(path, seconds, seconds);
}

describe('the shared log file', () => {
  test('under 1 MB, gets new lines added', async () => {
    const before = await fullLog(ROTATE_AT_BYTES / 2);
    await pr('git', 'status');
    const after = await readFile(sharedLog(), 'utf8');
    expect(after.startsWith(before)).toBe(true);
    expect(after).toContain('Running git status');
    expect(await copies()).toEqual([]);
  });

  test('at 1 MB, is kept as a dated copy and a new one starts', async () => {
    const before = await fullLog();
    await pr('git', 'status');
    const [copy = '', ...others] = await copies();
    expect(others).toEqual([]);
    expect(copy).toMatch(/^pr-feedback\.\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d{3}Z\.log$/u);
    expect(await readFile(stateFile(copy), 'utf8')).toBe(before);
    const now = await readFile(sharedLog(), 'utf8');
    expect(now).toContain('Running git status');
    expect(now).not.toContain('an older line');
  });

  test('copies last written more than 14 days ago are deleted, newer ones kept', async () => {
    await fullLog(100);
    const old = stateFile('pr-feedback.2026-11-01T09-00-00Z.log');
    const recent = stateFile('pr-feedback.2026-12-10T09-00-00Z.log');
    for (const path of [old, recent]) await writeFile(path, 'a copy\n');
    await writtenDaysAgo(old, 15);
    await writtenDaysAgo(recent, 13);
    await pr('git', 'status');
    expect(await copies()).toEqual(['pr-feedback.2026-12-10T09-00-00Z.log']);
  });

  test('a process that runs on writes to the new file once another has renamed the old one', async () => {
    const log = createLogger(undefined);
    log.info('before the rename');
    await rename(sharedLog(), stateFile('pr-feedback.2026-12-21T09-00-00Z.log'));
    log.info('after the rename');
    expect(await readFile(stateFile('pr-feedback.2026-12-21T09-00-00Z.log'), 'utf8')).toContain('before the rename');
    const now = await readFile(sharedLog(), 'utf8');
    expect(now).toContain('after the rename');
    expect(now).not.toContain('before the rename');
  });

  test("when the new log file can't be opened, says so once and goes on writing to the one it has open", async () => {
    const leaks: Error[] = [];
    const onWarning = (warning: Error) => {
      leaks.push(warning);
    };
    process.on('warning', onWarning);
    try {
      const log = createLogger(undefined);
      log.info('before the rename');
      const copy = stateFile('pr-feedback.2026-12-21T09-00-00Z.log');
      await rename(sharedLog(), copy);
      // A folder where the log file should be: opening it fails each time.
      await mkdir(sharedLog());
      for (let line = 1; line <= 20; line += 1) log.info(`line ${line}`);
      // Node gives the leak warning, and sonic-boom the open error, a little later: let them arrive.
      await setImmediate();
      const text = await readFile(copy, 'utf8');
      expect(text).toContain('line 20');
      expect(text.match(/Couldn't open the new log file/gu)).toHaveLength(1);
      expect(leaks.map(({ name }) => name)).not.toContain('MaxListenersExceededWarning');
    } finally {
      process.off('warning', onWarning);
    }
  });

  test("when the full log can't be renamed, says so once in each run and goes on writing to it", async () => {
    await fullLog();
    const folder = dirname(sharedLog());
    await chmod(folder, 0o500);
    try {
      await pr('git', 'status');
      await pr('git', 'log');
    } finally {
      await chmod(folder, 0o700);
    }
    const now = await readFile(sharedLog(), 'utf8');
    expect(now).toContain('Running git log');
    expect(now.match(/Couldn't rename the full log file, so the log file may grow past 1 MB: EACCES/gu)).toHaveLength(
      2,
    );
  });
});
