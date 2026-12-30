// Run with `claude plugin test .claude/plugins/pr-watch`. The hooks below stand for Claude Code and for
// the commands the plugin runs: `pr-feedback cleanup` and `pr-feedback watch` are faked, never run.
import { expect, mock, test } from 'claude-code/testing';

const FOUND = JSON.stringify({
  pullRequest: { number: 45, title: 'feat(gateway): pass calls to claude', url: 'https://github.com/o/r/pull/45' },
  comments: [1],
});

/** What cleanup prints when it removed a branch and its worktree, and kept something else. */
const CLEANED = JSON.stringify({
  removed: [
    { text: 'Removed worktree /code/old (PR #40)', pullRequests: [40] },
    { text: 'Deleted branch feat/old (PR #40)', pullRequests: [40] },
  ],
  kept: [{ text: 'Kept spike: no pull request was opened from it', pullRequests: [] }],
});
const NOTHING_REMOVED = JSON.stringify({ removed: [], kept: [] });

/** What the watcher prints after a check that finds nothing new. The second title hides a terminal escape code. */
const checkedWith = (eventStreams: 'on' | 'no-access' | 'no-answer') =>
  JSON.stringify({
    checked: {
      pullRequests: [
        { number: 45, title: 'feat(gateway): pass calls to claude', status: { ci: 'running', review: 'waiting' } },
        { number: 46, title: 'fix: a \u001B[31mred title', status: null },
      ],
      nextCheckInSeconds: 120,
      eventStreams,
    },
  });
const CHECKED = checkedWith('on');

/** The details panel beside the chat, as Claude Code draws it. */
const PANEL = {
  plugin: 'pr-watch',
  surface: 'terminal',
  component: 'Pane',
  requestId: 'pr-watch-details',
  props: {
    title: 'pr-watch',
    isFocused: false,
    bodyColumns: 50,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
  },
} as const;

/** The row above the prompt, as Claude Code draws it. */
const ROW = {
  plugin: 'pr-watch',
  surface: 'terminal',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 80 },
} as const;

test('when the watcher finds feedback, the session is asked to run /pr-feedback', async ($, on) => {
  const toasts: string[] = [];
  const prompts: string[] = [];
  let watches = 0;
  // Set when the watcher starts a second time, which the test then holds until it stops it.
  let releaseSecond: () => void = () => undefined;
  const secondStarted = new Promise<void>((resolve) => {
    on('command.register', () => ({ value: { command: 'pr-watch' } }));
    on('session.start', (_, e) => ({ cwd: e.cwd }));
    on('ui.toast', (_, e) => (toasts.push(e.text ?? ''), { value: undefined }));
    on('prompt.submit', (_, e) => (prompts.push(e.text), { text: e.text }));
    on('process.run', () => ({ value: { exitCode: 0, stdout: CLEANED, stderr: '' } }));
    on('process.spawn', async function* (_$, _e, _next) {
      watches += 1;
      yield { stream: 'stderr', text: 'pr-feedback: Reading the review threads on confuego/breakdesk#45\n' };
      if (watches === 1) {
        yield { stream: 'stdout', text: `${FOUND}\n` };
        return { value: { code: 0, signal: null } };
      }
      resolve();
      await new Promise<void>((release) => (releaseSecond = release));
      return { value: { code: null, signal: 'SIGTERM' } };
    });
  });

  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true });
  const started = await $.command.run({ command: 'pr-watch', args: 'inbox' });
  expect(started.text).toContain('Plans go to inbox');
  // Whether it's live isn't known yet, so it makes no promise about how often it checks.
  expect(started.text).not.toContain('every');

  await secondStarted;
  expect(prompts).toEqual([expect.stringContaining('Run /pr-feedback 45 inbox')]);
  expect(toasts).toContain('Removed worktree /code/old (PR #40)\nDeleted branch feat/old (PR #40)');

  // Stop answers once the watcher has ended, so the test lets the fake watcher end first.
  const stopping = $.command.run({ command: 'pr-watch', args: 'stop' });
  releaseSecond();
  expect((await stopping).text).toBe('Stopped watching for review feedback.');
  expect(watches).toBe(2);
});

