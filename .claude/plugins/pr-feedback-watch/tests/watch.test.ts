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

test('after two failures in a row it asks, and "Stop watching" stops it', async ($, on) => {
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
      yield { stream: 'stderr', text: "pr-feedback: Couldn't read the open pull requests\n" };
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
  await clock.advance(60_000);
  await asked;
  await clock.advance(0);

  expect(watches).toBe(2);
  expect(questions).toEqual([expect.stringContaining("Couldn't read the open pull requests")]);
  expect((await $.command.run({ command: 'pr-watch', args: 'stop' })).text).toBe("The watcher isn't running.");
});

test('after two failures in a row, "Try again" starts the watcher again', async ($, on) => {
  const clock = mock.clock(on);
  let watches = 0;
  let releaseThird: () => void = () => undefined;
  const thirdStarted = new Promise<void>((resolve) => {
    on('command.register', () => ({ value: { command: 'pr-watch' } }));
    on('session.start', (_, e) => ({ cwd: e.cwd }));
    on('ui.status', () => ({ value: undefined }));
    on('process.run', () => ({ value: { exitCode: 0, stdout: '', stderr: '' } }));
    on('process.spawn', async function* (_$, _e, _next) {
      watches += 1;
      yield { stream: 'stderr', text: 'pr-feedback: no network\n' };
      if (watches < 3) return { value: { code: 1, signal: null } };
      resolve();
      await new Promise<void>((release) => (releaseThird = release));
      return { value: { code: null, signal: 'SIGTERM' } };
    });
    on('tool.call', { tool: 'AskUserQuestion' }, (_, e) => ({
      result: { questions: e.questions, answers: { [e.questions[0]?.question ?? '']: 'Try again' } },
    }));
  });

  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true });
  await $.command.run({ command: 'pr-watch', args: '' });
  await clock.advance(60_000);
  await thirdStarted;

  expect(watches).toBe(3);
  const stopping = $.command.run({ command: 'pr-watch', args: 'stop' });
  releaseThird();
  expect((await stopping).text).toBe('Stopped watching for review feedback.');
});
