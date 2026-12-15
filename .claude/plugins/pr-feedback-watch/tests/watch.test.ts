// Run with `claude plugin test .claude/plugins/pr-feedback-watch`. The hooks below stand for Claude Code and for
// the commands the plugin runs: `pr-feedback cleanup` and `pr-feedback watch` are faked, never run.
import { expect, mock, test } from 'claude-code/testing';

const FOUND = JSON.stringify({
  pullRequest: { number: 45, title: 'feat(gateway): pass calls to claude', url: 'https://github.com/o/r/pull/45' },
  comments: [1],
});

test('when the watcher finds feedback, the session is asked to run /pr-feedback', async ($, on) => {
  const statuses: (string | undefined)[] = [];
  const toasts: string[] = [];
  const prompts: string[] = [];
  let watches = 0;
  // Set when the watcher starts a second time, which the test then holds until it stops it.
  let releaseSecond: () => void = () => undefined;
  const secondStarted = new Promise<void>((resolve) => {
    on('command.register', () => ({ value: { command: 'pr-watch' } }));
    on('session.start', (_, e) => ({ cwd: e.cwd }));
    on('ui.status', (_, e) => (statuses.push(e.text), { value: undefined }));
    on('ui.toast', (_, e) => (toasts.push(e.text ?? ''), { value: undefined }));
    on('prompt.submit', (_, e) => (prompts.push(e.text), { text: e.text }));
    on('process.run', () => ({ value: { exitCode: 0, stdout: 'Deleted branch feat/old (PR #40)\n', stderr: '' } }));
    on('process.spawn', async function* (_$, _e, _next) {
      watches += 1;
      yield { stream: 'stderr', text: 'pr-feedback: Reading the review threads on confuego/breakdesk#45\n' };
      if (watches === 1) {
        yield { stream: 'stdout', text: FOUND };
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

  await secondStarted;
  expect(prompts).toEqual([expect.stringContaining('Run /pr-feedback 45 inbox')]);
  expect(statuses).toContain('pr-feedback: Reading the review threads on confuego/breakdesk#45');
  expect(toasts).toContain('Deleted branch feat/old (PR #40)');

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
    on('ui.status', () => ({ value: undefined }));
    on('ui.toast', (_, e) => (toasts.push(e.text ?? ''), resolve(), { value: undefined }));
    on('process.run', () => ({ deny: 'pnpm is not installed' }));
  });

  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true });
  await $.command.run({ command: 'pr-watch', args: '' });
  await toasted;

  expect(toasts).toEqual([expect.stringContaining('pr-feedback watch stopped:')]);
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
    on('ui.status', () => ({ value: undefined }));
    on('process.run', () => ({ value: { exitCode: 0, stdout: '', stderr: '' } }));
    on('process.spawn', async function* (_$, _e, _next) {
      watches += 1;
      // An error with nothing the person can do about it has no `fix`.
      yield { stream: 'stdout', text: '{"error":{"code":"GitHubRequestFailed","message":"No answer from GitHub"}}' };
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
  expect(questions).toEqual(['pr-feedback watch failed: No answer from GitHub. What now?']);
  expect((await $.command.run({ command: 'pr-watch', args: 'stop' })).text).toBe("The watcher isn't running.");
});

test("when the watcher fails, the question shows pr-feedback's error and how to fix it", async ($, on) => {
  const commands: (readonly string[])[] = [];
  const questions: string[] = [];
  const asked = new Promise<void>((resolve) => {
    on('command.register', () => ({ value: { command: 'pr-watch' } }));
    on('session.start', (_, e) => ({ cwd: e.cwd }));
    on('ui.status', () => ({ value: undefined }));
    on('process.run', (_, e) => (commands.push(e.argv), { value: { exitCode: 0, stdout: '', stderr: '' } }));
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
      yield { stream: 'stdout', text: printed.slice(30) };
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
    'pr-feedback watch failed: No settings file at /config.json. ' +
      'Run `pnpm pr-feedback setup` to connect a bot to this repo. What now?',
  ]);
  // Run with `pnpm exec`: as a script, pnpm would add its own lines to what pr-feedback prints.
  expect(commands).toEqual([
    ['pnpm', 'exec', 'pr-feedback', 'cleanup'],
    ['pnpm', 'exec', 'pr-feedback', 'watch'],
  ]);
});

test('when the watcher ends without saying why, the question says where its log is', async ($, on) => {
  const questions: string[] = [];
  const asked = new Promise<void>((resolve) => {
    on('command.register', () => ({ value: { command: 'pr-watch' } }));
    on('session.start', (_, e) => ({ cwd: e.cwd }));
    on('ui.status', () => ({ value: undefined }));
    on('process.run', () => ({ value: { exitCode: 0, stdout: '', stderr: '' } }));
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
    "pr-feedback watch failed: it ended with code 1 and didn't say why. " +
      'Its log is ~/.local/state/pr-feedback/pr-feedback.log. What now?',
  ]);
});

test('when the watcher fails, "Try again" starts it again', async ($, on) => {
  let watches = 0;
  let releaseSecond: () => void = () => undefined;
  const secondStarted = new Promise<void>((resolve) => {
    on('command.register', () => ({ value: { command: 'pr-watch' } }));
    on('session.start', (_, e) => ({ cwd: e.cwd }));
    on('ui.status', () => ({ value: undefined }));
    on('process.run', () => ({ value: { exitCode: 0, stdout: '', stderr: '' } }));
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
