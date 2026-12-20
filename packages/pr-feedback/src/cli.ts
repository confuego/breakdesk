#!/usr/bin/env node
// Works on the current repo's pull requests as the bot set up for it, so an agent's pushes, PRs and comments come
// from the bot rather than from you (AGENTS.md: a PR's author can't approve it).
//
//   pr-feedback gh pr create ...     gh, with the bot's token
//   pr-feedback git push ...         git, with the bot's token for github.com and the bot as commit author;
//                                    a push by Claude is also noted on this computer (see worked-on.ts)
//   pr-feedback token                print a token (one hour, this repo only)
//   pr-feedback feedback 12          the review feedback on PR 12 to act on, as JSON (see feedback.ts)
//   pr-feedback cleanup              delete branches and worktrees whose PR is finished (see cleanup.ts)
//   pr-feedback sync 12              merge the base branch into PR 12, once it's reviewed (see sync.ts)
//   pr-feedback watch                wait for new feedback on the bot's open PRs, then print it as JSON (see watch.ts)
//   pr-feedback setup                connect a GitHub App to this repo and save the settings (see setup.ts)
//
// The repo is this folder's `origin` remote, or $PR_FEEDBACK_REPO (owner/repo). Bots come from the settings file
// (see settings.ts). Your own gh and git sign-ins and config are untouched. Each step is shown on stderr and kept
// in a log file (see log.ts).
import { RequestError } from '@octokit/request-error';
import { Result } from 'better-result';
import { type } from 'arktype';
import { Command, InvalidArgumentError } from 'commander';
import hostedGitInfo from 'hosted-git-info';
import { simpleGit } from 'simple-git';
import { spawnSync } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import {
  AppNotInstalled,
  GitHubRequestFailed,
  NoBotForRepo,
  NotAGitHubRepo,
  PrivateKeyUnreadable,
  SettingsInvalid,
  SettingsMissing,
} from './errors.ts';
import { cleanUp, describe, report } from './cleanup.ts';
import { ShaSchema, type Sha } from './git.ts';
import { readFeedback } from './feedback.ts';
import { startSession, type BotSession } from './github-app.ts';
import { createLogger, type Logger } from './log.ts';
import { botFor, readSettings } from './settings.ts';
import { setup } from './setup.ts';
import { sync } from './sync.ts';
import { watch } from './watch.ts';
import { rememberPushes } from './worked-on.ts';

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
  const remote = await Result.tryPromise({
    try: () => simpleGit().remote(['get-url', 'origin']),
    catch: () => notGitHub,
  });
  return remote.andThen((url) => {
    const repo = repoFromRemote(url ?? '');
    return repo === undefined ? Result.err(notGitHub) : Result.ok(repo);
  });
}

function run(command: string, args: string[], env: NodeJS.ProcessEnv, session: BotSession): number {
  const child = spawnSync(command, args, { stdio: 'inherit', env: { ...process.env, ...env } });
  if (child.error !== undefined) {
    session.log.error(`couldn't run ${command}: ${child.error.message}`);
    return 1;
  }
  return child.status ?? 1;
}

/** Logs why a command failed and sets exit code 1. */
function fail(log: Logger, message: string): void {
  log.error(message);
  process.exitCode = 1;
}

/**
 * An error's message, with GitHub's own reason when a request to it failed, e.g. "Couldn't read the open pull
 * requests on owner/repo from GitHub: 401 Bad credentials".
 */
function withReason(error: Error): string {
  if (!GitHubRequestFailed.is(error) || !(error.cause instanceof Error)) return error.message;
  const status = error.cause instanceof RequestError ? `${error.cause.status} ` : '';
  return `${error.message}: ${status}${error.cause.message}`;
}

/**
 * The bot's session for the current repo, or logs why there isn't one (and sets exit code 1). The one place a
 * command's logger is made: a run for `pullRequest` logs to that pull request's own file (see log.ts). `onError` gets
 * the error too, for a command that also reports it another way.
 */
async function botSession(
  stderr: Writable,
  pullRequest: number | undefined,
  onError?: (error: CommandError) => void,
): Promise<BotSession | undefined> {
  const found = await currentRepo();
  const log = createLogger(
    stderr,
    found.isOk() && pullRequest !== undefined ? { repo: found.value, pullRequest } : undefined,
  );
  const session = await Result.gen(async function* () {
    const repo = yield* found;
    const settings = yield* Result.await(readSettings());
    const bot = yield* botFor(settings, repo);
    return Result.ok(yield* Result.await(startSession(bot, repo, log)));
  });
  if (session.isOk()) return session.value;
  const fix = howToFix(session.error);
  fail(log, `${withReason(session.error)}${fix === undefined ? '' : `\n${fix}`}`);
  onError?.(session.error);
  return undefined;
}

