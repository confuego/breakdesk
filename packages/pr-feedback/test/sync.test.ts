// `pr-feedback sync`, with real git: each test gets a throwaway "origin" repo with one open pull request, a clone of
// it, and a fake GitHub that merges in "origin" when asked to, as the real one does.
import { type } from 'arktype';
import { http, HttpResponse } from 'msw';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simpleGit } from 'simple-git';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { github, pr, repo, workedOn } from './harness.ts';

// The harness puts fake `gh` and `git` first on PATH; sync needs the real git.
const realPath = process.env['PATH'] ?? '';
const startedIn = process.cwd();

const branch = 'feat/open';
let root = '';
/** Where the person works. */
let clone = '';
/** Another clone, for what happens elsewhere: other people's pushes, and GitHub's own merge. */
let elsewhere = '';
let state: 'open' | 'closed' = 'open';
/** Runs on the fake GitHub just before it merges, for a push that lands at the last moment. */
let beforeMerge: () => Promise<void> = () => Promise.resolve();
let merges = 0;
/** The repo the pull request's branch is in. */
let headRepo = repo;
let headBranch = branch;

const git = async (cwd: string, ...args: string[]) => (await simpleGit(cwd).raw(args)).trim();

/** Commits `text` to `file` on `onBranch`, somewhere else, and pushes it. */
async function push(onBranch: string, file: string, text: string): Promise<void> {
  await git(elsewhere, 'switch', '-q', onBranch);
  await writeFile(join(elsewhere, file), text);
  await git(elsewhere, 'add', '.');
  await git(elsewhere, 'commit', '-q', '-m', `change ${file}`);
  await git(elsewhere, 'push', '-q', 'origin', onBranch);
}
/** Commits everything in `folder`, without pushing it. */
async function commitAll(folder: string): Promise<void> {
  await git(folder, 'add', '.');
  await git(folder, 'commit', '-q', '-m', 'my work');
}
const headOnGitHub = () => git(join(root, 'origin.git'), 'rev-parse', branch);

const ReadySchema = type({ status: "'ready'", head: 'string', base: 'string', tree: 'string' });
/** The first run: the merge to review. */
async function firstRun(): Promise<typeof ReadySchema.infer> {
  return ReadySchema.assert(JSON.parse((await pr('sync', '12')).stdout));
}

beforeEach(async () => {
  vi.stubEnv('PATH', realPath);
  root = await mkdtemp(join(tmpdir(), 'pr-feedback-sync-'));
  clone = join(root, 'clone');
  elsewhere = join(root, 'elsewhere');
  await git(root, 'init', '-q', '--bare', '-b', 'main', 'origin.git');
  for (const folder of [elsewhere, clone]) {
    await git(root, 'clone', '-q', join(root, 'origin.git'), folder);
    await git(folder, 'config', 'user.name', 'Test');
    await git(folder, 'config', 'user.email', 'test@example.com');
  }
  await git(elsewhere, 'commit', '-q', '--allow-empty', '-m', 'start');
  await push('main', 'shared.txt', 'start\n');
  await git(elsewhere, 'switch', '-q', '-c', branch);
  await push(branch, 'feature.txt', 'feature\n');
  await git(clone, 'pull', '-q', 'origin', 'main');
  process.chdir(clone);

  state = 'open';
  merges = 0;
  headRepo = repo;
  headBranch = branch;
  beforeMerge = () => Promise.resolve();
  github.use(
    http.get('https://api.github.com/repos/:owner/:repo/pulls/12', () =>
      HttpResponse.json({
        state,
        head: { ref: headBranch, repo: { full_name: headRepo } },
        base: { ref: headBranch === 'main' ? 'release' : 'main', repo: { default_branch: 'main' } },
      }),
    ),
    http.post('https://api.github.com/repos/:owner/:repo/merges', async ({ request }) => {
      const asked = type({ base: 'string', head: 'string', commit_message: 'string' }).assert(await request.json());
      merges += 1;
      await beforeMerge();
      await git(elsewhere, 'fetch', '-q', 'origin');
      await git(elsewhere, 'switch', '-q', asked.base);
      await git(elsewhere, 'merge', '-q', '-m', asked.commit_message, asked.head);
      await git(elsewhere, 'push', '-q', 'origin', asked.base);
      const tree = await git(elsewhere, 'rev-parse', 'HEAD^{tree}');
      return HttpResponse.json({ sha: await headOnGitHub(), commit: { tree: { sha: tree } } }, { status: 201 });
    }),
  );
});
afterEach(() => {
  process.chdir(startedIn);
});

