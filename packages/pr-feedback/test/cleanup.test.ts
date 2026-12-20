// `pr-feedback cleanup`, with real git: each test gets a fresh clone of a throwaway "origin" repo, and the fake
// GitHub says which branches' pull requests are finished.
import { http, HttpResponse } from 'msw';
import { mkdir, mkdtemp, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simpleGit } from 'simple-git';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { github, pr, repo, stateFile } from './harness.ts';

// The harness puts fake `gh` and `git` first on PATH; cleanup needs the real git.
const realPath = process.env['PATH'] ?? '';
const startedIn = process.cwd();

let root = '';
let clone = '';
let commits = 0;

type Pull = { number: number; state: 'open' | 'closed'; head: { sha: string } };
/** Pull requests by branch, and by commit, as the fake GitHub reports them. */
let pullsByBranch: Record<string, Pull[]> = {};
let pullsByCommit: Record<string, Pull[]> = {};

/** Runs git in `cwd`. */
const git = (cwd: string, ...args: string[]) => simpleGit(cwd).raw(args);

/** Commits a new file in `cwd` and returns the commit. */
async function commit(cwd: string): Promise<string> {
  commits += 1;
  await writeFile(join(cwd, `file-${commits}.txt`), `change ${commits}\n`);
  await git(cwd, 'add', '.');
  await git(cwd, 'commit', '-m', `change ${commits}`);
  return (await git(cwd, 'rev-parse', 'HEAD')).trim();
}

/** A branch with one commit, pushed to origin then deleted there, as GitHub does after a merge. */
async function finishedBranch(name: string, { deleteOnOrigin = true } = {}): Promise<string> {
  await git(clone, 'switch', '-c', name, 'main');
  const sha = await commit(clone);
  await git(clone, 'push', '-q', 'origin', name);
  await git(clone, 'switch', 'main');
  if (deleteOnOrigin) await git(clone, 'push', '-q', 'origin', '--delete', name);
  return sha;
}

const merged = (number: number, sha: string): Pull => ({ number, state: 'closed', head: { sha } });
const open = (number: number, sha: string): Pull => ({ number, state: 'open', head: { sha } });

async function localBranches(): Promise<string[]> {
  return (await simpleGit(clone).branchLocal()).all;
}
async function worktreePaths(): Promise<string[]> {
  const list = await git(clone, 'worktree', 'list', '--porcelain', '-z');
  return list.split('\0').flatMap((field) => (field.startsWith('worktree ') ? [field.slice(9)] : []));
}

beforeEach(async () => {
  vi.stubEnv('PATH', realPath);
  root = await mkdtemp(join(tmpdir(), 'pr-feedback-cleanup-'));
  await git(root, 'init', '-q', '--bare', '-b', 'main', 'origin.git');
  await git(root, 'clone', '-q', join(root, 'origin.git'), 'clone');
  clone = join(root, 'clone');
  // In the clone's own config, so it works where git has no identity (CI); worktrees share it.
  await git(clone, 'config', 'user.name', 'Test');
  await git(clone, 'config', 'user.email', 'test@example.com');
  await commit(clone);
  await git(clone, 'push', '-q', '-u', 'origin', 'main');
  process.chdir(clone);

  pullsByBranch = {};
  pullsByCommit = {};
  github.use(
    http.get('https://api.github.com/repos/:owner/:repo', () => HttpResponse.json({ default_branch: 'main' })),
    http.get('https://api.github.com/repos/:owner/:repo/pulls', ({ request }) => {
      const head = new URL(request.url).searchParams.get('head') ?? '';
      return HttpResponse.json(pullsByBranch[head.slice(head.indexOf(':') + 1)] ?? []);
    }),
    // Like GitHub: a commit it has gets its pull requests; one nobody pushed gets 422.
    http.get('https://api.github.com/repos/:owner/:repo/commits/:sha/pulls', ({ params }) => {
      const pulls = pullsByCommit[String(params['sha'])];
      return pulls === undefined
        ? HttpResponse.json({ message: `No commit found for SHA: ${String(params['sha'])}` }, { status: 422 })
        : HttpResponse.json(pulls);
    }),
  );
});
afterEach(() => {
  process.chdir(startedIn);
});

