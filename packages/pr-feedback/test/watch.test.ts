// `pr-feedback watch`: waits for review feedback on the bot's open pull requests that it hasn't reported before,
// against a fake GitHub. `reviewer` has write access; the bot is `example-bot[bot]`.
import { readFile, stat, writeFile } from 'node:fs/promises';
import { http, HttpResponse } from 'msw';
import { graphql } from 'msw/graphql';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { github, pr, stateFile } from './harness.ts';

const githubGraphql = graphql.link('https://api.github.com/graphql');
const lastCommitAt = '2026-12-01T10:00:00Z';
const page = <T>(nodes: T[]) => ({ pageInfo: { hasNextPage: false, endCursor: null }, nodes });

type Comment = { databaseId: number; author: { login: string; kind: string }; body: string };
type Pull = {
  number: number;
  author: string;
  updatedAt: string;
  threads: Comment[][];
  /** Whether the lines its threads are on have changed since. */
  outdated: boolean;
  comments: Comment[];
};

/** The fake GitHub's open pull requests; tests change them between checks. */
let pulls: Pull[] = [];
/** How many times each pull request's feedback was read. */
let reads: Record<number, number> = {};
/** What changes on GitHub just before a given check of the open pull requests, keyed by how many checks came before. */
let changesAt = new Map<number, () => void>();

const reviewer = (databaseId: number, body = 'Rename this'): Comment => ({
  databaseId,
  author: { login: 'reviewer', kind: 'User' },
  body,
});
const botReply = (databaseId: number): Comment => ({
  databaseId,
  author: { login: 'example-bot', kind: 'Bot' },
  body: 'Fixed in abc1234',
});
const botPull = (number: number, parts: Partial<Pull> = {}): Pull => ({
  number,
  author: 'example-bot[bot]',
  updatedAt: '2026-12-01T11:00:00Z',
  threads: [],
  outdated: false,
  comments: [],
  ...parts,
});

function pullFor(variables: Record<string, unknown>): Pull {
  const pull = pulls.find(({ number }) => number === variables['number']);
  if (pull === undefined) throw new Error(`No pull request ${String(variables['number'])}`);
  return pull;
}

const fields = (c: Comment) => ({
  ...c,
  createdAt: '2026-12-01T10:30:00Z',
  url: `https://github.com/c/${c.databaseId}`,
});

beforeEach(() => {
  pulls = [];
  reads = {};
  changesAt = new Map();
  let checks = 0;
  github.use(
    http.get('https://api.github.com/repos/:owner/:repo/pulls', () => {
      changesAt.get(checks++)?.();
      return HttpResponse.json(
        pulls.map((pull) => ({
          number: pull.number,
          title: `Pull request ${pull.number}`,
          html_url: `https://github.com/example-owner/example-repo/pull/${pull.number}`,
          updated_at: pull.updatedAt,
          user: { login: pull.author },
        })),
      );
    }),
    http.get('https://api.github.com/repos/:owner/:repo/collaborators/:username/permission', ({ params }) =>
      params['username'] === 'reviewer'
        ? HttpResponse.json({ permission: 'write' })
        : HttpResponse.json({ message: 'Not Found' }, { status: 404 }),
    ),
    githubGraphql.query('PullRequestThreads', ({ variables }) => {
      const pull = pullFor(variables);
      reads[pull.number] = (reads[pull.number] ?? 0) + 1;
      return HttpResponse.json({
        data: {
          repository: {
            pullRequest: {
              title: `Pull request ${pull.number}`,
              url: `https://github.com/example-owner/example-repo/pull/${pull.number}`,
              headRefName: 'a-branch',
              headRefOid: 'abc123',
              commits: { nodes: [{ commit: { committedDate: lastCommitAt } }] },
              reviewThreads: page(
                pull.threads.map((comments, index) => ({
                  id: `thread-${index}`,
                  isResolved: false,
                  isOutdated: pull.outdated,
                  path: 'src/a.ts',
                  line: 3,
                  comments: { nodes: comments.map((c) => ({ ...fields(c), diffHunk: '@@ -1 +1 @@' })) },
                })),
              ),
            },
          },
        },
      });
    }),
    githubGraphql.query('PullRequestReviews', () =>
      HttpResponse.json({ data: { repository: { pullRequest: { reviews: page([]) } } } }),
    ),
    githubGraphql.query('PullRequestComments', ({ variables }) =>
      HttpResponse.json({
        data: { repository: { pullRequest: { comments: page(pullFor(variables).comments.map(fields)) } } },
      }),
    ),
  );
});