test('an unknown place for the plans is refused', async ($, on) => {
  on('command.register', () => ({ value: { command: 'pr-watch' } }));
  on('session.start', (_, e) => ({ cwd: e.cwd }));

  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true });
  const answer = await $.command.run({ command: 'pr-watch', args: 'email' });
  expect(answer.text).toBe('Use /pr-watch [inbox|chat|pr], or /pr-watch stop.');
});

test("when the watcher can't run at all, a toast says why, and it stops", async ($, on) => {
  const toasts: string[] = [];
  const toasted = new Promise<void>((resolve) => {
    on('command.register', () => ({ value: { command: 'pr-watch' } }));
    on('session.start', (_, e) => ({ cwd: e.cwd }));
    on('ui.toast', (_, e) => (toasts.push(e.text ?? ''), resolve(), { value: undefined }));
    on('process.run', () => ({ deny: 'pnpm is not installed' }));
  });

  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true });
  await $.command.run({ command: 'pr-watch', args: '' });
  await toasted;

  expect(toasts).toEqual([expect.stringContaining('The watcher stopped:')]);
  const again = await $.command.run({ command: 'pr-watch', args: 'stop' });
  expect(again.text).toBe("The watcher isn't running.");
});

test('when the watcher fails it asks, and "Stop watching" stops it', async ($, on) => {
  // Only to let the loop finish after the answer: `advance(0)` runs what's under way without moving time.
  const clock = mock.clock(on);
  const questions: string[] = [];
  let watches = 0;
  const asked = new Promise<void>((resolve) => {
    on('command.register', () => ({ value: { command: 'pr-watch' } }));
    on('session.start', (_, e) => ({ cwd: e.cwd }));
    on('process.run', () => ({ value: { exitCode: 0, stdout: NOTHING_REMOVED, stderr: '' } }));
    on('process.spawn', async function* (_$, _e, _next) {
      watches += 1;
      // An error with nothing the person can do about it has no `fix`.
      yield { stream: 'stdout', text: '{"error":{"code":"GitHubRequestFailed","message":"No answer from GitHub"}}\n' };
      return { value: { code: 1, signal: null } };
    });
    on('tool.call', { tool: 'AskUserQuestion' }, (_, e) => {
      const question = e.questions[0]?.question ?? '';
      questions.push(question);
      resolve();
      return { result: { questions: e.questions, answers: { [question]: 'Stop watching' } } };
    });
  });

  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true });
  await $.command.run({ command: 'pr-watch', args: '' });
  await asked;
  await clock.advance(0);

  expect(watches).toBe(1);
  expect(questions).toEqual(['pr-watch failed: No answer from GitHub. What now?']);
  expect((await $.command.run({ command: 'pr-watch', args: 'stop' })).text).toBe("The watcher isn't running.");
});

test("when the watcher fails, the question shows pr-feedback's error and how to fix it", async ($, on) => {
  const commands: (readonly string[])[] = [];
  const questions: string[] = [];
  const asked = new Promise<void>((resolve) => {
    on('command.register', () => ({ value: { command: 'pr-watch' } }));
    on('session.start', (_, e) => ({ cwd: e.cwd }));
    on(
      'process.run',
      (_, e) => (commands.push(e.argv), { value: { exitCode: 0, stdout: NOTHING_REMOVED, stderr: '' } }),
    );
    on('process.spawn', async function* (_$, e, _next) {
      commands.push(e.argv);
      yield { stream: 'stderr', text: 'pr-feedback: No settings file at /config.json\n' };
      const printed = JSON.stringify({
        error: {
          code: 'SettingsMissing',
          message: 'No settings file at /config.json',
          fix: 'Run `pnpm pr-feedback setup` to connect a bot to this repo.',
        },
      });
      // The JSON can arrive in more than one piece.
      yield { stream: 'stdout', text: printed.slice(0, 30) };
      yield { stream: 'stdout', text: `${printed.slice(30)}\n` };
      return { value: { code: 1, signal: null } };
    });
    on('tool.call', { tool: 'AskUserQuestion' }, (_, e) => {
      const question = e.questions[0]?.question ?? '';
      questions.push(question);
      resolve();
      return { result: { questions: e.questions, answers: { [question]: 'Stop watching' } } };
    });
  });

  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true });
  await $.command.run({ command: 'pr-watch', args: '' });
  await asked;

  expect(questions).toEqual([
    'pr-watch failed: No settings file at /config.json. ' +
      'Run `pnpm pr-feedback setup` to connect a bot to this repo. What now?',
  ]);
  // Run with `pnpm exec`: as a script, pnpm would add its own lines to what pr-feedback prints.
  expect(commands).toEqual([
    ['pnpm', 'exec', 'pr-feedback', 'cleanup', '--json'],
    ['pnpm', 'exec', 'pr-feedback', 'watch', '--progress'],
  ]);
});