describe('branches', () => {
  test('a branch whose pull request is finished and gone from GitHub is deleted', async () => {
    const sha = await finishedBranch('feat/done');
    pullsByBranch['feat/done'] = [merged(12, sha)];
    const { stdout, exitCode } = await pr('cleanup');
    expect(exitCode).toBe(0);
    expect(stdout).toBe('Deleted branch feat/done (PR #12)\n');
    expect(await localBranches()).toEqual(['main']);
  });

  test('a branch still on GitHub is left alone, without comment', async () => {
    const sha = await finishedBranch('feat/in-review', { deleteOnOrigin: false });
    pullsByBranch['feat/in-review'] = [open(13, sha)];
    const { stdout } = await pr('cleanup');
    expect(stdout).toBe('Nothing to clean up.\n');
    expect(await localBranches()).toContain('feat/in-review');
  });

  test('a branch with commits its pull request never had is kept', async () => {
    const sha = await finishedBranch('feat/more-work');
    await git(clone, 'switch', 'feat/more-work');
    await commit(clone);
    await git(clone, 'switch', 'main');
    pullsByBranch['feat/more-work'] = [merged(14, sha)];
    const { stdout } = await pr('cleanup');
    expect(stdout).toBe("Kept feat/more-work: it has commits its pull request doesn't\n");
    expect(await localBranches()).toContain('feat/more-work');
  });

  test("a branch behind its pull request is deleted, fetching the pull request's last commit if needed", async () => {
    // Like /pr-feedback: review fixes are pushed to the pull request from another folder, so this clone's branch
    // is left behind, and the last commit is only on GitHub, under the pull request's own ref.
    await finishedBranch('feat/reviewed', { deleteOnOrigin: false });
    const elsewhere = join(root, 'elsewhere');
    await git(root, 'clone', '-q', '-b', 'feat/reviewed', join(root, 'origin.git'), 'elsewhere');
    await git(elsewhere, 'config', 'user.name', 'Bot');
    await git(elsewhere, 'config', 'user.email', 'bot@example.com');
    const fixed = await commit(elsewhere);
    await git(elsewhere, 'push', '-q', 'origin', 'HEAD:refs/pull/16/head');
    await git(clone, 'push', '-q', 'origin', '--delete', 'feat/reviewed');
    pullsByBranch['feat/reviewed'] = [merged(16, fixed)];
    const { stdout, exitCode } = await pr('cleanup');
    expect(exitCode).toBe(0);
    expect(stdout).toBe('Deleted branch feat/reviewed (PR #16)\n');
    expect(await localBranches()).not.toContain('feat/reviewed');
  });

  test("a branch whose pull request's commit can't be fetched is kept with git's error, and the rest go on", async () => {
    await finishedBranch('feat/lost');
    const done = await finishedBranch('feat/done');
    // GitHub says the pull request's last commit is one this clone doesn't have, and its ref is gone.
    pullsByBranch['feat/lost'] = [merged(17, 'f'.repeat(40))];
    pullsByBranch['feat/done'] = [merged(12, done)];
    const { stdout, exitCode } = await pr('cleanup');
    expect(exitCode).toBe(0);
    expect(stdout).toBe(
      'Deleted branch feat/done (PR #12)\n' +
        "Kept feat/lost: couldn't check PR #17's commits: git fetch --quiet origin refs/pull/17/head failed: " +
        "fatal: couldn't find remote ref refs/pull/17/head\n",
    );
    expect(await localBranches()).toEqual(['feat/lost', 'main']);
  });

  test('a branch never opened as a pull request is kept', async () => {
    await finishedBranch('spike');
    const { stdout } = await pr('cleanup');
    expect(stdout).toBe('Kept spike: no pull request was opened from it\n');
  });

  test('the branch checked out here is kept', async () => {
    const sha = await finishedBranch('feat/here');
    await git(clone, 'switch', 'feat/here');
    pullsByBranch['feat/here'] = [merged(15, sha)];
    const { stdout } = await pr('cleanup');
    expect(stdout).toBe("Kept feat/here: it's checked out here; switch to another branch first\n");
  });

  test('a dry run says what it would delete and deletes nothing', async () => {
    const sha = await finishedBranch('feat/done');
    pullsByBranch['feat/done'] = [merged(12, sha)];
    const { stdout } = await pr('cleanup', '--dry-run');
    expect(stdout).toBe('Would delete branch feat/done (PR #12)\n');
    expect(await localBranches()).toContain('feat/done');
  });
});

