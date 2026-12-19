// Tokens for a GitHub App: an installation token that lasts one hour and works only on one repo, with the
// permissions the app was given. @octokit/auth-app signs the app's requests with its private key.
import { createAppAuth } from '@octokit/auth-app';
import { Octokit } from '@octokit/core';
import { paginateGraphQL } from '@octokit/plugin-paginate-graphql';
import { restEndpointMethods } from '@octokit/plugin-rest-endpoint-methods';
import { RequestError } from '@octokit/request-error';
import { type } from 'arktype';
import { Result } from 'better-result';
import { readFile } from 'node:fs/promises';
import { AppNotInstalled, GitHubRequestFailed, NotAGitHubRepo, PrivateKeyUnreadable } from './errors.ts';
import type { Logger } from './log.ts';
import { expandHome, type Bot } from './settings.ts';

/** Octokit with named methods for GitHub's REST API (`github.rest.repos.get(...)`). */
const App = Octokit.plugin(restEndpointMethods);
/** The same, plus `graphql.paginate`, for reading lists longer than one page. */
const GitHubClient = Octokit.plugin(restEndpointMethods, paginateGraphQL);
export type GitHub = InstanceType<typeof GitHubClient>;

const InstallationTokenSchema = type({ token: 'string' });

/** The longest one of the app's requests may take. Without a limit, Node waits 5 minutes for GitHub to answer. */
const APP_TIMEOUT_MS = 30_000;

/** GitHub's answer when the app asks for a token. */
const TokenAnswerSchema = type({ token: 'string > 0', expires_at: 'string' });
/** GitHub's answer when the app looks up its installation on the repo. */
const InstallationAnswerSchema = type({ id: 'number', html_url: 'string', permissions: 'object' });
/**
 * GitHub's answer to either of the app's two requests. Octokit gives one that was cut off halfway as text, without an
 * error. A new kind of request needs its answer added here, or it fails.
 */
const AppAnswerSchema = TokenAnswerSchema.or(InstallationAnswerSchema);

/** What an app may do on a repo, by GitHub's names. A permission it doesn't have is missing. */
export type AppPermissions = { contents?: 'read' | 'write'; pull_requests?: 'read' | 'write' };

export type BotSession = {
  /** The repo the session works on, `owner/repo`, and its two halves for GitHub's API. */
  repo: string;
  owner: string;
  name: string;
  /** For one `gh` or `git` command. It stops working an hour after the session starts. */
  token: string;
  /** A GitHub client signed in as the bot, for this repo only. It keeps working: it renews its token when needed. */
  github: GitHub;
  /** For commits: `<name>[bot] <id+name[bot]@users.noreply.github.com>`, which GitHub links to the app. */
  author: { name: string; email: string };
  /** The app's installation on the repo: what it's allowed to do there, and the installation's page on GitHub. */
  installation: { permissions: AppPermissions; url: string };
  /** Where each step is logged (see log.ts). */
  log: Logger;
};

export async function startSession(
  bot: Bot,
  repo: string,
  log: Logger,
): Promise<Result<BotSession, NotAGitHubRepo | PrivateKeyUnreadable | AppNotInstalled | GitHubRequestFailed>> {
  return Result.gen(async function* () {
    const [owner = '', name = '', ...extra] = repo.split('/');
    if (owner === '' || name === '' || extra.length > 0)
      return Result.err(new NotAGitHubRepo({ message: `${repo} isn't a GitHub repo name (owner/repo)` }));
    const keyPath = expandHome(bot.privateKeyPath);
    log.debug({ bot: bot.name, appId: bot.appId, keyPath }, `Reading ${bot.name}'s private key`);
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
    // Two clients, because there are two identities. The app itself, signed with its private key, can only find
    // its installation and issue tokens. The bot works on the repo with an installation token limited to it.
    const app = new App({ authStrategy: createAppAuth, auth: { appId: bot.appId, privateKey } });
    // Requests that need the bot's token at the same time wait for the same renewal, so one that hangs would hold up all
    // of them. Failing here, before Octokit reads the answer, also keeps it from saving a token from a broken one.
    app.hook.wrap('request', async (request, options) => {
      const signal = AbortSignal.timeout(APP_TIMEOUT_MS);
      // Set on `options` itself: Octokit's own hook ignores any other options it's passed. The inner object is replaced,
      // not changed, because requests share it.
      options.request = { ...options.request, signal };
      const response = await request(options);
      signal.throwIfAborted();
      AppAnswerSchema.assert(response.data);
      return response;
    });

    log.debug(`Finding ${bot.name}'s installation on ${repo}`);
    const installation = yield* Result.await(
      Result.tryPromise({
        try: () => app.rest.apps.getRepoInstallation({ owner, repo: name }),
        catch: (cause) =>
          cause instanceof RequestError && cause.status === 404
            ? new AppNotInstalled({ bot: bot.name, repo, message: `${bot.name} isn't installed on ${repo}` })
            : new GitHubRequestFailed({ cause, message: `Couldn't look up ${bot.name}'s installation on ${repo}` }),
      }),
    );
    const tokenFailed = (cause: unknown) =>
      new GitHubRequestFailed({ cause, message: `Couldn't get a token for ${bot.name} on ${repo}` });
    // Octokit keeps the token in memory for 59 minutes. Calling this again before then returns the same token, without
    // asking GitHub. (It types `auth()`'s answer as unknown, so check it has the token.)
    const cachedOrNewToken = async () =>
      InstallationTokenSchema.assert(
        await app.auth({ type: 'installation', installationId: installation.data.id, repositoryNames: [name] }),
      ).token;
    // For the `gh`, `git` and `token` commands, which pass it to another program. Also stops here if GitHub refuses one.
    const token = yield* Result.await(Result.tryPromise({ try: cachedOrNewToken, catch: tokenFailed }));
    // `watch` runs for longer than the hour a token lasts, so each request asks for the token again. Octokit can renew
    // tokens by itself (`authStrategy: createAppAuth`), but those would work on every repo the app is installed on.
    const github = new GitHubClient();
    github.hook.before('request', async (options) => {
      options.headers.authorization = `token ${await cachedOrNewToken()}`;
    });
    log.info(`Working on ${repo} as ${bot.name}[bot]`);
    const login = `${bot.name}[bot]`;
    const user = yield* Result.await(
      Result.tryPromise({
        try: () => github.rest.users.getByUsername({ username: login }),
        catch: (cause) => new GitHubRequestFailed({ cause, message: `Couldn't look up the ${login} user` }),
      }),
    );
    return Result.ok({
      repo,
      owner,
      name,
      token,
      github,
      author: { name: login, email: `${user.data.id}+${login}@users.noreply.github.com` },
      installation: { permissions: installation.data.permissions, url: installation.data.html_url },
      log,
    });
  });
}
