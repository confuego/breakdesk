// `pr-feedback watch`: waits until one of the bot's open pull requests in this repo has review feedback that hasn't
// been reported before, then prints which pull request and which comments, and exits. An agent session runs it in
// the background, plans the feedback with /pr-feedback, then runs it again.
//
// It checks GitHub every `interval` seconds (2 minutes by default), and sooner when GitHub's event streams say
// something happened, if the bot has access to them (see waiting.ts). A pull request is only read again when
// GitHub's `updated_at` for it has changed, which a new review or comment does, so most checks cost one request (two
// while the watcher still waits for GitHub to say whether the bot has access to event streams). With `--progress`, a
// check that finds nothing new makes one more, for each pull request's CI and review status (see statuses.ts), and one
// for each pull request that was merged or closed since (see finished.ts).
//
// A check that an event asks for comes at least `gap` seconds (30 by default) after the last one. Anyone can review a
// pull request in a public repo, and the gap keeps someone posting reviews non-stop from making the watcher check
// without a pause.
//
// What it has reported is kept in `$XDG_STATE_HOME/pr-feedback/watch.json` (or ~/.local/state/...), so the same
// comment is reported once, even across restarts. It's marked as reported when it's printed: if the session
// that printed it stops before planning, run `/pr-feedback <pr>` by hand.
//
// The first time it reads a pull request, it has no record of what was dealt with before. So it skips the review
// threads that look dealt with: the bot replied last, or the lines have changed since. A later reply there is new.
//
// Only one watcher runs per repo on a computer: a second one fails straight away (see watch-lock.ts).
import { type } from 'arktype';
import { Result } from 'better-result';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  GitHubRequestFailed,
  UnexpectedGitHubResponse,
  WatcherAlreadyRunning,
  WatchFileNotSaved,
  WatchLockFailed,
} from './errors.ts';
import type { EventStreamOptions } from './event-streams.ts';
import { count, readFeedback, type Feedback, type FeedbackError } from './feedback.ts';
import { readFinished, type FinishedPullRequest } from './finished.ts';
import type { BotSession } from './github-app.ts';
import { filesDir } from './log.ts';
import { StatusReader, type PullRequestStatus } from './statuses.ts';
import { lockWatching } from './watch-lock.ts';
import type { EventStreamUse } from './wait-strategy.ts';
import { Waiting } from './waiting.ts';

/** A pull request with feedback that hasn't been reported before. */
export type NewFeedback = {
  pullRequest: { number: number; title: string; url: string };
  /** The new comments' IDs: in threads, reviews and conversation comments. */
  comments: number[];
};

type OpenPullRequest = { number: number; title: string };

/** An open pull request and where it stands. `status` is null when it couldn't be read. */
export type WatchedPullRequest = OpenPullRequest & { status: PullRequestStatus | null };

/** A check that found nothing new, for a program that shows the watcher's progress. */
export type Checked = {
  /** The bot's open pull requests, which are the ones it watches. */
  pullRequests: WatchedPullRequest[];
  /** The bot's pull requests that were merged or closed since the last check that found nothing new. */
  finished: FinishedPullRequest[];
  /** The longest until the next check. With event streams on, an event can bring it forward. */
  nextCheckInSeconds: number;
  eventStreams: EventStreamUse;
};

type WatchOptions = EventStreamOptions & { path?: string; onNothingNew?: (checked: Checked) => void };

type WatchError = FeedbackError | GitHubRequestFailed | WatchFileNotSaved;

const OpenPullRequestSchema = type({ number: 'number', title: 'string', html_url: 'string', updated_at: 'string' })
  .and({ user: type({ login: 'string' }).or('null') })
  .array();

/** One open pull request, as of the watcher's last look at it. */
const SeenPullRequestSchema = type({
  /**
   * GitHub's `updated_at` when the watcher last read its feedback. If it hasn't changed, there's nothing new. Empty
   * when the watcher hasn't read it yet.
   */
  updatedAt: 'string',
  /**
   * IDs of the comments not to print again (in review threads, reviews and conversation comments): the ones already
   * printed, and the ones in threads it skipped the first time it read the pull request.
   */
  reportedCommentIds: 'number[]',
});
type SeenPullRequest = typeof SeenPullRequestSchema.infer;

/**
 * watch.json: for each repo ("owner/name"), the bot's open pull requests the watcher has seen, by number. A pull
 * request that was merged or closed is dropped, so the file doesn't grow forever: with `--progress`, by the check that
 * reports it (see finished.ts); without, by the next check that finds nothing new. For example:
 *
 * ```json
 * {
 *   "confuego/breakdesk": {
 *     "28": { "updatedAt": "2026-12-12T05:30:00Z", "reportedCommentIds": [4897044050, 4897048862] }
 *   }
 * }
 * ```
 */
