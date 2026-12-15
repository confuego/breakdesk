// Runs git for the commands that read or change this clone: its branches, and its worktrees (other copies of the repo
// in their own folders, sharing its history). Each call returns a result, with git's reason when it fails.
import { type } from 'arktype';
import { Result } from 'better-result';
import { simpleGit } from 'simple-git';
import { GitCommandFailed } from './errors.ts';

/** A commit ID: 40 hex characters. */
export const ShaSchema = type(/^[0-9a-f]{40}$/u).brand('Sha');
export type Sha = typeof ShaSchema.infer;

/** A local branch name, as git prints it (`feat/x`, not `refs/heads/feat/x`). */
export const BranchNameSchema = type('string > 0').brand('BranchName');
export type BranchName = typeof BranchNameSchema.infer;

/** A worktree's folder, and whether it has changes nobody committed. */
export type Worktree = { path: string; clean: boolean };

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
export async function listWorktrees(): Promise<Result<ListedWorktree[], GitCommandFailed>> {
  const args = ['worktree', 'list', '--porcelain', '-z'];
  return (await git('.', args)).andThen((output) =>
    Result.all(
      output
        .split('\0\0')
        .filter((block) => block !== '')
        .map((block) => {
          // Fields with no value (`detached`, `bare`) and ones pr-feedback doesn't use (`locked`, `prunable`) are left out.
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
                  message: `git ${args.join(' ')} listed a worktree pr-feedback can't read (${worktree.summary}): ${block}`,
                }),
              )
            : Result.ok(worktree);
        }),
    ),
  );
}

const LocalBranchSchema = type({ name: BranchNameSchema, tip: ShaSchema });

/** Local branches and the commit each points at. Only real branches, so never a detached HEAD. */
export async function localBranches(): Promise<Result<(typeof LocalBranchSchema.infer)[], GitCommandFailed>> {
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

export async function worktreeState(path: string): Promise<Result<Worktree, GitCommandFailed>> {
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

export function lines(text: string): string[] {
  return text.split('\n').filter((line) => line !== '');
}
