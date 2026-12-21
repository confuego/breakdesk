// Keeps pr-feedback.log from growing without end. Many pr-feedback processes write it at once (the watcher, which can
// run for days, and each command you run), so no one process owns it. Before each line, the process writing it checks
// the file: once it has reached 1 MB, it renames it to a copy with the time in its name, e.g.
// `pr-feedback.2026-12-21T15-04-05.123Z.log`, and starts a new one. A process that finds the file was renamed by another
// opens the new one, so its lines go on reaching pr-feedback.log. Copies last written more than 14 days ago are deleted.
// pino-roll and rotating-file-stream were weighed and rejected: each counts only its own writes and renames on its own
// schedule, so with several processes the file outgrows the limit and the processes keep writing to different files.
import { fstatSync, readdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { pino, type DestinationStream } from 'pino';

/** The size at which pr-feedback.log is renamed and a new one started. */
export const ROTATE_AT_BYTES = 1024 * 1024;

/** How long a renamed copy is kept after its last line: 14 days, in hours, as an `Instant` has no calendar days. */
const KEEP_COPIES = Temporal.Duration.from({ hours: 14 * 24 });

/** pino's number for a warning. */
const warnLevel = 40;

/** Something that went wrong while keeping the file small: what was being done, the error, and what it leads to. */
type Problem = { doing: string; error: string; effect?: string };

/** A time as pino writes it in the log file, to the millisecond: `2026-12-21T15:04:05.123Z`. */
const logTime = (at: Temporal.Instant) => at.toString({ smallestUnit: 'millisecond' });

/**
 * A pino destination that appends to `path`, readable only by you, and keeps it under 1 MB with dated copies beside
 * it, as described at the top of this file. A problem with the copies (a rename or delete refused) is written to the
 * log as a warning, and the line still goes to the file the process has open.
 */
export function rotatingFile(path: string): DestinationStream {
  const file = pino.destination({ dest: path, sync: true, mode: 0o600 });
  let first = true;
  // After a reopen fails, the process keeps writing to the file it has open, and doesn't try again in this run. Each
  // try leaves sonic-boom waiting to close the old file, so many tries would close it many times, and by then its file
  // number may belong to another file.
  let canReopen = true;
  // Each kind of problem is logged once a run, so one that lasts (a folder you can't write to) doesn't fill the log.
  const reported = new Set<string>();
  const report = (problems: Problem[]) => {
    const unreported = problems.filter((problem) => !reported.has(problem.doing));
    for (const { doing, error, effect = 'the log file may grow past 1 MB' } of unreported) {
      reported.add(doing);
      const msg = `Couldn't ${doing}, so ${effect}: ${error}`;
      file.write(`${JSON.stringify({ level: warnLevel, time: logTime(Temporal.Now.instant()), msg })}\n`);
    }
  };
  // sonic-boom also sends a failed open as an 'error' event, just after `reopen` throws. pino's own listener passes on
  // every error but EPIPE, and an error nobody handles ends the process. A failed open was already logged when it threw;
  // a failed close (of the old file, after a reopen) or write is logged here. A write warning goes to the same file, so
  // it may be lost too (a full disk), but the process goes on.
  file.on('error', (err: Error) => {
    const syscall = 'syscall' in err ? err.syscall : undefined;
    if (syscall === 'open') return;
    report([
      syscall === 'close'
        ? { doing: 'close the old log file', error: err.message, effect: 'it stays open until the process ends' }
        : { doing: 'write to the log file', error: err.message, effect: 'some lines may be missing from it' },
    ]);
  });
  return {
    write(line: string) {
      const problems = keepCurrent(file, path, { first, canReopen });
      first = false;
      if (problems.some(({ doing }) => doing === reopenStep)) canReopen = false;
      report(problems);
      file.write(line);
    },
  };
}

type OpenFile = ReturnType<typeof pino.destination>;

/** What `keepCurrent` says it was doing when opening the new log file failed. */
const reopenStep = 'open the new log file';

/**
 * Before a line is written: renames `path` once it has reached `ROTATE_AT_BYTES`, opens `path` again if it isn't the
 * file this process has open (renamed or deleted by any process), and deletes old copies after a rename or when the
 * process writes its first line. Opens nothing when `canReopen` is false. Returns what went wrong, for the log.
 */
function keepCurrent(file: OpenFile, path: string, run: { first: boolean; canReopen: boolean }): Problem[] {
  const problems: Problem[] = [];
  const attempt = <T>(doing: string, call: () => T) => tryFs(problems, doing, call);
  const onDisk = attempt('check the log file', () => statSync(path, { throwIfNoEntry: false }));
  const full = onDisk !== undefined && onDisk.size >= ROTATE_AT_BYTES;
  // Another process may rename it between the check and here: the file is then gone (ENOENT), which is what we want.
  if (full) {
    attempt('rename the full log file', () => {
      renameSync(path, copyPath(path, Temporal.Now.instant()));
    });
  }
  const now = attempt('check the log file', () => statSync(path, { throwIfNoEntry: false }));
  // SonicBoom's types leave out `fd`, the file it has open, which it sets in `openFile` (sonic-boom/index.js).
  const fd = 'fd' in file && typeof file.fd === 'number' ? file.fd : undefined;
  const open = fd === undefined ? undefined : attempt('check the open log file', () => fstatSync(fd));
  if (run.canReopen && (now === undefined || open === undefined || now.ino !== open.ino)) {
    attempt(reopenStep, () => {
      file.reopen();
    });
  }
  if (full || run.first) deleteOldCopies(path, attempt);
  return problems;
}

/** The name of a copy of `path` renamed at `at`: `pr-feedback.log` becomes `pr-feedback.<at>.log`, with `-` for `:`. */
function copyPath(path: string, at: Temporal.Instant): string {
  const ext = extname(path);
  return join(dirname(path), `${basename(path, ext)}.${logTime(at).replaceAll(':', '-')}${ext}`);
}

/** Deletes the copies of `path` (see `copyPath`) last written more than `KEEP_COPIES` ago. */
function deleteOldCopies(path: string, attempt: <T>(doing: string, call: () => T) => T | undefined): void {
  const ext = extname(path);
  const prefix = `${basename(path, ext)}.`;
  const oldest = Temporal.Now.instant().subtract(KEEP_COPIES).epochMilliseconds;
  for (const name of attempt('list the old log files', () => readdirSync(dirname(path))) ?? []) {
    if (!name.startsWith(prefix) || !name.endsWith(ext) || name === basename(path)) continue;
    const copy = join(dirname(path), name);
    const written = attempt('check an old log file', () => statSync(copy, { throwIfNoEntry: false }));
    if (written !== undefined && written.mtimeMs < oldest) {
      attempt('delete an old log file', () => {
        unlinkSync(copy);
      });
    }
  }
}

/**
 * Runs a file call. A file that's gone (another process renamed or deleted it first) gives `undefined`; any other
 * failure is added to `problems` and gives `undefined`, so logging goes on.
 */
function tryFs<T>(problems: Problem[], doing: string, call: () => T): T | undefined {
  try {
    return call();
  } catch (err) {
    if (!(err instanceof Error && 'code' in err && err.code === 'ENOENT')) {
      problems.push({ doing, error: err instanceof Error ? err.message : String(err) });
    }
    return undefined;
  }
}
