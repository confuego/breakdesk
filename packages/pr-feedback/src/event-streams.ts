// GitHub's event streams: GitHub sends an event the moment someone reviews a pull request, so the watcher (watch.ts)
// can check straight away instead of at its next regular check. They're a preview that GitHub turns on for one account
// at a time: https://docs.github.com/en/integrations/how-tos/using-github-event-streams.
//
// An event only says "look now", so the watcher uses nothing in it: its check finds out what changed. The regular
// checks go on as well, because streams miss things: conversation comments send no event, and events that happen
// while a stream is closed are never sent again. So a stream that fails costs only time, and never stops the watcher.
import { type } from 'arktype';
import { Result } from 'better-result';
import { RequestError } from '@octokit/request-error';
import { EventSourceParserStream } from 'eventsource-parser/stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { GitHubRequestFailed, NoEventStreams } from './errors.ts';
import type { BotSession } from './github-app.ts';
import type { WaitStrategy } from './wait-strategy.ts';

/** A review (GitHub counts each review comment and reply as one), and a pull request being closed, reopened or merged. */
const EVENT_TYPES = ['com.github.pull_request.review.submitted.v1', 'com.github.pull_request.state.changed.v1'];

/** GitHub's answers about one pull request that trying again won't change: it can't find it, or won't take the request. */
const FINAL_STATUSES = [404, 422];

/** The longest event to accept, in characters. Real ones are far shorter, and a longer one would only fill memory. */
const LONGEST_EVENT = 1_000_000;

const SubscriptionSchema = type({ id: 'string' });

/** How long the event stream strategy waits. */
export type EventStreamOptions = {
  /** The time between regular checks. */
  intervalSeconds: number;
  /** The shortest time between a check and one that an event asks for. */
  gapSeconds: number;
};

type Stream = {
  /** Closes the stream, or stops it from opening. */
  closing: AbortController;
  /** `ended` streams are opened again at the next regular check; `refused` ones never are. */
  state: 'running' | 'ended' | 'refused';
};

/**
 * Whether GitHub refused a request because the bot has made too many. It answers 403 for that too, and doesn't always
 * send the headers that say so.
 */
function isRateLimit(error: RequestError): boolean {
  const headers = error.response?.headers;
  return (
    headers?.['retry-after'] !== undefined ||
    headers?.['x-ratelimit-remaining'] === '0' ||
    error.message.toLowerCase().includes('rate limit')
  );
}

/** The longest the access check waits for GitHub, so a slow answer doesn't hold up the watcher's first check. */
const ACCESS_CHECK_TIMEOUT_MS = 30_000;

/**
 * `cause` as the error it means: `NoEventStreams` when GitHub refuses the bot access to event streams, and otherwise
 * `GitHubRequestFailed` with `message`. A refusal of the bot's token comes from another address, so it isn't one.
 */
function asError(cause: unknown, message: string): NoEventStreams | GitHubRequestFailed {
  return cause instanceof RequestError &&
    cause.status === 403 &&
    new URL(cause.request.url).pathname.startsWith('/event-subscriptions') &&
    !isRateLimit(cause)
    ? new NoEventStreams({ cause, message: 'GitHub refused this bot event streams' })
    : new GitHubRequestFailed({ cause, message });
}

/**
 * Checks that the bot may use event streams, by asking GitHub for its subscriptions. One request covers both the app and
 * the account it's installed on, because the bot's token is for that app on that account.
 */
export async function checkAccess({ github }: BotSession): Promise<Result<void, NoEventStreams | GitHubRequestFailed>> {
  return Result.tryPromise({
    try: async () => {
      await github.request('GET /event-subscriptions', {
        request: { signal: AbortSignal.timeout(ACCESS_CHECK_TIMEOUT_MS) },
      });
    },
    catch: (cause) => asError(cause, "Couldn't ask GitHub whether this bot has access to event streams"),
  });
}

/**
 * The event stream strategy: one stream for each of the bot's open pull requests, and an event ends the wait early. It
 * still makes the regular checks.
 */
export class EventStreams implements WaitStrategy {
  private readonly session: BotSession;
  private readonly options: EventStreamOptions;
  private readonly onNoAccess: (error: NoEventStreams) => void;
  private readonly streams = new Map<number, Stream>();
  /**
   * The pull requests whose stream has failed since it last worked (sent an event, or ended normally). Only the first
   * failure, and giving up, are warnings, so one that keeps failing doesn't fill the log.
   */
  private readonly failing = new Set<number>();
  /**
   * Aborted when an event says to look now. It stays aborted until the wait ends, so an event during a check isn't lost.
   * If the watcher swaps to polling first, that event waits for the next regular check.
   */
  private changed = new AbortController();
  /** Whether the check that just ended was a regular one, not one that an event asked for. */
  private wasRegularCheck = true;
  /** When the next regular check is due, on `performance.now()`'s clock. */
  private nextRegularCheck = 0;

  /** `onNoAccess` is called once, if GitHub refuses the bot event streams after all. */
  constructor(session: BotSession, options: EventStreamOptions, onNoAccess: (error: NoEventStreams) => void) {
    this.session = session;
    this.options = options;
    this.onNoAccess = onNoAccess;
  }

