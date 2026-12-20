// Removes what finished pull requests leave behind in this clone: local branches and worktrees whose pull request
// was merged or closed, and whose branch is gone from GitHub. It covers the bot's branches and your own. It also deletes
// pr-feedback's own log file for each pull request that was merged or closed (finished-logs.ts).
//
// It only deletes what GitHub already has: a branch goes only if its last commit is the pull request's last
// commit, so nothing that was never pushed is lost. A worktree with uncommitted changes, the folder you're in, and
// the branch checked out in it are kept and reported.
//
// It works in three steps, so the rules sit apart from git and GitHub:
//
//   read ──── Facts ────▶ decide ──── Action[] ────▶ act
//   git and GitHub;       the rules; no calls,        git: removes worktrees and deletes branches; deletes logs.
//   changes nothing       so tests can feed it facts  Skipped in a dry run, which only reports the actions.
import { RequestError } from '@octokit/request-error';
import { rm } from 'node:fs/promises';
import { type } from 'arktype';
import { Result } from 'better-result';
import {
  CommitCheckFailed,
  GitCommandFailed,
  GitHubRequestFailed,
  LogNotDeleted,
  UnexpectedGitHubResponse,
} from './errors.ts';
import { finishedLogs } from './finished-logs.ts';
import { git, lines, listWorktrees, localBranches, worktreeState, type BranchName, type Sha } from './git.ts';
import type { BotSession } from './github-app.ts';
import type { Logger } from './log.ts';
import {
  type Action,
  type Cleaned,
  type CleanupError,
  type CleanupReport,
  type DetachedWorktree,
  type Facts,
  type GoneBranch,
  type KeepReason,
  type PullRequest,
  PullRequestSchema,
} from './cleanup-types.ts';

/** Cleans up this clone (the current folder). With `dryRun`, returns what it would do and changes nothing. */
export async function cleanUp(
  session: BotSession,
  { dryRun }: { dryRun: boolean },
): Promise<Result<Cleaned, CleanupError>> {
  return Result.gen(async function* () {
    const facts = yield* Result.await(read(session));
    const actions = decide(facts);
    if (!dryRun) yield* Result.await(act(actions, session.log));
    return Result.ok({ actions, onGitHub: facts.onGitHub });
  });
}

/** One action as a line for people, e.g. "Deleted branch feat/x (PR #12)" or, in a dry run, "Would delete ...". */
export function describe(action: Action, { dryRun }: { dryRun: boolean }): string {
  if (action.kind === 'removeWorktree') {
    return `${dryRun ? 'Would remove' : 'Removed'} worktree ${action.path} (PR #${action.pullRequest})`;
  }
  if (action.kind === 'deleteBranch') {
    return `${dryRun ? 'Would delete' : 'Deleted'} branch ${action.branch} (PR #${action.pullRequest})`;
  }
  if (action.kind === 'deleteLogs') {
    const numbers = action.logs.map(({ pullRequest }) => `#${pullRequest}`).join(', ');
    return `${dryRun ? 'Would delete' : 'Deleted'} the log files of finished pull requests ${numbers}`;
  }
  return `Kept ${action.name}: ${explain(action.reason)}`;
}

/** What cleanup did, for a program to read: what was removed, and what was kept and why. In a dry run, what would be. */
export function report({ actions, onGitHub }: Cleaned, { dryRun }: { dryRun: boolean }): CleanupReport {
  const removed: CleanupReport['removed'] = [];
  const kept: CleanupReport['kept'] = [];
  const deletedLogs: CleanupReport['deletedLogs'] = [];
  for (const action of actions) {
    const text = describe(action, { dryRun });
    if (action.kind === 'keep') kept.push({ text, pullRequests: action.pullRequests });
    else if (action.kind === 'deleteLogs') deletedLogs.push(...action.logs.map(({ pullRequest }) => pullRequest));
    else removed.push({ text, pullRequests: [action.pullRequest] });
  }
  return { removed, kept, onGitHub, deletedLogs };
}