test('when the watcher ends without saying why, the question says where its log is', async ($, on) => {
  const questions: string[] = [];
  const asked = new Promise<void>((resolve) => {
    on('command.register', () => ({ value: { command: 'pr-watch' } }));
    on('session.start', (_, e) => ({ cwd: e.cwd }));
    on('process.run', () => ({ value: { exitCode: 0, stdout: NOTHING_REMOVED, stderr: '' } }));
    on('process.spawn', async function* (_$, _e, _next) {
      yield { stream: 'stderr', text: 'TypeError: something broke\n    at watch.ts:1:1\n' };
      return { value: { code: 1, signal: null } };
    });
    on('tool.call', { tool: 'AskUserQuestion' }, (_, e) => {
      const question = e.questions[0]?.question ?? '';
      questions.push(question);
      resolve();
      return { result: { questions: e.questions, answers: { [question]: 'Stop watching' } } };
    });
  });

  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true });
  await $.command.run({ command: 'pr-watch', args: '' });
  await asked;

  expect(questions).toEqual([
    "pr-watch failed: it ended with code 1 and didn't say why: " +
      "see today's log in ~/.local/state/pr-feedback. What now?",
  ]);
});

test("a problem with the log file, in cleanup or the watcher, is shown in a toast, and other steps aren't", async ($, on) => {
  const toasts: string[] = [];
  const asked = new Promise<void>((resolve) => {
    on('command.register', () => ({ value: { command: 'pr-watch' } }));
    on('session.start', (_, e) => ({ cwd: e.cwd }));
    on('ui.toast', (_, e) => (toasts.push(e.text ?? ''), { value: undefined }));
    on('process.run', () => ({
      value: {
        exitCode: 0,
        stdout: NOTHING_REMOVED,
        stderr:
          "pr-feedback: Fetching from origin\npr-feedback: warning: Couldn't write to the log file: from cleanup\n",
      },
    }));
    on('process.spawn', async function* (_$, _e, _next) {
      yield { stream: 'stderr', text: "pr-feedback: Fetching from origin\npr-feedback: warning: Couldn't wri" };
      yield { stream: 'stderr', text: 'te to the log file, so it misses lines: a \u001B[31mfull disk\n' };
      yield { stream: 'stderr', text: "pr-feedback: warning: Couldn't delete some old log files: EACCES\n" };
      yield { stream: 'stderr', text: 'pr-feedback: warning: No answer from GitHub\n' };
      return { value: { code: 1, signal: null } };
    });
    on('tool.call', { tool: 'AskUserQuestion' }, (_, e) => {
      resolve();
      return { result: { questions: e.questions, answers: { [e.questions[0]?.question ?? '']: 'Stop watching' } } };
    });
  });

  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true });
  await $.command.run({ command: 'pr-watch', args: '' });
  await asked;

  expect(toasts).toEqual([
    "Couldn't write to the log file: from cleanup",
    "Couldn't write to the log file, so it misses lines: a [31mfull disk",
    "Couldn't delete some old log files: EACCES",
  ]);
});

test('when the watcher fails, "Try again" starts it again', async ($, on) => {
  let watches = 0;
  let releaseSecond: () => void = () => undefined;
  const secondStarted = new Promise<void>((resolve) => {
    on('command.register', () => ({ value: { command: 'pr-watch' } }));
    on('session.start', (_, e) => ({ cwd: e.cwd }));
    on('process.run', () => ({ value: { exitCode: 0, stdout: NOTHING_REMOVED, stderr: '' } }));
    on('process.spawn', async function* (_$, _e, _next) {
      watches += 1;
      yield { stream: 'stderr', text: 'pr-feedback: no network\n' };
      if (watches < 2) return { value: { code: 1, signal: null } };
      resolve();
      await new Promise<void>((release) => (releaseSecond = release));
      return { value: { code: null, signal: 'SIGTERM' } };
    });
    on('tool.call', { tool: 'AskUserQuestion' }, (_, e) => ({
      result: { questions: e.questions, answers: { [e.questions[0]?.question ?? '']: 'Try again' } },
    }));
  });

  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true });
  await $.command.run({ command: 'pr-watch', args: '' });
  await secondStarted;

  expect(watches).toBe(2);
  const stopping = $.command.run({ command: 'pr-watch', args: 'stop' });
  releaseSecond();
  expect((await stopping).text).toBe('Stopped watching for review feedback.');
});

