// Removes what finished pull requests leave behind in this clone: local branches and worktrees whose pull request
// was merged or closed, and whose branch is gone from GitHub. It covers the bot's branches and your own.
//
// It only deletes what GitHub already has: a branch goes only if its last commit is the pull request's last
// commit, so nothing that was never pushed is lost. A worktree with uncommitted changes, the folder you're in, and
// the branch checked out in it are kept and reported.
//
// It works in three steps, so the rules sit apart from git and GitHub. Read is in cleanup-read.ts:
//
//   read ──── Facts ────▶ decide ──── Action[] ────▶ act
//   git and GitHub;       the rules; no calls,        git: removes worktrees and deletes branches.
//   changes nothing       so tests can feed it facts  Skipped in a dry run, which only reports the actions.

import { Result } from 'better-result';
import {
  git,
  read,
  type BranchName,
  type CleanupError,
  type DetachedWorktree,
  type Facts,
  type GoneBranch,
  type PullRequest,
} from './cleanup-read.ts';
import type { GitCommandFailed } from './errors.ts';
import type { BotSession } from './github-app.ts';
import type { Logger } from './log.ts';

/** Why something is left alone. */
export type KeepReason =
  | { why: 'pull_request_open'; pullRequest: number }
  | { why: 'no_pull_request' }
  | { why: 'commits_not_in_pull_request' }
  | { why: 'check_failed'; pullRequest: number; error: string }
  | { why: 'checked_out' }
  | { why: 'uncommitted_changes' }
  | { why: 'commit_in_no_pull_request' }
  | { why: 'commit_not_on_github' };

/** One thing cleanup does, or decides not to do. */
export type Action =
  | { kind: 'removeWorktree'; path: string; pullRequest: number }
  | { kind: 'deleteBranch'; branch: BranchName; pullRequest: number }
  | { kind: 'keep'; name: string; reason: KeepReason };

/** Cleans up this clone (the current folder). With `dryRun`, returns what it would do and changes nothing. */
export async function cleanUp(
  session: BotSession,
  { dryRun }: { dryRun: boolean },
): Promise<Result<Action[], CleanupError>> {
  return Result.gen(async function* () {
    const actions = decide(yield* Result.await(read(session)));
    if (!dryRun) yield* Result.await(act(actions, session.log));
    return Result.ok(actions);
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
  return `Kept ${action.name}: ${explain(action.reason)}`;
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
  if (pullRequests === 'not_on_github') return keep(path, { why: 'commit_not_on_github' });
  const open = pullRequests.find((pull) => pull.state === 'open');
  const last = pullRequests[0];

  if (open !== undefined) return keep(path, { why: 'pull_request_open', pullRequest: open.number });
  if (last === undefined) return keep(path, { why: 'commit_in_no_pull_request' });
  if (!clean) return keep(path, { why: 'uncommitted_changes' });
  return [removeWorktree(path, last)];
}

function keep(name: string, reason: KeepReason): Action[] {
  return [{ kind: 'keep', name, reason }];
}

function removeWorktree(path: string, pullRequest: PullRequest): Action {
  return { kind: 'removeWorktree', path, pullRequest: pullRequest.number };
}

function deleteBranch(branch: BranchName, pullRequest: PullRequest): Action {
  return { kind: 'deleteBranch', branch, pullRequest: pullRequest.number };
}

// Act ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Carries out the actions in order, stopping at the first that fails, then tidies git's list of worktrees. */
async function act(actions: Action[], log: Logger): Promise<Result<void, GitCommandFailed>> {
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
    }
    yield* Result.await(git('.', ['worktree', 'prune']));
    return Result.ok();
  });
}
