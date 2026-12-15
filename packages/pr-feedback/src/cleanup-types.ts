// The types cleanup works with: the facts it reads from git and GitHub, the actions it decides on, and the checks
// on what GitHub returns. Kept apart from cleanup.ts so that file holds only the steps.
import { type } from 'arktype';
import type { GitCommandFailed, GitHubRequestFailed, UnexpectedGitHubResponse } from './errors.ts';

/** A commit ID: 40 hex characters. */
export const ShaSchema = type(/^[0-9a-f]{40}$/u).brand('Sha');
export type Sha = typeof ShaSchema.infer;

/** A local branch name, as git prints it (`feat/x`, not `refs/heads/feat/x`). */
export const BranchNameSchema = type('string > 0').brand('BranchName');
export type BranchName = typeof BranchNameSchema.infer;

/** A pull request, as far as cleanup needs it. */
export const PullRequestSchema = type({ number: 'number', state: "'open' | 'closed'", head: { sha: ShaSchema } }).pipe(
  ({ number, state, head }) => ({ number, state, head: head.sha }),
);
export type PullRequest = typeof PullRequestSchema.infer;

/** A worktree that cleanup might remove: its folder, and whether it has changes nobody committed. */
export type Worktree = { path: string; clean: boolean };

/** Everything cleanup needs to know, read from git and GitHub. */
export type Facts = {
  /** Branches checked out in this folder or in the main worktree, which must stay. */
  checkedOut: BranchName[];
  /** Local branches that are gone from GitHub, other than the default branch. */
  goneBranches: GoneBranch[];
  /**
   * Other worktrees on no branch, such as /pr-feedback's, with the pull requests containing their commit, or
   * `'not_on_github'` if the commit was never pushed.
   */
  detachedWorktrees: DetachedWorktree[];
};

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
  | { kind: 'keep'; name: string; reason: KeepReason };

export type CleanupError = GitCommandFailed | GitHubRequestFailed | UnexpectedGitHubResponse;
