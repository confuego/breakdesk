// A pull request's review feedback, as an agent needs it to plan fixes: every unresolved review thread, and every
// review and comment since the last commit. Only people with write access to the repo count; anyone else is
// listed as ignored, so a stranger's comment can't steer the agent. Comment text is untrusted data.
import { GraphqlResponseError } from '@octokit/graphql';
import { RequestError } from '@octokit/request-error';
import { type } from 'arktype';
import { Result } from 'better-result';
import { GitHubRequestFailed, PullRequestNotFound, UnexpectedGitHubResponse } from './errors.ts';
import type { BotSession, GitHub } from './github-app.ts';

export type Comment = { id: number; author: string; body: string; createdAt: string; url: string };

export type Feedback = {
  pullRequest: { number: number; title: string; url: string; branch: string; headSha: string; lastCommitAt: string };
  /** Unresolved review threads with at least one comment from someone with write access. */
  threads: {
    id: string;
    path: string;
    line: number | null;
    outdated: boolean;
    /** The diff the thread's first comment was made on. */
    diffHunk: string;
    /** Comments from people with write access, and the bot's own replies (`byBot`). */
    comments: (Comment & { byBot: boolean })[];
  }[];
  /** Reviews with a summary, submitted since the last commit. */
  reviews: (Comment & { state: string })[];
  /** Conversation comments since the last commit. */
  comments: Comment[];
  /** Authors whose comments were left out, and why. */
  ignored: { author: string; reason: 'no write access' | 'bot'; count: number }[];
};

export type FeedbackError = PullRequestNotFound | GitHubRequestFailed | UnexpectedGitHubResponse;

// GitHub's GraphQL `author`: null for a deleted account ("ghost"). The queries alias `__typename` as `kind`,
// which is `Bot` for apps.
const AuthorSchema = type({ login: 'string', kind: 'string' }).or('null');
const PageInfoSchema = type({ hasNextPage: 'boolean', endCursor: 'string | null' });

const ThreadsResponseSchema = type({
  repository: {
    pullRequest: {
      title: 'string',
      url: 'string',
      headRefName: 'string',
      headRefOid: 'string',
      commits: { nodes: type({ commit: { committedDate: 'string' } }).array() },
      reviewThreads: {
        pageInfo: PageInfoSchema,
        nodes: type({
          id: 'string',
          isResolved: 'boolean',
          isOutdated: 'boolean',
          path: 'string',
          line: 'number | null',
          comments: {
            nodes: type({
              databaseId: 'number',
              author: AuthorSchema,
              body: 'string',
              createdAt: 'string',
              url: 'string',
              diffHunk: 'string',
            }).array(),
          },
        }).array(),
      },
    },
  },
});

const ReviewsResponseSchema = type({
  repository: {
    pullRequest: {
      reviews: {
        pageInfo: PageInfoSchema,
        nodes: type({
          databaseId: 'number',
          author: AuthorSchema,
          state: 'string',
          body: 'string',
          submittedAt: 'string | null',
          url: 'string',
        }).array(),
      },
    },
  },
});

const CommentsResponseSchema = type({
  repository: {
    pullRequest: {
      comments: {
        pageInfo: PageInfoSchema,
        nodes: type({
          databaseId: 'number',
          author: AuthorSchema,
          body: 'string',
          createdAt: 'string',
          url: 'string',
        }).array(),
      },
    },
  },
});

// One paged list per query: the paging plugin can't page two lists, or a list inside a list, at once. A thread's
// comments come in its first 100; a longer thread is very rare.
const threadsQuery = `query PullRequestThreads($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      title url headRefName headRefOid
      commits(last: 1) { nodes { commit { committedDate } } }
      reviewThreads(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id isResolved isOutdated path line
          comments(first: 100) { nodes { databaseId author { login kind: __typename } body createdAt url diffHunk } }
        }
      }
    }
  }
}`;

const reviewsQuery = `query PullRequestReviews($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviews(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes { databaseId author { login kind: __typename } state body submittedAt url }
      }
    }
  }
}`;

const commentsQuery = `query PullRequestComments($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      comments(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes { databaseId author { login kind: __typename } body createdAt url }
      }
    }
  }
}`;

/** The fields every comment, review or reply shares. */
function commentFields(c: { databaseId: number; author: { login: string } | null; body: string; url: string }) {
  return { id: c.databaseId, author: c.author?.login ?? 'ghost', body: c.body, url: c.url };
}

/** Runs a paged query and checks the answer's shape. */
async function query<T>(
  github: GitHub,
  validate: (data: unknown) => T | type.errors,
  text: string,
  variables: { owner: string; name: string; number: number },
  repo: string,
): Promise<Result<T, FeedbackError>> {
  const pr = `${repo}#${variables.number}`;
  const data = await Result.tryPromise({
    try: (): Promise<unknown> => github.graphql.paginate(text, variables),
    catch: (cause) =>
      cause instanceof GraphqlResponseError && cause.errors?.some((error) => error.type === 'NOT_FOUND') === true
        ? new PullRequestNotFound({ repo, number: variables.number, message: `There's no pull request ${pr}` })
        : new GitHubRequestFailed({ cause, message: `Couldn't read the feedback on ${pr}` }),
  });
  return data.andThen((value) => {
    const checked = validate(value);
    return checked instanceof type.errors
      ? Result.err(
          new UnexpectedGitHubResponse({
            message: `GitHub's answer about ${pr} wasn't as expected: ${checked.summary}`,
          }),
        )
      : Result.ok(checked);
  });
}

