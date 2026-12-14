// The read step of cleanup (see cleanup.ts): gathers the facts from git and GitHub, and changes nothing.
// Also the `git` helper the act step uses to carry out its actions.
import { RequestError } from '@octokit/request-error';
import { type } from 'arktype';
import { Result } from 'better-result';
import { simpleGit } from 'simple-git';
import { CommitCheckFailed, GitCommandFailed, GitHubRequestFailed, UnexpectedGitHubResponse } from './errors.ts';
import type { BotSession } from './github-app.ts';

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

export type CleanupError = GitCommandFailed | GitHubRequestFailed | UnexpectedGitHubResponse;

/** Gathers the facts. Fetches from GitHub, so deleted branches show as gone, but changes nothing else. */
export async function read(session: BotSession): Promise<Result<Facts, CleanupError>> {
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
export async function git(folder: string, args: string[]): Promise<Result<string, GitCommandFailed>> {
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