/** Any of the errors in errors.ts. `_tag` is its class's name. */
type CommandError = Error & { readonly _tag: string };

/**
 * Prints why `watch` failed as JSON, for the program that started it (the pr-watch plugin), e.g.
 * `{ "error": { "code": "SettingsMissing", "message": "No settings file at …", "fix": "Run `pnpm pr-feedback setup` …" } }`.
 * There's no `fix` when there's nothing the person can do. People read the same error on stderr.
 */
function printError(error: CommandError, print: (value: object) => void): void {
  const { _tag: code } = error;
  const details = { code, message: withReason(error), fix: howToFix(error) };
  print({ error: details });
}

/** What to do about an error that stops the bot session starting, when there's something the person can do. */
function howToFix(error: unknown): string | undefined {
  const setUp = 'Run `pnpm pr-feedback setup` to connect a bot to this repo.';
  if (SettingsMissing.is(error) || NoBotForRepo.is(error)) return setUp;
  if (PrivateKeyUnreadable.is(error)) return `${setUp} It asks for the key's path.`;
  if (SettingsInvalid.is(error)) return `Fix ${error.path}, or delete it and run \`pnpm pr-feedback setup\`.`;
  if (AppNotInstalled.is(error)) {
    return `Install it at https://github.com/apps/${error.bot}/installations/new, choosing ${error.repo}.`;
  }
  return undefined;
}

/**
 * A command that hands every argument after its name, untouched, to the real program: no parsing, no
 * --help or --version of its own, so `pr-feedback git push --force-with-lease` reaches git exactly as typed.
 */
function passThrough(
  name: string,
  description: string,
  stderr: Writable,
  runAsBot: (session: BotSession, args: string[]) => number | Promise<number>,
) {
  return new Command(name)
    .description(description)
    .argument('[args...]', `arguments for ${name}`)
    .helpOption(false)
    .allowUnknownOption()
    .passThroughOptions()
    .action(async (args: string[], _options: unknown, command: Command) => {
      const session = await botSession(stderr, forPullRequest(command));
      if (session === undefined) return;
      // Your arguments, not the ones pr-feedback adds (git's credential helper).
      session.log.info(`Running ${name} ${args[0] ?? ''} as ${session.author.name}`);
      session.log.debug({ args }, `${name} arguments`);
      process.exitCode = await runAsBot(session, args);
    });
}

/**
 * The `pr-feedback` command line. A new one each call, so tests can run it more than once. `input` is where the
 * setup screen reads keys from, and `stderr` where each step is shown (see log.ts); tests use their own.
 */
