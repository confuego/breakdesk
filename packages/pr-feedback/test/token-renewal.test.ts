// What happens when GitHub doesn't give the bot a token properly: at the start of a command, and when `watch` has run
// for longer than the hour a token lasts and needs a new one.
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { github, pr } from './harness.ts';

const accessTokens = 'https://api.github.com/app/installations/1001/access_tokens';

/** GitHub's answer that gives the bot this token, which lasts an hour. */
const gives = (token: string) =>
  HttpResponse.json(
    {
      token,
      expires_at: Temporal.Now.instant().add({ hours: 1 }).toString(),
      permissions: { contents: 'write', pull_requests: 'write' },
      repository_selection: 'selected',
    },
    { status: 201 },
  );

const neverAnswers = () => new Promise<never>(() => {});

/** The start of an answer. The rest never comes, or the connection is cut. */
const half = (then: 'stops' | 'is cut') => () => {
  const body = new ReadableStream<Uint8Array>({
    start(stream) {
      stream.enqueue(new TextEncoder().encode('{"token":'));
    },
    pull(stream) {
      if (then === 'is cut') stream.error(new Error('connection cut'));
      return then === 'stops' ? neverAnswers() : undefined;
    },
  });
  return new Response(body, {
    status: 201,
    headers: { 'content-type': 'application/json', 'content-length': '500' },
  });
};

const badAnswers = [
  { why: 'no answer comes', answer: neverAnswers },
  { why: 'the answer stops halfway', answer: half('stops') },
  { why: 'the connection is cut halfway', answer: half('is cut') },
  { why: 'the answer has no token', answer: () => HttpResponse.json({}, { status: 201 }) },
];

const limits: number[] = [];
beforeEach(() => {
  // The time limits, made short for the tests.
  limits.length = 0;
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    limits.push(ms);
    return timeout(50);
  });
});

describe("when GitHub doesn't give the bot a token properly", () => {
  test.each(badAnswers)('a command says so and stops: $why', async ({ answer }) => {
    github.use(http.post(accessTokens, answer));
    const { stdout, stderr, exitCode } = await pr('token');
    expect(stderr).toContain("Couldn't get a token for example-bot on example-owner/example-repo");
    expect(stdout).toBe('');
    expect(exitCode).toBe(1);
    expect(limits).toContain(30_000);
  });

  test.each(badAnswers)('the watcher asks for another token the next time it needs one: $why', async ({ answer }) => {
    vi.useFakeTimers({ toFake: ['Date', 'Temporal'] });
    // The first token works, the second request for one goes wrong, and the third works.
    const answers = [() => gives('token-1'), answer, () => gives('token-3')];
    const usedForChecks: (string | null)[] = [];
    const checks = [
      () => {
        // The bot's token runs out.
        vi.setSystemTime(Temporal.Now.instant().add({ hours: 1 }).epochMilliseconds);
        return HttpResponse.json([]);
      },
      // Ends the watcher.
      () => HttpResponse.json({ message: 'Bad credentials' }, { status: 401 }),
    ];
    github.use(
      http.post(accessTokens, () => answers.shift()?.()),
      // GitHub doesn't say whether the bot has event streams, so the watcher asks again before each check. That's the
      // request the second token is for.
      http.get('https://api.github.com/event-subscriptions', () => new HttpResponse(null, { status: 502 })),
      http.get('https://api.github.com/repos/:owner/:repo/pulls', ({ request }) => {
        usedForChecks.push(request.headers.get('authorization'));
        return checks.shift()?.();
      }),
    );
    await pr('watch', '--every', '0.01');
    expect(usedForChecks).toEqual(['token token-1', 'token token-3']);
  });
});
