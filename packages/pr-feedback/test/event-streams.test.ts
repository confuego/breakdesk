// `pr-feedback watch` with GitHub's event streams: an event makes it check straight away, and it goes on without them
// when they fail. Most tests leave an hour between regular checks, so only an event can make it check sooner.
import { readFile } from 'node:fs/promises';
import { http, HttpResponse } from 'msw';
import { graphql } from 'msw/graphql';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { botToken, github, pr, repo, stateFile } from './harness.ts';

const githubGraphql = graphql.link('https://api.github.com/graphql');
const page = <T>(nodes: T[]) => ({ pageInfo: { hasNextPage: false, endCursor: null }, nodes });
const anHour = '3600';
const review = 'event: com.github.pull_request.review.submitted.v1\nid: 1\ndata: {"specversion":"1.0"}\n\n';

/** The bot's open pull requests on the fake GitHub, and whether a person has commented on them. */
let open: number[] = [];
let hasComment = false;
/** How many times the watcher has checked GitHub. */
let checks = 0;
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

/** Turns event streams on for the bot. */
const eventStreamsOn = () => [
  http.post('https://api.github.com/event-subscriptions', async ({ request }) => {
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

/** Someone comments on the pull request. */
function bringsFeedback(): void {
  hasComment = true;
}

beforeEach(() => {
  open = [7];
  hasComment = false;
  checks = 0;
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
      during.get(checks++)?.();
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
    const { stdout } = await pr('watch', '--every', anHour);
    expect(JSON.parse(stdout)).toMatchObject(found);
    expect(checks).toBe(3);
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
    onStream = () => {
      hasComment = true;
    };
    const { stdout } = await pr('watch', '--every', anHour);
    expect(JSON.parse(stdout)).toMatchObject(found);
  });

  test('checks again when an event comes in during a check', async () => {
    github.use(...eventStreamsOn());
    during.set(1, () => {
      streams[0]?.send(review);
    });
    during.set(2, () => {
      hasComment = true;
    });
    const { stdout } = await pr('watch', '--every', anHour);
    expect(JSON.parse(stdout)).toMatchObject(found);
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

  test('without access, says so once and keeps to its regular checks', async () => {
    let asked = 0;
    github.use(
      http.post('https://api.github.com/event-subscriptions', () => {
        asked++;
        return HttpResponse.json({ message: 'Event subscriptions are not enabled for this account' }, { status: 403 });
      }),
    );
    during.set(8, () => {
      hasComment = true;
    });
    const { stdout, stderr } = await pr('watch', '--every', '0.05');
    expect(JSON.parse(stdout)).toMatchObject(found);
    expect(stderr.match(/GitHub refused this bot event streams/gu)).toHaveLength(1);
    expect(asked).toBe(1);
    expect(await readFile(stateFile('pr-feedback.log'), 'utf8')).toContain('not enabled for this account');
  });

  test.each([
    { status: 500, tries: 'again at each check', more: true },
    { status: 422, tries: 'only once', more: false },
  ])('when GitHub answers $status, warns once, tries $tries and keeps checking', async ({ status, more }) => {
    let asked = 0;
    github.use(
      http.post('https://api.github.com/event-subscriptions', () => {
        asked++;
        return HttpResponse.json({ message: 'No stream for you' }, { status });
      }),
    );
    during.set(8, () => {
      hasComment = true;
    });
    const { stdout, stderr } = await pr('watch', '--every', '0.05');
    expect(JSON.parse(stdout)).toMatchObject(found);
    expect(stderr.match(/warning: Couldn't listen for events on example-owner\/example-repo#7/gu)).toHaveLength(1);
    expect(asked > 1).toBe(more);
    const log = await readFile(stateFile('pr-feedback.log'), 'utf8');
    expect(log).toContain('No stream for you');
    expect(log).not.toContain(botToken);
  });
});
