// The cleanup rules on their own: `decide` takes facts and returns actions, so these tests need no git or GitHub.
import { type } from 'arktype';
import { describe, expect, test } from 'vitest';
import type { Facts, GoneBranch, PullRequest } from '../src/cleanup-types.ts';
import { decide } from '../src/cleanup.ts';
import { BranchNameSchema, ShaSchema, type BranchName } from '../src/git.ts';

function checked<T>(value: T | type.errors): T {
  if (value instanceof type.errors) throw new TypeError(value.summary);
  return value;
}
const tip = checked(ShaSchema('a'.repeat(40)));
const older = checked(ShaSchema('b'.repeat(40)));
const branch = checked(BranchNameSchema('feat/x'));
type BranchPull = GoneBranch['pullRequests'][number];
/** A closed pull request; `hasTip: false` means the branch has commits it never got. */
const merged = (number: number, { head = tip, hasTip = true } = {}): BranchPull => ({
  number,
  state: 'closed',
  head,
  hasTip,
});
const open = (number: number, head = tip): BranchPull => ({ number, state: 'open', head, hasTip: true });

/** Facts with one gone branch, merged as #12 at its last commit unless `changes` says otherwise. */
function goneBranch(changes: Partial<GoneBranch>, checkedOut: BranchName[] = []): Facts {
  return {
    checkedOut,
    onGitHub: [],
    goneBranches: [{ name: branch, tip, pullRequests: [merged(12)], unchecked: [], worktree: undefined, ...changes }],
    detachedWorktrees: [],
    finishedLogs: [],
  };
}

describe('a branch gone from GitHub', () => {
  test.each<[string, Facts, ReturnType<typeof decide>]>([
    ['merged at its last commit: deleted', goneBranch({}), [{ kind: 'deleteBranch', branch, pullRequest: 12 }]],
    [
      'with a clean worktree: worktree removed, then branch deleted',
      goneBranch({ worktree: { path: '/code/app-x', clean: true } }),
      [
        { kind: 'removeWorktree', path: '/code/app-x', pullRequest: 12 },
        { kind: 'deleteBranch', branch, pullRequest: 12 },
      ],
    ],
    [
      'with uncommitted changes in its worktree: both kept',
      goneBranch({ worktree: { path: '/code/app-x', clean: false } }),
      [{ kind: 'keep', name: '/code/app-x', reason: { why: 'uncommitted_changes' }, pullRequests: [12] }],
    ],
    [
      'behind its pull request (more was pushed to it from elsewhere): deleted',
      goneBranch({ pullRequests: [merged(12, { head: older, hasTip: true })] }),
      [{ kind: 'deleteBranch', branch, pullRequest: 12 }],
    ],
    [
      "whose pull request's commits git couldn't read: kept, with git's error",
      goneBranch({
        pullRequests: [],
        unchecked: [{ pullRequest: { number: 12, state: 'closed' }, error: 'git failed' }],
      }),
      [
        {
          kind: 'keep',
          name: branch,
          reason: { why: 'check_failed', pullRequest: 12, error: 'git failed' },
          pullRequests: [12],
        },
      ],
    ],
    [
      'finished in one pull request, even if another could not be checked: deleted',
      goneBranch({ unchecked: [{ pullRequest: { number: 11, state: 'closed' }, error: 'git failed' }] }),
      [{ kind: 'deleteBranch', branch, pullRequest: 12 }],
    ],
    [
      'with commits its pull request never got: kept',
      goneBranch({ pullRequests: [merged(12, { head: older, hasTip: false })] }),
      [{ kind: 'keep', name: branch, reason: { why: 'commits_not_in_pull_request' }, pullRequests: [12] }],
    ],
    [
      'with an open pull request: kept',
      goneBranch({ pullRequests: [open(13, older)] }),
      [{ kind: 'keep', name: branch, reason: { why: 'pull_request_open', pullRequest: 13 }, pullRequests: [13] }],
    ],
    [
      'with an open pull request, even beside a finished one: kept',
      goneBranch({ pullRequests: [merged(12), open(13)] }),
      [{ kind: 'keep', name: branch, reason: { why: 'pull_request_open', pullRequest: 13 }, pullRequests: [12, 13] }],
    ],
    [
      'with no pull request: kept',
      goneBranch({ pullRequests: [] }),
      [{ kind: 'keep', name: branch, reason: { why: 'no_pull_request' }, pullRequests: [] }],
    ],
    [
      'checked out here: kept',
      goneBranch({}, [branch]),
      [{ kind: 'keep', name: branch, reason: { why: 'checked_out' }, pullRequests: [12] }],
    ],
  ])('%s', (_situation, facts, actions) => {
    expect(decide(facts)).toEqual(actions);
  });
});

describe('a worktree on no branch', () => {
  const worktree = { path: '/code/app-pr-12', clean: true };
  const detached = (pullRequests: PullRequest[] | 'not_on_github', clean = true): Facts => ({
    checkedOut: [],
    onGitHub: [],
    goneBranches: [],
    detachedWorktrees: [{ worktree: { ...worktree, clean }, pullRequests }],
    finishedLogs: [],
  });

  test.each<[string, Facts, ReturnType<typeof decide>]>([
    [
      'whose pull request finished: removed',
      detached([merged(12)]),
      [{ kind: 'removeWorktree', path: worktree.path, pullRequest: 12 }],
    ],
    [
      'whose pull request is open: kept',
      detached([open(12)]),
      [
        {
          kind: 'keep',
          name: worktree.path,
          reason: { why: 'pull_request_open', pullRequest: 12 },
          pullRequests: [12],
        },
      ],
    ],
    [
      'with uncommitted changes: kept',
      detached([merged(12)], false),
      [{ kind: 'keep', name: worktree.path, reason: { why: 'uncommitted_changes' }, pullRequests: [12] }],
    ],
    [
      'whose commit is in no pull request: kept',
      detached([]),
      [{ kind: 'keep', name: worktree.path, reason: { why: 'commit_in_no_pull_request' }, pullRequests: [] }],
    ],
    [
      "whose commit isn't on GitHub: kept",
      detached('not_on_github'),
      [{ kind: 'keep', name: worktree.path, reason: { why: 'commit_not_on_github' }, pullRequests: [] }],
    ],
  ])('%s', (_situation, facts, actions) => {
    expect(decide(facts)).toEqual(actions);
  });
});
