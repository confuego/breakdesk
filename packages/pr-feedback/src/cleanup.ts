// Removes what finished pull requests leave behind in this clone: local branches and worktrees whose pull request
// was merged or closed, and whose branch is gone from GitHub. It covers the bot's branches and your own.
//
// It only deletes what GitHub already has: a branch goes only if its last commit is the pull request's last
// commit, so nothing that was never pushed is lost. A worktree with uncommitted changes, the folder you're in, and
// the branch checked out in it are kept and reported.
//
// It works in three steps, so the rules sit apart from git and GitHub:
//
//   read ──── Facts ────▶ decide ──── Action[] ────▶ act
//   git and GitHub;       the rules; no calls,        git: removes worktrees and deletes branches.
//   changes nothing       so tests can feed it facts  Skipped in a dry run, which only reports the actions.
import { RequestError } from '@octokit/request-error';
import { type } from 'arktype';
import { Result } from 'better-result';
import { simpleGit } from 'simple-git';
import { CommitCheckFailed, GitCommandFailed, GitHubRequestFailed, UnexpectedGitHubResponse } from './errors.ts';
import type { BotSession } from './github-app.ts';
import type { Logger } from './log.ts';

/** A commit ID: 40 hex characters. */
export const ShaSchema = type(/^[0-9a-f]{40}$/u).brand('Sha');
export type Sha = typeof ShaSchema.infer;

/** A local branch name, as git prints it (`feat/x`, not `refs/heads/feat/x`). */
export const BranchNameSchema = type('string > 0').brand('BranchName');
export type BranchName = typeof BranchNameSchema.infer;

/** A pull request, as far as cleanup needs it. */
const PullRequestSchema = type({ number: 'number', state: "'open' | 'closed'", head: { sha: ShaSchema } }).pipe(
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

type CleanupError = GitCommandFailed | GitHubRequestFailed | UnexpectedGitHubResponse;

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
    const onGitHub = lines(
      yield* Result.await(git('.', ['for-each-ref', '--format=%(refname:short)', 'refs/remotes/origin'])),
    );
    const [main, ...others] = yield* Result.await(listWorktrees());
    // The main worktree and the folder you're in can't be removed, so their branches stay too.
    const pinned = [main, ...others.filter((worktree) => worktree.path === here)];
    const removable = others.filter((worktree) => worktree.path !== here);
    const checkedOut = branches.filter((branch) => pinned.some((worktree) => worktree?.branch === branch.name));

    const goneBranches: GoneBranch[] = [];
    for (const branch of branches) {
      if (branch.name === defaultBranch || onGitHub.includes(`origin/${branch.name}`)) continue;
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

    return Result.ok({ checkedOut: checkedOut.map((branch) => branch.name), goneBranches, detachedWorktrees });
  });
}

/** A worktree as `git worktree list` describes it: an absolute folder, its commit, and its branch if it's on one. */
const ListedWorktreeSchema = type({
  path: /^\//u,
  head: ShaSchema,
  'branch?': type(/^refs\/heads\/.+$/u)
    .pipe((ref) => ref.slice('refs/heads/'.length))
    .to(BranchNameSchema),
});
type ListedWorktree = typeof ListedWorktreeSchema.infer;

/**
 * Lists this repo's worktrees, the main one first, with `git worktree list --porcelain -z`.
 *
 * `--porcelain` asks for output meant for scripts: a fixed format that doesn't change between git versions or with
 * the person's language settings. (The name is a git joke: "porcelain" is the polished outside of git, and this
 * option keeps that outside steady for scripts.) `-z` ends each field with a NUL character instead of a newline,
 * so a folder name containing a space or a newline can't break the parsing. Each worktree is a run of
 * `name value` fields, followed by an empty field:
 *
 * @example
 * // worktree /code/app␀HEAD 1a2b…␀branch refs/heads/main␀␀worktree /code/app-pr-7␀HEAD 3c4d…␀detached␀␀
 * // → [{ path: '/code/app', head: '1a2b…', branch: 'main' }, { path: '/code/app-pr-7', head: '3c4d…' }]
 */
async function listWorktrees(): Promise<Result<ListedWorktree[], GitCommandFailed>> {
  const args = ['worktree', 'list', '--porcelain', '-z'];
  return (await git('.', args)).andThen((output) =>
    Result.all(
      output
        .split('\0\0')
        .filter((block) => block !== '')
        .map((block) => {
          // Fields with no value (`detached`, `bare`) and ones cleanup doesn't use (`locked`, `prunable`) are left out.
          const fields = new Map(
            block.split('\0').map((field) => [field.split(' ', 1)[0], field.slice(field.indexOf(' ') + 1)]),
          );
          const worktree = ListedWorktreeSchema({
            path: fields.get('worktree'),
            head: fields.get('HEAD'),
            ...(fields.has('branch') ? { branch: fields.get('branch') } : {}),
          });
          return worktree instanceof type.errors
            ? Result.err(
                new GitCommandFailed({
                  command: args,
                  cause: worktree.summary,
                  message: `git ${args.join(' ')} listed a worktree cleanup can't read (${worktree.summary}): ${block}`,
                }),
              )
            : Result.ok(worktree);
        }),
    ),
  );
}

const LocalBranchSchema = type({ name: BranchNameSchema, tip: ShaSchema });

/** Local branches and the commit each points at. Only real branches, so never a detached HEAD. */
async function localBranches(): Promise<Result<(typeof LocalBranchSchema.infer)[], GitCommandFailed>> {
  const args = ['for-each-ref', '--format=%(objectname) %(refname:short)', 'refs/heads'];
  return (await git('.', args)).andThen((text) =>
    Result.all(
      lines(text).map((line) => {
        // Branch names can't contain spaces, so the first space ends the commit ID.
        const space = line.indexOf(' ');
        const branch = LocalBranchSchema({ tip: line.slice(0, space), name: line.slice(space + 1) });
        return branch instanceof type.errors
          ? Result.err(
              new GitCommandFailed({
                command: args,
                cause: branch.summary,
                message: `git ${args.join(' ')} printed a line that isn't a branch: ${line}`,
              }),
            )
          : Result.ok(branch);
      }),
    ),
  );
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

async function worktreeState(path: string): Promise<Result<Worktree, GitCommandFailed>> {
  // `--porcelain` asks for git's stable output for scripts: one line per changed or untracked file, none if clean.
  return (await git(path, ['status', '--porcelain'])).map((text) => ({ path, clean: text.trim() === '' }));
}

/**
 * Runs `git <args>` in `folder`, turning a failure into a result whose message says which command failed and
 * git's reason, e.g. `git worktree remove /code/app-pr-7 failed: fatal: '/code/app-pr-7' contains modified files`.
 */
async function git(folder: string, args: string[]): Promise<Result<string, GitCommandFailed>> {
  return Result.tryPromise({
    try: () => simpleGit(folder).raw(args),
    catch: (cause) => {
      const reason = (cause instanceof Error ? cause.message : String(cause)).trim().split('\n')[0] ?? '';
      return new GitCommandFailed({ command: args, cause, message: `git ${args.join(' ')} failed: ${reason}` });
    },
  });
}

function lines(text: string): string[] {
  return text.split('\n').filter((line) => line !== '');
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
