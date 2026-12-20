// The bot's pull requests that were merged or closed since the watcher (watch.ts) last looked. The pr-watch plugin shows
// them in its PRs tab while it cleans up after them. Like the statuses (statuses.ts), they only inform: if GitHub doesn't
// answer, the watcher goes on without them, and the next `pr-feedback cleanup` still cleans up.
import { type } from 'arktype';
import { Result } from 'better-result';
import { GitHubRequestFailed, UnexpectedGitHubResponse } from './errors.ts';
import type { BotSession } from './github-app.ts';
import { withTimeLimit } from './time-limit.ts';

export type FinishedPullRequest = {
  number: number;
  title: string;
  /** False when it was closed without merging. */
  merged: boolean;
  /** The branch it came from. */
  branch: string;
};

/** The longest to wait for GitHub, so it doesn't hold up the watcher's next check. */
const TIMEOUT_MS = 10_000;

const PullRequestSchema = type({
  number: 'number',
  title: 'string',
  state: "'open' | 'closed'",
  merged: 'boolean',
  head: { ref: 'string' },
});

/**
 * Reads these pull requests, which are no longer in GitHub's list of open ones, and returns the ones that were merged or
 * closed. Leaves out one that is open after all (the list has only the newest 100), and one that can't be read, with a
 * warning in the log. The watcher keeps its record of those two, so it reads them again at the next check.
 */
export async function readFinished(session: BotSession, numbers: number[]): Promise<FinishedPullRequest[]> {
  const pulls = await Promise.all(numbers.map((number) => readPullRequest(session, number)));
  return pulls.flatMap((pull) => {
    if (pull.isErr()) {
      session.log.warn({ err: pull.error }, `${pull.error.message}. Will ask again at the next check`);
      return [];
    }
    const { number, title, state, merged, head } = pull.value;
    return state === 'closed' ? [{ number, title, merged, branch: head.ref }] : [];
  });
}

async function readPullRequest(
  { github, owner, name, repo }: BotSession,
  number: number,
): Promise<Result<typeof PullRequestSchema.infer, GitHubRequestFailed | UnexpectedGitHubResponse>> {
  const answer = await Result.tryPromise({
    try: async (): Promise<unknown> =>
      (
        await withTimeLimit(TIMEOUT_MS, (signal) =>
          github.rest.pulls.get({ owner, repo: name, pull_number: number, request: { signal } }),
        )
      ).data,
    catch: (cause) => new GitHubRequestFailed({ cause, message: `Couldn't read whether ${repo}#${number} was merged` }),
  });
  return answer.andThen((data) => {
    const pull = PullRequestSchema(data);
    return pull instanceof type.errors
      ? Result.err(
          new UnexpectedGitHubResponse({
            message: `GitHub's answer about ${repo}#${number} wasn't as expected: ${pull.summary}`,
          }),
        )
      : Result.ok(pull);
  });
}