/** The words for each reason to keep something. TypeScript checks every reason has them. */
const keptBecause: Record<Exclude<KeepReason['why'], 'pull_request_open' | 'check_failed'>, string> = {
  no_pull_request: 'no pull request was opened from it',
  commits_not_in_pull_request: "it has commits its pull request doesn't",
  checked_out: "it's checked out here; switch to another branch first",
  uncommitted_changes: 'its worktree has uncommitted changes',
  commit_in_no_pull_request: 'its commit is in no pull request',
  commit_not_on_github: "its commit isn't on GitHub; push it or remove the folder yourself",
};

function explain(reason: KeepReason): string {
  if (reason.why === 'pull_request_open') return `pull request #${reason.pullRequest} is still open`;
  if (reason.why === 'check_failed') return `couldn't check PR #${reason.pullRequest}'s commits: ${reason.error}`;
  return keptBecause[reason.why];
}

// Decide ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The rules: what to remove, delete or keep, given the facts. Calls nothing. */
export function decide(facts: Facts): Action[] {
  return [
    ...facts.goneBranches.flatMap((branch) => decideBranch(branch, facts.checkedOut)),
    ...facts.detachedWorktrees.flatMap(decideDetachedWorktree),
    ...decideLogs(facts.finishedLogs),
  ];
}

/**
 * A branch gone from GitHub. Finished means merged or closed, and containing the branch's last commit, so nothing
 * on the branch is lost. git won't delete a branch a worktree still uses, so a worktree with changes keeps both.
 */
function decideBranch({ name, pullRequests, unchecked, worktree }: GoneBranch, checkedOut: BranchName[]): Action[] {
  const all = [...pullRequests, ...unchecked.map(({ pullRequest }) => pullRequest)];
  const open = all.find((pull) => pull.state === 'open');
  const finished = pullRequests.find((pull) => pull.state === 'closed' && pull.hasTip);
  const failed = unchecked[0];
  const keep = keeping(all);

  if (open !== undefined) return keep(name, { why: 'pull_request_open', pullRequest: open.number });
  if (all.length === 0) return keep(name, { why: 'no_pull_request' });
  if (finished === undefined && failed !== undefined) {
    return keep(name, { why: 'check_failed', pullRequest: failed.pullRequest.number, error: failed.error });
  }
  if (finished === undefined) return keep(name, { why: 'commits_not_in_pull_request' });
  if (checkedOut.includes(name)) return keep(name, { why: 'checked_out' });
  if (worktree === undefined) return [deleteBranch(name, finished)];
  if (!worktree.clean) return keep(worktree.path, { why: 'uncommitted_changes' });
  return [removeWorktree(worktree.path, finished), deleteBranch(name, finished)];
}

/** A worktree on no branch: removed once every pull request containing its commit is finished. */
function decideDetachedWorktree({ worktree, pullRequests }: DetachedWorktree): Action[] {
  const { path, clean } = worktree;
  if (pullRequests === 'not_on_github') return keeping([])(path, { why: 'commit_not_on_github' });
  const open = pullRequests.find((pull) => pull.state === 'open');
  const last = pullRequests[0];
  const keep = keeping(pullRequests);

  if (open !== undefined) return keep(path, { why: 'pull_request_open', pullRequest: open.number });
  if (last === undefined) return keep(path, { why: 'commit_in_no_pull_request' });
  if (!clean) return keep(path, { why: 'uncommitted_changes' });
  return [removeWorktree(path, last)];
}

/** The finished pull requests' log files, all deleted in one action. None when there are none. */
function decideLogs(logs: Facts['finishedLogs']): Action[] {
  return logs.length === 0 ? [] : [{ kind: 'deleteLogs', logs }];
}

/** Makes the action that keeps something that was checked against `pullRequests`. */
function keeping(pullRequests: Pick<PullRequest, 'number'>[]) {
  return (name: string, reason: KeepReason): Action[] => [
    { kind: 'keep', name, reason, pullRequests: pullRequests.map(({ number }) => number) },
  ];
}

function removeWorktree(path: string, pullRequest: PullRequest): Action {
  return { kind: 'removeWorktree', path, pullRequest: pullRequest.number };
}

function deleteBranch(branch: BranchName, pullRequest: PullRequest): Action {
  return { kind: 'deleteBranch', branch, pullRequest: pullRequest.number };
}

