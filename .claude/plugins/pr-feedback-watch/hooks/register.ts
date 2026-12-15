// The pr-feedback-watch plugin: `/pr-watch` runs `pnpm exec pr-feedback watch` for this session, so each new piece of
// review feedback starts the pr-feedback skill (.claude/skills/pr-feedback/SKILL.md) without anyone asking:
// - before each start of the watcher, it runs `pr-feedback cleanup`, and says in a toast what it deleted;
// - it shows the watcher's latest step line in Claude Code's status line, which costs no tokens;
// - when the watcher finds feedback, it asks the session to run `/pr-feedback <pr> <where>`, and starts the
//   watcher again straight away. The watcher records what it has reported, so nothing is missed or reported twice.
// - when the watcher fails, it shows the person why and how to fix it, and asks whether to try again or stop watching.
//
// `/pr-watch stop` stops it, and so does the session ending.
import type { EngineInterface, Register } from 'claude-code';

/** How the plugin runs pr-feedback. `pnpm exec` passes on only what pr-feedback prints; a pnpm script adds its own lines. */
const PR_FEEDBACK = ['pnpm', 'exec', 'pr-feedback'];

/** Where pr-feedback keeps its log, unless XDG_STATE_HOME says otherwise (packages/pr-feedback/src/log.ts). */
const LOG = '~/.local/state/pr-feedback/pr-feedback.log';

/** One run of the watcher, until it's stopped. */
type Watching = {
  where: string;
  stopped: boolean;
  /** Ends the running `pr-feedback watch`, resolving once it has ended. */
  stopChild: () => Promise<unknown>;
  /** The watch loop. It never rejects: a failure is caught and shown in a toast. */
  done: Promise<void>;
};

// The watcher this session runs, if any. Starts again empty when the plugin reloads; a reload also ends the watcher
// it started.
let watching: Watching | undefined;

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'pr-watch',
      description:
        "Watch the bot's pull requests for review feedback and plan it with /pr-feedback: /pr-watch [inbox|chat|pr], or /pr-watch stop",
    });
    return next(e);
  });

  // `/pr-watch` takes one word: where `/pr-feedback` sends its plans (the Plannotator Inbox by default, this chat,
  // or a comment on the pull request), or `stop`.
  on('command.run', { command: 'pr-watch' }, ($, e) => {
    const word = e.args.trim();
    switch (word) {
      case 'stop':
        return stop($);
      case '':
        return start($, 'inbox');
      case 'inbox':
      case 'chat':
      case 'pr':
        return start($, word);
      default:
        return { text: 'Use /pr-watch [inbox|chat|pr], or /pr-watch stop.' };
    }
  });
};

/** `/pr-watch stop`: stops the watcher, if one is running, and answers once it has stopped. */
async function stop($: EngineInterface) {
  const run = watching;
  if (run === undefined) return { text: "The watcher isn't running." };
  run.stopped = true;
  try {
    await run.stopChild();
  } catch (err) {
    return { text: `Couldn't stop pr-feedback watch: ${message(err)}. It stops when this session ends.` };
  }
  await run.done;
  return { text: 'Stopped watching for review feedback.' };
}

/** `/pr-watch <where>`: starts the watcher, sending plans to `where`, unless one is already running. */
function start($: EngineInterface, where: string) {
  if (watching !== undefined) {
    return { text: `Already watching; plans go to ${watching.where}. /pr-watch stop stops it.` };
  }
  const run: Watching = {
    where,
    stopped: false,
    stopChild: () => Promise.resolve(),
    done: Promise.resolve(),
  };
  watching = run;
  // The loop runs on after this returns, so /pr-watch answers straight away. `done` keeps hold of it, for `stop`
  // to wait on. Anything it throws, such as a command that can't start, is shown here instead of being lost.
  run.done = watch($, run)
    .catch((err: unknown) => {
      // Something that throws because the person stopped watching isn't a failure to report.
      if (run.stopped) return;
      $.ui.toast(`pr-feedback watch stopped: ${message(err)}`);
    })
    // However watching ends (stopped, failed, or something thrown), tidy up in one place.
    .finally(() => {
      $.ui.status(undefined);
      if (watching === run) watching = undefined;
    });
  return {
    text:
      `Watching the bot's open pull requests for review feedback, every 2 minutes. Plans go to ${where}. ` +
      'It stops when this session ends, or with /pr-watch stop.',
  };
}

/** Runs the watcher again and again until it's stopped. After a failure it asks the person whether to try again. */
async function watch($: EngineInterface, run: Watching): Promise<void> {
  while (!run.stopped) {
    await cleanup($);
    if (run.stopped) break;
    const ended = await watchOnce($, run);
    if (run.stopped) break;
    if (ended.kind === 'failed') {
      if (await tryAgain($, ended.reason)) continue;
      return;
    }
    await $.prompt.submit({
      text:
        // Only the number goes in the prompt: a title is text from GitHub, and the session reads it as untrusted data.
        `The pr-feedback watcher found new review feedback on #${ended.number}. ` +
        `Run /pr-feedback ${ended.number} ${run.where}. The plugin has already started the watcher again.`,
    });
  }
}

