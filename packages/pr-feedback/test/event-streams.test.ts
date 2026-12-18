// `pr-feedback watch` with GitHub's event streams: an event makes it check straight away, and it goes on without them
// when they fail. Most tests leave an hour between regular checks, so only an event can make it check sooner.
import { readFile } from 'node:fs/promises';
import { http, HttpResponse } from 'msw';
import { graphql } from 'msw/graphql';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { botToken, github, pr, repo, stateFile } from './harness.ts';

const subscriptions = 'https://api.github.com/event-subscriptions';
const githubGraphql = graphql.link('https://api.github.com/graphql');
const page = <T>(nodes: T[]) => ({ pageInfo: { hasNextPage: false, endCursor: null }, nodes });
/** An hour between regular checks, and almost no gap before one that an event asks for. */
const eventsOnly = ['--every', '3600', '--gap', '0.01'];
const review = 'event: com.github.pull_request.review.submitted.v1\nid: 1\ndata: {"specversion":"1.0"}\n\n';

/** The bot's open pull requests on the fake GitHub, and whether a person has commented on them. */
let open: number[] = [];
let hasComment = false;
/** When the watcher checked GitHub, in milliseconds. */
let checks: number[] = [];
/** What happens on GitHub during a given check, by how many checks came before it. */
let during = new Map<number, () => void>();
/** The subscriptions the watcher asked for, and the streams it opened, in order. */
let subscribed: unknown[] = [];
let streams: FakeStream[] = [];
/** Called each time the watcher opens a stream. */
let onStream: (stream: FakeStream) => void = () => undefined;

/** One stream the watcher opened: what it signed in with, and what GitHub sends. */
type FakeStream = {
  id: string;
  authorization: string | null;
  send: (text: string) => void;
  end: () => void;
  closedByWatcher: Promise<void>;
};

const pull = (number: number) => ({
  number,
  title: `Pull request ${number}`,
  html_url: `https://github.com/${repo}/pull/${number}`,
  updated_at: hasComment ? '2026-12-01T12:00:00Z' : '2026-12-01T11:00:00Z',
  user: { login: 'example-bot[bot]' },
});

const comment = {
  databaseId: 1,
  author: { login: 'reviewer', kind: 'User' },
  body: 'Rename this',
  createdAt: '2026-12-01T12:00:00Z',
  url: 'https://github.com/c/1',
};

/** GitHub saying the bot has access to event streams. */
const hasAccess = http.get(subscriptions, () => HttpResponse.json({ subscriptions: [] }));

/** Turns event streams on for the bot. */
const eventStreamsOn = () => [
  hasAccess,
  http.post(subscriptions, async ({ request }) => {
    subscribed.push(await request.json());
    return HttpResponse.json({ id: `sub_${subscribed.length}` }, { status: 201 });
  }),
  http.get('https://api.github.com/event-subscriptions/:id/events', ({ params, request }) => {
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    const writer = writable.getWriter();
    const closed = Promise.withResolvers<void>();
    request.signal.addEventListener('abort', () => {
      closed.resolve();
    });
    const stream: FakeStream = {
      id: String(params['id']),
      authorization: request.headers.get('authorization'),
      // The watcher may already have closed the stream, which is fine here.
      send: (text) => void writer.write(new TextEncoder().encode(text)).catch(() => undefined),
      end: () => void writer.close().catch(() => undefined),
      closedByWatcher: closed.promise,
    };
    // GitHub sends comments to keep a stream open. msw only answers once the body has started, so start with one.
    stream.send(': keep-alive\n\n');
    streams.push(stream);
    onStream(stream);
    return new HttpResponse(readable, { headers: { 'content-type': 'text/event-stream' } });
  }),
];

/** A stream that ends an hour later, when the token that opened it runs out. */
function endsWithItsToken(stream: FakeStream): void {
  vi.setSystemTime(Temporal.Now.instant().add({ hours: 1 }).epochMilliseconds);
  stream.send('event: github.stream.end\ndata: {"outcome":"reconnect"}\n\n');
  stream.end();
}

