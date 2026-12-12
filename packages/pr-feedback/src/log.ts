// pr-feedback's log: every step it takes, shown on stderr as it happens and kept in a log file, so you can see
// what it did, including runs nobody was watching (the watcher's).
//
// - stderr shows `info` and above by default: one line per step, `pr-feedback: <what it's doing>`. Set
//   PR_FEEDBACK_LOG to `debug` for more detail, or to `warn` or `error` for less. Errors always show.
// - The log file keeps `info` and above as JSON lines (pino's format), at
//   `$XDG_STATE_HOME/pr-feedback/pr-feedback.log`, or `~/.local/state/pr-feedback/pr-feedback.log` when
//   XDG_STATE_HOME isn't set (the Linux standard folder for logs and other state).
// - Tokens and keys never reach either: any field named `token`, `privateKey` or `authorization` is hidden.
import { type } from 'arktype';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Writable } from 'node:stream';
import { styleText } from 'node:util';
import { pino, type Logger } from 'pino';

export type { Logger } from 'pino';

const Level = type("'debug' | 'info' | 'warn' | 'error'");

/** Where the log file is. */
export function logPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(env['XDG_STATE_HOME'] ?? join(homedir(), '.local', 'state'), 'pr-feedback', 'pr-feedback.log');
}

/**
 * A logger writing to `stderr` and to the log file; with `stderr` undefined, only to the file (for the setup
 * screen, which owns the terminal). An unknown PR_FEEDBACK_LOG value is reported and treated as `info`, so a typo
 * can't hide errors.
 */
export function createLogger(stderr: Writable | undefined, env: NodeJS.ProcessEnv = process.env): Logger {
  const wanted = Level(env['PR_FEEDBACK_LOG'] ?? 'info');
  const stderrLevel = wanted instanceof type.errors ? 'info' : wanted;
  const path = logPath(env);
  mkdirSync(dirname(path), { recursive: true });
  const log = pino(
    {
      level: stderrLevel === 'debug' ? 'debug' : 'info',
      base: undefined,
      // ISO times in the log file (2026-12-11T20:56:14.415Z) instead of milliseconds since 1970.
      timestamp: pino.stdTimeFunctions.isoTime,
      redact: { paths: ['token', '*.token', 'privateKey', '*.authorization'], censor: '[hidden]' },
    },
    pino.multistream([
      ...(stderr === undefined ? [] : [{ level: stderrLevel, stream: forPeople(stderr, stderrLevel === 'debug') }]),
      { level: 'info', stream: pino.destination({ dest: path, sync: true, mode: 0o600 }) },
    ]),
  );
  if (wanted instanceof type.errors) {
    log.warn(
      `PR_FEEDBACK_LOG is "${env['PR_FEEDBACK_LOG'] ?? ''}", so using info: it can be debug, info, warn or error`,
    );
  }
  return log;
}

const PinoLine = type({ level: 'number', msg: 'string', '[string]': 'unknown' });
/** pino's number for warnings and errors. */
const warnLevel = 40;
const errorLevel = 50;

/**
 * Turns pino's JSON lines into one readable line each, e.g. `pr-feedback: Fetching from origin`. Warnings say so;
 * errors read as they always have (`pr-feedback: <what failed>`). At debug, the line's other fields follow it.
 * On a terminal, steps are grey, warnings yellow and errors red, so the command's own output stands out; the text
 * stays plain when stderr isn't a terminal or NO_COLOR is set (styleText checks). pino-pretty does all this too,
 * but brings 13 dependencies for what's a few lines here.
 */
function forPeople(stderr: Writable, withFields: boolean): { write: (line: string) => void } {
  return {
    write(line) {
      const parsed: unknown = JSON.parse(line);
      const entry = PinoLine(parsed);
      if (entry instanceof type.errors) return;
      const { level, msg, time: _time, ...fields } = entry;
      const marker = level >= warnLevel && level < errorLevel ? 'warning: ' : '';
      const extra = withFields && Object.keys(fields).length > 0 ? ` ${JSON.stringify(fields)}` : '';
      const colour = level >= errorLevel ? 'red' : level >= warnLevel ? 'yellow' : 'gray';
      stderr.write(`${styleText(colour, `pr-feedback: ${marker}${msg}${extra}`, { stream: stderr })}\n`);
    },
  };
}
