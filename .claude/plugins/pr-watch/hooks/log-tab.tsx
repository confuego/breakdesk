// The Log tab of pr-watch's panel: pr-feedback's log, newest page first, with new lines added as they come.
import { atom, read, update } from 'claude-code';
import type { Elements, EngineInterface, RenderNode, ThemeKey, Timer } from 'claude-code';
import type { LogLine, LogPage } from '../types';
import { isLive, newer, newest, NEWEST, older } from './log';

/** The page of the log that the Log tab shows. */
const log = atom({ plugin: 'pr-watch', key: 'log' } as const, NEWEST);

/** The newest line when the person pressed Clear, or null until they do. Page 1 shows only the lines after it. */
const cleared = atom({ plugin: 'pr-watch', key: 'cleared' } as const, null);

/** How often the Log tab looks for new lines, in milliseconds. */
const LOG_EVERY = 1000;

/**
 * How a line of each level looks: the mark before it, the same as pr-feedback's own in a terminal, its colour from the
 * theme, and whether it's bold. A step keeps the theme's text colour, so it's easy to read; detail below a step is dim.
 * A fatal line is also in capitals, so it still stands out from an error line that the pointer has made bold.
 */
const LOOKS = {
  trace: { mark: '· ', color: 'inactive', bold: false, capitals: false },
  debug: { mark: '· ', color: 'inactive', bold: false, capitals: false },
  info: { mark: '', color: 'text', bold: false, capitals: false },
  warning: { mark: '⚠ ', color: 'warning', bold: false, capitals: false },
  error: { mark: '✖ ', color: 'error', bold: false, capitals: false },
  fatal: { mark: '✖ ', color: 'error', bold: true, capitals: true },
} as const satisfies Record<LogLine['level'], { mark: string; color: ThemeKey; bold: boolean; capitals: boolean }>;

/** The rows below the log's lines: an empty one and the page buttons. */
const BUTTONS_ROWS = 2;

// Looks for new lines while the Log tab is open.
let following: Timer | undefined;

/** Shows the newest page of the log, and looks for new lines until `stopFollowing`, or until the panel isn't open. */
export async function followLog($: EngineInterface, isOpen: () => Promise<boolean>): Promise<void> {
  stopFollowing();
  await showPage($, await newest($, NEWEST));
  const timer = $.clock.every(LOG_EVERY, () => void addNewLines($, timer, isOpen));
  following = timer;
}

export function stopFollowing(): void {
  following?.cancel();
}

/** Adds the log's new lines to page 1. An older page stays still while the person reads it. */
async function addNewLines($: EngineInterface, timer: Timer, isOpen: () => Promise<boolean>): Promise<void> {
  try {
    // Pressing Log twice quickly starts two timers, and only the last one is kept.
    if (timer !== following || !(await isOpen())) return timer.cancel();
    const before = await read($, log);
    if (!isLive(before)) return;
    const after = await newest($, before);
    // The person can have gone to an older page while the log was being read.
    if (after !== before) await update($, log, (now) => (isLive(now) ? after : now));
  } catch {
    // The log only informs, and the next look is a second away. A log that can't be read is shown on the page instead.
  }
}

