// The bot's merged and closed pull requests that `pr-feedback watch --progress` prints, against a fake GitHub.
import { http, HttpResponse } from 'msw';
import { graphql } from 'msw/graphql';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { beforeEach, expect, test } from 'vitest';
import { github, pr, repo, stateFile } from './harness.ts';

const pulls = 'https://api.github.com/repos/:owner/:repo/pulls';
const updatedAt = '2026-12-01T11:00:00Z';

/** The pull requests open at each check, by number. After the last one, GitHub refuses the check, which ends the watcher. */
let openAtEachCheck: number[][] = [];

/** One of the bot's pull requests in GitHub's list of open ones. */
const open = (number: number) => ({
  number,
  title: `Pull request ${number}`,
  html_url: `https://github.com/${repo}/pull/${number}`,
  updated_at: updatedAt,
  user: { login: 'example-bot[bot]' },
});

/** GitHub's answer about one pull request. */
const onePull = (answer: (number: number) => Response) =>
  http.get(`${pulls}/:number`, ({ params }) => answer(Number(params['number'])));
const finished = (number: number, merged: boolean) =>
  HttpResponse.json({
    number,
    title: `Pull request ${number}`,
    state: 'closed',
    merged,
    head: { ref: `branch-${number}` },
  });

const page = (...nodes: unknown[]) => ({ pageInfo: { hasNextPage: false, endCursor: null }, nodes });

const seen = { updatedAt, reportedCommentIds: [] };
/** Writes what earlier runs of the watcher saw: these pull requests, unchanged since. */
async function hasSeen(...numbers: number[]): Promise<void> {
  await mkdir(dirname(stateFile('watch.json')), { recursive: true });
  await writeFile(
    stateFile('watch.json'),
    JSON.stringify({ [repo]: Object.fromEntries(numbers.map((number) => [number, seen])) }),
  );
}
const remembers = async (): Promise<unknown> => JSON.parse(await readFile(stateFile('watch.json'), 'utf8'));

/** Runs the watcher until GitHub refuses a check, and returns the finished pull requests it printed at each one before. */
async function watch() {
  const { stdout, stderr } = await pr('watch', '--every', '0.01', '--progress');
  const printed = stdout
    .trimEnd()
    .split('\n')
    .map((line): unknown => JSON.parse(line));
  return { checks: printed.slice(0, -1), stderr };
}
const withFinished = (...expected: unknown[]) => ({ checked: { finished: expected } });
const merged7 = { number: 7, title: 'Pull request 7', merged: true, branch: 'branch-7' };
const closed9 = { number: 9, title: 'Pull request 9', merged: false, branch: 'branch-9' };

beforeEach(async () => {
  await hasSeen(7, 9);
  github.use(
    http.get(pulls, () => {
      const numbers = openAtEachCheck.shift();
      return numbers === undefined
        ? HttpResponse.json({ message: 'Bad credentials' }, { status: 401 })
        : HttpResponse.json(numbers.map((number) => open(number)));
    }),
  );
});

test('a merged or closed pull request is printed once, and then forgotten', async () => {
  openAtEachCheck = [[7, 9], [], []];
  github.use(onePull((number) => finished(number, number === 7)));
  const { checks } = await watch();
  expect(checks).toMatchObject([withFinished(), withFinished(merged7, closed9), withFinished()]);
  expect(await remembers()).toEqual({ [repo]: {} });
});

test('one that is open after all, because it is older than the newest 100, is left out and still remembered', async () => {
  openAtEachCheck = [[9]];
  github.use(
    onePull((number) =>
      HttpResponse.json({ ...open(number), state: 'open', merged: false, head: { ref: `branch-${number}` } }),
    ),
  );
  const { checks } = await watch();
  expect(checks).toMatchObject([withFinished()]);
  expect(await remembers()).toEqual({ [repo]: { '7': seen, '9': seen } });
});

test.each([
  { why: 'GitHub fails', answer: () => new HttpResponse(null, { status: 502 }) },
  { why: "the answer isn't as expected", answer: () => HttpResponse.json({ number: 'seven' }) },
])(
  "one that can't be read is left out with a warning and asked about again, and the rest are printed: $why",
  async ({ answer }) => {
    openAtEachCheck = [[], []];
    github.use(
      http.get(`${pulls}/7`, answer),
      http.get(`${pulls}/9`, () => finished(9, false)),
    );
    const { checks, stderr } = await watch();
    expect(checks).toMatchObject([withFinished(closed9), withFinished()]);
    expect(stderr).toContain('warning: ');
    expect(stderr).toContain(`${repo}#7`);
    // Once at each check.
    expect(stderr.match(/Will ask again at the next check/gu)).toHaveLength(2);
    expect(await remembers()).toEqual({ [repo]: { '7': seen } });
  },
);

test('one merged just as feedback comes in on another is printed by the next run', async () => {
  openAtEachCheck = [[9]];
  await hasSeen(7);
  const githubGraphql = graphql.link('https://api.github.com/graphql');
  const pullRequest = {
    title: 'Pull request 9',
    url: `https://github.com/${repo}/pull/9`,
    headRefName: 'branch-9',
    headRefOid: 'abc123',
    commits: { nodes: [{ commit: { committedDate: '2026-12-01T10:00:00Z' } }] },
    reviewThreads: page(),
    reviews: page(),
    comments: page({
      databaseId: 1,
      author: { login: 'reviewer', kind: 'User' },
      body: 'Rename this',
      createdAt: '2026-12-01T12:00:00Z',
      url: 'https://github.com/c/1',
    }),
  };
  const answer = () => ({ data: { repository: { pullRequest } } });
  github.use(
    onePull((number) => finished(number, true)),
    http.get('https://api.github.com/repos/:owner/:repo/collaborators/:username/permission', () =>
      HttpResponse.json({ permission: 'write' }),
    ),
    githubGraphql.query('PullRequestThreads', () => HttpResponse.json(answer())),
    githubGraphql.query('PullRequestReviews', () => HttpResponse.json(answer())),
    githubGraphql.query('PullRequestComments', () => HttpResponse.json(answer())),
  );
  const { stdout } = await pr('watch', '--every', '0.01', '--progress');
  expect(JSON.parse(stdout)).toMatchObject({ pullRequest: { number: 9 }, comments: [1] });

  openAtEachCheck = [[9]];
  expect((await watch()).checks).toMatchObject([withFinished(merged7)]);
});

test("without --progress, they're forgotten without asking GitHub about them", async () => {
  openAtEachCheck = [[9]];
  // Nothing answers a request about one pull request here, so asking would show up as a warning.
  const { stderr } = await pr('watch', '--every', '0.01');
  expect(stderr).not.toContain('was merged');
  expect(await remembers()).toEqual({ [repo]: { '9': seen } });
});