// Act ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Carries out the actions in order, stopping at the first that fails, then tidies git's list of worktrees. */
async function act(actions: Action[], log: Logger): Promise<Result<void, GitCommandFailed | LogNotDeleted>> {
  return Result.gen(async function* () {
    for (const action of actions) {
      if (action.kind === 'removeWorktree') {
        log.info(`Removing worktree ${action.path} (PR #${action.pullRequest})`);
        yield* Result.await(git('.', ['worktree', 'remove', action.path]));
      }
      if (action.kind === 'deleteBranch') {
        log.info(`Deleting branch ${action.branch} (PR #${action.pullRequest})`);
        yield* Result.await(git('.', ['branch', '-D', action.branch]));
      }
      if (action.kind === 'deleteLogs') {
        log.info(`Deleting the log files of ${action.logs.length} finished pull requests`);
        for (const { path } of action.logs) yield* Result.await(deleteLog(path));
      }
    }
    yield* Result.await(git('.', ['worktree', 'prune']));
    return Result.ok();
  });
}

/** Deletes a log file. One that's gone already, such as one another cleanup deleted first, is fine. */
async function deleteLog(path: string): Promise<Result<void, LogNotDeleted>> {
  return Result.tryPromise({
    try: async () => rm(path, { force: true }),
    catch: (cause) =>
      new LogNotDeleted({
        path,
        cause,
        message: `Couldn't delete the log file ${path}: ${cause instanceof Error ? cause.message : String(cause)}`,
      }),
  });
}

// Read ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Gathers the facts. Fetches from GitHub, so deleted branches show as gone, but changes nothing else. */
async function read(session: BotSession): Promise<Result<Facts, CleanupError>> {
  const { log } = session;
  return Result.gen(async function* () {
    log.info('Fetching from origin, so branches deleted on GitHub show as gone');
    yield* Result.await(git('.', ['fetch', '--prune', 'origin']));
    const defaultBranch = yield* Result.await(defaultBranchOf(session));
    const here = (yield* Result.await(git('.', ['rev-parse', '--show-toplevel']))).trim();
    const branches = yield* Result.await(localBranches());
    const remoteBranches = lines(
      yield* Result.await(git('.', ['for-each-ref', '--format=%(refname:short)', 'refs/remotes/origin'])),
    );
    const [main, ...others] = yield* Result.await(listWorktrees());
    // The main worktree and the folder you're in can't be removed, so their branches stay too.
    const pinned = [main, ...others.filter((worktree) => worktree.path === here)];
    const removable = others.filter((worktree) => worktree.path !== here);
    const checkedOut = branches.filter((branch) => pinned.some((worktree) => worktree?.branch === branch.name));

    const isOnGitHub = ({ name }: { name: BranchName }) => remoteBranches.includes(`origin/${name}`);
    const goneBranches: GoneBranch[] = [];
    for (const branch of branches) {
      if (branch.name === defaultBranch || isOnGitHub(branch)) continue;
      log.info(`Checking ${branch.name}, which isn't on GitHub, against its pull requests`);
      const listed = removable.find((worktree) => worktree.branch === branch.name);
      const pullRequests = yield* Result.await(pullRequestsForBranch(session, branch.name));
      // Every check runs, even after one fails: a failed check keeps only its own branch, and says why.
      const [checked, failed] = await Result.partitionAsync(pullRequests.map((pull) => includes(pull, branch.tip)));
      goneBranches.push({
        ...branch,
        pullRequests: checked,
        unchecked: failed.map(({ pullRequest, message }) => ({ pullRequest, error: message })),
        worktree: listed === undefined ? undefined : yield* Result.await(worktreeState(listed.path)),
      });
    }

    const detachedWorktrees: DetachedWorktree[] = [];
    for (const listed of removable.filter((worktree) => worktree.branch === undefined)) {
      log.info(`Checking worktree ${listed.path}, which is on no branch, against its pull requests`);
      detachedWorktrees.push({
        worktree: yield* Result.await(worktreeState(listed.path)),
        pullRequests: yield* Result.await(pullRequestsForCommit(session, listed.head)),
      });
    }

    return Result.ok({
      checkedOut: checkedOut.map((branch) => branch.name),
      onGitHub: branches.filter((branch) => isOnGitHub(branch)).map((branch) => branch.name),
      goneBranches,
      detachedWorktrees,
      finishedLogs: await finishedLogs(session),
    });
  });
}