test("the row above the prompt says what the watcher is doing, and goes when it's stopped", async ($, on) => {
  const clock = mock.clock(on);
  let release: () => void = () => undefined;
  let finishCleanup: () => void = () => undefined;
  on('command.register', () => ({ value: { command: 'pr-watch' } }));
  on('session.start', (_, e) => ({ cwd: e.cwd }));
  on('ui.render', ($$, e) => {
    const { Text } = $$.ui.resolve(e);
    return h(Text, null, 'nothing from the plugin');
  });
  on('process.run', async () => {
    await new Promise<void>((finish) => {
      finishCleanup = finish;
    });
    return { value: { exitCode: 0, stdout: NOTHING_REMOVED, stderr: '' } };
  });
  on('process.spawn', async function* (_$, _e, _next) {
    // A step for the log, which the row leaves out.
    yield { stream: 'stderr', text: 'pr-feedback: Reading the review threads on confuego/breakdesk#45\n' };
    yield { stream: 'stdout', text: `${CHECKED}\n` };
    await new Promise<void>((end) => (release = end));
    return { value: { code: null, signal: 'SIGTERM' } };
  });

  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true });
  const ui = await $.ui.mount(ROW);
  const row = async () => (await ui.find({ type: 'Text' }))?.text;
  expect(await row()).toBe('nothing from the plugin');

  await $.command.run({ command: 'pr-watch', args: '' });
  await clock.advance(0);
  expect(await row()).toBe(' ↻ pr-watch cleaning up old branches ');

  finishCleanup();
  await clock.advance(0);
  const time = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(clock.now() + 120_000);
  expect(await row()).toBe(` ✓ pr-watch live, 2 open PRs, next check by ${time} `);

  const stopping = $.command.run({ command: 'pr-watch', args: 'stop' });
  release();
  await stopping;
  expect(await row()).toBe('nothing from the plugin');
  await ui.unmount();
});

test("the row doesn't promise another check after the watcher finds feedback or fails", async ($, on) => {
  const clock = mock.clock(on);
  const ends = [
    `${CHECKED}\n${FOUND}\n`,
    `${CHECKED}\n{"error":{"code":"GitHubRequestFailed","message":"No answer"}}\n`,
  ];
  let startTurn: () => void = () => undefined;
  let answer: () => void = () => undefined;
  on('command.register', () => ({ value: { command: 'pr-watch' } }));
  on('session.start', (_, e) => ({ cwd: e.cwd }));
  on('process.run', () => ({ value: { exitCode: 0, stdout: NOTHING_REMOVED, stderr: '' } }));
  on('process.spawn', async function* (_$, _e, _next) {
    yield { stream: 'stdout', text: ends.shift() ?? '' };
    return { value: { code: 1, signal: null } };
  });
  on('prompt.submit', async (_, e) => {
    await new Promise<void>((start) => {
      startTurn = start;
    });
    return { text: e.text };
  });
  on('tool.call', { tool: 'AskUserQuestion' }, async (_, e) => {
    await new Promise<void>((answered) => {
      answer = answered;
    });
    return { result: { questions: e.questions, answers: { [e.questions[0]?.question ?? '']: 'Stop watching' } } };
  });

  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true });
  await $.command.run({ command: 'pr-watch', args: '' });
  await clock.settle();
  const ui = await $.ui.mount(ROW);
  const row = async () => (await ui.find({ type: 'Text' }))?.text;
  expect(await row()).toBe(' ● pr-watch new feedback on #45, waiting for Claude ');
  expect((await ui.find({ type: 'Box' }))?.props.backgroundColor).toBe('suggestion');

  startTurn();
  await clock.settle();
  expect(await row()).toBe(' ✗ pr-watch stopped, waiting for your answer ');
  expect((await ui.find({ type: 'Box' }))?.props.backgroundColor).toBe('error');

  answer();
  await clock.settle();
  await ui.unmount();
});