const WatchFileSchema = type({ '[string]': { '[string]': SeenPullRequestSchema } });
type WatchFile = typeof WatchFileSchema.infer;

/** Where watch.json is. */
export function watchFilePath(env: NodeJS.ProcessEnv = process.env): string {
  return join(filesDir(env), 'watch.json');
}

/**
 * Waits for new feedback on one of the bot's open pull requests, checking every `intervalSeconds`. Fails straight
 * away if another watcher is already running for this repo.
 */
export async function watch(
  session: BotSession,
  options: WatchOptions,
): Promise<Result<NewFeedback, WatchError | WatcherAlreadyRunning | WatchLockFailed>> {
  const lock = await lockWatching(session.repo);
  if (lock.isErr()) return Result.err(lock.error);
  try {
    return await waitForFeedback(session, options);
  } finally {
    lock.value.release();
  }
}

async function waitForFeedback(
  session: BotSession,
  { intervalSeconds, gapSeconds, path = watchFilePath(), onNothingNew }: WatchOptions,
): Promise<Result<NewFeedback, WatchError>> {
  const { log, repo } = session;
  log.info(`Watching ${repo} for new feedback on ${session.author.name}'s pull requests, every ${intervalSeconds}s`);
  const watchFile = await readWatchFile(path, session);
  const waiting = await Waiting.start(session, { intervalSeconds, gapSeconds });
  const statusReader = new StatusReader(session);
  const untilFound = async function* () {
    for (;;) {
      const checked = await check(session, watchFile);
      // Save what this check saw before stopping on its error, so a failed check doesn't lose earlier ones.
      const saved = await saveWatchFile(path, watchFile);
      const { found, pullRequests, gone } = yield* checked;
      yield* saved;
      if (found !== undefined) return Result.ok(found);
      // Only after looking for feedback, so reading the statuses never delays a review that's already there.
      const [statuses, finished] =
        onNothingNew === undefined
          ? [undefined, []]
          : await Promise.all([statusReader.read(), readFinished(session, gone)]);
      // Without --progress, nothing reports them, so they're forgotten straight away. With it, only the ones GitHub said
      // were merged or closed are, so one that's open after all, or couldn't be read, keeps its record.
      const done = onNothingNew === undefined ? gone : finished.map(({ number }) => number);
      if (done.length > 0) {
        forget(watchFile, repo, done);
        yield* await saveWatchFile(path, watchFile);
      }
      const withStatus = pullRequests.map((pull) => ({ ...pull, status: statuses?.get(pull.number) ?? null }));
      const numbers = pullRequests.map(({ number }) => number);
      await waiting.untilNextCheck(numbers, (nextCheckInSeconds) => {
        onNothingNew?.({
          pullRequests: withStatus,
          finished,
          nextCheckInSeconds,
          eventStreams: waiting.eventStreams,
        });
      });
    }
  };
  try {
    return await Result.gen(untilFound);
  } finally {
    waiting.close();
  }
}

/**
 * One check of every open pull request the bot opened; updates `watchFile` with what it saw and reports. Returns those
 * pull requests, the new feedback, if there is any, and the numbers of the ones that are `gone`: seen before, and no
 * longer open.
 */
async function check(
  session: BotSession,
  watchFile: WatchFile,
): Promise<Result<{ pullRequests: OpenPullRequest[]; found: NewFeedback | undefined; gone: number[] }, WatchError>> {
  return Result.gen(async function* () {
    const { github, owner, name, repo, log } = session;
    const data = yield* Result.await(
      Result.tryPromise({
        // A bot with over 100 open pull requests in one repo would need paging; it doesn't.
        try: async () => (await github.rest.pulls.list({ owner, repo: name, state: 'open', per_page: 100 })).data,
        catch: (cause) =>
          new GitHubRequestFailed({ cause, message: `Couldn't read the open pull requests on ${repo} from GitHub` }),
      }),
    );
    const pulls = OpenPullRequestSchema(data);
    if (pulls instanceof type.errors) {
      return Result.err(
        new UnexpectedGitHubResponse({ message: `GitHub's open pull requests weren't as expected: ${pulls.summary}` }),
      );
    }
    const mine = pulls.filter((pull) => pull.user?.login === session.author.name);
    const before = watchFile[repo] ?? {};
    const looks = mine.map((pull) => ({
      pull,
      // A pull request opened since the last check starts with nothing seen.
      seen: before[String(pull.number)] ?? { updatedAt: '', reportedCommentIds: [] },
    }));
    const gone = Object.entries(before).filter(([number]) => !mine.some((pull) => String(pull.number) === number));
    // Each keeps its record until it has been read again, so a check that fails partway doesn't make the watcher forget
    // it. The ones that are gone stay until they're reported (see `waitForFeedback`).
    const now = Object.fromEntries([...gone, ...looks.map(({ pull, seen }) => [String(pull.number), seen] as const)]);
    watchFile[repo] = now;
    let found: NewFeedback | undefined;
    for (const { pull, seen } of looks) {
      const checked = yield* Result.await(checkPullRequest(session, pull, seen));
      now[String(pull.number)] = checked.seen;
      found = checked.found;
      // The watcher prints one pull request at a time, so it looks at the rest next round.
      if (found !== undefined) break;
    }
    if (found === undefined) log.debug(`Nothing new on ${count(mine.length, 'open pull request')}`);
    return Result.ok({
      found,
      pullRequests: mine.map(({ number, title }) => ({ number, title })),
      gone: gone.map(([number]) => Number(number)),
    });
  });
}