/** A stream that opens, then fails: it sends an event that never ends, and is longer than the watcher accepts. */
function breaks(stream: FakeStream): void {
  stream.send(`data: ${'x'.repeat(1_000_001)}`);
}

/** GitHub sends an event on the first stream. */
function sendsReview(): void {
  streams[0]?.send(review);
}

/** GitHub refusing a request with this status. */
const refuse =
  (status: number, headers = {}) =>
  () =>
    HttpResponse.json({ message: "No, this bot can't" }, { status, headers });

/** Someone comments on the pull request. */
function bringsFeedback(): void {
  hasComment = true;
}

beforeEach(() => {
  open = [7];
  hasComment = false;
  checks = [];
  during = new Map();
  subscribed = [];
  streams = [];
  onStream = () => undefined;
  const pullRequest = {
    title: 'Pull request 7',
    url: `https://github.com/${repo}/pull/7`,
    headRefName: 'a-branch',
    headRefOid: 'abc123',
    commits: { nodes: [{ commit: { committedDate: '2026-12-01T10:00:00Z' } }] },
    reviewThreads: page([]),
    reviews: page([]),
  };
  const answer = () => ({
    data: { repository: { pullRequest: { ...pullRequest, comments: page(hasComment ? [comment] : []) } } },
  });
  github.use(
    http.get('https://api.github.com/repos/:owner/:repo/pulls', () => {
      during.get(checks.length)?.();
      checks.push(performance.now());
      return HttpResponse.json(open.map((number) => pull(number)));
    }),
    http.get('https://api.github.com/repos/:owner/:repo/collaborators/:username/permission', () =>
      HttpResponse.json({ permission: 'write' }),
    ),
    githubGraphql.query('PullRequestThreads', () => HttpResponse.json(answer())),
    githubGraphql.query('PullRequestReviews', () => HttpResponse.json(answer())),
    githubGraphql.query('PullRequestComments', () => HttpResponse.json(answer())),
  );
});

const found = { pullRequest: { number: 7 }, comments: [1] };
/** What `watch --progress` printed: a line for each check that found nothing, then what it found. */
const printed = (stdout: string) =>
  stdout
    .trimEnd()
    .split('\n')
    .map((line): unknown => JSON.parse(line));

