// The settings file: which GitHub App ("bot") pushes and opens PRs on which repos. It lives outside every repo,
// in ~/.config/pr-feedback/config.json (or $XDG_CONFIG_HOME, or $PR_FEEDBACK_CONFIG), so nobody's settings or
// keys are committed. `pr-feedback setup` writes it; it can also be written by hand:
//
//   { "bots": [{ "name": "confuego-bot", "appId": "6153706",
//                "privateKeyPath": "~/.config/pr-feedback/confuego-bot.pem", "repos": ["confuego/breakdesk"] }] }
import { type } from 'arktype';
import { Result } from 'better-result';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { NoBotForRepo, SettingsInvalid, SettingsMissing, SettingsUnwritable } from './errors.ts';

/** The rule for each field of a bot, so the setup screen checks answers the same way. */
export const BotField = {
  /** The app's slug, as in its URL (github.com/apps/<name>); commits show as `<name>[bot]`. */
  name: type(/^[a-z0-9-]+$/u),
  appId: type(/^\d+$/u),
  privateKeyPath: type('string > 0'),
  /** A repo, as `owner/repo`. */
  repo: type(/^[\w.-]+\/[\w.-]+$/u),
};

const BotSchema = type({
  name: BotField.name,
  appId: BotField.appId,
  privateKeyPath: BotField.privateKeyPath,
  /** Repos this bot works on. */
  repos: BotField.repo.array().atLeastLength(1),
});
export type Bot = typeof BotSchema.infer;

const SettingsSchema = type({ bots: BotSchema.array() });
export type Settings = typeof SettingsSchema.infer;

/**
 * Where the settings file is, checking in this order:
 * 1. `$PR_FEEDBACK_CONFIG`, a path to the file itself, mostly for tests;
 * 2. `$XDG_CONFIG_HOME/pr-feedback/config.json`. `XDG_CONFIG_HOME` is the Linux standard (the XDG Base
 *    Directory spec) for the folder where programs keep their settings; most people leave it unset;
 * 3. `~/.config/pr-feedback/config.json`, the usual answer.
 *
 * pr-feedback is tested on Linux and macOS only. On Windows this would be `C:\Users\<you>\.config\pr-feedback`,
 * not the usual `%APPDATA%`.
 */
export function settingsPath(env: NodeJS.ProcessEnv = process.env): string {
  return (
    env['PR_FEEDBACK_CONFIG'] ??
    join(env['XDG_CONFIG_HOME'] ?? join(homedir(), '.config'), 'pr-feedback', 'config.json')
  );
}

/**
 * Replaces a leading `~` with your home folder (`~/x` → `/home/me/x`), so paths in the settings file can start
 * with `~`. Your shell does this for paths you type, but a path in a JSON file never goes through a shell. It
 * does nothing else: no glob patterns (`*` and `?` stay as they are), and no `~otheruser/`.
 */
export function expandHome(path: string): string {
  return path === '~' || path.startsWith('~/') ? join(homedir(), path.slice(1)) : path;
}

export async function readSettings(
  path = settingsPath(),
): Promise<Result<Settings, SettingsMissing | SettingsInvalid>> {
  return Result.gen(async function* () {
    const text = yield* Result.await(
      Result.tryPromise({
        try: () => readFile(path, 'utf8'),
        catch: () => new SettingsMissing({ path, message: `No settings file at ${path}` }),
      }),
    );
    const json = yield* Result.try({
      try: (): unknown => JSON.parse(text),
      catch: (cause) => new SettingsInvalid({ path, message: `${path} is not valid JSON: ${String(cause)}` }),
    });
    const settings = SettingsSchema(json);
    return settings instanceof type.errors
      ? Result.err(new SettingsInvalid({ path, message: `${path}: ${settings.summary}` }))
      : Result.ok(settings);
  });
}

export function botFor(settings: Settings, repo: string): Result<Bot, NoBotForRepo> {
  const bot = settings.bots.find((candidate) => candidate.repos.includes(repo));
  return bot === undefined
    ? Result.err(new NoBotForRepo({ repo, message: `No bot in the settings file works on ${repo}` }))
    : Result.ok(bot);
}

/**
 * Saves `bot` as the one that works on `repo`: a bot with the same name is updated and keeps its other repos, and
 * any other bot stops working on `repo` (and is dropped if that was its only repo). A missing settings file is
 * created; one that can't be read is left alone.
 */
export async function saveBot(
  bot: Omit<Bot, 'repos'>,
  repo: string,
  path = settingsPath(),
): Promise<Result<Settings, SettingsInvalid | SettingsUnwritable>> {
  return Result.gen(async function* () {
    const read = await readSettings(path);
    if (read.isErr() && SettingsInvalid.is(read.error)) return Result.err(read.error);
    const bots = read.isOk() ? read.value.bots : [];
    const same = bots.find((candidate) => candidate.name === bot.name);
    const others = bots
      .filter((candidate) => candidate.name !== bot.name)
      .map((other) => ({ ...other, repos: other.repos.filter((each) => each !== repo) }))
      .filter((other) => other.repos.length > 0);
    const repos = [...(same?.repos.filter((each) => each !== repo) ?? []), repo];
    const settings: Settings = { bots: [...others, { ...bot, repos }] };
    yield* Result.await(
      Result.tryPromise({
        try: async () => {
          await mkdir(dirname(path), { recursive: true });
          await writeFile(path, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
        },
        catch: (cause) => new SettingsUnwritable({ path, message: `Couldn't write ${path}: ${String(cause)}` }),
      }),
    );
    return Result.ok(settings);
  });
}