export function createProgram(input: Readable = process.stdin, stderr: Writable = process.stderr): Command {
  const program = new Command('pr-feedback')
    .description("Run gh and git as the bot set up for this folder's GitHub repo (see settings.ts).")
    .option(
      '--pr <number>',
      "the pull request this run is for, so its steps go to that pull request's log file; before the command",
      pullRequestNumber,
    )
    .enablePositionalOptions()
    .addCommand(
      passThrough('gh', "run gh with the bot's token", stderr, (session, args) =>
        run('gh', args, { GH_TOKEN: session.token }, session),
      ),
    )
    .addCommand(
      passThrough(
        'git',
        "run git with the bot's token for github.com, and the bot as commit author",
        stderr,
        (session, args) => {
          // The token reaches git's credential helper through the environment, never the command line. Not
          // `gh auth git-credential`: it hands git your own saved gh login and ignores GH_TOKEN, so pushes would
          // silently go out as you instead of the bot.
          const helper = '!f() { echo username=x-access-token; echo "password=$PR_FEEDBACK_TOKEN"; }; f';
          const runGit = () =>
            run(
              'git',
              ['-c', 'credential.helper=', '-c', `credential.https://github.com.helper=${helper}`, ...args],
              {
                PR_FEEDBACK_TOKEN: session.token,
                GIT_AUTHOR_NAME: session.author.name,
                GIT_AUTHOR_EMAIL: session.author.email,
                GIT_COMMITTER_NAME: session.author.name,
                GIT_COMMITTER_EMAIL: session.author.email,
              },
              session,
            );
          return args.includes('push') ? rememberPushes(session, runGit) : runGit();
        },
      ),
    );
  program
    .command('token')
    .description('print a token for the bot (one hour, this repo only)')
    .action(async (_options: unknown, command: Command) => {
      const session = await botSession(stderr, forPullRequest(command));
      if (session !== undefined) process.stdout.write(session.token);
    });
  program
    .command('feedback')
    .description(
      'print, as JSON, the unresolved review threads and the reviews and comments since the last commit on a pull ' +
        'request, from people with write access only',
    )
    .argument('<pr>', 'pull request number', pullRequestNumber)
    .action(async (number: number) => {
      const session = await botSession(stderr, number);
      if (session === undefined) return;
      const feedback = await readFeedback(session, number);
      if (feedback.isErr()) {
        fail(session.log, withReason(feedback.error));
        return;
      }
      process.stdout.write(`${JSON.stringify(feedback.value, null, 2)}\n`);
    });
  program
    .command('cleanup')
    .description(
      'delete local branches and worktrees whose pull request was merged or closed and whose branch is gone from ' +
        'GitHub; keeps anything with unpushed work',
    )
    .option('--dry-run', 'only say what would be deleted')
    .option('--json', 'print what was removed and what was kept as JSON, each with its pull requests')
    .action(async (options: { dryRun?: true; json?: true }) => {
      const session = await botSession(stderr, undefined);
      if (session === undefined) return;
      const dryRun = options.dryRun === true;
      const cleanup = await cleanUp(session, { dryRun });
      if (cleanup.isErr()) {
        fail(session.log, withReason(cleanup.error));
        return;
      }
      if (options.json === true) {
        process.stdout.write(`${JSON.stringify(report(cleanup.value, { dryRun }))}\n`);
        return;
      }
      const lines = cleanup.value.map((action) => describe(action, { dryRun }));
      process.stdout.write(lines.length === 0 ? 'Nothing to clean up.\n' : `${lines.join('\n')}\n`);
    });
  program
    .command('sync')
    .description(
      'bring a pull request up to date with the branch it merges into: first prints the merge as JSON and changes ' +
        'nothing; run again with --reviewed to have GitHub do it',
    )
    .argument('<pr>', 'pull request number', pullRequestNumber)
    .option('--reviewed <tree>', 'the `tree` printed by the first run, once its changes are reviewed', tree)
    .action(async (number: number, options: { reviewed?: Sha }) => {
      const session = await botSession(stderr, number);
      if (session === undefined) return;
      const synced = await sync(session, number, options.reviewed);
      if (synced.isErr()) {
        fail(session.log, withReason(synced.error));
        return;
      }
      process.stdout.write(`${JSON.stringify(synced.value, null, 2)}\n`);
    });
  program
    .command('watch')
    .description(
      "wait until one of the bot's open pull requests has review feedback not reported before, print it as JSON, " +
        'and exit; if it fails, print the error as JSON',
    )
    .option('--every <seconds>', 'how often to check GitHub', seconds, 120)
    .option('--gap <seconds>', 'the shortest time between a check and one that a GitHub event asks for', seconds, 30)
    .option('--progress', 'also print a line of JSON after each check that finds nothing; the result is one line too')
    .action(async (options: { every: number; gap: number; progress?: true }) => {
      const indent = options.progress === true ? 0 : 2;
      const print = (value: object) => {
        process.stdout.write(`${JSON.stringify(value, null, indent)}\n`);
      };
      const session = await botSession(stderr, undefined, (error) => {
        printError(error, print);
      });
      if (session === undefined) return;
      const found = await watch(session, {
        intervalSeconds: options.every,
        gapSeconds: options.gap,
        ...(options.progress === true && {
          onNothingNew: (checked) => {
            print({ checked });
          },
        }),
      });
      if (found.isErr()) {
        fail(session.log, withReason(found.error));
        printError(found.error, print);
        return;
      }
      print(found.value);
    });
  program
    .command('setup')
    .description('connect a GitHub App to a repo: checks it can work there, then saves the settings')
    .action(async () => {
      const repo = await currentRepo();
      // The setup screen owns the terminal, so its steps go to the log file only.
      process.exitCode = await setup(input, repo.isOk() ? repo.value : undefined, createLogger(undefined));
    });
  return program;
}

const SecondsSchema = type('string.numeric.parse').to('number > 0');

/** Commander's parser for a number of seconds. */
function seconds(value: string): number {
  const parsed = SecondsSchema(value);
  if (parsed instanceof type.errors) throw new InvalidArgumentError(`${value} isn't a number of seconds`);
  return parsed;
}

/** Commander's parser for a tree's ID. */
function tree(value: string): Sha {
  const id = ShaSchema(value);
  if (id instanceof type.errors)
    throw new InvalidArgumentError(`${value} isn't a tree's ID (40 characters, 0-9 and a-f)`);
  return id;
}

const PullRequestNumberSchema = type('string.integer.parse').to('number > 0');
const GlobalOptionsSchema = type({ 'pr?': 'number' });

/** The `--pr` given before the command, if any. */
function forPullRequest(command: Command): number | undefined {
  const options = GlobalOptionsSchema(command.optsWithGlobals());
  return options instanceof type.errors ? undefined : options.pr;
}

/** Commander's parser for a pull request number argument. */
function pullRequestNumber(value: string): number {
  const number = PullRequestNumberSchema(value);
  if (number instanceof type.errors) throw new InvalidArgumentError(`${value} isn't a pull request number`);
  return number;
}

if (import.meta.main) await createProgram().parseAsync();
