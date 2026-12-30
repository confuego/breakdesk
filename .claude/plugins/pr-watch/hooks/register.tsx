// The pr-watch plugin: `/pr-watch` runs `pnpm exec pr-feedback watch` for this session, so each new piece of
// review feedback starts the pr-feedback skill (.claude/skills/pr-feedback/SKILL.md) without anyone asking:
// - before each start of the watcher, it runs `pr-feedback cleanup`, and says in a toast what it deleted;
// - it shows what the watcher is doing in a row above the prompt, such as "✓ pr-watch live, 2 open PRs,
//   next check by 10:33 PM", which costs no tokens. "live" means GitHub tells the watcher about a review as it happens;
//   without that, the row says how often it checks. Clicking it opens a panel beside the chat with three tabs: Status
//   has more, such as why it isn't live, PRs has the pull requests it watches, with their CI and review status
//   (prs-tab.tsx), and Log has pr-feedback's log (log-tab.tsx);
// - when the watcher finds feedback, it asks the session to run `/pr-feedback <pr> <where>`, and starts the
//   watcher again straight away. The watcher records what it has reported, so nothing is missed or reported twice.
// - when the watcher fails, it shows the person why and how to fix it, and asks whether to try again or stop watching.
//
// `/pr-watch stop` stops it, and so does the session ending.
import type { EngineInterface, Register } from 'claude-code';
import { printable } from './log';
import { closePanel, isPanelOpen, registerPanel, togglePanel } from './panel';
import { note, readStatus, show, timeOfDay } from './state';
import { isChecked, isCleaned, logProblem, parsed, reported, type Checked, type Ended } from './watcher-output';

/** How the plugin runs pr-feedback. `pnpm exec` passes on only what pr-feedback prints; a pnpm script adds its own lines. */
const PR_FEEDBACK = ['pnpm', 'exec', 'pr-feedback'];

/** Where pr-feedback keeps its log, unless XDG_STATE_HOME says otherwise (packages/pr-feedback/src/log.ts). */
const LOG = "today's log in ~/.local/state/pr-feedback";

/** The narrowest terminal where Claude Code puts a panel beside the chat. In a narrower one it goes above the prompt. */
const PANEL_COLUMNS = 110;

/** The row's symbol and background for each state. Each background is one of the theme's colours. */
const STATES = {
  working: { symbol: '↻', color: 'inactive' },
  waiting: { symbol: '✓', color: 'success' },
  found: { symbol: '●', color: 'suggestion' },
  failed: { symbol: '✗', color: 'error' },
} as const;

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
    // A reload ends the watcher but keeps the state and the panel, so clear what the last one said.
    await show($, null);
    await closePanel($);
    return next(e);
  });

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const now = await readStatus($);
    // Claude Code's own surveys use the same row.
    if (now === null || e.props.hasSurvey) return next(e);
    const { Box, Button, Text } = $.ui.resolve(e);
    // The row can't be clicked where the panel would take up space above the prompt. An open panel narrows the chat, so
    // the row can still be clicked then, to close it.
    const isClickable =
      e.viewport?.isFullscreen === true && (e.viewport.columns >= PANEL_COLUMNS || (await isPanelOpen($)));
    // The background's colour says which state it is, and bold marks what the person looks for.
    const { symbol, color } = STATES[now.kind];
    const words = () => {
      switch (now.kind) {
        case 'working':
          return now.doing;
        case 'waiting':
          return (
            <Text>
              {now.isLive ? 'live' : `every ${now.everyMinutes} min`}, {now.openPullRequests} open{' '}
              {now.openPullRequests === 1 ? 'PR' : 'PRs'}, next check {now.isLive ? 'by ' : ''}
              <Text weight="bold">{now.nextCheck}</Text>
            </Text>
          );
        case 'found':
          return (
            <Text>
              new feedback on <Text weight="bold">#{now.number}</Text>, waiting for Claude
            </Text>
          );
        case 'failed':
          return (
            <Text>
              <Text weight="bold">stopped</Text>, waiting for your answer
            </Text>
          );
      }
    };
    // The spaces at each end are part of the text, so the mouse highlights the whole row.
    const row = (
      <Text color="inverseText" wrap="truncate-end">
        {' '}
        {symbol} <Text weight="bold">pr-watch</Text> {words()}{' '}
      </Text>
    );
    return (
      <Box alignSelf="flex-start" backgroundColor={color}>
        {isClickable ? (
          // Claude Code swaps the text and background colours while the mouse is over it. "plain" leaves out its brackets.
          <Button key="details" plain onPress={() => togglePanel($)}>
            {row}
          </Button>
        ) : (
          row
        )}
      </Box>
    );
  });

  registerPanel(on);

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
    return { text: `Couldn't stop the watcher: ${message(err)}. It stops when this session ends.` };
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
      $.ui.toast(`The watcher stopped: ${message(err)}`);
    })
    // However watching ends (stopped, failed, or something thrown), tidy up in one place.
    .finally(async () => {
      // Asked for before `watching` is cleared, so it can't wipe the row or panel of a watcher started right after.
      const cleared = Promise.all([show($, null), closePanel($)]);
      if (watching === run) watching = undefined;
      await cleared;
    });
  return {
    text:
      `Watching the bot's open pull requests for review feedback. Plans go to ${where}. ` +
      'It stops when this session ends, or with /pr-watch stop.',
  };
}

