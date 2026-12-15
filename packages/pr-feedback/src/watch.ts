// `pr-feedback watch`: waits until one of the bot's open pull requests in this repo has review feedback that hasn't
// been reported before, then prints which pull request and which comments, and exits. An agent session runs it in
// the background, plans the feedback with /pr-feedback, then runs it again.
//
// It checks GitHub every `interval` seconds (2 minutes by default). GitHub's event stream would be quicker, but
// it's a preview the bot's account can't use yet. A pull request is only read again when GitHub's `updated_at` for
// it has changed, which a new review or comment does, so most checks cost one request.
//
// What it has reported is kept in `$XDG_STATE_HOME/pr-feedback/watch.json` (or ~/.local/state/...), so the same
// comment is reported once, even across restarts. It's marked as reported when it's printed: if the session
// that printed it stops before planning, run `/pr-feedback <pr>` by hand.
//
// The first time it reads a pull request, it has no record of what was dealt with before. So it doesn't report the
// comments in a review thread where the bot replied last: those have their answer. A later reply there is new.
//
// Only one watcher runs per repo on a computer: a second one fails straight away (see watch-lock.ts).
import { type } from 'arktype';
import { Result } from 'better-result';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  GitHubRequestFailed,
  UnexpectedGitHubResponse,
  WatcherAlreadyRunning,
  WatchFileNotSaved,
  WatchLockFailed,
} from './errors.ts';
import { count, readFeedback, type Feedback, type FeedbackError } from './feedback.ts';
import type { BotSession } from './github-app.ts';
import { filesDir } from './log.ts';
import { lockWatching } from './watch-lock.ts';

/** A pull request with feedback that hasn't been reported before. */
export type NewFeedback = {
  pullRequest: { number: number; title: string; url: string };
  /** The new comments' IDs: in threads, reviews and conversation comments. */
  comments: number[];
};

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
   * printed, and the ones the bot had answered before the watcher first read the pull request.
   */
  reportedCommentIds: 'number[]',
});
type SeenPullRequest = typeof SeenPullRequestSchema.infer;

/**
 * watch.json: for each repo ("owner/name"), the bot's open pull requests the watcher has seen, by number. Closed
 * pull requests are dropped, so the file doesn't grow forever. For example:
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
  options: { intervalSeconds: number; path?: string },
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
  { intervalSeconds, path = watchFilePath() }: { intervalSeconds: number; path?: string },
): Promise<Result<NewFeedback, WatchError>> {
  const { log, repo } = session;
  log.info(`Watching ${repo} for new feedback on ${session.author.name}'s pull requests, every ${intervalSeconds}s`);
  const watchFile = await readWatchFile(path, session);
  return Result.gen(async function* () {
    for (;;) {
      const found = await check(session, watchFile);
      // Save what this check saw before stopping on its error, so a failed check doesn't lose earlier ones.
      const saved = await saveWatchFile(path, watchFile);
      const newFeedback = yield* found;
      yield* saved;
      if (newFeedback !== undefined) return Result.ok(newFeedback);
      await sleep(intervalSeconds * 1000);
    }
  });
}

/** One check of every open pull request the bot opened; updates `watchFile` with what it saw and reports. */
async function check(session: BotSession, watchFile: WatchFile): Promise<Result<NewFeedback | undefined, WatchError>> {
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
    // Only open pull requests are kept, so the file doesn't grow forever.
    const now: Record<string, SeenPullRequest> = {};
    watchFile[repo] = now;
    let found: NewFeedback | undefined;
    for (const pull of mine) {
      // A pull request opened since the last check starts with nothing seen.
      const seen = before[String(pull.number)] ?? { updatedAt: '', reportedCommentIds: [] };
      // Another pull request already has new feedback this round: keep this one's record as it is, and look at it
      // next round. The watcher prints one pull request at a time.
      if (found !== undefined) {
        now[String(pull.number)] = seen;
        continue;
      }
      const checked = yield* Result.await(checkPullRequest(session, pull, seen));
      now[String(pull.number)] = checked.seen;
      found = checked.found;
    }
    if (found === undefined) log.debug(`Nothing new on ${count(mine.length, 'open pull request')}`);
    return Result.ok(found);
  });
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
    const answered = seen.updatedAt === '' ? answeredCommentIds(feedback) : [];
    if (answered.length > 0) {
      log.info(`Skipping ${count(answered.length, 'comment')} on #${pull.number} that the bot already answered`);
    }
    const before = [...seen.reportedCommentIds, ...answered];
    const reported = new Set(before);
    const fresh = commentIds(feedback).filter((id) => !reported.has(id));
    const now = { updatedAt: pull.updated_at, reportedCommentIds: [...before, ...fresh] };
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

/** The IDs of people's comments in the review threads where the bot replied last. */
function answeredCommentIds(feedback: Feedback): number[] {
  return feedback.threads
    .filter((thread) => thread.comments.at(-1)?.byBot === true)
    .flatMap((thread) => thread.comments.filter((comment) => !comment.byBot).map((comment) => comment.id));
}

/** The saved watch.json; a missing or unreadable file starts afresh (it only means comments may be reported again). */
async function readWatchFile(path: string, { log }: BotSession): Promise<WatchFile> {
  const text = await readFile(path, 'utf8').catch(() => undefined);
  if (text === undefined) return {};
  const parsed = Result.try((): unknown => JSON.parse(text));
  const watchFile = parsed.isOk() ? WatchFileSchema(parsed.value) : undefined;
  if (watchFile === undefined || watchFile instanceof type.errors) {
    log.warn(`Starting afresh: ${path} isn't what the watcher writes, so earlier feedback may be reported again`);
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
