// Where each open pull request stands: whether its CI checks passed, and whether it's been reviewed. The pr-watch plugin
// shows this in its PRs tab. It's only for show, so it has its own request to GitHub, apart from the one that finds
// reviews: if GitHub doesn't answer this one, the watcher (watch.ts) carries on without it.
import { type } from 'arktype';
import { Result } from 'better-result';
import { once } from 'node:events';
import { GitHubRequestFailed, UnexpectedGitHubResponse } from './errors.ts';
import type { BotSession } from './github-app.ts';

/** The last commit's CI checks, taken together. `none` when it has no checks. */
export type Ci = 'none' | 'running' | 'passed' | 'failed' | 'unknown';

/** Where the review stands. `not-required` when the repo's rules don't ask for one. */
export type Review = 'draft' | 'waiting' | 'approved' | 'changes-requested' | 'not-required' | 'unknown';

export type PullRequestStatus = { ci: Ci; review: Review };

/** GitHub's names for the state of a commit's checks (its `StatusState`). */
const CI = new Map<string | undefined, Ci>([
  [undefined, 'none'],
  ['EXPECTED', 'running'],
  ['PENDING', 'running'],
  ['SUCCESS', 'passed'],
  ['FAILURE', 'failed'],
  ['ERROR', 'failed'],
]);

/** GitHub's names for where a review stands (its `PullRequestReviewDecision`). */
const REVIEW = new Map<string | null, Review>([
  [null, 'not-required'],
  ['REVIEW_REQUIRED', 'waiting'],
  ['APPROVED', 'approved'],
  ['CHANGES_REQUESTED', 'changes-requested'],
]);

/** The longest a read may take, renewing the bot's token included, so it doesn't hold up the watcher's next check. */
const TIMEOUT_MS = 10_000;

// The newest 100, the same ones the watcher lists.
const statusesQuery = `query PullRequestStatuses($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: 100, orderBy: { field: CREATED_AT, direction: DESC }) {
      nodes { number isDraft reviewDecision statusCheckRollup { state } }
    }
  }
}`;

// The states are checked as text, not as GitHub's lists of them, so a new one shows as `unknown` for its own pull
// request instead of hiding the status of every other.
const StatusesResponseSchema = type({
  repository: {
    pullRequests: {
      nodes: type({
        number: 'number',
        isDraft: 'boolean',
        reviewDecision: 'string | null',
        statusCheckRollup: type({ state: 'string' }).or('null'),
      }).array(),
    },
  },
});

/** Reads the statuses for one run of the watcher. */
export class StatusReader {
  private readonly session: BotSession;
  /** Whether the last read failed. Only the first failure in a row is a warning, so they don't fill the log. */
  private isFailing = false;

  constructor(session: BotSession) {
    this.session = session;
  }

  /** Each open pull request's status, by its number. Empty when they can't be read: the first failure in a row logs why. */
  async read(): Promise<Map<number, PullRequestStatus>> {
    const { log } = this.session;
    const statuses = await readStatuses(this.session);
    if (statuses.isErr()) {
      const { error } = statuses;
      log[this.isFailing ? 'debug' : 'warn']({ err: error }, `${error.message}. Still watching for reviews`);
      this.isFailing = true;
      return new Map();
    }
    this.isFailing = false;
    return statuses.value;
  }
}

async function readStatuses({
  github,
  owner,
  name,
  repo,
}: BotSession): Promise<Result<Map<number, PullRequestStatus>, GitHubRequestFailed | UnexpectedGitHubResponse>> {
  const data = await Result.tryPromise({
    try: (): Promise<unknown> => {
      const signal = AbortSignal.timeout(TIMEOUT_MS);
      // The signal only cancels the request itself. Octokit may renew the bot's token first, and it treats an answer
      // cut off halfway as an empty one. So this also fails by itself when the time is up.
      const timeIsUp = once(signal, 'abort').then(() => {
        signal.throwIfAborted();
      });
      return Promise.race([timeIsUp, github.graphql(statusesQuery, { owner, name, request: { signal } })]);
    },
    catch: (cause) =>
      new GitHubRequestFailed({ cause, message: `Couldn't read the pull requests' CI and review status on ${repo}` }),
  });
  return data.andThen((value) => {
    const checked = StatusesResponseSchema(value);
    if (checked instanceof type.errors) {
      return Result.err(
        new UnexpectedGitHubResponse({
          message: `GitHub's answer about the pull requests' status on ${repo} wasn't as expected: ${checked.summary}`,
        }),
      );
    }
    const statuses = checked.repository.pullRequests.nodes.map((pull): [number, PullRequestStatus] => [
      pull.number,
      {
        ci: CI.get(pull.statusCheckRollup?.state) ?? 'unknown',
        review: pull.isDraft ? 'draft' : (REVIEW.get(pull.reviewDecision) ?? 'unknown'),
      },
    ]);
    return Result.ok(new Map(statuses));
  });
}