const TRY_AGAIN = 'Try again';

/**
 * Asks the person, in Claude Code's question dialog, whether to try the watcher again after it failed. True only for "Try again": "Stop watching", text typed under "Other" and closing the dialog all stop.
 */
async function tryAgain($: EngineInterface, reason: string): Promise<boolean> {
  try {
    const answer = await $.ui.ask(`pr-feedback watch failed: ${reason} What now?`, [TRY_AGAIN, 'Stop watching']);
    return answer === TRY_AGAIN;
  } catch {
    // The dialog was closed, or there's no one to ask (a `-p` run): stopping is the safe answer.
    return false;
  }
}

/** How one run of the watcher ended. `reason` is one or more whole sentences. */
type Ended = { kind: 'found'; number: number } | { kind: 'failed'; reason: string };

/** Runs `pr-feedback watch` until it ends, showing each step line it writes in the status line. */
async function watchOnce($: EngineInterface, run: Watching): Promise<Ended> {
  const child = $.process.spawn({ argv: [...PR_FEEDBACK, 'watch'] });
  // Ending the stream ends the child at once, without waiting for its next line. The value passed is only what
  // the stream reports as its result; nothing reads it.
  run.stopChild = () => child.return({ code: null, signal: null });
  let stdout = '';
  for await (const { stream, text } of child) {
    if (stream === 'stdout') {
      stdout += text;
      continue;
    }
    const step = latestStep(text);
    if (step !== undefined) $.ui.status(step);
  }
  if (run.stopped) return { kind: 'failed', reason: 'stopped' };
  const { code, signal } = await child.result;
  return (
    reported(stdout) ?? {
      kind: 'failed',
      reason: `it ended with ${signal ?? `code ${code}`} and didn't say why. Its log is ${LOG}.`,
    }
  );
}

/**
 * The newest progress line in `text`, which is what the watcher just wrote to stderr: one or more lines such as
 * "pr-feedback: Working on confuego/breakdesk as confuego-bot[bot]". Undefined if every line is blank.
 */
function latestStep(text: string): string | undefined {
  return text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .at(-1);
}

/** What the watcher prints when it finds new feedback, as far as the plugin needs it. */
type Found = { pullRequest: { number: number } };

/** What the watcher prints when it fails. There's no `fix` when there's nothing the person can do. */
type Failure = { error: { message: string; fix?: string } };

// A plugin can only import its own files, so these checks are written by hand instead of with ArkType.

function isFound(printed: unknown): printed is Found {
  return (
    has(printed, 'pullRequest') && has(printed.pullRequest, 'number') && typeof printed.pullRequest.number === 'number'
  );
}

function isFailure(printed: unknown): printed is Failure {
  if (!has(printed, 'error') || !has(printed.error, 'message')) return false;
  const { error } = printed;
  return typeof error.message === 'string' && (!has(error, 'fix') || typeof error.fix === 'string');
}

/** Whether `value` is an object with a field called `name`. */
function has<Name extends string>(value: unknown, name: Name): value is Record<Name, unknown> {
  return typeof value === 'object' && value !== null && name in value;
}

/**
 * What the watcher reported, from the JSON it prints; undefined if it printed anything else, such as when it crashed:
 * - new feedback: `{ "pullRequest": { "number": 45, … }, "comments": [1] }`
 * - an error: `{ "error": { "code": "SettingsMissing", "message": "No settings file at …", "fix": "Run …" } }`, where
 *   `fix` can be missing.
 */
function reported(stdout: string): Ended | undefined {
  let printed: unknown;
  try {
    printed = JSON.parse(stdout);
  } catch {
    // Not JSON: the caller says the watcher ended without a reason, and where its log is.
    return undefined;
  }
  if (isFound(printed)) return { kind: 'found', number: printed.pullRequest.number };
  if (!isFailure(printed)) return undefined;
  const { message: why, fix } = printed.error;
  return { kind: 'failed', reason: fix === undefined ? `${why}.` : `${why}. ${fix}` };
}

/** Runs `pr-feedback cleanup`, and says in a toast which branches and worktrees it deleted, if any. */
async function cleanup($: EngineInterface): Promise<void> {
  const { exitCode, stdout } = await $.process.run([...PR_FEEDBACK, 'cleanup'], { timeoutMs: 120_000 });
  if (exitCode !== 0) {
    // Cleanup only tidies up: watching goes on without it, and the toast says it failed.
    $.ui.toast('pr-feedback cleanup failed; see pr-feedback.log. Watching anyway.');
    return;
  }
  const deleted = stdout.split('\n').filter((line) => line.startsWith('Deleted'));
  if (deleted.length > 0) $.ui.toast(deleted.join('\n'));
}

/** An error's message, or the thrown value as text if it isn't an Error. */
function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
