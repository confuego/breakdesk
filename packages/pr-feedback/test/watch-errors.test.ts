// What `pr-feedback watch` prints for the pr-watch plugin, as JSON on stdout: why it failed (people read the
// same error on stderr), and its progress.
import { http, HttpResponse } from 'msw';
import { describe, expect, test, vi } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { github, pr, repo, stateFile } from './harness.ts';

describe('when pr-feedback watch fails', () => {
  test('prints why it failed and how to fix it as JSON, for the plugin, and on stderr, for people', async () => {
    vi.stubEnv('PR_FEEDBACK_CONFIG', '/nowhere/config.json');
    const { stdout, stderr, exitCode } = await pr('watch');
    const message = 'No settings file at /nowhere/config.json';
    const fix = 'Run `pnpm pr-feedback setup` to connect a bot to this repo.';
    expect(exitCode).toBe(1);
    expect(JSON.parse(stdout)).toEqual({ error: { code: 'SettingsMissing', message, fix } });
    expect(stderr).toContain(`${message}\n${fix}`);
  });

  test("gives GitHub's reason, and no fix when there's nothing the person can do", async () => {
    github.use(
      http.get('https://api.github.com/repos/:owner/:repo/pulls', () =>
        HttpResponse.json({ message: 'Bad credentials' }, { status: 401 }),
      ),
    );
    const { stdout, exitCode } = await pr('watch');
    const message =
      "Couldn't read the open pull requests on example-owner/example-repo from GitHub: 401 Bad credentials";
    expect(exitCode).toBe(1);
    expect(JSON.parse(stdout)).toEqual({ error: { code: 'GitHubRequestFailed', message } });
  });
});

test('with --progress, prints one line of JSON for each check that finds nothing new, and one for the result', async () => {
  const pulls = 'https://api.github.com/repos/:owner/:repo/pulls';
  const updatedAt = '2026-12-01T11:00:00Z';
  const pull = (number: number, login: string) => ({
    number,
    title: `Pull request ${number}`,
    html_url: `https://github.com/${repo}/pull/${number}`,
    updated_at: updatedAt,
    user: { login },
  });
  const open = [pull(28, 'example-bot[bot]'), pull(29, 'reviewer')];
  // The watcher has read #28 before, and it hasn't changed since.
  await mkdir(dirname(stateFile('watch.json')), { recursive: true });
  await writeFile(stateFile('watch.json'), JSON.stringify({ [repo]: { '28': { updatedAt, reportedCommentIds: [] } } }));
  // Two checks find the bot's pull request unchanged, then GitHub refuses the third.
  github.use(
    http.get(pulls, () => HttpResponse.json(open), { once: true }),
    http.get(pulls, () => HttpResponse.json(open), { once: true }),
    http.get(pulls, () => HttpResponse.json({ message: 'Bad credentials' }, { status: 401 })),
  );
  const { stdout } = await pr('watch', '--every', '0.01', '--progress');
  const lines = stdout.trimEnd().split('\n');
  const nothingNew = {
    checked: {
      pullRequests: [{ number: 28, title: 'Pull request 28', status: null }],
      finished: [],
      nextCheckInSeconds: 0.01,
      eventStreams: 'no-access',
    },
  };
  const printed = lines.map((line): unknown => JSON.parse(line));
  expect(printed).toHaveLength(3);
  expect(printed.slice(0, 2)).toEqual([nothingNew, nothingNew]);
  expect(printed[2]).toMatchObject({ error: { code: 'GitHubRequestFailed' } });
});