describe("pr-feedback watch with GitHub's event streams", () => {
  test('checks straight away when GitHub sends an event', async () => {
    github.use(...eventStreamsOn());
    // Check 0 finds nothing. Opening the stream leads to check 1, which finds nothing either. Then the review comes in.
    during.set(1, () => {
      setTimeout(() => {
        hasComment = true;
        streams[0]?.send(review);
      }, 50);
    });
    const { stdout } = await pr('watch', ...eventsOnly);
    expect(JSON.parse(stdout)).toMatchObject(found);
    expect(checks).toHaveLength(3);
    expect(subscribed).toEqual([
      {
        resource_url: `https://github.com/${repo}/pull/7`,
        event_types: ['com.github.pull_request.review.submitted.v1', 'com.github.pull_request.state.changed.v1'],
      },
    ]);
    expect(streams).toMatchObject([{ id: 'sub_1', authorization: `token ${botToken}` }]);
    // An open stream would keep the program running.
    await streams[0]?.closedByWatcher;
  });

  test('finds feedback that came in just before the stream opened', async () => {
    github.use(...eventStreamsOn());
    onStream = bringsFeedback;
    const { stdout } = await pr('watch', ...eventsOnly);
    expect(JSON.parse(stdout)).toMatchObject(found);
  });

  test('checks again when an event comes in during a check', async () => {
    github.use(...eventStreamsOn());
    during.set(1, sendsReview);
    during.set(2, bringsFeedback);
    const { stdout } = await pr('watch', ...eventsOnly);
    expect(JSON.parse(stdout)).toMatchObject(found);
  });

  test('when events never stop, leaves a gap between checks', async () => {
    github.use(...eventStreamsOn());
    for (const check of [1, 2, 3]) during.set(check, sendsReview);
    during.set(4, bringsFeedback);
    const { stdout } = await pr('watch', '--every', '3600', '--gap', '0.2');
    expect(JSON.parse(stdout)).toMatchObject(found);
    const gaps = checks.slice(1).map((at, index) => at - Number(checks[index]));
    expect(gaps).toHaveLength(4);
    // A little less than 200, because timers can be a millisecond early.
    expect(Math.min(...gaps)).toBeGreaterThan(190);
  });

  test('when events never stop, still makes its regular checks, which find new pull requests to listen to', async () => {
    github.use(...eventStreamsOn());
    for (let check = 1; check < 1000; check++) during.set(check, sendsReview);
    const opened = [() => (open = [7, 9]), bringsFeedback];
    onStream = () => opened.shift()?.();
    const { stdout } = await pr('watch', '--every', '0.5', '--gap', '0.02');
    expect(JSON.parse(stdout)).toMatchObject(found);
    expect(subscribed).toMatchObject([
      { resource_url: `https://github.com/${repo}/pull/7` },
      { resource_url: `https://github.com/${repo}/pull/9` },
    ]);
  });

  test('when a stream ends, opens a new one at a later check, with a new token once the first ran out', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'Temporal'] });
    let tokens = 0;
    github.use(
      ...eventStreamsOn(),
      http.post('https://api.github.com/app/installations/1001/access_tokens', () =>
        HttpResponse.json(
          {
            token: `token-${++tokens}`,
            expires_at: Temporal.Now.instant().add({ hours: 1 }).toString(),
            permissions: { contents: 'write', pull_requests: 'write' },
            repository_selection: 'selected',
          },
          { status: 201 },
        ),
      ),
    );
    const opened = [endsWithItsToken, bringsFeedback];
    onStream = (stream) => opened.shift()?.(stream);
    const { stdout } = await pr('watch', '--every', '0.05');
    expect(JSON.parse(stdout)).toMatchObject(found);
    expect(streams.map(({ authorization }) => authorization)).toEqual(['token token-1', 'token token-2']);
  });

  test('when a stream keeps failing after it opens, warns once and opens it again at each check', async () => {
    github.use(...eventStreamsOn());
    const opened = [breaks, breaks, breaks, bringsFeedback];
    onStream = (stream) => opened.shift()?.(stream);
    const { stdout, stderr } = await pr('watch', '--every', '0.1');
    expect(JSON.parse(stdout)).toMatchObject(found);
    expect(stderr.match(/warning: Couldn't listen for events/gu)).toHaveLength(1);
  });

  test('when GitHub refuses a stream for good after other failures, says so', async () => {
    github.use(
      hasAccess,
      http.post(subscriptions, refuse(500), { once: true }),
      http.post(subscriptions, refuse(500), { once: true }),
      http.post(subscriptions, refuse(422)),
    );
    during.set(8, bringsFeedback);
    const { stderr } = await pr('watch', '--every', '0.05');
    expect(stderr.match(/warning: .*/gu)).toEqual([
      expect.stringMatching(/Trying again at each regular check$/u),
      expect.stringMatching(/Only regular checks cover it now$/u),
    ]);
  });

  test("closes a pull request's stream once the pull request is closed", async () => {
    github.use(...eventStreamsOn());
    onStream = ({ closedByWatcher }) => {
      open = [];
      void closedByWatcher.then(() => {
        open = [7];
        hasComment = true;
      });
    };
    const { stdout } = await pr('watch', '--every', '0.05');
    expect(JSON.parse(stdout)).toMatchObject(found);
  });

  test('without access, says so once and polls, without asking for any stream', async () => {
    const readSubscriptions = vi.fn<() => Response>(refuse(403));
    const subscribe = vi.fn<() => Response>(refuse(403));
    github.use(http.get(subscriptions, readSubscriptions), http.post(subscriptions, subscribe));
    during.set(4, bringsFeedback);
    const { stdout, stderr } = await pr('watch', '--every', '0.05');
    expect(JSON.parse(stdout)).toMatchObject(found);
    expect(stderr.match(/GitHub refused this bot event streams/gu)).toHaveLength(1);
    expect(readSubscriptions).toHaveBeenCalledTimes(1);
    expect(subscribe).not.toHaveBeenCalled();
    expect(await readFile(stateFile('pr-feedback.log'), 'utf8')).toContain("this bot can't");
  });

  test('when GitHub takes access away while it runs, closes the streams, says so once and polls', async () => {
    github.use(...eventStreamsOn());
    onStream = () => {
      // The next stream it asks for, for a new pull request, is refused.
      github.use(http.post(subscriptions, refuse(403)));
      open = [7, 9, 11];
    };
    const { promise: isClosed, resolve } = Promise.withResolvers<void>();
    during.set(2, () => void streams[0]?.closedByWatcher.then(resolve));
    // One check finds nothing after the streams close, and the next finds the feedback.
    void isClosed.then(() => during.set(checks.length + 1, bringsFeedback));
    const { stdout, stderr } = await pr('watch', '--every', '0.1', '--gap', '0.01', '--progress');
    const lines = printed(stdout);
    expect(lines[0]).toMatchObject({ checked: { eventStreams: 'on' } });
    expect(lines.slice(-2)).toMatchObject([{ checked: { eventStreams: 'no-access' } }, found]);
    expect(stderr.match(/GitHub refused this bot event streams/gu)).toHaveLength(1);
    expect(streams).toHaveLength(1);
  });

  test.each([
    { status: 500, headers: {} },
    { status: 403, headers: { 'retry-after': '1' } },
  ])('when the first access check fails with $status $headers, polls and asks again', async ({ status, headers }) => {
    const fails = refuse(status, headers);
    github.use(...eventStreamsOn());
    github.use(http.get(subscriptions, fails, { once: true }), http.get(subscriptions, fails, { once: true }));
    onStream = bringsFeedback;
    const { stdout, stderr } = await pr('watch', '--every', '0.05', '--progress');
    const uses = ['no-answer', 'on'].map((eventStreams) => ({ checked: { eventStreams } }));
    expect(printed(stdout)).toMatchObject([...uses, found]);
    expect(stderr.match(/warning: .*asking again at the next check/gu)).toHaveLength(1);
    expect(streams).toHaveLength(1);
  });

  test.each([
    { status: 500, headers: {}, reason: 'Server error', tries: 'again', more: true },
    { status: 403, headers: { 'retry-after': '1' }, reason: 'Wait', tries: 'again', more: true },
    { status: 403, headers: { 'x-ratelimit-remaining': '0' }, reason: 'Wait', tries: 'again', more: true },
    { status: 403, headers: {}, reason: 'Secondary rate limit', tries: 'again', more: true },
    { status: 422, headers: {}, reason: 'Not valid', tries: 'once', more: false },
  ])(
    'when GitHub answers $status $headers $reason, warns once, tries $tries and keeps checking',
    async ({ status, headers, reason, more }) => {
      const subscribe = vi.fn<() => Response>(() => HttpResponse.json({ message: reason }, { status, headers }));
      github.use(hasAccess, http.post(subscriptions, subscribe));
      during.set(8, bringsFeedback);
      const { stdout, stderr } = await pr('watch', '--every', '0.05');
      expect(JSON.parse(stdout)).toMatchObject(found);
      expect(stderr.match(/warning: Couldn't listen for events on example-owner\/example-repo#7/gu)).toHaveLength(1);
      expect(subscribe.mock.calls.length > 1).toBe(more);
      const log = await readFile(stateFile('pr-feedback.log'), 'utf8');
      expect(log).toContain(reason);
      expect(log).not.toContain(botToken);
    },
  );
});
