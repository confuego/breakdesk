// `pr-feedback sync <pr>`: brings a pull request up to date with the branch it merges into (its base, such as main).
// It takes two runs, so the merge can be reviewed before it's on the pull request:
//
//   1. `sync 12` works out the merge on this computer and prints it. It changes nothing, here or on GitHub.
//   2. `sync 12 --reviewed <tree>` has GitHub do the merge, but only if it would still give the files that were
//      reviewed. Then it brings the pull request's folder here up to date, if it has one.
//
// A tree is git's ID for the contents of every file at one commit. Two merges with the same tree have the same files.
//
// GitHub is asked to merge the exact base commit that was reviewed. Its "Update branch" button (and
// `gh pr update-branch`) merges whatever the base is at that moment, so a commit nobody reviewed could slip in.
import { type } from 'arktype';
import { Result } from 'better-result';
import {
  BranchNotAllowed,
  GitHubRequestFailed,
  ReviewOutOfDate,
  UnexpectedGitHubResponse,
  type GitCommandFailed,
} from './errors.ts';
import { BranchNameSchema, git, lines, listWorktrees, ShaSchema, worktreeState, type Sha } from './git.ts';
import type { BotSession } from './github-app.ts';
import { rememberBranch } from './worked-on.ts';

/** What GitHub says about the pull request, as far as sync needs it. `repo` is null if a fork was deleted. */
const PullRequestSchema = type({
  state: "'open' | 'closed'",
  head: { ref: BranchNameSchema, repo: type({ full_name: 'string' }).or('null') },
  base: { ref: BranchNameSchema, repo: { default_branch: 'string' } },
});
type PullRequest = typeof PullRequestSchema.infer;

/** The merge commit GitHub made. Its first parent is the pull request's last commit before the merge. */
const MergeSchema = type({ sha: ShaSchema, commit: { tree: { sha: ShaSchema } } });

/** The pull request's folder (worktree) on this computer after the merge, and why it was left alone, if it was. */
type Folder = { path: string; updated: true } | { path: string; updated: false; why: string };

export type Synced =
  | { status: 'closed' }
  | { status: 'up_to_date' }
  /** The merge needs a person or an agent to fix it, usually in these files. Nothing was changed. */
  | { status: 'conflict'; files: string[] }
  /** The merge works. To see what it brings in: `git diff <head> <tree>`. Nothing was changed. */
  | { status: 'ready'; head: Sha; base: Sha; tree: Sha }
  /** GitHub has merged the base branch in. `head` is the pull request's new last commit. */
  | { status: 'updated'; head: Sha; folder: Folder | null };

export type SyncError =
  | GitCommandFailed
  | GitHubRequestFailed
  | UnexpectedGitHubResponse
  | BranchNotAllowed
  | ReviewOutOfDate;

/** A finished sync. Says which type it is, so TypeScript keeps each `status` apart. */
function done(synced: Synced): Result<Synced, never> {
  return Result.ok(synced);
}

/** Works out the merge for pull request `number`, or, given the `reviewed` tree, has GitHub do it. */
export async function sync(
  session: BotSession,
  number: number,
  reviewed: Sha | undefined,
): Promise<Result<Synced, SyncError>> {
  const { log, repo } = session;
  return Result.gen(async function* () {
    const pull = yield* Result.await(readPullRequest(session, number));
    if (pull.state === 'closed') return done({ status: 'closed' });
    const refusal = whyNotAllowed(pull, repo);
    if (refusal !== undefined) return Result.err(new BranchNotAllowed({ message: `#${number} ${refusal}` }));

    log.info(`Fetching #${number} and ${pull.base.ref} from origin`);
    const base = yield* Result.await(fetchCommit(`refs/heads/${pull.base.ref}`));
    const head = yield* Result.await(fetchCommit(`refs/heads/${pull.head.ref}`));
    log.debug({ head, base }, 'Commits to merge');
    const shared = (yield* Result.await(git('.', ['merge-base', base, head]))).trim();
    if (shared === base) {
      const tree = (yield* Result.await(git('.', ['rev-parse', `${head}^{tree}`]))).trim();
      if (reviewed !== undefined && tree !== reviewed) return Result.err(unreviewed(number, head));
      log.info(`#${number} already has the latest ${pull.base.ref}`);
      return done({ status: 'up_to_date' });
    }

    const merge = yield* Result.await(workOutMerge(head, base));
    if (merge.status === 'conflict') {
      const where = merge.files.length === 0 ? '' : ` in ${merge.files.join(', ')}`;
      log.warn(`#${number} conflicts with ${pull.base.ref}${where}; left as it was`);
      return done(merge);
    }
    const { tree } = merge;
    if (reviewed === undefined) {
      log.info(`${pull.base.ref} merges into #${number} with no conflict; review it before updating`);
      return done({ status: 'ready', head, base, tree });
    }
    if (reviewed !== tree) {
      const message = `#${number} or ${pull.base.ref} changed since the merge was reviewed; review it again`;
      return Result.err(new ReviewOutOfDate({ message }));
    }

    // Found before the merge, so a problem reading the folders stops here, with nothing changed.
    const worktree = (yield* Result.await(listWorktrees())).find(({ branch }) => branch === pull.head.ref);
    const merged = yield* Result.await(mergeOnGitHub(session, number, pull, base));
    // Only if someone pushed to the pull request in the last moment: their commit was there already, not added by this.
    if (merged.commit.tree.sha !== reviewed) return Result.err(unreviewed(number, merged.sha));
    log.info({ before: head, after: merged.sha }, `Updated #${number} with the latest ${pull.base.ref}`);
    await rememberBranch(session, pull.head.ref);
    const folder = worktree === undefined ? null : await updateFolder(session, worktree, pull.head.ref, merged.sha);
    return done({ status: 'updated', head: merged.sha, folder });
  });
}

