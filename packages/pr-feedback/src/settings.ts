// The settings file: which GitHub App ("bot") pushes and opens PRs on which repos. It lives outside every repo,
// in ~/.config/pr-feedback/config.json (or $XDG_CONFIG_HOME, or $PR_FEEDBACK_CONFIG), so nobody's settings or
// keys are committed. The setup screen will write it; until then, write it by hand:
//
//   { "bots": [{ "name": "confuego-bot", "appId": "6153706",
//                "privateKeyPath": "~/.config/pr-feedback/confuego-bot.pem", "repos": ["confuego/breakdesk"] }] }
import { type } from 'arktype';
import { Result } from 'better-result';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { NoBotForRepo, SettingsInvalid, SettingsMissing } from './errors.ts';

const Bot = type({
  /** The app's slug, as in its URL (github.com/apps/<name>); commits show as `<name>[bot]`. */
  name: /^[a-z0-9-]+$/,
  appId: /^\d+$/,
  privateKeyPath: 'string > 0',
  /** Repos this bot works on, as `owner/repo`. */
  repos: type(/^[\w.-]+\/[\w.-]+$/)
    .array()
    .atLeastLength(1),
});
export type Bot = typeof Bot.infer;

const Settings = type({ bots: Bot.array() });
export type Settings = typeof Settings.infer;

export function settingsPath(env: NodeJS.ProcessEnv = process.env): string {
  return (
    env['PR_FEEDBACK_CONFIG'] ??
    join(env['XDG_CONFIG_HOME'] ?? join(homedir(), '.config'), 'pr-feedback', 'config.json')
  );
}

/** `~/x` → `/home/me/x`, so paths in the settings file can start with `~`. */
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
    const settings = Settings(json);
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