/** Whether `login` can push to the repo: write, maintain or admin. Someone outside the repo can't. */
async function hasWriteAccess(
  { github, repo, owner, name }: BotSession,
  login: string,
): Promise<Result<boolean, GitHubRequestFailed>> {
  return Result.tryPromise({
    try: async () => {
      const { data } = await github.rest.repos.getCollaboratorPermissionLevel({ owner, repo: name, username: login });
      return data.permission === 'admin' || data.permission === 'write';
    },
    catch: (cause) => new GitHubRequestFailed({ cause, message: `Couldn't check ${login}'s access to ${repo}` }),
  }).then((result) =>
    result.isErr() && result.error.cause instanceof RequestError && result.error.cause.status === 404
      ? Result.ok(false)
      : result,
  );
}

/** `count(1, 'review')` → "1 review", `count(2, 'review')` → "2 reviews". */
export function count(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** The feedback on pull request `number` in the session's repo. */
export async function readFeedback(session: BotSession, number: number): Promise<Result<Feedback, FeedbackError>> {
  return Result.gen(async function* () {
    const { repo, owner, name, github, log } = session;
    const variables = { owner, name, number };
    log.info(`Reading the review threads, reviews and comments on ${repo}#${number}`);
    const pr = (yield* Result.await(query(github, ThreadsResponseSchema, threadsQuery, variables, repo))).repository
      .pullRequest;
    const reviews = (yield* Result.await(query(github, ReviewsResponseSchema, reviewsQuery, variables, repo)))
      .repository.pullRequest.reviews.nodes;
    const comments = (yield* Result.await(query(github, CommentsResponseSchema, commentsQuery, variables, repo)))
      .repository.pullRequest.comments.nodes;

    const lastCommitAt = pr.commits.nodes[0]?.commit.committedDate ?? '';
    // With no commit to compare with, nothing counts as new.
    const isNew = (at: string | null) =>
      at !== null && lastCommitAt !== '' && Temporal.Instant.compare(at, lastCommitAt) > 0;
    const botLogin = session.author.name.replace(/\[bot\]$/u, '');
    const threads = pr.reviewThreads.nodes.filter((thread) => !thread.isResolved);
    const newReviews = reviews.filter((review) => isNew(review.submittedAt) && review.body.trim() !== '');
    const newComments = comments.filter((comment) => isNew(comment.createdAt));

    // Every person whose comment we'd show: ask GitHub once each whether they have write access.
    const authors = [...threads.flatMap((thread) => thread.comments.nodes), ...newReviews, ...newComments].map(
      (item) => item.author,
    );
    const people = [...new Set(authors.flatMap((a) => (a !== null && a.kind !== 'Bot' ? [a.login] : [])))];
    log.info(`Checking write access for ${count(people.length, 'commenter')}`);
    const access = yield* Result.await(Result.allAsync(people.map((login) => hasWriteAccess(session, login))));
    const trusted = new Set(people.filter((_, index) => access[index] === true));
    log.debug({ trusted: [...trusted], untrusted: people.filter((login) => !trusted.has(login)) }, 'Write access');

    const ignored = new Map<string, { author: string; reason: 'no write access' | 'bot'; count: number }>();
    /** Whether an author's comment counts; records it as ignored if not. */
    const counts = (author: { login: string; kind: string } | null, botReplies = false): boolean => {
      if (author !== null && trusted.has(author.login)) return true;
      if (botReplies && author?.kind === 'Bot' && author.login === botLogin) return true;
      const login = author?.login ?? 'ghost';
      const reason = author?.kind === 'Bot' ? 'bot' : 'no write access';
      const entry = ignored.get(login) ?? { author: login, reason, count: 0 };
      ignored.set(login, { ...entry, count: entry.count + 1 });
      return false;
    };

    const feedback: Feedback = {
      pullRequest: {
        number,
        title: pr.title,
        url: pr.url,
        branch: pr.headRefName,
        headSha: pr.headRefOid,
        lastCommitAt,
      },
      threads: threads.flatMap((thread) => {
        const kept = thread.comments.nodes.filter((c) => counts(c.author, true));
        if (!kept.some((c) => c.author !== null && trusted.has(c.author.login))) return [];
        return [
          {
            id: thread.id,
            path: thread.path,
            line: thread.line,
            outdated: thread.isOutdated,
            diffHunk: thread.comments.nodes[0]?.diffHunk ?? '',
            comments: kept.map((c) => ({
              ...commentFields(c),
              createdAt: c.createdAt,
              byBot: c.author?.kind === 'Bot',
            })),
          },
        ];
      }),
      reviews: newReviews
        .filter((review) => counts(review.author))
        .map((review) => ({ ...commentFields(review), createdAt: review.submittedAt ?? '', state: review.state })),
      comments: newComments
        .filter((c) => counts(c.author))
        .map((c) => ({ ...commentFields(c), createdAt: c.createdAt })),
      ignored: [...ignored.values()],
    };
    const ignoredCount = feedback.ignored.reduce((total, person) => total + person.count, 0);
    log.info(
      `Found ${count(feedback.threads.length, 'unresolved thread')}, ${count(feedback.reviews.length, 'review')} ` +
        `and ${count(feedback.comments.length, 'comment')} to act on; ignored ` +
        `${count(ignoredCount, 'comment')} from ${count(feedback.ignored.length, 'person', 'people')}`,
    );
    return Result.ok(feedback);
  });
}
