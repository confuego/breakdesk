// The CI and review status that `pr-feedback watch --progress` prints for each of the bot's open pull requests, against
// a fake GitHub.
import { http, HttpResponse } from 'msw';
import { graphql } from 'msw/graphql';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { botToken, github, pr, repo } from './harness.ts';

const githubGraphql = graphql.link('https://api.github.com/graphql');
const pulls = 'https://api.github.com/repos/:owner/:repo/pulls';

/** A pull request as GitHub's GraphQL API describes it. */
type Node = {
  number: number;
  isDraft: boolean;
  reviewDecision: string | null;
  statusCheckRollup: { state: string } | null;
};
const node = (parts: Partial<Node> = {}): Node => ({
  number: 7,
  isDraft: false,
  reviewDecision: 'REVIEW_REQUIRED',
  statusCheckRollup: { state: 'SUCCESS' },
  ...parts,
});

// How GitHub answers the request for the statuses.
const says = (...nodes: unknown[]) =>
  githubGraphql.query('PullRequestStatuses', () =>
    HttpResponse.json({ data: { repository: { pullRequests: { nodes } } } }),
  );
const fails = () => githubGraphql.query('PullRequestStatuses', () => new HttpResponse(null, { status: 502 }));
const refuses = () =>
  githubGraphql.query('PullRequestStatuses', () =>
    HttpResponse.json({ data: null, errors: [{ message: 'Resource not accessible by integration' }] }),
  );
/** Sends the start of an answer, and never the rest. */
const stopsHalfway = () =>
  githubGraphql.query('PullRequestStatuses', () => {
    const half = new ReadableStream<Uint8Array>({
      start(stream) {
        stream.enqueue(new TextEncoder().encode('{"data":'));
      },
    });
    return new Response(half, { headers: { 'content-type': 'application/json', 'content-length': '500' } });
  });
const neverAnswers = () => githubGraphql.query('PullRequestStatuses', () => new Promise<never>(() => {}));

/** How many checks the watcher makes before GitHub refuses one, which ends it. */
let checks = 1;
/** Called at the start of each check. */
let onCheck: () => void = () => {};

beforeEach(() => {
  checks = 1;
  onCheck = () => {};
  let made = 0;
  const open = { number: 7, title: 'Pull request 7', html_url: `https://github.com/${repo}/pull/7` };
  const page = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] };
  github.use(
    http.get(pulls, () => {
      onCheck();
      return made++ < checks
        ? HttpResponse.json([{ ...open, updated_at: '2026-12-01T11:00:00Z', user: { login: 'example-bot[bot]' } }])
        : HttpResponse.json({ message: 'Bad credentials' }, { status: 401 });
    }),
    // No feedback on it.
    githubGraphql.query('PullRequestThreads', () => {
      const commits = { nodes: [{ commit: { committedDate: '2026-12-01T10:00:00Z' } }] };
      const pull = { title: open.title, url: open.html_url, headRefName: 'a-branch', headRefOid: 'abc123', commits };
      return HttpResponse.json({ data: { repository: { pullRequest: { ...pull, reviewThreads: page } } } });
    }),
    githubGraphql.query('PullRequestReviews', () =>
      HttpResponse.json({ data: { repository: { pullRequest: { reviews: page } } } }),
    ),
    githubGraphql.query('PullRequestComments', () =>
      HttpResponse.json({ data: { repository: { pullRequest: { comments: page } } } }),
    ),
  );
});

/** Runs the watcher until GitHub refuses a check, and returns what it printed for each check before that. */
async function watch(...options: string[]) {
  vi.stubEnv('PR_FEEDBACK_LOG', 'warn');
  const { stdout, stderr } = await pr('watch', '--every', '0.01', ...options);
  const printed = stdout
    .trimEnd()
    .split('\n')
    .map((line): unknown => JSON.parse(line));
  return { checked: printed.slice(0, -1), stderr };
}
const withStatus = (status: unknown) => ({ checked: { pullRequests: [{ number: 7, status }] } });