/** Drops the records of these pull requests. */
function forget(watchFile: WatchFile, repo: string, numbers: number[]): void {
  watchFile[repo] = Object.fromEntries(
    Object.entries(watchFile[repo] ?? {}).filter(([number]) => !numbers.includes(Number(number))),
  );
}

/**
 * Looks at one of the bot's open pull requests, given what the watcher saw of it last time. Returns what to record
 * for it now, and its new feedback, if it has any.
 */
async function checkPullRequest(
  session: BotSession,
  pull: (typeof OpenPullRequestSchema.infer)[number],
  seen: SeenPullRequest,
): Promise<Result<{ seen: SeenPullRequest; found?: NewFeedback }, FeedbackError>> {
  // Unchanged on GitHub since the last look, so it has no new comments: skip it without reading its feedback.
  if (seen.updatedAt === pull.updated_at) return Result.ok({ seen });
  return Result.gen(async function* () {
    const { log, repo } = session;
    log.debug(`#${pull.number} changed on GitHub at ${pull.updated_at}`);
    // Changed: read its feedback. New comments are the ones not in `reportedCommentIds` yet. They're recorded as
    // reported now, because the watcher prints them as soon as this check ends.
    const feedback = yield* Result.await(readFeedback(session, pull.number));
    // The first time, leave out the threads that look dealt with already.
    const firstRead = seen.updatedAt === '';
    const threads = firstRead ? feedback.threads.filter((thread) => !looksDealtWith(thread)) : feedback.threads;
    const fresh = commentIds({ ...feedback, threads }).filter((id) => !seen.reportedCommentIds.includes(id));
    // Record every comment, so the ones left out aren't reported next time either.
    const reportedCommentIds = [...new Set([...seen.reportedCommentIds, ...commentIds(feedback)])];
    const now = { updatedAt: pull.updated_at, reportedCommentIds };
    // A change with no new comment from a person, such as a new commit or the bot's own reply.
    if (fresh.length === 0) return Result.ok({ seen: now });
    log.info(`New feedback on ${repo}#${pull.number}: ${count(fresh.length, 'new comment')}`);
    return Result.ok({
      seen: now,
      found: { pullRequest: { number: pull.number, title: pull.title, url: pull.html_url }, comments: fresh },
    });
  });
}

/** The IDs of every comment in `feedback` from a person (not the bot's own replies). */
function commentIds(feedback: Feedback): number[] {
  const inThreads = feedback.threads.flatMap((thread) => thread.comments.filter((c) => !c.byBot));
  return [...inThreads, ...feedback.reviews, ...feedback.comments].map((comment) => comment.id);
}

/** Whether the bot replied last in a review thread, or the lines it's on have changed since it was started. */
const looksDealtWith = (thread: Feedback['threads'][number]): boolean =>
  thread.outdated || thread.comments.at(-1)?.byBot === true;

/**
 * The saved watch.json. With a missing or unreadable file the watcher starts afresh, reading every pull request as if for
 * the first time: it reports earlier comments again, and skips the threads that look dealt with.
 */
async function readWatchFile(path: string, { log }: BotSession): Promise<WatchFile> {
  const text = await readFile(path, 'utf8').catch(() => undefined);
  if (text === undefined) return {};
  const parsed = Result.try((): unknown => JSON.parse(text));
  const watchFile = parsed.isOk() ? WatchFileSchema(parsed.value) : undefined;
  if (watchFile === undefined || watchFile instanceof type.errors) {
    log.warn(
      `Starting afresh: ${path} isn't what the watcher writes, so every pull request is read as if for the first time`,
    );
    return {};
  }
  return watchFile;
}

async function saveWatchFile(path: string, watchFile: WatchFile): Promise<Result<void, WatchFileNotSaved>> {
  return Result.tryPromise({
    try: async () => {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, `${JSON.stringify(watchFile, null, 2)}\n`, { mode: 0o600 });
    },
    catch: (cause) =>
      new WatchFileNotSaved({ path, cause, message: `Couldn't save the comments the watcher reported to ${path}` }),
  });
}
