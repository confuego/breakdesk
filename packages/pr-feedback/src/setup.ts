// `pr-feedback setup`: connects a GitHub App to a repo. If you don't have an app yet, it shows how to create one (see
// app-steps.ts). Then it asks for the app's name, ID and private key, checks the app is installed on the repo
// with the permissions it needs, and only then saves the settings file.
import { cancel, confirm, intro, isCancel, log, outro, spinner, text } from '@clack/prompts';
import { type } from 'arktype';
import { Result } from 'better-result';
import type { Readable } from 'node:stream';
import { appSteps, missingPermissions, permissionSteps } from './app-steps.ts';
import { AppLacksPermission, AppNotInstalled, SettingsInvalid, SettingsUnwritable, SetupCancelled } from './errors.ts';
import { startSession } from './github-app.ts';
import type { Logger } from './log.ts';
import { BotField, botFor, readSettings, saveBot, settingsPath } from './settings.ts';

type Question = {
  message: string;
  rule: type.Any<string>;
  /** Shown greyed out, and used when the answer is left empty. */
  suggestion?: string | undefined;
  /** What a wrong answer should look like, said in the error. */
  example: string;
};

/** Asks one question until the answer passes its rule. Ctrl+C cancels the whole setup. */
async function ask(input: Readable, question: Question): Promise<Result<string, SetupCancelled>> {
  const answer = await text({
    input,
    message: question.message,
    placeholder: question.suggestion,
    defaultValue: question.suggestion,
    validate: (value) =>
      question.rule(value ?? question.suggestion ?? '') instanceof type.errors
        ? `Expected ${question.example}`
        : undefined,
  });
  return isCancel(answer) ? Result.err(cancelled()) : Result.ok(answer);
}

/** Asks whether there's already an app to connect. Ctrl+C cancels the whole setup. */
async function hasApp(input: Readable): Promise<Result<boolean, SetupCancelled>> {
  const answer = await confirm({ input, message: 'Do you already have a GitHub App for the bot?' });
  return isCancel(answer) ? Result.err(cancelled()) : Result.ok(answer);
}

function cancelled(): SetupCancelled {
  return new SetupCancelled({ message: 'Setup cancelled; nothing was saved.' });
}

/** Runs the setup screen. `suggestedRepo` is this folder's repo, when there is one. */
export async function setup(input: Readable, suggestedRepo: string | undefined, logger: Logger): Promise<number> {
  intro('Connect a GitHub App to pr-feedback');
  const done = await Result.gen(async function* () {
    const repo = yield* Result.await(
      ask(input, {
        message: 'Which repo should the bot work on?',
        rule: BotField.repo,
        suggestion: suggestedRepo,
        example: 'owner/repo',
      }),
    );
    // Start from the bot already set up for this repo, if any.
    const current = (await readSettings()).andThen((settings) => botFor(settings, repo)).unwrapOr(undefined);
    if (current === undefined && !(yield* Result.await(hasApp(input)))) log.message(appSteps(repo));
    const name = yield* Result.await(
      ask(input, {
        message: "The app's name, as in github.com/apps/<name>",
        rule: BotField.name,
        suggestion: current?.name,
        example: 'lowercase letters, digits and dashes',
      }),
    );
    const appId = yield* Result.await(
      ask(input, {
        message: "Its App ID (on the app's settings page, under About)",
        rule: BotField.appId,
        suggestion: current?.appId,
        example: 'a number',
      }),
    );
    const privateKeyPath = yield* Result.await(
      ask(input, {
        message: 'The path to its private key (.pem), which stays where it is',
        rule: BotField.privateKeyPath,
        suggestion: current?.privateKeyPath,
        example: 'a file path',
      }),
    );
    const bot = { name, appId, privateKeyPath };

    const checking = spinner();
    checking.start(`Checking ${name} can work on ${repo}`);
    const session = await startSession({ ...bot, repos: [repo] }, repo, logger);
    if (session.isErr()) {
      checking.error(session.error.message);
      if (AppNotInstalled.is(session.error))
        log.info(`Install it on ${repo} at https://github.com/apps/${name}/installations/new, then run setup again.`);
      return Result.err(session.error);
    }
    const { permissions, url } = session.value.installation;
    const missing = missingPermissions(permissions);
    if (missing.length > 0) {
      const message = `${name} needs "Read and write" permission for ${missing.join(' and ')} on ${repo}`;
      checking.error(message);
      log.message(permissionSteps(name, missing, url));
      return Result.err(new AppLacksPermission({ bot: name, message }));
    }
    checking.stop(`${name} can work on ${repo} as ${session.value.author.name}`);
    yield* Result.await(saveBot(bot, repo));
    logger.info(`Saved ${name} for ${repo} to ${settingsPath()}`);
    return Result.ok(`Saved to ${settingsPath()}`);
  });
  if (done.isOk()) {
    outro(done.value);
    return 0;
  }
  logger.warn(`Setup didn't save anything: ${done.error.message}`);
  // A failed check was already shown by the spinner.
  if (SetupCancelled.is(done.error)) cancel(done.error.message);
  else if (SettingsInvalid.is(done.error) || SettingsUnwritable.is(done.error)) log.error(done.error.message);
  return 1;
}