describe('the status of each pull request', () => {
  test.each([
    { rollup: { state: 'SUCCESS' }, ci: 'passed' },
    { rollup: { state: 'FAILURE' }, ci: 'failed' },
    { rollup: { state: 'ERROR' }, ci: 'failed' },
    { rollup: { state: 'PENDING' }, ci: 'running' },
    { rollup: { state: 'EXPECTED' }, ci: 'running' },
    { rollup: { state: 'SOMETHING_NEW' }, ci: 'unknown' },
    { rollup: null, ci: 'none' },
  ])('says CI is "$ci" when GitHub says $rollup', async ({ rollup, ci }) => {
    github.use(says(node({ statusCheckRollup: rollup })));
    expect((await watch('--progress')).checked).toMatchObject([withStatus({ ci, review: 'waiting' })]);
  });

  test.each([
    { reviewDecision: 'REVIEW_REQUIRED', isDraft: false, review: 'waiting' },
    { reviewDecision: 'APPROVED', isDraft: false, review: 'approved' },
    { reviewDecision: 'CHANGES_REQUESTED', isDraft: false, review: 'changes-requested' },
    { reviewDecision: 'SOMETHING_NEW', isDraft: false, review: 'unknown' },
    { reviewDecision: null, isDraft: false, review: 'not-required' },
    { reviewDecision: 'REVIEW_REQUIRED', isDraft: true, review: 'draft' },
  ])(
    'says the review is "$review" when GitHub says $reviewDecision and draft is $isDraft',
    async ({ review, ...parts }) => {
      github.use(says(node(parts)));
      expect((await watch('--progress')).checked).toMatchObject([withStatus({ ci: 'passed', review })]);
    },
  );
});

describe("when the statuses can't be read", () => {
  test.each([
    { why: 'GitHub fails', handler: fails() },
    { why: "the bot isn't allowed to", handler: refuses() },
    { why: "the answer isn't as expected", handler: says({ number: 'seven' }) },
  ])('keeps checking for reviews and warns once: $why', async ({ handler }) => {
    checks = 3;
    github.use(handler);
    const { checked, stderr } = await watch('--progress');
    expect(checked).toMatchObject([withStatus(null), withStatus(null), withStatus(null)]);
    expect(stderr.match(/Still watching for reviews/gu)).toHaveLength(1);
    expect(stderr).not.toContain(botToken);
  });

  test('warns again when they fail after working', async () => {
    checks = 3;
    const works = says(node());
    // One answer for each check: GitHub fails, works, then fails again.
    const answers = [fails(), works, fails()];
    onCheck = () => {
      github.use(...answers.splice(0, 1));
    };
    const { checked, stderr } = await watch('--progress');
    expect(checked).toMatchObject([
      withStatus(null),
      withStatus({ ci: 'passed', review: 'waiting' }),
      withStatus(null),
    ]);
    expect(stderr.match(/Still watching for reviews/gu)).toHaveLength(2);
  });

  describe("when GitHub doesn't answer in time", () => {
    const limits: number[] = [];
    beforeEach(() => {
      // The limit on reading the statuses, made short for the tests. The limit on renewing the bot's token stays as it is,
      // so a renewal that hangs is still hanging when this one is up.
      limits.length = 0;
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
        limits.push(ms);
        return timeout(ms === 10_000 ? 20 : ms);
      });
    });

    test.each([
      { why: 'no answer comes', handler: neverAnswers() },
      { why: 'the answer stops halfway', handler: stopsHalfway() },
    ])('stops waiting after 10 seconds, and says it couldn’t read them: $why', async ({ handler }) => {
      github.use(handler);
      const { checked, stderr } = await watch('--progress');
      expect(checked).toMatchObject([withStatus(null)]);
      expect(stderr).toContain("Couldn't read the pull requests' CI and review status");
      expect(limits).toContain(10_000);
    });

    test("stops waiting for a new token too, when the bot's has run out", async () => {
      vi.useFakeTimers({ toFake: ['Date', 'Temporal'] });
      checks = 2;
      const renewal = Promise.withResolvers<void>();
      const tokenRunsOut = () => {
        vi.setSystemTime(Temporal.Now.instant().add({ hours: 1 }).epochMilliseconds);
        github.use(
          http.post('https://api.github.com/app/installations/1001/access_tokens', async () => {
            await renewal.promise;
            return HttpResponse.json({ message: 'Bad credentials' }, { status: 401 });
          }),
        );
      };
      // During the second check, which only looks at the list. The first also reads the pull request, with a token.
      const changes = [() => {}, tokenRunsOut];
      onCheck = () => changes.shift()?.();
      github.use(says(node()));
      const printed = vi.spyOn(process.stdout, 'write');
      const watching = watch('--progress');
      // The second check is reported while GitHub still hasn't given a new token.
      await vi.waitFor(() => {
        expect(printed).toHaveBeenCalledTimes(2);
      });
      renewal.resolve();
      expect((await watching).checked).toMatchObject([
        withStatus({ ci: 'passed', review: 'waiting' }),
        withStatus(null),
      ]);
    });
  });
});

test("without --progress, doesn't ask for the statuses", async () => {
  // Asking would fail, and say so.
  github.use(fails());
  checks = 2;
  const { stderr } = await pr('watch', '--every', '0.01');
  expect(stderr).not.toContain('Still watching for reviews');
});
