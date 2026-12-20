// Remembers which Claude session worked on which pull request, so that bringing open pull requests up to date can leave
// alone, or ask about, the ones another session is in the middle of.
//
// It notes the branch, not the pull request's number: a branch is first pushed before its pull request is opened. A fork
// can have a branch with the same name, so whoever reads this must match it only to pull requests from the repo itself.
//
// The list is a SQLite file on this computer, `<owner>/<repo>/worked-on.db` in pr-feedback's state folder (see log.ts).
// Two sessions can write at the same moment, and SQLite makes one wait for the other. Nothing is noted when a person runs
// pr-feedback themselves: Claude Code sets $CLAUDE_CODE_SESSION_ID only for the commands it runs.
//
// A note can be wrong in one case: if someone else pushes from this clone, or another worktree of it, while this
// session's push is still running, their branch is noted for this session too. So a note alone must never be the reason
// to skip a safety check.
import { type } from 'arktype';
import { Result } from 'better-result';
import { mkdir, open } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WorkNotSaved, type GitCommandFailed } from './errors.ts';
import { BranchNameSchema, git, lines, type BranchName } from './git.ts';
import type { BotSession } from './github-app.ts';
import { filesDir } from './log.ts';

/** How long to wait for another session that is writing to the file. */
const BUSY_TIMEOUT_MS = 5_000;

/** What git writes in its own history of a remote branch (its reflog) when the change came from a push made here. */
const PUSHED = 'update by push';

const SessionIdSchema = type('string > 0');

/** The Claude session running this command, or undefined when a person runs it. */
function claudeSession(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const id = SessionIdSchema(env['CLAUDE_CODE_SESSION_ID']);
  return id instanceof type.errors ? undefined : id;
}

/**
 * Runs `push`, a git command that may push, then notes each branch it pushed. It compares the branches on origin before
 * and after, rather than reading the command's arguments, which can name a branch in many ways or not at all. A problem
 * with the note is only a warning, because the push itself has happened. Returns git's exit code. When a person runs it,
 * it runs `push` and notes nothing.
 */
export async function rememberPushes(session: BotSession, push: () => number): Promise<number> {
  if (claudeSession() === undefined) return push();
  const before = await originBranches();
  const exitCode = push();
  const pushed = await Result.gen(async function* () {
    const old = yield* before;
    const changed = [...(yield* Result.await(originBranches()))].filter(([branch, tip]) => old.get(branch) !== tip);
    const branches: BranchName[] = [];
    for (const [branch] of changed) {
      // A fetch in another session can change a branch at the same moment; git's history tells the two apart.
      const args = ['reflog', 'show', '-1', '--format=%gs', `refs/remotes/origin/${branch}`];
      if ((yield* Result.await(git('.', args))).trim() === PUSHED) branches.push(branch);
    }
    return Result.ok(branches);
  });
  if (pushed.isErr()) {
    session.log.warn(
      { err: pushed.error },
      `Couldn't tell which branches were pushed, so none are noted: ${pushed.error.message}`,
    );
    return exitCode;
  }
  for (const branch of pushed.value) await rememberBranch(session, branch);
  return exitCode;
}

/** Notes that this Claude session worked on `branch`. A problem is only a warning, as for `rememberPushes`. */
export async function rememberBranch({ repo, log }: BotSession, branch: BranchName): Promise<void> {
  const sessionId = claudeSession();
  if (sessionId === undefined) return;
  const saved = await save(repo, branch, sessionId);
  if (saved.isErr()) log.warn({ err: saved.error }, saved.error.message);
  else log.info(`Noted that this Claude session works on ${branch}`);
}

async function save(repo: string, branch: BranchName, sessionId: string): Promise<Result<void, WorkNotSaved>> {
  const path = join(filesDir(), ...repo.split('/'), 'worked-on.db');
  return Result.tryPromise({
    try: async () => {
      await mkdir(dirname(path), { recursive: true });
      // Only this user may read it, like the log files. SQLite would let everyone, so make the empty file first.
      await (await open(path, 'a', 0o600)).close();
      const file = new DatabaseSync(path, { timeout: BUSY_TIMEOUT_MS });
      try {
        file.exec(
          'CREATE TABLE IF NOT EXISTS worked_on ' +
            '(branch TEXT NOT NULL, session_id TEXT NOT NULL, last_worked_at TEXT NOT NULL, ' +
            'PRIMARY KEY (branch, session_id)) STRICT',
        );
        file
          .prepare('INSERT OR REPLACE INTO worked_on (branch, session_id, last_worked_at) VALUES (?, ?, ?)')
          .run(branch, sessionId, Temporal.Now.instant().toString());
      } finally {
        file.close();
      }
    },
    catch: (cause) =>
      new WorkNotSaved({
        path,
        cause,
        message: `Couldn't note in ${path} that this Claude session works on ${branch}: ${String(cause)}`,
      }),
  });
}

/** The branches on origin as this clone last saw them, and the commit each points at. Pushing updates them. */
async function originBranches(): Promise<Result<Map<BranchName, string>, GitCommandFailed>> {
  const args = ['for-each-ref', '--format=%(objectname) %(refname:strip=3)', 'refs/remotes/origin/'];
  return (await git('.', args)).map(
    (text) =>
      new Map(
        lines(text)
          .map((line): [BranchName, string] => {
            const space = line.indexOf(' ');
            return [BranchNameSchema.assert(line.slice(space + 1)), line.slice(0, space)];
          })
          // origin/HEAD isn't a branch: it points at the default one.
          .filter(([branch]) => branch !== 'HEAD'),
      ),
  );
}
