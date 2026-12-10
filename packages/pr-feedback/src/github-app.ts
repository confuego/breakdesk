// Tokens for a GitHub App: an installation token that lasts one hour and works only on one repo, with the
// permissions the app was given. @octokit/auth-app signs the app's requests with its private key.
import { createAppAuth } from '@octokit/auth-app';
import { Octokit } from '@octokit/core';
import { paginateGraphQL } from '@octokit/plugin-paginate-graphql';
import { RequestError } from '@octokit/request-error';
import { Result } from 'better-result';
import { readFile } from 'node:fs/promises';
import { AppNotInstalled, GitHubRequestFailed, PrivateKeyUnreadable } from './errors.ts';
import { expandHome, type Bot } from './settings.ts';

/** Octokit with `graphql.paginate`, for reading lists longer than one page. */
const GitHub = Octokit.plugin(paginateGraphQL);
export type GitHub = InstanceType<typeof GitHub>;

export type BotSession = {
  /** The repo the session works on, `owner/repo`. */
  repo: string;
  token: string;
  /** A GitHub client signed in as the bot, for this repo only. */
  github: GitHub;
  /** For commits: `<name>[bot] <id+name[bot]@users.noreply.github.com>`, which GitHub links to the app. */
  author: { name: string; email: string };
};

export async function startSession(
  bot: Bot,
  repo: string,
): Promise<Result<BotSession, PrivateKeyUnreadable | AppNotInstalled | GitHubRequestFailed>> {
  return Result.gen(async function* () {
    const keyPath = expandHome(bot.privateKeyPath);
    const privateKey = yield* Result.await(
      Result.tryPromise({
        try: () => readFile(keyPath, 'utf8'),
        catch: (cause) =>
          new PrivateKeyUnreadable({
            path: keyPath,
            cause,
            message: `Can't read ${bot.name}'s private key at ${keyPath}`,
          }),
      }),
    );
    // One auth for the app: it signs the app's own request (auth.hook) and issues the installation token.
    const auth = createAppAuth({ appId: bot.appId, privateKey });
    const { request } = new Octokit();
    const [owner = '', name = ''] = repo.split('/');

    const installation = yield* Result.await(
      Result.tryPromise({
        try: () => auth.hook(request, 'GET /repos/{owner}/{repo}/installation', { owner, repo: name }),
        catch: (cause) =>
          cause instanceof RequestError && cause.status === 404
            ? new AppNotInstalled({ bot: bot.name, repo, message: `${bot.name} isn't installed on ${repo}` })
            : new GitHubRequestFailed({ cause, message: `Couldn't look up ${bot.name}'s installation on ${repo}` }),
      }),
    );
    const { token } = yield* Result.await(
      Result.tryPromise({
        try: () =>
          auth({
            type: 'installation',
            installationId: installation.data.id,
            repositoryNames: [name],
          }),
        catch: (cause) =>
          new GitHubRequestFailed({ cause, message: `Couldn't get a token for ${bot.name} on ${repo}` }),
      }),
    );
    const github = new GitHub({ auth: token });
    const login = `${bot.name}[bot]`;
    const user = yield* Result.await(
      Result.tryPromise({
        try: () => github.request('GET /users/{username}', { username: login }),
        catch: (cause) => new GitHubRequestFailed({ cause, message: `Couldn't look up the ${login} user` }),
      }),
    );
    return Result.ok({
      repo,
      token,
      github,
      author: { name: login, email: `${user.data.id}+${login}@users.noreply.github.com` },
    });
  });
}