/** Draws the tab in `rows` rows of `columns` characters: the lines that fit, then the page buttons. */
export async function drawLog(
  $: EngineInterface,
  { Box, Button, Text }: Pick<Elements['terminal'], 'Box' | 'Button' | 'Text'>,
  rows: number,
  columns: number,
): Promise<RenderNode> {
  const page = await read($, log);
  const shownLines = isLive(page) ? afterClear(page.lines, await read($, cleared)) : page.lines;
  const lines = lastThatFit(shownLines, rows - BUTTONS_ROWS, Math.max(1, columns));
  // Older starts from the first line shown, or, when Clear hid them all, from the end of the page.
  const start = lines[0]?.start ?? (shownLines.length < page.lines.length ? page.end : 0);
  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="column">
        {page.problem !== null && <Text>{page.problem}</Text>}
        {page.problem === null && lines.length === 0 && (
          <Text>{page.lines.length === 0 ? 'Nothing in the log yet' : 'Nothing new since you cleared the log'}</Text>
        )}
        {lines.map(({ start: at, time, level, message }) => (
          // A Box with a key of its own is where the pointer makes its line bold. Where the line starts in the log
          // is its key, as no two lines start at the same byte.
          <Box key={`line-${at}`}>
            <Text hover={{ bold: true }}>
              {/* The time is dimmed so the message stands out. */}
              {time !== null && <Text color="inactive">{`${time}  `}</Text>}
              <Text color={LOOKS[level].color} weight={LOOKS[level].bold ? 'bold' : undefined}>
                {LOOKS[level].mark}
                {shown(level, message)}
              </Text>
            </Text>
          </Box>
        ))}
      </Box>
      <Box gap={2}>
        {start > 0 && (
          <Button key="older" hotkey="o" onPress={async () => showPage($, await older($, page, start))}>
            Older
          </Button>
        )}
        {!isLive(page) && (
          <Button key="newer" hotkey="n" onPress={async () => showPage($, await newer($, page))}>
            Newer
          </Button>
        )}
        {isLive(page) && lines.length > 0 && (
          <Button key="clear" hotkey="c" onPress={() => update($, cleared, () => page.lines.at(-1) ?? null)}>
            Clear
          </Button>
        )}
        <Text>
          page {page.newerEnds.length + 1}
          {isLive(page) && ', live'}
        </Text>
      </Box>
    </Box>
  );
}

/**
 * The lines that came after `mark`, the newest line when Clear was pressed. It returns all of `lines` in three cases:
 * - `mark` is null, as Clear hasn't been pressed;
 * - no line on the page starts where `mark` did, as more lines came since Clear than a page holds;
 * - the line there isn't `mark`, as the log is a new file, for example when pr-feedback starts a new log.
 */
function afterClear(lines: LogLine[], mark: LogLine | null): LogLine[] {
  if (mark === null) return lines;
  const at = lines.findIndex(({ start }) => start === mark.start);
  const line = lines[at];
  const isSame =
    line !== undefined && line.time === mark.time && line.level === mark.level && line.message === mark.message;
  return isSame ? lines.slice(at + 1) : lines;
}

async function showPage($: EngineInterface, page: LogPage): Promise<void> {
  await update($, log, () => page);
}

/**
 * A line of the log as plain text, such as "9:53:11 PM  ⚠ No answer from GitHub". The panel draws it in colour; this
 * text is for counting the rows it takes.
 */
function asText({ time, level, message: words }: LogLine): string {
  return `${time === null ? '' : `${time}  `}${LOOKS[level].mark}${shown(level, words)}`;
}

/** A line's message as its level shows it: in capitals for a fatal line. */
function shown(level: LogLine['level'], message: string): string {
  return LOOKS[level].capitals ? message.toUpperCase() : message;
}

/** The last of `lines` that fit in `rows` rows of `columns` characters; the newest one even if it doesn't fit. */
function lastThatFit(lines: LogLine[], rows: number, columns: number): LogLine[] {
  let left = rows;
  const firstLeftOut = lines.findLastIndex((line) => {
    left -= rowsOf(asText(line), columns);
    return left < 0;
  });
  return lines.slice(Math.min(firstLeftOut + 1, lines.length - 1));
}

/**
 * How many rows `text` takes when it's wrapped between words at `columns` characters. A word longer than a row is cut.
 * Claude Code does the real wrapping and doesn't say how many rows it used, so this is an estimate.
 */
function rowsOf(text: string, columns: number): number {
  let rows = 1;
  let used = 0;
  for (const word of text.split(' ')) {
    if (used > 0 && used + 1 + word.length > columns) {
      rows += 1;
      used = 0;
    }
    used += (used > 0 ? 1 : 0) + word.length;
    while (used > columns) {
      rows += 1;
      used -= columns;
    }
  }
  return rows;
}
