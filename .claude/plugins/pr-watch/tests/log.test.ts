// The panel's Log tab. Run with `claude plugin test .claude/plugins/pr-watch`. Each test has its own made-up log, held in
// memory, so pr-feedback's real one is never read.
import { expect, mock, test } from 'claude-code/testing';
import type { On } from 'claude-code';

/** The panel beside the chat. Its 7 rows leave 3 for the log. */
const PANEL = {
  plugin: 'pr-watch',
  surface: 'terminal',
  component: 'Pane',
  requestId: 'pr-watch-details',
  props: {
    title: 'pr-watch',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 7 },
  },
} as const;

const AT = '2026-12-18T02:53:11.000Z';
const TIME = new Intl.DateTimeFormat(undefined, { timeStyle: 'medium' }).format(Date.parse(AT));

/** One line of the log, as pr-feedback writes it. Level 30 is a step, 40 a warning and 50 an error. */
const line = (msg: string, level = 30) => `${JSON.stringify({ level, time: AT, msg })}\n`;

/** The day's log that `fakes` starts with. */
const DAY = 'pr-feedback.2026-12-18.log';

/**
 * Stands for Claude Code, with a watcher that never finishes cleaning up, and one day's log holding `text`. `log.files` has
 * each file in pr-feedback's folder by its name; with `text` null there's no folder. A file counts as written later than
 * those before it in `log.files`, unless `log.written` gives its time.
 */
function fakes(on: On, text: string | null, env: Record<string, string> = { HOME: '/home/analyst' }) {
  const log = {
    files: { [DAY]: text ?? '' } as Record<string, string>,
    written: {} as Record<string, number>,
    reads: [] as { path: string; length: number | undefined }[],
    isOpen: true,
  };
  const contents = (path: string) => new TextEncoder().encode(log.files[path.split('/').at(-1) ?? '']);
  const clock = mock.clock(on);
  mock.env(on, env);
  on('command.register', () => ({ value: { command: 'pr-watch' } }));
  on('session.start', (_, e) => ({ cwd: e.cwd }));
  on('process.run', () => new Promise(() => undefined));
  on('ui.close', () => ({ value: undefined }));
  on('ui.panes', () => ({
    value: log.isOpen
      ? [{ id: 'pr-watch-details', title: 'pr-watch', isShown: true, isFocused: false, isPlaced: true }]
      : [],
  }));
  on('fs.list', () =>
    text === null
      ? { deny: 'no such file' }
      : {
          value: Object.keys(log.files).map((name, place) => ({
            name,
            kind: 'file' as const,
            size: contents(name).length,
            mtimeMs: log.written[name] ?? place,
            isLink: false,
          })),
        },
  );
  on('fs.stat', (_, e) => ({
    value: { kind: 'file', size: contents(e.path).length, mtimeMs: 0, isLink: false, version: 1 },
  }));
  on('fs.read', (_, e) => {
    log.reads.push({ path: e.path, length: e.length });
    const from = e.offset ?? 0;
    const bytes = contents(e.path).slice(from, from + (e.length ?? Infinity));
    return { value: new TextDecoder().decode(bytes) };
  });
  return { clock, log };
}

test('the Log tab shows the newest lines and adds new ones as they come', async ($, on) => {
  const { clock, log } = fakes(on, line('one') + line('two') + line('a \u001B[31mred\nname', 40) + line('broken', 50));
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true });
  await $.command.run({ command: 'pr-watch', args: '' });
  await clock.settle();
  const panel = await $.ui.mount(PANEL);
  await panel.press({ key: 'log' });
  const text = async () => (await panel.find({ type: 'Box' }))?.text;
  // A character that could change the terminal's colours is left out, and a message stays on one line.
  expect(await text()).toBe(`StatusPRsLog${TIME}  two${TIME}  ⚠ a [31mred name${TIME}  ✖ brokenOlderpage 1, live`);
  expect(log.reads[0]?.path).toBe(`/home/analyst/.local/state/pr-feedback/${DAY}`);
  // Each line is coloured by its level, and its time is dimmed.
  const colours = async (words: string) =>
    (await panel.findAll({ type: 'Text', text: words })).map(({ props }) => props['color']);
  expect(await colours('two')).toContain('text');
  expect(await colours('⚠ a')).toContain('warning');
  expect(await colours('✖ broken')).toContain('error');
  expect(await colours(TIME)).toContain('inactive');
  // Each line is in a Box of its own, keyed by where it starts, so pointing at it makes only that line bold. The test
  // can't see the hover style itself, which Claude Code leaves out of what a test reads.
  const keys = (await panel.findAll({ type: 'Box' })).flatMap(({ key }) => (key?.startsWith('line-') ? [key] : []));
  expect(new Set(keys).size).toBe(3);

  // The second line is still being written, so it waits.
  log.files[DAY] += line('new') + '{"level":30,';
  await clock.advance(1000);
  expect(await text()).toContain(`✖ broken${TIME}  newOlder`);

  // Nothing is read again while nothing is added, or once the panel is closed.
  const reads = log.reads.length;
  await clock.advance(3000);
  log.isOpen = false;
  log.files[DAY] += line('unseen');
  await clock.advance(3000);
  expect(log.reads.length).toBe(reads);
});