/** Why the bot mustn't merge into the pull request's branch, or undefined if it may. */
function whyNotAllowed({ head, base }: PullRequest, repo: string): string | undefined {
  // A fork's branch can have the same name as one here, even main, and GitHub is told which branch by its name.
  // GitHub ignores capitals in repo names, so a remote's URL can have different ones.
  if (head.repo?.full_name.toLowerCase() !== repo.toLowerCase())
    return 'comes from a fork, so its author has to update it';
  // Such as a pull request that brings main into a long-lived branch: updating it would put that branch on main.
  if (head.ref === base.repo.default_branch) return `comes from ${head.ref}, which only changes through pull requests`;
  return undefined;
}

function unreviewed(number: number, head: Sha): ReviewOutOfDate {
  const message = `#${number} has the latest base branch, but not the files that were reviewed; review ${head}`;
  return new ReviewOutOfDate({ message });
}

async function readPullRequest(
  { github, owner, name, repo, log }: BotSession,
  number: number,
): Promise<Result<PullRequest, GitHubRequestFailed | UnexpectedGitHubResponse>> {
  log.info(`Reading ${repo}#${number}`);
  const answer = await Result.tryPromise({
    try: async (): Promise<unknown> => (await github.rest.pulls.get({ owner, repo: name, pull_number: number })).data,
    catch: (cause) => new GitHubRequestFailed({ cause, message: `Couldn't read #${number} from GitHub` }),
  });
  return answer.andThen((data) => {
    const pull = PullRequestSchema(data);
    return pull instanceof type.errors ? Result.err(unexpected(number, pull)) : Result.ok(pull);
  });
}

function unexpected(number: number, problems: type.errors): UnexpectedGitHubResponse {
  return new UnexpectedGitHubResponse({
    message: `GitHub's answer for #${number} wasn't as expected: ${problems.summary}`,
  });
}

/** Fetches `ref` from origin, without changing any branch here, and returns the commit it points at. */
async function fetchCommit(ref: string): Promise<Result<Sha, GitCommandFailed>> {
  return Result.gen(async function* () {
    yield* Result.await(git('.', ['fetch', '--quiet', 'origin', ref]));
    const commit = yield* Result.await(git('.', ['rev-parse', 'FETCH_HEAD']));
    return Result.ok(ShaSchema.assert(commit.trim()));
  });
}

type Merge = { status: 'clean'; tree: Sha } | { status: 'conflict'; files: string[] };

/**
 * Merges `base` into `head` without a folder, with `git merge-tree`. For a clean merge, git prints only the tree's ID.
 * For a conflict it goes on with one line per conflicting file, an empty line and its messages. A few conflicts, such
 * as some renamed folders, name no file, so anything after the ID means a conflict.
 */
async function workOutMerge(head: Sha, base: Sha): Promise<Result<Merge, GitCommandFailed>> {
  return (await git('.', ['merge-tree', '--write-tree', '--name-only', head, base])).map((output) => {
    const [tree = '', ...files] = lines(output.split('\n\n', 1)[0] ?? '');
    return output.trim() === tree ? { status: 'clean', tree: ShaSchema.assert(tree) } : { status: 'conflict', files };
  });
}

/** Has GitHub merge the commit `base` into the pull request's branch, and returns the merge commit. */
async function mergeOnGitHub(
  { github, owner, name, log }: BotSession,
  number: number,
  pull: PullRequest,
  base: Sha,
): Promise<Result<typeof MergeSchema.infer, GitHubRequestFailed | UnexpectedGitHubResponse>> {
  log.info(`Asking GitHub to merge ${pull.base.ref} into #${number}`);
  const message = `Merge branch '${pull.base.ref}' into ${pull.head.ref}`;
  const answer = await Result.tryPromise({
    // GitHub calls the branch being merged into `base`: here, the pull request's own branch.
    try: async (): Promise<unknown> =>
      (await github.rest.repos.merge({ owner, repo: name, base: pull.head.ref, head: base, commit_message: message }))
        .data,
    // If the connection dropped after GitHub merged, the merge is there; running sync again shows it.
    catch: (cause) => new GitHubRequestFailed({ cause, message: `GitHub didn't confirm that it updated #${number}` }),
  });
  return answer.andThen((data) => {
    const merge = MergeSchema(data);
    return merge instanceof type.errors ? Result.err(unexpected(number, merge)) : Result.ok(merge);
  });
}

/**
 * Moves the pull request's folder here to the merge, `head`. Leaves it alone if that could lose work, or if git fails:
 * the merge is on GitHub by now, so a problem with the folder doesn't make the sync a failure.
 */
async function updateFolder(
  { log }: BotSession,
  worktree: { path: string; head: Sha },
  branch: string,
  head: Sha,
): Promise<Folder> {
  const { path } = worktree;
  const problem = await Result.gen(async function* () {
    if (!(yield* Result.await(worktreeState(path))).clean) return Result.ok('it has uncommitted changes');
    yield* Result.await(fetchCommit(`refs/heads/${branch}`));
    const shared = (yield* Result.await(git('.', ['merge-base', worktree.head, head]))).trim();
    if (shared !== worktree.head) return Result.ok("it has commits that aren't pushed");
    // git replaces files it was told to ignore, such as .env, unless it's told not to.
    yield* Result.await(git(path, ['merge', '--ff-only', '--no-overwrite-ignore', '--quiet', head]));
    return Result.ok(undefined);
  });
  const why = problem.isErr() ? problem.error.message : problem.value;
  if (why !== undefined) {
    log.warn(`Left ${path} as it was: ${why}`);
    return { path, updated: false, why };
  }
  log.info(`Brought ${path} up to date`);
  return { path, updated: true };
}
