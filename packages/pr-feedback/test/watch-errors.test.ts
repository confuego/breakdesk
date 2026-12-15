// What `pr-feedback watch` prints when it fails: JSON on stdout, which the pr-feedback-watch plugin reads, and the same
// error on stderr for people.
import { http, HttpResponse } from 'msw';
import { describe, expect, test, vi } from 'vitest';
import { github, pr } from './harness.ts';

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