  async untilNextCheck(pullRequests: number[], onWait: (seconds: number) => void): Promise<void> {
    const interval = this.options.intervalSeconds * 1000;
    // Events don't move the next regular check, so it still comes round when they never stop.
    if (this.wasRegularCheck) {
      this.nextRegularCheck = performance.now() + interval;
      this.follow(pullRequests);
    }
    const untilRegular = this.wasRegularCheck ? interval : Math.max(0, this.nextRegularCheck - performance.now());
    onWait(untilRegular / 1000);
    const gap = Math.min(this.options.gapSeconds * 1000, untilRegular);
    await sleep(gap);
    // After the gap, an event ends the wait early: `sleep` rejects, which it only does when it's aborted.
    this.wasRegularCheck =
      gap === untilRegular ||
      (await sleep(untilRegular - gap, true, { signal: this.changed.signal }).catch(() => false));
    // Before the check, so an event that arrives during it leads to another check.
    this.changed = new AbortController();
  }

  /** Closes every stream. */
  close(): void {
    this.follow([]);
  }

  /**
   * Opens a stream for each of these open pull requests that has none, and closes the streams of any others. It doesn't
   * wait for them to open. A stream that ended is opened again here too, so one that keeps failing is tried no more
   * often than the regular checks.
   */
  private follow(pullRequests: number[]): void {
    for (const [number, { closing }] of this.streams) {
      if (pullRequests.includes(number)) continue;
      closing.abort();
      this.streams.delete(number);
      this.failing.delete(number);
    }
    for (const number of pullRequests) {
      const state = this.streams.get(number)?.state;
      if (state === 'running' || state === 'refused') continue;
      const stream: Stream = { closing: new AbortController(), state: 'running' };
      this.streams.set(number, stream);
      // Runs on until the stream ends. It never rejects: a failure is logged.
      void this.run(number, stream);
    }
  }

  private async run(number: number, stream: Stream): Promise<void> {
    const { log, repo } = this.session;
    const listened = await this.listen(number, stream.closing.signal);
    // We closed it ourselves, which can also show up as an error.
    if (stream.closing.signal.aborted) return;
    stream.state = 'ended';
    if (listened.isOk()) {
      // Normal at least once an hour: GitHub ends a stream when the token that opened it runs out.
      this.failing.delete(number);
      log.debug(`The event stream for ${repo}#${number} ended. It opens again at the next regular check`);
      return;
    }
    const { error } = listened;
    if (NoEventStreams.is(error)) {
      // It's about the bot, not this pull request. This closes every stream, so the others don't say it again.
      this.onNoAccess(error);
      return;
    }
    if (error.cause instanceof RequestError && FINAL_STATUSES.includes(error.cause.status)) stream.state = 'refused';
    const gaveUp = stream.state === 'refused';
    const next = gaveUp ? 'Only regular checks cover it now' : 'Trying again at each regular check';
    log[gaveUp || !this.failing.has(number) ? 'warn' : 'debug']({ err: error }, `${error.message}. ${next}`);
    this.failing.add(number);
  }

  /** Listens to one pull request's events until the stream ends. */
  private async listen(
    number: number,
    signal: AbortSignal,
  ): Promise<Result<void, NoEventStreams | GitHubRequestFailed>> {
    const { github, log, repo } = this.session;
    return Result.tryPromise({
      try: async () => {
        // A subscription lasts 24 hours. Asking for one that exists gives the same one back, so it's never deleted: the
        // next run of the watcher uses it too.
        const created = await github.request('POST /event-subscriptions', {
          resource_url: `https://github.com/${repo}/pull/${number}`,
          event_types: EVENT_TYPES,
          request: { signal },
        });
        const { id } = SubscriptionSchema.assert(created.data);
        // Built from the ID, not taken from GitHub's `events_url`, so the token only ever goes to GitHub's own API.
        const opened = await github.request('GET /event-subscriptions/{id}/events', {
          id,
          headers: { accept: 'text/event-stream' },
          // Gives the answer as a stream, instead of waiting for the end of it.
          request: { signal, parseSuccessResponseBody: false },
        });
        const body: unknown = opened.data;
        if (!(body instanceof ReadableStream)) throw new TypeError("GitHub's answer wasn't a stream");
        log.debug(`Listening for events on ${repo}#${number}`);
        // Something may have changed between the last check and now.
        this.changed.abort();
        // GitHub sends a comment at least every 15 seconds, which the parser leaves out. If the connection goes quiet,
        // for example because the computer slept, Node's `fetch` gives up after 5 minutes and this throws.
        const events = body
          .pipeThrough(new TextDecoderStream())
          .pipeThrough(new EventSourceParserStream({ maxBufferSize: LONGEST_EVENT }));
        for await (const { event } of events) {
          this.failing.delete(number);
          log.debug({ event }, `GitHub sent an event for ${repo}#${number}`);
          this.changed.abort();
        }
      },
      catch: (cause) => asError(cause, `Couldn't listen for events on ${repo}#${number}`),
    });
  }
}
