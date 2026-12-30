// Reads pr-feedback's log for the panel's Log tab, one page at a time, from the newest lines back. A page is found by
// its place in the file, in bytes, so an older page stays the same while new lines are added after it.
import type { EngineInterface } from 'claude-code';
import type { LogLine, LogPage } from '../types';

/** The most of the log that one page reads, in bytes. A line is usually under 200. */
const READ_BYTES = 64 * 1024;

/** The most lines one page keeps: more than fit in a panel. */
const PAGE_LINES = 100;

/**
 * pino's number for each level, as pr-feedback's log has them (packages/pr-feedback/src/log.ts), highest first. Today
 * pr-feedback writes only info and above to the file, but a line from any level is shown as its own.
 */
const LEVELS = [
  { from: 60, level: 'fatal' },
  { from: 50, level: 'error' },
  { from: 40, level: 'warning' },
  { from: 30, level: 'info' },
  { from: 20, level: 'debug' },
  { from: 0, level: 'trace' },
] as const satisfies { from: number; level: LogLine['level'] }[];

/** The page with the newest lines. */
export const NEWEST: LogPage = { path: null, newerEnds: [], end: 0, lines: [], problem: null };

/** Whether `page` is the one that follows the log as it grows. */
export function isLive(page: LogPage): boolean {
  return page.newerEnds.length === 0;
}

/**
 * Page 1 as the log is now, from the day's file that was last written. It's `page` itself when nothing was added, so
 * nothing is read or drawn again.
 */
export async function newest($: EngineInterface, page: LogPage): Promise<LogPage> {
  try {
    const path = await newestLog($);
    const size = path === null ? 0 : (await $.fs.stat(path)).size;
    if (isLive(page) && page.problem === null && path === page.path && size === page.end) return page;
    return { path, newerEnds: [], end: size, lines: await linesBefore($, path, size), problem: null };
  } catch (err) {
    return { ...NEWEST, problem: problemWith(err) };
  }
}

/**
 * The page of lines just before the byte `end`, which is where the first line shown on `page` starts. It's from the same
 * day's file as `page`, also once a new day's has started.
 */
export async function older($: EngineInterface, page: LogPage, end: number): Promise<LogPage> {
  const newerEnds = [...page.newerEnds, page.end];
  return pageEndingAt($, page.path, end, newerEnds);
}

/** The page after `page`, towards the newest lines. */
export async function newer($: EngineInterface, page: LogPage): Promise<LogPage> {
  const newerEnds = page.newerEnds.slice(0, -1);
  const end = page.newerEnds.at(-1);
  // Page 1 starts from the end of the log as it is now, not as it was when the person left it.
  if (end === undefined || newerEnds.length === 0) return newest($, NEWEST);
  return pageEndingAt($, page.path, end, newerEnds);
}

async function pageEndingAt(
  $: EngineInterface,
  path: string | null,
  end: number,
  newerEnds: number[],
): Promise<LogPage> {
  try {
    return { path, newerEnds, end, lines: await linesBefore($, path, end), problem: null };
  } catch (err) {
    return { path, newerEnds, end, lines: [], problem: problemWith(err) };
  }
}

function problemWith(err: unknown): string {
  return printable(`Can't read the log: ${err instanceof Error ? err.message : String(err)}`);
}

/**
 * The day's log that was last written, such as `pr-feedback.2026-12-30.log`, in the folder where pr-feedback writes them
 * (packages/pr-feedback/src/log-file.ts). Null when the folder has none. The latest date in a name can be wrong: if the
 * computer's clock was once ahead, that file has a later date, but nothing writes to it any more.
 */
async function newestLog($: EngineInterface): Promise<string | null> {
  const state = (await $.env.get('XDG_STATE_HOME')) ?? `${(await $.env.get('HOME')) ?? '~'}/.local/state`;
  const newest = (await $.fs.list(`${state}/pr-feedback`))
    .filter(({ kind, name }) => kind === 'file' && /^pr-feedback\.\d{4}-\d\d-\d\d\.log$/.test(name))
    .toSorted((a, b) => a.mtimeMs - b.mtimeMs)
    .at(-1);
  return newest === undefined ? null : `${state}/pr-feedback/${newest.name}`;
}

/** The whole lines of the log that end at or before the byte `end`, oldest first. None when there's no log. */
async function linesBefore($: EngineInterface, path: string | null, end: number): Promise<LogLine[]> {
  if (path === null) return [];
  const from = Math.max(0, end - READ_BYTES);
  const text = await $.fs.read(path, { offset: from, length: end - from });
  const pieces = text.split('\n');
  // What follows the last line break is a line still being written.
  let start = end - bytes(pieces.pop() ?? '');
  // The first piece is the end of a line that started before `from`.
  if (from > 0) pieces.shift();
  const lines: LogLine[] = [];
  // Counting back from the end gives where each line starts, even if `from` cut a character in two.
  for (const piece of pieces.slice(-PAGE_LINES).toReversed()) {
    start -= bytes(piece) + 1;
    lines.unshift({ start, ...parsedLine(piece) });
  }
  return lines;
}

function bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** One line of the log, such as `{"level":30,"time":"2026-12-18T02:53:11.000Z","msg":"Fetching from origin"}`. */
function parsedLine(line: string): Omit<LogLine, 'start'> {
  const entry = json(line);
  // Anything else, such as half a line from a full disk, is shown as it is.
  if (typeof entry !== 'object' || entry === null || !('msg' in entry)) {
    return { time: null, level: 'info', message: printable(line) };
  }
  // A line that doesn't say its level is shown as a step.
  const number = 'level' in entry && typeof entry.level === 'number' ? entry.level : 30;
  return {
    time: 'time' in entry && typeof entry.time === 'string' ? timeOf(entry.time) : null,
    level: LEVELS.find(({ from }) => number >= from)?.level ?? 'trace',
    message: printable(String(entry.msg)),
  };
}

function json(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    // Not JSON: the caller shows the line as it is.
    return undefined;
  }
}

/** The time of day, with seconds, as the person's computer writes it, such as "9:53:11 PM". Null if it isn't a time. */
function timeOf(iso: string): string | null {
  // Claude Code gives a plugin no Temporal.
  const at = Date.parse(iso);
  return Number.isNaN(at) ? null : new Intl.DateTimeFormat(undefined, { timeStyle: 'medium' }).format(at);
}

/**
 * `text` on one line, without characters that could change how the terminal draws it. Titles and the log can hold text
 * from GitHub, which anyone can write.
 */
export function printable(text: string): string {
  return text.replaceAll(/\s+/g, ' ').replaceAll(/[\p{Cc}\p{Cf}]/gu, '');
}
