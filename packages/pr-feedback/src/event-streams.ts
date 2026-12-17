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
import { GitHubRequestFailed } from './errors.ts';
import type { BotSession } from './github-app.ts';

/** A review (GitHub counts each review comment and reply as one), and a pull request being closed, reopened or merged. */
const EVENT_TYPES = ['com.github.pull_request.review.submitted.v1', 'com.github.pull_request.state.changed.v1'];

/** GitHub's answers about one pull request that trying again won't change: it can't find it, or won't take the request. */
const FINAL_STATUSES = [404, 422];

/** The longest event to accept, in characters. Real ones are far shorter, and a longer one would only fill memory. */
const LONGEST_EVENT = 1_000_000;

const SubscriptionSchema = type({ id: 'string' });

type Stream = {
  /** Closes the stream, or stops it from opening. */
  closing: AbortController;
  /** `ended` streams are opened again at the next `follow`; `refused` ones never are. */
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

/** The event streams of one run of the watcher: one for each of the bot's open pull requests. */
export class EventStreams {
  readonly #session: BotSession;
  readonly #lookNow: () => void;
  readonly #streams = new Map<number, Stream>();
  /**
   * The pull requests whose stream has failed since it last worked (sent an event, or ended normally). Only the first
   * failure, and giving up, are warnings, so one that keeps failing doesn't fill the log.
   */
  readonly #failing = new Set<number>();
  /** False once GitHub has refused this bot event streams. The next run of the watcher asks again. */
  #hasAccess = true;

  /** `lookNow` is called when something may have changed on GitHub. */
  constructor(session: BotSession, lookNow: () => void) {
    this.#session = session;
    this.#lookNow = lookNow;
  }

  /**
   * Opens a stream for each of these open pull requests that has none, and closes the streams of any others. It doesn't
   * wait for them to open. Call it at each regular check: that's also when a stream that ended is opened again,
   * so one that keeps failing is tried no more often than that.
   */
  follow(pullRequests: number[]): void {
    for (const [number, { closing }] of this.#streams) {
      if (pullRequests.includes(number)) continue;
      closing.abort();
      this.#streams.delete(number);
      this.#failing.delete(number);
    }
    if (!this.#hasAccess) return;
    for (const number of pullRequests) {
      const state = this.#streams.get(number)?.state;
      if (state === 'running' || state === 'refused') continue;
      const stream: Stream = { closing: new AbortController(), state: 'running' };
      this.#streams.set(number, stream);
      // Runs on until the stream ends. It never rejects: a failure is logged.
      void this.#run(number, stream);
    }
  }

  /** Closes every stream. */
  close(): void {
    this.follow([]);
  }

  async #run(number: number, stream: Stream): Promise<void> {
    const { log, repo } = this.#session;
    const listened = await this.#listen(number, stream.closing.signal);
    // We closed it ourselves, which can also show up as an error.
    if (stream.closing.signal.aborted) return;
    stream.state = 'ended';
    if (listened.isOk()) {
      // Normal at least once an hour: GitHub ends a stream when the token that opened it runs out.
      this.#failing.delete(number);
      log.debug(`The event stream for ${repo}#${number} ended. It opens again at the next regular check`);
      return;
    }
    const { error } = listened;
    const refusal = error.cause instanceof RequestError ? error.cause : undefined;
    if (refusal?.status === 403 && !isRateLimit(refusal)) {
      // It's about the bot, not this pull request, so say it once. `err` has GitHub's reason.
      if (this.#hasAccess)
        log.info({ err: error }, 'GitHub refused this bot event streams, so only regular checks find reviews');
      this.#hasAccess = false;
      return;
    }
    if (refusal !== undefined && FINAL_STATUSES.includes(refusal.status)) stream.state = 'refused';
    const gaveUp = stream.state === 'refused';
    const next = gaveUp ? 'Only regular checks cover it now' : 'Trying again at each regular check';
    log[gaveUp || !this.#failing.has(number) ? 'warn' : 'debug']({ err: error }, `${error.message}. ${next}`);
    this.#failing.add(number);
  }

  /** Listens to one pull request's events until the stream ends. */
  async #listen(number: number, signal: AbortSignal): Promise<Result<void, GitHubRequestFailed>> {
    const { github, log, repo } = this.#session;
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
        this.#lookNow();
        // GitHub sends a comment at least every 15 seconds, which the parser leaves out. If the connection goes quiet,
        // for example because the computer slept, Node's `fetch` gives up after 5 minutes and this throws.
        const events = body
          .pipeThrough(new TextDecoderStream())
          .pipeThrough(new EventSourceParserStream({ maxBufferSize: LONGEST_EVENT }));
        for await (const { event } of events) {
          this.#failing.delete(number);
          log.debug({ event }, `GitHub sent an event for ${repo}#${number}`);
          this.#lookNow();
        }
      },
      catch: (cause) => new GitHubRequestFailed({ cause, message: `Couldn't listen for events on ${repo}#${number}` }),
    });
  }
}
