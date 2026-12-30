// The shared log is one file per day, such as `pr-feedback.2026-12-30.log`, and files more than 14 days old are deleted.
// Many pr-feedback processes write it at once: the watcher, which can run for days, and each command you run. Each line
// is added to the file named after today, so every process moves to the new day's file by itself.
// pino-roll was weighed and rejected: it deletes old files only in a process that's running at midnight, so commands
// never would, and after the computer sleeps past midnight it can write to the wrong day's file.
import { appendFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { DestinationStream, Logger } from 'pino';

/** How many days a day's log is kept. */
const KEEP_DAYS = 14;

/** A day's log. The part in brackets is its date, such as `2026-12-30`. */
const DAY_LOG = /^pr-feedback\.(\d{4}-\d\d-\d\d)\.log$/u;

/** The one log file that pr-feedback wrote before it had one per day. */
const OLD_SHARED_LOG = 'pr-feedback.log';

/**
 * A pino destination that adds each line to today's log in `folder`, by this computer's date. The file is readable only
 * by you. On a run's first line, and on the first line of each new day, it also deletes the old logs.
 *
 * A failure never stops the run. A line that can't be written is lost, and `problems` gets one warning a run; the next
 * line is still tried. Logs that can't be deleted get one warning each time deleting is tried (on each run, and on each
 * new day), and the others are still deleted.
 */
export function dailyFile(folder: string, problems: Logger): DestinationStream {
  let lastDay: string | undefined;
  let saidLinesAreLost = false;
  return {
    write(line: string) {
      const today = Temporal.Now.plainDateISO();
      const day = today.toString();
      if (day !== lastDay) deleteOldLogs(folder, today, problems);
      lastDay = day;
      try {
        appendFileSync(join(folder, `pr-feedback.${day}.log`), line, { mode: 0o600 });
      } catch (err) {
        if (!saidLinesAreLost)
          problems.warn({ err }, `Couldn't write to the log file, so it misses lines: ${text(err)}`);
        saidLinesAreLost = true;
      }
    },
  };
}

/**
 * Deletes the logs in `folder` of days more than `KEEP_DAYS` before `today`, and the old shared log once its last line is
 * that old. A log that another process deletes first is skipped.
 */
function deleteOldLogs(folder: string, today: Temporal.PlainDate, problems: Logger): void {
  const oldest = today.subtract({ days: KEEP_DAYS }).toString();
  const failures: unknown[] = [];
  const attempt = (step: () => void) => {
    try {
      step();
    } catch (err) {
      failures.push(err);
    }
  };
  attempt(() => {
    for (const name of readdirSync(folder)) {
      // Each file is tried on its own, so the others are still deleted when one can't be.
      attempt(() => {
        const path = join(folder, name);
        const day = name === OLD_SHARED_LOG ? lastWritten(path) : DAY_LOG.exec(name)?.[1];
        // Dates written as year-month-day sort in the order of time, so they can be compared as text.
        if (day !== undefined && day < oldest) rmSync(path, { force: true });
      });
    }
  });
  const [err] = failures;
  if (err === undefined) return;
  // One warning for all of them, with the first one's reason, so a full folder can't fill the terminal.
  problems.warn({ err, failures: failures.length }, `Couldn't delete some old log files: ${text(err)}`);
}

/** The day a file was last written, such as `2026-12-30`, or undefined if it's gone. */
function lastWritten(path: string): string | undefined {
  const file = statSync(path, { throwIfNoEntry: false });
  if (file === undefined) return undefined;
  return Temporal.Instant.fromEpochMilliseconds(Math.floor(file.mtimeMs))
    .toZonedDateTimeISO(Temporal.Now.timeZoneId())
    .toPlainDate()
    .toString();
}

const text = (err: unknown): string => (err instanceof Error ? err.message : String(err));
