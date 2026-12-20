// The types cleanup works with: the facts it reads from git and GitHub, the actions it decides on, and the checks
// on what GitHub returns. Kept apart from cleanup.ts so that file holds only the steps.
import { type } from 'arktype';
import type { GitCommandFailed, GitHubRequestFailed, LogNotDeleted, UnexpectedGitHubResponse } from './errors.ts';
import { ShaSchema, type BranchName, type Sha, type Worktree } from './git.ts';

/** A pull request, as far as cleanup needs it. */
export const PullRequestSchema = type({ number: 'number', state: "'open' | 'closed'", head: { sha: ShaSchema } }).pipe(
  ({ number, state, head }) => ({ number, state, head: head.sha }),
);
export type PullRequest = typeof PullRequestSchema.infer;

/** Everything cleanup needs to know, read from git and GitHub. */
export type Facts = {
  /** Branches checked out in this folder or in the main worktree, which must stay. */
  checkedOut: BranchName[];
  /** Local branches that are still on GitHub, which are left alone. */
  onGitHub: BranchName[];
  /** Local branches that are gone from GitHub, other than the default branch. */
  goneBranches: GoneBranch[];
  /**
   * Other worktrees on no branch, such as /pr-feedback's, with the pull requests containing their commit, or
   * `'not_on_github'` if the commit was never pushed.
   */
  detachedWorktrees: DetachedWorktree[];
  /** The log files of pull requests that were merged or closed, oldest pull request first. */
  finishedLogs: FinishedLog[];
};

/** A finished pull request's own log file (log.ts). */
export type FinishedLog = { path: string; pullRequest: number };

/**
 * A local branch that's gone from GitHub, with the pull requests opened from it and its worktree, if any. For each
 * pull request, `hasTip` says whether it contains the branch's last commit: true when the branch is at the pull
 * request's last commit or behind it (someone pushed more to the pull request from elsewhere, like /pr-feedback's
 * fixes), false when the branch has commits the pull request never got. `unchecked` holds the pull requests
 * whose commits git couldn't read, each with git's error.
 */
export type GoneBranch = {
  name: BranchName;
  tip: Sha;
  pullRequests: (PullRequest & { hasTip: boolean })[];
  unchecked: { pullRequest: Pick<PullRequest, 'number' | 'state'>; error: string }[];
  worktree: Worktree | undefined;
};

/** A worktree on no branch, with the pull requests containing its commit, or `'not_on_github'`. */
export type DetachedWorktree = { worktree: Worktree; pullRequests: PullRequest[] | 'not_on_github' };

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
  /** One action for all the log files, so they take one line, however many there are. */
  | { kind: 'deleteLogs'; logs: FinishedLog[] }
  /** `pullRequests` are the ones it was checked against, by number. Empty when there are none. */
  | { kind: 'keep'; name: string; reason: KeepReason; pullRequests: number[] };

/** One thing cleanup did or kept, for a program to read: the line people see, and the pull requests it's about. */
export type ReportLine = { text: string; pullRequests: number[] };

/** What `cleanup --json` prints. */
export type CleanupReport = {
  removed: ReportLine[];
  kept: ReportLine[];
  /** Local branches it left alone because they're still on GitHub. People aren't told, because most are in review. */
  onGitHub: BranchName[];
  /**
   * The pull requests whose log files it deleted. Kept apart from `removed`, which the pr-watch plugin shows in a toast:
   * the first cleanup after an upgrade can delete dozens of old logs, which nobody needs to be told about one by one.
   */
  deletedLogs: number[];
};

/** What cleanup did, and the local branches it left alone because they're still on GitHub. */
export type Cleaned = { actions: Action[]; onGitHub: BranchName[] };

export type CleanupError = GitCommandFailed | GitHubRequestFailed | UnexpectedGitHubResponse | LogNotDeleted;