/**
 * Whether `pull`'s last commit is `commit` or comes after it. A closed pull request's branch is usually gone from
 * GitHub, so if its last commit isn't here, it's fetched from the pull request's own ref, `refs/pull/<n>/head`,
 * which GitHub keeps. If git fails (the commit can't be fetched), the error says which pull request it was.
 */
async function includes(
  pull: PullRequest,
  commit: Sha,
): Promise<Result<PullRequest & { hasTip: boolean }, CommitCheckFailed>> {
  if (pull.head === commit) return Result.ok({ ...pull, hasTip: true });
  const failed = (cause: GitCommandFailed) =>
    new CommitCheckFailed({ pullRequest: pull, cause, message: cause.message });
  // These checks read what git prints, not its exit code: simple-git counts a command as failed only when it also
  // prints an error, and `merge-base --is-ancestor` answers "no" silently.
  // `cat-file` failing isn't a failure: it means the commit isn't here yet, so it's fetched.
  if ((await git('.', ['cat-file', '-t', pull.head])).isErr()) {
    const fetched = await git('.', ['fetch', '--quiet', 'origin', `refs/pull/${pull.number}/head`]);
    if (fetched.isErr()) return Result.err(failed(fetched.error));
  }
  // The newest commit both have is `commit` itself exactly when the pull request contains it.
  return (await git('.', ['merge-base', commit, pull.head]))
    .map((shared) => ({ ...pull, hasTip: shared.trim() === commit }))
    .mapError(failed);
}

// GitHub ─────────────────────────────────────────────────────────────────────────────────────────────────────────

async function defaultBranchOf({ github, owner, name, repo }: BotSession): Promise<Result<string, CleanupError>> {
  return Result.tryPromise({
    try: async () => (await github.rest.repos.get({ owner, repo: name })).data.default_branch,
    catch: (cause) => new GitHubRequestFailed({ cause, message: `Couldn't read ${repo}'s default branch from GitHub` }),
  });
}

/** Every pull request opened from `branch`, open or not. */
async function pullRequestsForBranch(
  { github, owner, name }: BotSession,
  branch: BranchName,
): Promise<Result<PullRequest[], CleanupError>> {
  const pulls = await Result.tryPromise({
    try: async () =>
      (await github.rest.pulls.list({ owner, repo: name, state: 'all', head: `${owner}:${branch}`, per_page: 100 }))
        .data,
    catch: (cause) =>
      new GitHubRequestFailed({ cause, message: `Couldn't read the pull requests for ${branch} from GitHub` }),
  });
  return pulls.andThen((data) => checkedPullRequests(data, branch));
}

/** Every pull request that contains `commit`, or `'not_on_github'` if GitHub doesn't have the commit. */
async function pullRequestsForCommit(
  { github, owner, name }: BotSession,
  commit: string,
): Promise<Result<PullRequest[] | 'not_on_github', CleanupError>> {
  const pulls = await Result.tryPromise({
    try: async (): Promise<unknown> => {
      try {
        return (await github.rest.repos.listPullRequestsAssociatedWithCommit({ owner, repo: name, commit_sha: commit }))
          .data;
      } catch (error) {
        // GitHub answers 422 "No commit found for SHA" for a commit nobody pushed.
        if (error instanceof RequestError && error.status === 422) return 'not_on_github';
        throw error;
      }
    },
    catch: (cause) =>
      new GitHubRequestFailed({ cause, message: `Couldn't read the pull requests for ${commit} from GitHub` }),
  });
  return pulls.andThen((data): Result<PullRequest[] | 'not_on_github', UnexpectedGitHubResponse> =>
    data === 'not_on_github' ? Result.ok(data) : checkedPullRequests(data, commit),
  );
}

function checkedPullRequests(data: unknown, about: string): Result<PullRequest[], UnexpectedGitHubResponse> {
  const pulls = PullRequestSchema.array()(data);
  return pulls instanceof type.errors
    ? Result.err(
        new UnexpectedGitHubResponse({
          message: `GitHub's pull requests for ${about} weren't as expected: ${pulls.summary}`,
        }),
      )
    : Result.ok(pulls);
}
