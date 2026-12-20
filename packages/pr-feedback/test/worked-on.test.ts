// Which Claude session pushed which branch, with real git: each test gets a throwaway "origin" repo and a clone of it.
import { mkdir, mkdtemp, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simpleGit } from 'simple-git';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { pr, stateFile, repo, workedOn } from './harness.ts';

// The harness puts fake `gh` and `git` first on PATH; these tests need the real git.
const realPath = process.env['PATH'] ?? '';
const startedIn = process.cwd();
let root = '';

const git = async (cwd: string, ...args: string[]) => (await simpleGit(cwd).raw(args)).trim();
const commit = (folder: string) => git(folder, 'commit', '-q', '--allow-empty', '-m', 'a change');
const inSession = (id: string) => vi.stubEnv('CLAUDE_CODE_SESSION_ID', id);

beforeEach(async () => {
  vi.stubEnv('PATH', realPath);
  root = await mkdtemp(join(tmpdir(), 'pr-feedback-worked-on-'));
  await git(root, 'init', '-q', '--bare', '-b', 'main', 'origin.git');
  for (const folder of ['clone', 'elsewhere']) {
    await git(root, 'clone', '-q', 'origin.git', folder);
    await git(join(root, folder), 'config', 'user.name', 'Test');
    await git(join(root, folder), 'config', 'user.email', 'test@example.com');
  }
  process.chdir(join(root, 'clone'));
  await git('.', 'switch', '-q', '-c', 'feat/a');
  await commit('.');
});
afterEach(() => {
  process.chdir(startedIn);
});

test('a push notes the branch for this session, before it has a pull request', async () => {
  inSession('session-1');
  const { exitCode, stderr } = await pr('git', 'push', '-q', 'origin', 'feat/a');
  expect(exitCode).toBe(0);
  expect(workedOn()).toEqual([{ branch: 'feat/a', session: 'session-1' }]);
  expect(stderr).toContain('Noted that this Claude session works on feat/a');
});

test('only this user can read the list', async () => {
  inSession('session-1');
  await pr('git', 'push', '-q', 'origin', 'feat/a');
  const { mode } = await stat(stateFile(...repo.split('/'), 'worked-on.db'));
  expect(mode & 0o777).toBe(0o600);
});

test('a remote branch with no name does not stop the push', async () => {
  await git('.', 'update-ref', 'refs/remotes/origin', 'HEAD');
  // git can't keep refs/remotes/origin/feat/a beside that one, so it only warns that it couldn't record the push.
  inSession('session-1');
  expect((await pr('git', 'push', '-q', 'origin', 'feat/a')).exitCode).toBe(0);
  expect(await git(join(root, 'origin.git'), 'branch', '--list', 'feat/a')).not.toBe('');
});

test('the branch noted is the one pushed, not the one checked out', async () => {
  inSession('session-1');
  await pr('git', 'push', '-q', 'origin', 'HEAD:refs/heads/feat/b');
  expect(workedOn()).toEqual([{ branch: 'feat/b', session: 'session-1' }]);
});

test('each session that pushes to a branch is noted once', async () => {
  for (const id of ['session-1', 'session-1', 'session-2']) {
    inSession(id);
    await commit('.');
    await pr('git', 'push', '-q', 'origin', 'feat/a');
  }
  expect(workedOn()).toEqual([
    { branch: 'feat/a', session: 'session-1' },
    { branch: 'feat/a', session: 'session-2' },
  ]);
});

test('a push by a person is not noted', async () => {
  await pr('git', 'push', '-q', 'origin', 'feat/a');
  expect(await git(join(root, 'origin.git'), 'branch', '--list', 'feat/a')).not.toBe('');
  expect(workedOn()).toEqual([]);
});

test('a push that GitHub refuses is not noted, and keeps its exit code', async () => {
  const elsewhere = join(root, 'elsewhere');
  await git(elsewhere, 'switch', '-q', '-c', 'feat/a');
  await git(elsewhere, 'commit', '-q', '--allow-empty', '-m', 'their change');
  await git(elsewhere, 'push', '-q', 'origin', 'feat/a');
  inSession('session-1');
  const { exitCode } = await pr('git', 'push', '-q', 'origin', 'feat/a');
  expect(exitCode).toBe(1);
  expect(workedOn()).toEqual([]);
});

test('a branch that a fetch brings in during the push is not noted', async () => {
  const elsewhere = join(root, 'elsewhere');
  await git(elsewhere, 'switch', '-q', '-c', 'feat/theirs');
  await commit(elsewhere);
  await git(elsewhere, 'push', '-q', 'origin', 'feat/theirs');
  inSession('session-1');
  // A hook that fetches just before git pushes: to pr-feedback, the same as a fetch by another session at that moment.
  await writeFile('.git/hooks/pre-push', '#!/bin/sh\ngit fetch -q origin\n', { mode: 0o755 });
  await pr('git', 'push', '-q', 'origin', 'feat/a');
  expect(await git('.', 'branch', '-r', '--list', 'origin/feat/theirs')).not.toBe('');
  expect(workedOn()).toEqual([{ branch: 'feat/a', session: 'session-1' }]);
});

test('deleting a branch on GitHub does not note it', async () => {
  await git('.', 'push', '-q', 'origin', 'feat/a');
  inSession('session-1');
  expect((await pr('git', 'push', '-q', 'origin', '--delete', 'feat/a')).exitCode).toBe(0);
  expect(workedOn()).toEqual([]);
});

test('when the list cannot be saved, the push still succeeds, with a warning', async () => {
  inSession('session-1');
  await mkdir(stateFile(...repo.split('/'), 'worked-on.db'), { recursive: true });
  const { exitCode, stderr } = await pr('git', 'push', '-q', 'origin', 'feat/a');
  expect(exitCode).toBe(0);
  expect(await git(join(root, 'origin.git'), 'branch', '--list', 'feat/a')).not.toBe('');
  expect(stderr).toMatch(/warning: Couldn't note in .*worked-on\.db that this Claude session works on feat\/a/u);
});
