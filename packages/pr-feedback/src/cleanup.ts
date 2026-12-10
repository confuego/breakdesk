// Removes what finished pull requests leave behind in this clone: local branches and worktrees whose pull request
// was merged or closed, and whose branch is gone from GitHub. It covers the bot's branches and your own.
//
// It only deletes what GitHub already has: a branch goes only if its last commit is the pull request's last
// commit, so nothing that was never pushed is lost. A worktree with uncommitted changes, and the branch you have
// checked out, are kept and reported.
import { Result } from 'better-result';
import { simpleGit } from 'simple-git';
import { GitFailed, GitHubRequestFailed } from './errors.ts';
import type { BotSession } from './github-app.ts';

export type Worktree = { path: string; head: string; branch: string | undefined };

export type Cleanup = {
  /** Branches deleted (or that would be, in a dry run), with the pull request that finished them. */
  branches: { branch: string; pullRequest: number }[];
  /** Worktrees removed (or that would be). */
  worktrees: { path: string; pullRequest: number }[];
  /** What was left alone, and why. */
  kept: { name: string; reason: string }[];
};

/**
 * Reads `git worktree list --porcelain`: one block per worktree, the main one first.
 *
 * @example
 * parseWorktrees('worktree /code/app\nHEAD 1a2b\nbranch refs/heads/main\n\nworktree /code/app-pr-7\nHEAD 3c4d\ndetached\n')
 * // [{ path: '/code/app', head: '1a2b', branch: 'main' }, { path: '/code/app-pr-7', head: '3c4d', branch: undefined }]
 */
export function parseWorktrees(porcelain: string): Worktree[] {
  return porcelain
    .split('\n\n')
    .filter((block) => block.trim() !== '')
    .map((block) => {
      const fields = new Map(
        block.split('\n').map((line) => {
          const space = line.indexOf(' ');
          return space === -1 ? [line, ''] : [line.slice(0, space), line.slice(space + 1)];
        }),
      );
      return {
        path: fields.get('worktree') ?? '',
        head: fields.get('HEAD') ?? '',
        branch: fields.get('branch')?.replace(/^refs\/heads\//, ''),
      };
    });
}

type CleanupError = GitFailed | GitHubRequestFailed;

/** Runs a git step, turning a failure into a result. */
function git<T>(step: string, run: () => Promise<T>): Promise<Result<T, GitFailed>> {
  return Result.tryPromise({ try: run, catch: (cause) => new GitFailed({ cause, message: `git ${step} failed` }) });
}

/** Runs a GitHub request, turning a failure into a result. */
function gitHub<T>(what: string, run: () => Promise<T>): Promise<Result<T, GitHubRequestFailed>> {
  return Result.tryPromise({
    try: run,
    catch: (cause) => new GitHubRequestFailed({ cause, message: `Couldn't read ${what} from GitHub` }),
  });
}

/** Cleans up this clone (the current folder). With `dryRun`, reports what it would do and changes nothing. */
export async function cleanUp(
  session: BotSession,
  { dryRun }: { dryRun: boolean },
): Promise<Result<Cleanup, CleanupError>> {
  return Result.gen(async function* () {
    const { github, repo } = session;
    const [owner = '', name = ''] = repo.split('/');
    const local = simpleGit();
    const done: Cleanup = { branches: [], worktrees: [], kept: [] };

    yield* Result.await(git('fetch', () => local.fetch(['--prune', 'origin'])));
    const { data: repository } = yield* Result.await(
      gitHub(repo, () => github.request('GET /repos/{owner}/{repo}', { owner, repo: name })),
    );
    const branches = yield* Result.await(git('branch', () => local.branchLocal()));
    const remote = yield* Result.await(git('branch -r', () => local.branch(['-r'])));
    const [main, ...others] = parseWorktrees(
      yield* Result.await(git('worktree list', () => local.raw(['worktree', 'list', '--porcelain']))),
    );

    /** Removes a worktree if it has no uncommitted changes. Returns whether it's gone. */
    const removeWorktree = async (worktree: Worktree, pullRequest: number): Promise<Result<boolean, GitFailed>> => {
      const status = await git('status', () => simpleGit(worktree.path).status());
      if (status.isErr()) return status;
      if (!status.value.isClean()) {
        done.kept.push({ name: worktree.path, reason: 'its worktree has uncommitted changes' });
        return Result.ok(false);
      }
      if (!dryRun) {
        const removed = await git('worktree remove', () => local.raw(['worktree', 'remove', worktree.path]));
        if (removed.isErr()) return removed;
      }
      done.worktrees.push({ path: worktree.path, pullRequest });
      return Result.ok(true);
    };

    // Branches gone from GitHub, other than the default branch.
    const gone = branches.all.filter(
      (branch) => branch !== repository.default_branch && !remote.all.includes(`origin/${branch}`),
    );
    for (const branch of gone) {
      const tip = (yield* Result.await(git('rev-parse', () => local.revparse([branch])))).trim();
      const { data: pulls } = yield* Result.await(
        gitHub(`the pull requests for ${branch}`, () =>
          github.request('GET /repos/{owner}/{repo}/pulls', {
            owner,
            repo: name,
            state: 'all',
            head: `${owner}:${branch}`,
            per_page: 100,
          }),
        ),
      );
      const finished = pulls.find((pull) => pull.state === 'closed' && pull.head.sha === tip);
      if (finished === undefined) {
        const open = pulls.find((pull) => pull.state === 'open');
        done.kept.push({
          name: branch,
          reason:
            open !== undefined
              ? `pull request #${open.number} is still open`
              : pulls.length === 0
                ? 'no pull request was opened from it'
                : "it isn't at its pull request's last commit",
        });
        continue;
      }
      if (main?.branch === branch) {
        done.kept.push({ name: branch, reason: "it's checked out here; switch to another branch first" });
        continue;
      }
      const worktree = others.find((candidate) => candidate.branch === branch);
      if (worktree !== undefined && !(yield* Result.await(removeWorktree(worktree, finished.number)))) continue;
      if (!dryRun) yield* Result.await(git('branch -D', () => local.deleteLocalBranch(branch, true)));
      done.branches.push({ branch, pullRequest: finished.number });
    }

    // Worktrees on no branch, such as /pr-feedback's: removed once every pull request with their commit is finished.
    for (const worktree of others.filter((candidate) => candidate.branch === undefined)) {
      const { data: pulls } = yield* Result.await(
        gitHub(`the pull requests for ${worktree.head}`, () =>
          github.request('GET /repos/{owner}/{repo}/commits/{commit_sha}/pulls', {
            owner,
            repo: name,
            commit_sha: worktree.head,
          }),
        ),
      );
      const open = pulls.find((pull) => pull.state === 'open');
      const last = pulls[0];
      if (open !== undefined)
        done.kept.push({ name: worktree.path, reason: `pull request #${open.number} is still open` });
      else if (last === undefined) done.kept.push({ name: worktree.path, reason: 'its commit is in no pull request' });
      else yield* Result.await(removeWorktree(worktree, last.number));
    }

    if (!dryRun) yield* Result.await(git('worktree prune', () => local.raw(['worktree', 'prune'])));
    return Result.ok(done);
  });
}