/** Runs the watcher again and again until it's stopped. After a failure it asks the person whether to try again. */
async function watch($: EngineInterface, run: Watching): Promise<void> {
  await note($, () => ({ where: run.where, pullRequests: [], eventStreams: null, lastCheck: null, lastFound: null }));
  while (!run.stopped) {
    await cleanup($);
    if (run.stopped) break;
    const ended = await watchOnce($, run);
    if (run.stopped) break;
    if (ended.kind === 'failed') {
      await show($, { kind: 'failed' });
      if (await tryAgain($, ended.reason)) continue;
      return;
    }
    await note($, (now, at) => now && { ...now, lastFound: { number: ended.number, at } });
    // The prompt waits for Claude to finish what it's doing, and nothing is checked until then.
    await show($, { kind: 'found', number: ended.number });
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
    const answer = await $.ui.ask(`pr-watch failed: ${reason} What now?`, [TRY_AGAIN, 'Stop watching']);
    return answer === TRY_AGAIN;
  } catch {
    // The dialog was closed, or there's no one to ask (a `-p` run): stopping is the safe answer.
    return false;
  }
}

/** Runs `pr-feedback watch` until it ends, showing in the row above the prompt when it will check next. */
async function watchOnce($: EngineInterface, run: Watching): Promise<Ended> {
  const child = $.process.spawn({ argv: [...PR_FEEDBACK, 'watch', '--progress'] });
  // Ending the stream ends the child at once, without waiting for its next line. The value passed is only what
  // the stream reports as its result; nothing reads it.
  run.stopChild = () => child.return({ code: null, signal: null });
  // Only now, because waiting for anything before `stopChild` is set would let a stop miss this watcher.
  await show($, { kind: 'working', doing: 'checking GitHub' });
  // With `--progress` the watcher prints one JSON value a line, and a line can arrive in pieces. `rest` is the line
  // still arriving, and `last` the newest whole one, which ends up being what it found or why it failed.
  // `stderrRest` is the same for stderr.
  let rest = '';
  let stderrRest = '';
  let last: unknown;
  for await (const { stream, text } of child) {
    if (stream !== 'stdout') {
      // Its steps are in its log, so only a problem with the log itself needs showing.
      const lines = (stderrRest + text).split('\n');
      stderrRest = lines.pop() ?? '';
      showLogProblems($, lines);
      continue;
    }
    const lines = (rest + text).split('\n');
    rest = lines.pop() ?? '';
    for (const line of lines) {
      last = parsed(line);
      if (isChecked(last)) await showNextCheck($, last);
    }
  }
  if (run.stopped) return { kind: 'failed', reason: 'stopped' };
  const { code, signal } = await child.result;
  return (
    reported(last) ?? {
      kind: 'failed',
      reason: `it ended with ${signal ?? `code ${code}`} and didn't say why: see ${LOG}.`,
    }
  );
}

/** Shows a toast for each line of pr-feedback's stderr that's about a problem with its log file. */
function showLogProblems($: EngineInterface, lines: string[]): void {
  for (const problem of lines.map(logProblem)) if (problem !== undefined) $.ui.toast(printable(problem));
}

/** Says in the row above the prompt how the watcher waits, how many pull requests are open, and when it checks next. */
async function showNextCheck($: EngineInterface, { checked }: Checked): Promise<void> {
  const nextCheck = await timeOfDay($, checked.nextCheckInSeconds);
  const waiting = { kind: 'waiting', openPullRequests: checked.pullRequests.length, nextCheck } as const;
  await show(
    $,
    checked.eventStreams === 'on'
      ? { ...waiting, isLive: true }
      : // Without event streams, the wait is always the whole time between two checks.
        { ...waiting, isLive: false, everyMinutes: checked.nextCheckInSeconds / 60 },
  );
  const pullRequests = checked.pullRequests.map((pull) => ({ ...pull, title: printable(pull.title) }));
  await note($, (now, lastCheck) => now && { ...now, pullRequests, eventStreams: checked.eventStreams, lastCheck });
}

/** Runs `pr-feedback cleanup`, and says in a toast which branches and worktrees it deleted, if any. */
async function cleanup($: EngineInterface): Promise<void> {
  await show($, { kind: 'working', doing: 'cleaning up old branches' });
  const { exitCode, stdout, stderr } = await $.process.run([...PR_FEEDBACK, 'cleanup', '--json'], {
    timeoutMs: 120_000,
  });
  showLogProblems($, stderr.split('\n'));
  if (exitCode !== 0) {
    // Cleanup only tidies up: watching goes on without it, and the toast says it failed.
    $.ui.toast(`Couldn't clean up old branches. Watching anyway; ${LOG} says why.`);
    return;
  }
  const cleaned = parsed(stdout);
  if (!isCleaned(cleaned)) {
    // It worked, but printed something else. (A pr-feedback too old for --json fails instead, which is handled above.)
    $.ui.toast(`Cleaned up old branches, but pr-feedback didn't say which: ${LOG} does.`);
    return;
  }
  // A folder's name can have a line break or an escape code in it.
  if (cleaned.removed.length > 0) $.ui.toast(cleaned.removed.map(({ text }) => printable(text)).join('\n'));
}

/** An error's message, or the thrown value as text if it isn't an Error. */
function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