describe('worktrees', () => {
  test("a finished branch's worktree is removed with it", async () => {
    const sha = await finishedBranch('feat/done');
    const path = join(root, 'clone-done');
    await git(clone, 'worktree', 'add', '-q', path, 'feat/done');
    pullsByBranch['feat/done'] = [merged(12, sha)];
    const { stdout } = await pr('cleanup');
    expect(stdout).toBe(`Removed worktree ${path} (PR #12)\nDeleted branch feat/done (PR #12)\n`);
    expect(await worktreePaths()).toEqual([clone]);
    expect(await localBranches()).toEqual(['main']);
  });

  test('a worktree with uncommitted changes is kept, and so is its branch', async () => {
    const sha = await finishedBranch('feat/done');
    const path = join(root, 'clone-done');
    await git(clone, 'worktree', 'add', '-q', path, 'feat/done');
    await writeFile(join(path, 'notes.txt'), 'not committed\n');
    pullsByBranch['feat/done'] = [merged(12, sha)];
    const { stdout } = await pr('cleanup');
    expect(stdout).toBe(`Kept ${path}: its worktree has uncommitted changes\n`);
    expect(await localBranches()).toContain('feat/done');
  });

  test('a worktree on no branch goes once its pull request is finished, and stays while it is open', async () => {
    const doneSha = await finishedBranch('feat/done');
    const openSha = await finishedBranch('feat/open', { deleteOnOrigin: false });
    await git(clone, 'branch', '-D', 'feat/done', 'feat/open');
    const done = join(root, 'clone-pr-12');
    const stillOpen = join(root, 'clone-pr-13');
    await git(clone, 'worktree', 'add', '-q', '--detach', done, doneSha);
    await git(clone, 'worktree', 'add', '-q', '--detach', stillOpen, openSha);
    pullsByCommit[doneSha] = [merged(12, doneSha)];
    pullsByCommit[openSha] = [open(13, openSha)];
    const { stdout } = await pr('cleanup');
    expect(stdout).toBe(`Removed worktree ${done} (PR #12)\nKept ${stillOpen}: pull request #13 is still open\n`);
    expect(await worktreePaths()).toEqual([clone, stillOpen]);
  });
});

test('with --json, prints what was removed and what was kept, each with its pull requests', async () => {
  const done = await finishedBranch('feat/done');
  const path = join(root, 'clone-done');
  await git(clone, 'worktree', 'add', '-q', path, 'feat/done');
  await finishedBranch('spike');
  await finishedBranch('feat/in-review', { deleteOnOrigin: false });
  pullsByBranch['feat/done'] = [merged(12, done)];
  const { stdout, exitCode } = await pr('cleanup', '--json');
  expect(exitCode).toBe(0);
  expect(JSON.parse(stdout)).toEqual({
    removed: [
      { text: `Removed worktree ${path} (PR #12)`, pullRequests: [12] },
      { text: 'Deleted branch feat/done (PR #12)', pullRequests: [12] },
    ],
    kept: [{ text: 'Kept spike: no pull request was opened from it', pullRequests: [] }],
    onGitHub: ['feat/in-review', 'main'],
    deletedLogs: [],
  });
  expect(await localBranches()).toEqual(['feat/in-review', 'main', 'spike']);
});

test('a folder name with a space and a newline is read whole', async () => {
  const sha = await finishedBranch('feat/done');
  await git(clone, 'branch', '-D', 'feat/done');
  const odd = join(root, 'clone pr\n12');
  await git(clone, 'worktree', 'add', '-q', '--detach', odd, sha);
  pullsByCommit[sha] = [merged(12, sha)];
  const { stdout, exitCode } = await pr('cleanup');
  expect(exitCode).toBe(0);
  expect(stdout).toBe(`Removed worktree ${odd} (PR #12)\n`);
  expect(await worktreePaths()).toEqual([clone]);
});