describe('the first run', () => {
  test('prints the merge to review, and changes nothing on GitHub', async () => {
    const before = await headOnGitHub();
    await push('main', 'new.txt', 'new on main\n');
    const { head, tree } = await firstRun();
    expect(head).toBe(before);
    // What's reviewed is what main brings to the pull request, and nothing else.
    expect(await git(clone, 'diff', '--name-only', head, tree)).toBe('new.txt');
    expect(await headOnGitHub()).toBe(before);
    expect(merges).toBe(0);
  });

  test('says when there is nothing to merge', async () => {
    const { stdout, exitCode } = await pr('sync', '12');
    expect(exitCode).toBe(0);
    expect(JSON.parse(stdout)).toEqual({ status: 'up_to_date' });
  });

  test('names the files that conflict', async () => {
    await push(branch, 'shared.txt', 'from the branch\n');
    await push('main', 'shared.txt', 'from main\n');
    const { stdout, stderr } = await pr('sync', '12');
    expect(JSON.parse(stdout)).toEqual({ status: 'conflict', files: ['shared.txt'] });
    expect(stderr).toContain('#12 conflicts with main in shared.txt; left as it was');
  });

  test('a conflict is never called ready, even when git names no file', async () => {
    // The branch splits a folder in two, and main adds a file to it: git can't tell which half the file belongs in.
    await mkdir(join(elsewhere, 'old'));
    await push('main', 'old/a.txt', 'a\n'.repeat(20));
    await push('main', 'old/b.txt', 'b\n'.repeat(20));
    await git(elsewhere, 'switch', '-q', branch);
    await git(elsewhere, 'merge', '-q', '--no-edit', 'main');
    await mkdir(join(elsewhere, 'one'));
    await mkdir(join(elsewhere, 'two'));
    await git(elsewhere, 'mv', 'old/a.txt', 'one/a.txt');
    await git(elsewhere, 'mv', 'old/b.txt', 'two/b.txt');
    await push(branch, 'split.txt', 'split\n');
    await push('main', 'old/c.txt', 'c\n');
    expect(JSON.parse((await pr('sync', '12')).stdout)).toEqual({ status: 'conflict', files: [] });
  });

  test('leaves a finished pull request alone', async () => {
    state = 'closed';
    expect(JSON.parse((await pr('sync', '12')).stdout)).toEqual({ status: 'closed' });
  });
});

