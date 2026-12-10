#!/usr/bin/env node
// Runs gh or git as the bot set up for the current repo, so an agent's pushes, PRs and comments come from the
// bot rather than from you (AGENTS.md: a PR's author can't approve it).
//
//   pr-feedback gh pr create ...     gh, with the bot's token
//   pr-feedback git push ...         git, with the bot's token for github.com and the bot as commit author
//   pr-feedback token                print a token (one hour, this repo only)
//
// The repo is this folder's `origin` remote, or $PR_FEEDBACK_REPO (owner/repo). Bots come from the settings file
// (see settings.ts). Your own gh and git sign-ins and config are untouched.
import { Result } from 'better-result';
import hostedGitInfo from 'hosted-git-info';
import { simpleGit } from 'simple-git';
import { spawnSync } from 'node:child_process';
import { NotAGitHubRepo } from './errors.ts';
import { startSession, type BotSession } from './github-app.ts';
import { botFor, readSettings } from './settings.ts';

const usage = 'Usage: pr-feedback gh <args> | pr-feedback git <args> | pr-feedback token';

/** `owner/repo` from a GitHub remote URL in any form git accepts (https, ssh, scp-style), or undefined. */
function repoFromRemote(url: string): string | undefined {
  const remote = hostedGitInfo.fromUrl(url.trim());
  return remote?.type === 'github' ? `${remote.user}/${remote.project}` : undefined;
}

async function currentRepo(): Promise<Result<string, NotAGitHubRepo>> {
  const fromEnv = process.env['PR_FEEDBACK_REPO'];
  if (fromEnv !== undefined && fromEnv !== '') return Result.ok(fromEnv);
  const notGitHub = new NotAGitHubRepo({
    message: "This folder's origin isn't a GitHub repo; set PR_FEEDBACK_REPO=owner/repo",
  });
  return Result.gen(async function* () {
    const remote = yield* Result.await(
      Result.tryPromise({
        try: () => simpleGit().remote(['get-url', 'origin']),
        catch: () => notGitHub,
      }),
    );
    const repo = repoFromRemote(remote ?? '');
    return repo === undefined ? Result.err(notGitHub) : Result.ok(repo);
  });
}

function run(command: string, args: string[], env: NodeJS.ProcessEnv): number {
  const child = spawnSync(command, args, { stdio: 'inherit', env: { ...process.env, ...env } });
  if (child.error !== undefined) {
    console.error(`pr-feedback: couldn't run ${command}: ${child.error.message}`);
    return 1;
  }
  return child.status ?? 1;
}

function runAs(session: BotSession, command: string, args: string[]): number {
  switch (command) {
    case 'gh':
      return run('gh', args, { GH_TOKEN: session.token });
    case 'git': {
      // The token reaches git's credential helper through the environment, never the command line. Not
      // `gh auth git-credential`: it hands git your own saved gh login and ignores GH_TOKEN, so pushes would
      // silently go out as you instead of the bot.
      const helper = '!f() { echo username=x-access-token; echo "password=$PR_FEEDBACK_TOKEN"; }; f';
      return run('git', ['-c', 'credential.helper=', '-c', `credential.https://github.com.helper=${helper}`, ...args], {
        PR_FEEDBACK_TOKEN: session.token,
        GIT_AUTHOR_NAME: session.author.name,
        GIT_AUTHOR_EMAIL: session.author.email,
        GIT_COMMITTER_NAME: session.author.name,
        GIT_COMMITTER_EMAIL: session.author.email,
      });
    }
    default:
      process.stdout.write(session.token);
      return 0;
  }
}

async function main(argv: string[]): Promise<number> {
  const [command, ...args] = argv;
  if (command !== 'gh' && command !== 'git' && command !== 'token') {
    console.error(usage);
    return 2;
  }
  const session = await Result.gen(async function* () {
    const repo = yield* Result.await(currentRepo());
    const settings = yield* Result.await(readSettings());
    const bot = yield* botFor(settings, repo);
    return Result.ok(yield* Result.await(startSession(bot, repo)));
  });
  if (session.isErr()) {
    console.error(`pr-feedback: ${session.error.message}`);
    return 1;
  }
  return runAs(session.value, command, args);
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