test("each of pino's six levels has its own look, and a line without a level is a step", async ($, on) => {
  const levels = [line('a trace', 10), line('a debug', 20), line('a fatal', 60), `{"time":"${AT}","msg":"no level"}\n`];
  const { clock } = fakes(on, levels.join(''));
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true });
  await $.command.run({ command: 'pr-watch', args: '' });
  await clock.settle();
  const panel = await $.ui.mount({ ...PANEL, props: { ...PANEL.props, scroll: { offset: 0, bodyRows: 9 } } });
  await panel.press({ key: 'log' });
  const looks = async (words: string) =>
    (await panel.findAll({ type: 'Text', text: words })).map(({ props }) => [props['color'], props['weight']]);
  expect(await looks('· a trace')).toContainEqual(['inactive', undefined]);
  expect(await looks('· a debug')).toContainEqual(['inactive', undefined]);
  expect(await looks('✖ A FATAL')).toContainEqual(['error', 'bold']);
  expect(await looks('no level')).toContainEqual(['text', undefined]);
});

test('an older page stays still while the log grows, and Newer goes back to the newest lines', async ($, on) => {
  // "é" takes two bytes, so places counted in characters would be wrong.
  const { clock, log } = fakes(on, ['é1', 'é2', 'é3', 'é4', 'é5'].map((msg) => line(msg)).join(''));
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true });
  await $.command.run({ command: 'pr-watch', args: '' });
  await clock.settle();
  const panel = await $.ui.mount(PANEL);
  const text = async () => (await panel.find({ type: 'Box' }))?.text;
  await panel.press({ key: 'log' });
  await panel.press({ key: 'older' });
  const older = `StatusPRsLog${TIME}  é1${TIME}  é2Newerpage 2`;
  expect(await text()).toBe(older);

  log.files[DAY] += line('é6');
  await clock.advance(2000);
  expect(await text()).toBe(older);

  await panel.press({ key: 'newer' });
  expect(await text()).toBe(`StatusPRsLog${TIME}  é4${TIME}  é5${TIME}  é6Olderpage 1, live`);
});

test("once a new day's log starts, page 1 follows it, and an older page stays in the day it was opened in", async ($, on) => {
  const { clock, log } = fakes(on, ['a1', 'a2', 'a3', 'a4'].map((msg) => line(msg)).join(''));
  // Neither is a day's log: the single log that pr-feedback wrote before, and a file of the person's own.
  log.files['pr-feedback.log'] = line('old');
  log.files['pr-feedback.notes.log'] = line('notes');
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true });
  await $.command.run({ command: 'pr-watch', args: '' });
  await clock.settle();
  const panel = await $.ui.mount(PANEL);
  const text = async () => (await panel.find({ type: 'Box' }))?.text;
  await panel.press({ key: 'log' });
  // As long as the first day's log, so only the file's name says it's a new one.
  log.files['pr-feedback.2026-12-19.log'] = ['b1', 'b2', 'b3', 'b4'].map((msg) => line(msg)).join('');
  await clock.advance(1000);
  expect(await text()).toBe(`StatusPRsLog${TIME}  b2${TIME}  b3${TIME}  b4Olderpage 1, live`);

  await panel.press({ key: 'older' });
  log.files['pr-feedback.2026-12-20.log'] = line('c1');
  await clock.advance(1000);
  expect(await text()).toBe(`StatusPRsLog${TIME}  b1Newerpage 2`);
  await panel.press({ key: 'newer' });
  expect(await text()).toBe(`StatusPRsLog${TIME}  c1page 1, live`);
});

test('page 1 shows the file last written, even when another has a later date in its name', async ($, on) => {
  const { clock, log } = fakes(on, line('now'));
  // Written while the computer's clock was a year ahead, then put right.
  log.files['pr-feedback.2027-12-18.log'] = line('clock ahead');
  log.written = { [DAY]: 2, 'pr-feedback.2027-12-18.log': 1 };
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true });
  await $.command.run({ command: 'pr-watch', args: '' });
  await clock.settle();
  const panel = await $.ui.mount(PANEL);
  await panel.press({ key: 'log' });
  expect((await panel.find({ type: 'Box' }))?.text).toBe(`StatusPRsLog${TIME}  nowpage 1, live`);
});

test('before pr-feedback has written a log, the Log tab says there is nothing in it', async ($, on) => {
  const { clock, log } = fakes(on, '');
  log.files = {};
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true });
  await $.command.run({ command: 'pr-watch', args: '' });
  await clock.settle();
  const panel = await $.ui.mount(PANEL);
  await panel.press({ key: 'log' });
  expect((await panel.find({ type: 'Box' }))?.text).toBe('StatusPRsLogNothing in the log yetpage 1, live');
});

test('a long log is read only near its end, and a long line takes the rows it needs', async ($, on) => {
  // 115 characters, which would fit in two rows of 58 if words could be cut anywhere. Between words it takes three.
  const long = ['x'.repeat(40), 'y'.repeat(30), 'z'.repeat(30)].join(' ');
  const { clock, log } = fakes(on, line('old').repeat(5000) + line('short') + line(long), { XDG_STATE_HOME: '/state' });
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true });
  await $.command.run({ command: 'pr-watch', args: '' });
  await clock.settle();
  const panel = await $.ui.mount(PANEL);
  await panel.press({ key: 'log' });
  expect((await panel.find({ type: 'Box' }))?.text).toBe(`StatusPRsLog${TIME}  ${long}Olderpage 1, live`);
  expect(log.reads).toEqual([{ path: `/state/pr-feedback/${DAY}`, length: 64 * 1024 }]);
});

test("the Log tab says why when the log can't be read", async ($, on) => {
  const { clock } = fakes(on, null);
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true });
  await $.command.run({ command: 'pr-watch', args: '' });
  await clock.settle();
  const panel = await $.ui.mount(PANEL);
  await panel.press({ key: 'log' });
  const text = (await panel.find({ type: 'Box' }))?.text;
  expect(text).toContain("Can't read the log:");
  expect(text).toContain('no such file');
});
