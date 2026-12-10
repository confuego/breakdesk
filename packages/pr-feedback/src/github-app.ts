// Tokens for a GitHub App: an installation token that lasts one hour and works only on one repo, with the
// permissions the app was given. @octokit/auth-app signs the app's request with its private key.
import { createAppAuth } from '@octokit/auth-app';
import { request } from '@octokit/request';
import { Result } from 'better-result';
import { readFile } from 'node:fs/promises';
import { AppNotInstalled, GitHubRequestFailed, PrivateKeyUnreadable } from './errors.ts';
import { expandHome, type Bot } from './settings.ts';

export type BotSession = {
  token: string;
  /** For commits: `<name>[bot] <id+name[bot]@users.noreply.github.com>`, which GitHub links to the app. */
  author: { name: string; email: string };
};

/** Status code of a failed Octokit request, if it was an HTTP error. */
function statusOf(cause: unknown): number | undefined {
  return typeof cause === 'object' && cause !== null && 'status' in cause && typeof cause.status === 'number'
    ? cause.status
    : undefined;
}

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
    const auth = createAppAuth({ appId: bot.appId, privateKey });
    const [owner = '', name = ''] = repo.split('/');

    const installation = yield* Result.await(
      Result.tryPromise({
        try: () => auth.hook(request, 'GET /repos/{owner}/{repo}/installation', { owner, repo: name }),
        catch: (cause) =>
          statusOf(cause) === 404
            ? new AppNotInstalled({ bot: bot.name, repo, message: `${bot.name} isn't installed on ${repo}` })
            : new GitHubRequestFailed({ cause, message: `Couldn't look up ${bot.name}'s installation on ${repo}` }),
      }),
    );
    const { token } = yield* Result.await(
      Result.tryPromise({
        try: () => auth({ type: 'installation', installationId: installation.data.id, repositoryNames: [name] }),
        catch: (cause) =>
          new GitHubRequestFailed({ cause, message: `Couldn't get a token for ${bot.name} on ${repo}` }),
      }),
    );
    const login = `${bot.name}[bot]`;
    const user = yield* Result.await(
      Result.tryPromise({
        try: () => request('GET /users/{username}', { username: login, headers: { authorization: `token ${token}` } }),
        catch: (cause) => new GitHubRequestFailed({ cause, message: `Couldn't look up the ${login} user` }),
      }),
    );
    return Result.ok({ token, author: { name: login, email: `${user.data.id}+${login}@users.noreply.github.com` } });
  });
}