describe('once the merge is reviewed', () => {
  test('GitHub merges it, and the pull request gets the files that were reviewed', async () => {
    await push('main', 'new.txt', 'new on main\n');
    const { tree } = await firstRun();
    const { stdout, exitCode } = await pr('sync', '12', '--reviewed', tree);
    expect(exitCode).toBe(0);
    const head = await headOnGitHub();
    expect(JSON.parse(stdout)).toEqual({ status: 'updated', head, folder: null });
    await git(clone, 'fetch', '-q', 'origin');
    expect(await git(clone, 'rev-parse', `${head}^{tree}`)).toBe(tree);
  });

  test('it is noted as worked on by this Claude session, but only once GitHub has merged', async () => {
    vi.stubEnv('CLAUDE_CODE_SESSION_ID', 'session-1');
    await push('main', 'new.txt', 'new on main\n');
    const { tree } = await firstRun();
    expect(workedOn()).toEqual([]);
    await pr('sync', '12', '--reviewed', tree);
    expect(workedOn()).toEqual([{ branch, session: 'session-1' }]);
  });

  test('its folder here is brought up to date', async () => {
    const path = join(root, 'worktree');
    await git(clone, 'fetch', '-q', 'origin');
    await git(clone, 'worktree', 'add', '-q', '-b', branch, path, `origin/${branch}`);
    await push('main', 'new.txt', 'new on main\n');
    const { tree } = await firstRun();
    const { stdout } = await pr('sync', '12', '--reviewed', tree);
    expect(JSON.parse(stdout)).toMatchObject({ folder: { path, updated: true } });
    expect(await readFile(join(path, 'new.txt'), 'utf8')).toBe('new on main\n');
  });

  test.for([
    { work: 'uncommitted changes', save: () => Promise.resolve(), why: 'it has uncommitted changes' },
    { work: 'a commit that was never pushed', save: commitAll, why: "it has commits that aren't pushed" },
  ])('a folder with $work is left alone', async ({ save, why }) => {
    const path = join(root, 'worktree');
    await git(clone, 'fetch', '-q', 'origin');
    await git(clone, 'worktree', 'add', '-q', '-b', branch, path, `origin/${branch}`);
    await writeFile(join(path, 'mine.txt'), 'my work\n');
    await save(path);
    const before = await git(path, 'rev-parse', 'HEAD');
    await push('main', 'new.txt', 'new on main\n');
    const { tree } = await firstRun();
    const { stdout } = await pr('sync', '12', '--reviewed', tree);
    expect(JSON.parse(stdout)).toMatchObject({ status: 'updated', folder: { path, updated: false, why } });
    expect(await git(path, 'rev-parse', 'HEAD')).toBe(before);
    expect(await readFile(join(path, 'mine.txt'), 'utf8')).toBe('my work\n');
  });

  test.for(['main', branch])('it must be reviewed again if %s has changed since', async (changed) => {
    await push('main', 'new.txt', 'new on main\n');
    const { tree } = await firstRun();
    await push(changed, 'later.txt', 'nobody reviewed this\n');
    const { stderr, exitCode } = await pr('sync', '12', '--reviewed', tree);
    expect(exitCode).toBe(1);
    expect(stderr).toContain('changed since the merge was reviewed; review it again');
    expect(merges).toBe(0);
  });

  test('a commit that lands on main at the last moment is not merged', async () => {
    await push('main', 'new.txt', 'new on main\n');
    const { tree } = await firstRun();
    beforeMerge = () => push('main', 'later.txt', 'nobody reviewed this\n');
    const { exitCode } = await pr('sync', '12', '--reviewed', tree);
    expect(exitCode).toBe(0);
    await git(clone, 'fetch', '-q', 'origin');
    expect(await git(clone, 'rev-parse', `origin/${branch}^{tree}`)).toBe(tree);
  });

  test('it says so if someone pushed to the pull request at the last moment, on this run and the next', async () => {
    await push('main', 'new.txt', 'new on main\n');
    const { tree } = await firstRun();
    beforeMerge = () => push(branch, 'later.txt', 'nobody reviewed this\n');
    for (const run of [1, 2]) {
      const { stderr, exitCode } = await pr('sync', '12', '--reviewed', tree);
      expect(exitCode, `run ${run}`).toBe(1);
      expect(stderr).toContain(`not the files that were reviewed; review ${await headOnGitHub()}`);
    }
    expect(merges).toBe(1);
  });

  test('an ignored file in its folder is never replaced', async () => {
    const path = join(root, 'worktree');
    await push(branch, '.gitignore', 'settings.local\n');
    await git(clone, 'fetch', '-q', 'origin');
    await git(clone, 'worktree', 'add', '-q', '-b', branch, path, `origin/${branch}`);
    await writeFile(join(path, 'settings.local'), 'mine\n');
    await push('main', 'settings.local', 'from main\n');
    const { tree } = await firstRun();
    const { stdout, exitCode } = await pr('sync', '12', '--reviewed', tree);
    expect(exitCode).toBe(0);
    expect(JSON.parse(stdout)).toMatchObject({ status: 'updated', folder: { path, updated: false } });
    expect(await readFile(join(path, 'settings.local'), 'utf8')).toBe('mine\n');
  });
});

test('a pull request from a fork is refused, because its branch could share a name with one here', async () => {
  headRepo = 'someone-else/example-repo';
  await push('main', 'new.txt', 'new on main\n');
  const { stderr, exitCode } = await pr('sync', '12');
  expect(exitCode).toBe(1);
  expect(stderr).toContain('#12 comes from a fork, so its author has to update it');
});

test('a pull request from main is refused, because updating it would change main', async () => {
  headBranch = 'main';
  const { stderr, exitCode } = await pr('sync', '12');
  expect(exitCode).toBe(1);
  expect(stderr).toContain('#12 comes from main, which only changes through pull requests');
});

test('capital letters in the repo name make no difference', async () => {
  headRepo = repo.toUpperCase();
  const { stdout } = await pr('sync', '12');
  expect(JSON.parse(stdout)).toEqual({ status: 'up_to_date' });
});

test("a tree that isn't a git ID is refused", async () => {
  const { stderr, exitCode } = await pr('sync', '12', '--reviewed', 'main');
  expect(exitCode).toBe(1);
  expect(stderr).toContain("main isn't a tree's ID");
});
