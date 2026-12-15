// The pr-feedback-watch plugin: `/pr-watch` runs `pnpm -s pr-feedback watch` for this session, the same command the
// pr-feedback-watch skill runs (.claude/skills/pr-feedback-watch/SKILL.md). The plugin does what that skill asks
// Claude to do, so Claude doesn't have to:
// - before each start of the watcher, it runs `pr-feedback cleanup`, and says in a toast what it deleted;
// - it shows the watcher's latest step line in Claude Code's status line, which costs no tokens;
// - when the watcher finds feedback, it asks the session to run `/pr-feedback <pr> <where>`, and starts the
//   watcher again straight away. The watcher records what it has reported, so nothing is missed or reported twice.
// - when the watcher fails, it starts it once more after a minute; a second failure in a row stops watching.
//
// `/pr-watch stop` stops it, and so does the session ending.
import type { EngineInterface, Register } from 'claude-code';

/**
 * How the plugin runs pr-feedback. `pnpm exec` rather than the `pnpm pr-feedback` script, because pnpm adds its own
 * "Command failed" line after a script that fails, which hid pr-feedback's error.
 */
const PR_FEEDBACK = ['pnpm', 'exec', 'pr-feedback'];

/** How each step or error pr-feedback writes to stderr starts. An error can go on over more lines. */
const PREFIX = 'pr-feedback: ';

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
    const answer = await $.ui.ask(`pr-feedback watch failed: ${reason.slice(0, 500)}. What now?`, [
      TRY_AGAIN,
      'Stop watching',
    ]);
    return answer === TRY_AGAIN;
  } catch {
    // The dialog was closed, or there's no one to ask (a `-p` run): stopping is the safe answer.
    return false;
  }
}

/** How one run of the watcher ended. */
type Ended = { kind: 'found'; number: number } | { kind: 'failed'; reason: string };

/** Runs `pr-feedback watch` until it ends, showing each step line it writes in the status line. */
async function watchOnce($: EngineInterface, run: Watching): Promise<Ended> {
  const child = $.process.spawn({ argv: [...PR_FEEDBACK, 'watch'] });
  // Ending the stream ends the child at once, without waiting for its next line. The value passed is only what
  // the stream reports as its result; nothing reads it.
  run.stopChild = () => child.return({ code: null, signal: null });
  let stdout = '';
  // What it wrote to stderr since its latest `pr-feedback: ` line began: if it fails, that's the error.
  let latest = '';
  for await (const { stream, text } of child) {
    if (stream === 'stdout') {
      stdout += text;
      continue;
    }
    latest += text;
    latest = latest.slice(Math.max(0, latest.lastIndexOf(`\n${PREFIX}`))).trimStart();
    const lastLine = linesOf(latest).at(-1);
    if (lastLine !== undefined) $.ui.status(lastLine);
  }
  if (run.stopped) return { kind: 'failed', reason: 'stopped' };
  const { code, signal } = await child.result;
  if (code !== 0) return { kind: 'failed', reason: errorIn(latest) || `it ended with ${signal ?? `code ${code}`}` };
  return found(stdout) ?? { kind: 'failed', reason: `it printed something unexpected: ${stdout.slice(0, 200)}` };
}

/**
 * pr-feedback's error on one line, e.g. "No settings file at …. Run `pnpm pr-feedback setup` to connect a bot to this
 * repo": without the prefix, and without the last full stop, because the question adds its own.
 */
function errorIn(stderr: string): string {
  const error = linesOf(stderr).join('. ');
  return (error.startsWith(PREFIX) ? error.slice(PREFIX.length) : error).replace(/\.$/u, '');
}

/** The lines of `text` that aren't blank. */
function linesOf(text: string): string[] {
  return text.split('\n').filter((line) => line.trim() !== '');
}

/**
 * The pull request the watcher reported, from the JSON it prints, e.g.
 * `{ "pullRequest": { "number": 45, "title": "…", "url": "…" }, "comments": [1] }`; undefined if it's not that shape.
 */
function found(stdout: string): Ended | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    // Not JSON: the caller reports what it printed instead, so nothing is lost.
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || !('pullRequest' in parsed)) return undefined;
  const pr = parsed.pullRequest;
  if (typeof pr !== 'object' || pr === null || !('number' in pr) || typeof pr.number !== 'number') return undefined;
  return { kind: 'found', number: pr.number };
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
