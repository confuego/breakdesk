// The log files of pull requests that were merged or closed, which cleanup deletes. Each pull request has its own log
// file (log.ts), and nothing else deletes it, so the folder would keep growing.
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { FinishedLog } from './cleanup-types.ts';
import { readFinished } from './finished.ts';
import type { BotSession } from './github-app.ts';
import { repoFilesDir } from './log.ts';

/** A pull request's log file, such as `pr-27.log`. Other files in the folder, such as `watch.lock`, aren't logs. */
const LOG_FILE = /^pr-(?<number>\d+)\.log$/u;

/**
 * The log files of this repo's pull requests that GitHub says were merged or closed. An open pull request's log is
 * left out, and so is one whose pull request GitHub didn't answer about (with a warning in the log), so the next
 * cleanup asks again. None when there's no log folder yet, or when it can't be read (with a warning): logs only
 * inform, so cleanup goes on without them.
 */
export async function finishedLogs(session: BotSession): Promise<FinishedLog[]> {
  const folder = repoFilesDir(session.repo);
  let names: string[];
  try {
    names = await readdir(folder);
  } catch (error) {
    // No folder means no pull request has logged anything yet, so there's nothing to delete and nothing to say.
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      session.log.warn({ err: error }, `Couldn't read the log folder ${folder}, so no logs were deleted`);
    }
    return [];
  }
  const logs = names.flatMap((name) => {
    const number = LOG_FILE.exec(name)?.groups?.['number'];
    return number === undefined ? [] : [{ path: join(folder, name), pullRequest: Number(number) }];
  });
  if (logs.length === 0) return [];
  session.log.info(`Checking which of ${logs.length} pull requests with a log file are finished`);
  const finished = await readFinished(
    session,
    logs.map(({ pullRequest }) => pullRequest),
  );
  const numbers = new Set(finished.map(({ number }) => number));
  return logs.filter(({ pullRequest }) => numbers.has(pullRequest)).toSorted((a, b) => a.pullRequest - b.pullRequest);
}
