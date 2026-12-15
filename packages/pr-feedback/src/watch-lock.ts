// Keeps `pr-feedback watch` to one run per repo on this computer, whoever starts it: a Claude session, the
// pr-feedback-watch plugin or a person. Two would each report the same comment, because each keeps its own copy of
// what has been reported (watch.json) while it runs.
//
// The lock is an open SQLite transaction on an empty file. SQLite locks the file through the operating system, which
// lets go when the process ends, even if it crashed or was killed, so an old lock never has to be found and cleared.
// The file stays, sometimes with a `watch.lock-journal` beside it; neither means a watcher is running.
import { Result } from 'better-result';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WatcherAlreadyRunning, WatchLockFailed } from './errors.ts';
import { filesDir } from './log.ts';

/** SQLite's code for "another connection holds the lock" (SQLITE_BUSY). */
const BUSY = 5;

/** Where a repo's lock file is, e.g. `…/pr-feedback/example-owner/example-repo/watch.lock`. */
function watchLockPath(repo: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(filesDir(env), ...repo.split('/'), 'watch.lock');
}

/** Takes the lock for watching `repo`, until the returned `release` is called or the process ends. */
export async function lockWatching(
  repo: string,
): Promise<Result<{ release: () => void }, WatcherAlreadyRunning | WatchLockFailed>> {
  const path = watchLockPath(repo);
  return Result.tryPromise({
    try: async () => {
      await mkdir(dirname(path), { recursive: true });
      const file = new DatabaseSync(path);
      try {
        file.exec('BEGIN EXCLUSIVE');
      } catch (error) {
        file.close();
        throw error;
      }
      return {
        release: () => {
          file.close();
        },
      };
    },
    catch: (cause) =>
      isBusy(cause)
        ? new WatcherAlreadyRunning({
            repo,
            message: `Another pr-feedback watch is already running for ${repo} on this computer, so this one didn't start`,
          })
        : new WatchLockFailed({
            path,
            cause,
            message: `Couldn't check whether another watcher is running, using ${path}: ${String(cause)}`,
          }),
  });
}

function isBusy(error: unknown): boolean {
  return error instanceof Error && 'errcode' in error && error.errcode === BUSY;
}