/** Runs `pr-feedback watch` checking every 10ms, and returns what it reported. */
async function watch() {
  vi.stubEnv('PR_FEEDBACK_LOG', 'warn');
  const { stdout, stderr, exitCode } = await pr('watch', '--every', '0.01');
  expect({ stderr, exitCode }).toEqual({ stderr: '', exitCode: 0 });
  const reported: unknown = JSON.parse(stdout);
  return reported;
}

/** GitHub refusing to list pull requests with any token but `working()`; with that one, `beforeEach`'s handler answers. */
const refusesAllBut = (working: () => string) =>
  http.get('https://api.github.com/repos/:owner/:repo/pulls', ({ request }) =>
    request.headers.get('authorization') === `token ${working()}`
      ? undefined
      : HttpResponse.json({ message: 'Bad credentials' }, { status: 401 }),
  );

describe('pr-feedback watch', () => {
  test("reports feedback on the bot's pull requests, and nobody else's", async () => {
    pulls = [botPull(8, { author: 'someone', comments: [reviewer(2)] }), botPull(7, { threads: [[reviewer(1)]] })];
    expect(await watch()).toEqual({
      pullRequest: { number: 7, title: 'Pull request 7', url: 'https://github.com/example-owner/example-repo/pull/7' },
      comments: [1],
    });
    expect(reads[8]).toBeUndefined();
  });

  test('reports each comment once: the next run waits for a new one, and reports only that', async () => {
    pulls = [botPull(7, { threads: [[reviewer(1)]] })];
    await watch();
    changesAt.set(3, () => {
      pulls = [botPull(7, { threads: [[reviewer(1), reviewer(3, 'And this one')]], updatedAt: '2026-12-01T12:00Z' })];
    });
    expect(await watch()).toMatchObject({ pullRequest: { number: 7 }, comments: [3] });
  });

  test("doesn't read a pull request again until GitHub says it changed", async () => {
    pulls = [botPull(7, { threads: [[reviewer(1)]] })];
    await watch();
    changesAt.set(5, () => {
      pulls = [...pulls, botPull(9, { comments: [reviewer(4)] })];
    });
    expect(await watch()).toMatchObject({ pullRequest: { number: 9 } });
    expect(reads[7]).toBe(1);
  });

  test("doesn't report the bot's own replies as new feedback", async () => {
    pulls = [botPull(7, { threads: [[reviewer(1)]] })];
    await watch();
    changesAt.set(1, () => {
      pulls = [botPull(7, { threads: [[reviewer(1), botReply(5)]], updatedAt: '2026-12-01T13:00Z' })];
    });
    changesAt.set(3, () => {
      pulls = [...pulls, botPull(9, { comments: [reviewer(6)] })];
    });
    expect(await watch()).toMatchObject({ pullRequest: { number: 9 }, comments: [6] });
  });

  test('the first time it reads a pull request, skips the threads where the bot replied last', async () => {
    pulls = [
      botPull(7, {
        threads: [
          [reviewer(1), botReply(2)],
          [reviewer(3), botReply(4), reviewer(5)],
        ],
      }),
    ];
    expect(await watch()).toMatchObject({ pullRequest: { number: 7 }, comments: [3, 5] });
  });

  test('reports a reply to a thread it skipped', async () => {
    pulls = [botPull(7, { threads: [[reviewer(1), botReply(2)]] })];
    changesAt.set(2, () => {
      pulls = [botPull(7, { threads: [[reviewer(1), botReply(2), reviewer(3)]], updatedAt: '2026-12-01T12:00:00Z' })];
    });
    expect(await watch()).toMatchObject({ pullRequest: { number: 7 }, comments: [3] });
  });

  test('skips answered threads on a pull request it had to leave until the next check', async () => {
    const answered = [reviewer(2), botReply(3)];
    pulls = [botPull(7, { threads: [[reviewer(1)]] }), botPull(9, { threads: [answered, [reviewer(4)]] })];
    expect(await watch()).toMatchObject({ pullRequest: { number: 7 }, comments: [1] });
    expect(await watch()).toMatchObject({ pullRequest: { number: 9 }, comments: [4] });
  });

  test('the first time, skips threads on lines that have changed since, and reports a later reply there', async () => {
    pulls = [botPull(7, { threads: [[reviewer(1)]], outdated: true })];
    changesAt.set(2, () => {
      const threads = [[reviewer(1), reviewer(2)]];
      pulls = [botPull(7, { threads, outdated: true, updatedAt: '2026-12-01T12:00:00Z' })];
    });
    expect(await watch()).toMatchObject({ pullRequest: { number: 7 }, comments: [2] });
  });

  test("remembers the pull requests it has read when a check fails, so a reply there isn't skipped", async () => {
    const pull = { threads: [[reviewer(1)]], outdated: true, comments: [reviewer(2)] };
    pulls = [botPull(7, pull)];
    expect(await watch()).toMatchObject({ comments: [2] });

    pulls = [botPull(7, { ...pull, threads: [[reviewer(1), reviewer(3)]], updatedAt: '2026-12-01T12:00:00Z' })];
    github.use(
      githubGraphql.query('PullRequestThreads', () => new HttpResponse(null, { status: 502 }), { once: true }),
    );
    expect(await pr('watch', '--every', '0.01')).toMatchObject({ exitCode: 1 });
    expect(await watch()).toMatchObject({ comments: [3] });
  });

  test('keeps what it reported in a file only you can read', async () => {
    pulls = [botPull(7, { threads: [[reviewer(1)]] })];
    await watch();
    const path = stateFile('watch.json');
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
      'example-owner/example-repo': { '7': { updatedAt: '2026-12-01T11:00:00Z', reportedCommentIds: [1] } },
    });
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  test("starts afresh, with a warning, when the file isn't one it wrote", async () => {
    pulls = [botPull(7, { threads: [[reviewer(1)]] })];
    await watch();
    const path = stateFile('watch.json');
    await writeFile(path, '{"not": "this"}');
    const { stdout, stderr } = await pr('watch', '--every', '0.01');
    expect(stderr).toMatch(/^pr-feedback: warning: Starting afresh: .*watch\.json isn't what the watcher writes/mu);
    expect(JSON.parse(stdout)).toMatchObject({ comments: [1] });
  });

  test('refuses to start while another watcher is running for the repo, and starts once it has ended', async () => {
    const firstIsWatching = Promise.withResolvers<void>();
    changesAt = new Map([[0, firstIsWatching.resolve]]);
    const first = pr('watch', '--every', '0.01');
    await firstIsWatching.promise;

    const second = await pr('watch', '--every', '0.01');
    expect(second.exitCode).toBe(1);
    expect(JSON.parse(second.stdout)).toMatchObject({ error: { code: 'WatcherAlreadyRunning' } });
    expect(second.stderr).toContain(
      "Another pr-feedback watch is already running for example-owner/example-repo on this computer, so this one didn't start",
    );

    // The first is still watching: it ends by finding this comment, and the next watcher reports only the one after.
    pulls = [botPull(7, { comments: [reviewer(1)] })];
    await first;
    pulls = [botPull(7, { comments: [reviewer(1), reviewer(2)], updatedAt: '2026-12-01T12:00:00Z' })];
    expect(await watch()).toMatchObject({ comments: [2] });
  });

  test('keeps watching after its token runs out, with a new token for the same repo only', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'Temporal'] });
    const asked: unknown[] = [];
    let working = '';
    github.use(
      http.post('https://api.github.com/app/installations/1001/access_tokens', async ({ request }) => {
        asked.push(await request.json());
        working = `token-${asked.length}`;
        return HttpResponse.json(
          {
            token: working,
            expires_at: Temporal.Now.instant().add({ hours: 1 }).toString(),
            permissions: { contents: 'write', pull_requests: 'write' },
            repository_selection: 'selected',
          },
          { status: 201 },
        );
      }),
      refusesAllBut(() => working),
    );
    changesAt = new Map([
      [
        2,
        () => {
          working = 'none: the first token has run out';
          vi.setSystemTime(Temporal.Now.instant().add({ hours: 1 }).epochMilliseconds);
        },
      ],
      // Only found by a check after the first token ran out.
      [
        3,
        () => {
          pulls = [botPull(7, { comments: [reviewer(1)] })];
        },
      ],
    ]);
    expect(await watch()).toMatchObject({ pullRequest: { number: 7 }, comments: [1] });
    expect(asked).toEqual([{ repositories: ['example-repo'] }, { repositories: ['example-repo'] }]);
  });

  test("says why GitHub refused, when it can't go on", async () => {
    github.use(refusesAllBut(() => 'another token'));
    const { stderr, exitCode } = await pr('watch', '--every', '0.01');
    expect(exitCode).toBe(1);
    expect(stderr).toContain(
      "Couldn't read the open pull requests on example-owner/example-repo from GitHub: 401 Bad credentials",
    );
  });

  test('refuses an interval that isn’t a positive number of seconds', async () => {
    const { stderr, exitCode } = await pr('watch', '--every', 'soon');
    expect({ stderr, exitCode }).toEqual({
      stderr: "error: option '--every <seconds>' argument 'soon' is invalid. soon isn't a number of seconds\n",
      exitCode: 1,
    });
  });
});