test('a worktree on no branch whose commit was never pushed is kept', async () => {
  const path = join(root, 'clone-pr-12');
  await git(clone, 'worktree', 'add', '-q', '--detach', path, 'main');
  await commit(path);
  const { stdout, exitCode } = await pr('cleanup');
  expect(exitCode).toBe(0);
  expect(stdout).toBe(`Kept ${path}: its commit isn't on GitHub; push it or remove the folder yourself\n`);
  expect(await worktreePaths()).toEqual([clone, path]);
});

test('run from a /pr-feedback worktree (on no branch), it works and leaves that folder alone', async () => {
  const sha = await finishedBranch('feat/done');
  const here = join(root, 'clone-pr-12');
  await git(clone, 'worktree', 'add', '-q', '--detach', here, sha);
  pullsByBranch['feat/done'] = [merged(12, sha)];
  pullsByCommit[sha] = [merged(12, sha)];
  process.chdir(here);
  const { stdout, exitCode } = await pr('cleanup');
  expect(exitCode).toBe(0);
  expect(stdout).toBe('Deleted branch feat/done (PR #12)\n');
  expect(await worktreePaths()).toEqual([clone, here]);
});

test('GitHub failing is reported, and nothing is deleted', async () => {
  const sha = await finishedBranch('feat/done');
  pullsByBranch['feat/done'] = [merged(12, sha)];
  github.use(
    http.get('https://api.github.com/repos/:owner/:repo/pulls', () =>
      HttpResponse.json({ message: 'Server Error' }, { status: 500 }),
    ),
  );
  const { stderr, exitCode } = await pr('cleanup');
  expect(stderr).toMatch(/Couldn't read the pull requests for feat\/done from GitHub/u);
  expect(exitCode).toBe(1);
  expect(await localBranches()).toContain('feat/done');
});

test("a failing git command is reported with the command and git's reason", async () => {
  await git(clone, 'remote', 'remove', 'origin');
  const { stderr, exitCode } = await pr('cleanup');
  expect(stderr).toMatch(
    /^pr-feedback: git fetch --prune origin failed: fatal: 'origin' does not appear to be a git repository/mu,
  );
  expect(exitCode).toBe(1);
});

/** Puts a file in this repo's log folder, and says what GitHub answers about each pull request. */
async function logs(files: string[], states: Record<number, 'open' | 'closed' | 'error'>): Promise<void> {
  await mkdir(stateFile(repo), { recursive: true });
  for (const file of files) await writeFile(stateFile(repo, file), 'a line\n');
  github.use(
    http.get('https://api.github.com/repos/:owner/:repo/pulls/:number', ({ params }) => {
      const number = Number(params['number']);
      const state = states[number] ?? 'error';
      if (state === 'error') return HttpResponse.json({ message: 'Server Error' }, { status: 500 });
      return HttpResponse.json({ number, title: 'A change', state, merged: state === 'closed', head: { ref: 'x' } });
    }),
  );
}

describe("pull requests' log files", () => {
  test("a finished pull request's log is deleted; an open one's, an unread one's and other files stay", async () => {
    await logs(['pr-7.log', 'pr-12.log', 'pr-13.log', 'pr-14.log', 'watch.lock'], {
      7: 'closed',
      12: 'closed',
      13: 'open',
    });
    const { stdout, stderr, exitCode } = await pr('cleanup');
    expect(exitCode).toBe(0);
    expect(stdout).toBe('Deleted the log files of finished pull requests #7, #12\n');
    expect(stderr).toMatch(/Couldn't read whether example-owner\/example-repo#14 was merged/u);
    expect((await readdir(stateFile(repo))).toSorted()).toEqual(['pr-13.log', 'pr-14.log', 'watch.lock']);
  });

  test('with --json, they are listed apart from what was removed; a dry run deletes none', async () => {
    await logs(['pr-12.log'], { 12: 'closed' });
    const { stdout } = await pr('cleanup', '--json', '--dry-run');
    expect(JSON.parse(stdout)).toEqual({ removed: [], kept: [], onGitHub: ['main'], deletedLogs: [12] });
    expect(await readdir(stateFile(repo))).toEqual(['pr-12.log']);
  });

  test('with no log folder yet, there is nothing to clean up', async () => {
    const { stdout, exitCode } = await pr('cleanup');
    expect(exitCode).toBe(0);
    expect(stdout).toBe('Nothing to clean up.\n');
  });
});