test('the panel opens on its Status tab, with what was found', async ($, on) => {
  const clock = mock.clock(on);
  const prints = [`${CHECKED}\n${FOUND}\n`, `${CHECKED}\n`];
  on('command.register', () => ({ value: { command: 'pr-watch' } }));
  on('session.start', (_, e) => ({ cwd: e.cwd }));
  on('process.run', () => ({ value: { exitCode: 0, stdout: NOTHING_REMOVED, stderr: '' } }));
  on('prompt.submit', (_, e) => ({ text: e.text }));
  on('process.spawn', async function* (_$, _e, _next) {
    yield { stream: 'stdout', text: prints.shift() ?? '' };
    // The first watcher ends with what it found; the second goes on watching until the test ends.
    if (prints.length === 0) await new Promise(() => undefined);
    return { value: { code: 0, signal: null } };
  });

  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true });
  await $.command.run({ command: 'pr-watch', args: 'chat' });
  await clock.settle();

  const panel = await $.ui.mount(PANEL);
  const now = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(clock.now());
  const box = await panel.find({ type: 'Box' });
  // The panel keeps Claude Code's own background, whatever the row's colour.
  expect(box?.props.backgroundColor).toBeUndefined();
  expect(box).toMatchObject({
    text: [
      'Status',
      'PRs',
      'Log',
      'pr-watch',
      `Last check with nothing new: ${now}`,
      `Last new feedback: #45 at ${now}`,
      'Plans go to: chat',
    ].join(''),
  });
});

test('the PRs tab has a line for each pull request, and clicking one shows its status in words', async ($, on) => {
  const clock = mock.clock(on);
  on('command.register', () => ({ value: { command: 'pr-watch' } }));
  on('session.start', (_, e) => ({ cwd: e.cwd }));
  on('process.run', () => ({ value: { exitCode: 0, stdout: NOTHING_REMOVED, stderr: '' } }));
  on('process.spawn', async function* (_$, _e, _next) {
    yield { stream: 'stdout', text: `${CHECKED}\n` };
    // The watcher goes on watching until the test ends.
    await new Promise(() => undefined);
    return { value: { code: 0, signal: null } };
  });
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true });
  await $.command.run({ command: 'pr-watch', args: 'chat' });
  await clock.settle();

  const panel = await $.ui.mount(PANEL);
  const now = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(clock.now());
  const text = async () => (await panel.find({ type: 'Box' }))?.text;
  const shows = (...lines: string[]) =>
    ['Status', 'PRs', 'Log', ...lines, `As of the last check with nothing new: ${now}`].join('');
  const first = '↻ ● #45 feat(gateway): pass calls to claude';
  const second = '?   #46 fix: a [31mred title';

  await panel.press({ key: 'prs' });
  await panel.press({ key: 'pr-45' });
  expect(await text()).toBe(shows(`▾ ${first}`, '↻ CI running · ● waiting for your review', `▸ ${second}`));
  // Clicking it again hides the words. Each line opens by itself.
  await panel.press({ key: 'pr-46' });
  await panel.press({ key: 'pr-45' });
  expect(await text()).toBe(shows(`▸ ${first}`, `▾ ${second}`, "? status missing: GitHub didn't give it"));
});

test('clicking the row opens and closes the panel, and stopping the watcher closes it too', async ($, on) => {
  const clock = mock.clock(on);
  let release: () => void = () => undefined;
  // Claude Code's record of the plugin's open panels.
  let open: string[] = [];
  on('ui.panes', () => ({
    value: open.map((id) => ({ id, title: id, isShown: true, isFocused: false, isPlaced: true })),
  }));
  on('ui.open', (_, e) => {
    open = [...open, e.id];
    return { value: { isPlaced: true } };
  });
  on('ui.close', (_, e) => {
    open = open.filter((id) => id !== e.id);
    return { value: undefined };
  });
  on('command.register', () => ({ value: { command: 'pr-watch' } }));
  on('session.start', (_, e) => ({ cwd: e.cwd }));
  on('ui.render', ($$, e) => {
    const { Text } = $$.ui.resolve(e);
    return h(Text, null, 'nothing from the plugin');
  });
  on('process.run', () => ({ value: { exitCode: 0, stdout: NOTHING_REMOVED, stderr: '' } }));
  on('process.spawn', async function* (_$, _e, _next) {
    yield { stream: 'stdout', text: `${CHECKED}\n` };
    await new Promise<void>((end) => {
      release = end;
    });
    return { value: { code: null, signal: 'SIGTERM' } };
  });

  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true });
  await $.command.run({ command: 'pr-watch', args: '' });
  await clock.settle();
  const ui = await $.ui.mount({ ...ROW, viewport: { columns: 120, rows: 40, isFullscreen: true } });
  await ui.press({ key: 'details' });
  expect(open).toEqual(['pr-watch-details']);
  await ui.press({ key: 'details' });
  expect(open).toEqual([]);
  await ui.press({ key: 'details' });
  expect(open).toEqual(['pr-watch-details']);

  const stopping = $.command.run({ command: 'pr-watch', args: 'stop' });
  release();
  await stopping;
  expect(open).toEqual([]);
  await ui.unmount();
});

for (const { eventStreams, why } of [
  {
    eventStreams: 'no-access',
    why:
      "Not live: GitHub hasn't given this bot access to its event streams. " +
      'Join the waitlist: https://gh.io/event-streams-signup',
  },
  {
    eventStreams: 'no-answer',
    why:
      "Not live yet: GitHub didn't say whether this bot has access to its event streams. " +
      'The watcher asks again at the next check.',
  },
] as const) {
  test(`with event streams at "${eventStreams}", the row says how often it checks, and the panel why`, async ($, on) => {
    const clock = mock.clock(on);
    on('command.register', () => ({ value: { command: 'pr-watch' } }));
    on('session.start', (_, e) => ({ cwd: e.cwd }));
    on('process.run', () => ({ value: { exitCode: 0, stdout: NOTHING_REMOVED, stderr: '' } }));
    on('process.spawn', async function* (_$, _e, _next) {
      yield { stream: 'stdout', text: `${checkedWith(eventStreams)}\n` };
      // Goes on watching until the test ends.
      await new Promise(() => undefined);
      return { value: { code: null, signal: 'SIGTERM' } };
    });

    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true });
    await $.command.run({ command: 'pr-watch', args: '' });
    await clock.settle();
    const ui = await $.ui.mount(ROW);
    const time = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(clock.now() + 120_000);
    expect((await ui.find({ type: 'Text' }))?.text).toBe(` ✓ pr-watch every 2 min, 2 open PRs, next check ${time} `);

    const panel = await $.ui.mount(PANEL);
    expect((await panel.find({ type: 'Box' }))?.text).toContain(why);
  });
}

test("the row can't be clicked where the panel would open above the prompt, unless it is already open", async ($, on) => {
  const clock = mock.clock(on);
  on('command.register', () => ({ value: { command: 'pr-watch' } }));
  on('session.start', (_, e) => ({ cwd: e.cwd }));
  let panels: { id: string; title: string; isShown: boolean; isFocused: boolean; isPlaced: boolean }[] = [];
  on('ui.panes', () => ({ value: panels }));
  const closed: string[] = [];
  on('ui.close', (_, e) => {
    closed.push(e.id);
    return { value: undefined };
  });
  // Cleaning up goes on until the test ends, so the row stays.
  on('process.run', () => new Promise(() => undefined));

  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true });
  await $.command.run({ command: 'pr-watch', args: '' });
  await clock.advance(0);
  const isClickable = async (columns: number, isFullscreen: boolean) => {
    const ui = await $.ui.mount({ ...ROW, viewport: { columns, rows: 40, isFullscreen } });
    const button = await ui.find({ key: 'details' });
    await ui.unmount();
    return button !== undefined;
  };
  expect(await isClickable(110, true)).toBe(true);
  expect(await isClickable(109, true)).toBe(false);
  expect(await isClickable(200, false)).toBe(false);

  // An open panel narrows the chat, and clicking the row is what closes it.
  panels = [{ id: 'pr-watch-details', title: 'pr-watch', isShown: true, isFocused: false, isPlaced: true }];
  expect(await isClickable(78, true)).toBe(true);

  // A reload ends the watcher, so its panel goes too.
  closed.length = 0;
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true });
  expect(closed).toEqual(['pr-watch-details']);
});
