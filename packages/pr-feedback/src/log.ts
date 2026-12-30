// pr-feedback's log: every step it takes, shown on stderr as it happens and kept in a log file, so you can see
// what it did, including runs nobody was watching (the watcher's).
//
// - stderr shows `info` and above by default: one line per step, `pr-feedback: <what it's doing>`. Set
//   PR_FEEDBACK_LOG to `debug` for more detail, or to `warn` or `error` for less. Errors always show, and
//   so do problems with the shared log file.
// - The log files keep `info` and above as JSON lines (pino's format), in `$XDG_STATE_HOME/pr-feedback/`, or
//   `~/.local/state/pr-feedback/` when XDG_STATE_HOME isn't set (the Linux standard folder for logs and other
//   state). A run for one pull request writes to that pull request's own file, `<owner>/<repo>/pr-<number>.log`;
//   every other run writes to the shared log, one file per day, such as `pr-feedback.2026-12-30.log`, kept for 14 days
//   (log-file.ts). A pull request's file is deleted when the pull request is merged or closed (cleanup).
// - Tokens and keys never reach either: any field named `token`, `privateKey` or `authorization` is hidden.
import { type } from 'arktype';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Writable } from 'node:stream';
import { styleText } from 'node:util';
import { pino, type DestinationStream, type Logger } from 'pino';
import { dailyFile } from './log-file.ts';

export type { Logger } from 'pino';

const LevelSchema = type("'debug' | 'info' | 'warn' | 'error'");

/**
 * pr-feedback's folder for its log files and the watcher's record (`watch.json`): `$XDG_STATE_HOME/pr-feedback`,
 * or ~/.local/state/pr-feedback.
 */
export function filesDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(env['XDG_STATE_HOME'] ?? join(homedir(), '.local', 'state'), 'pr-feedback');
}

/** The pull request a run is for, whose own log file it writes to. */
export type LogFor = { repo: string; pullRequest: number };

/** A pull request's own log file, e.g. `…/pr-feedback/example-owner/example-repo/pr-27.log`. */
function pullRequestLog(logFor: LogFor, env: NodeJS.ProcessEnv): string {
  return join(repoFilesDir(logFor.repo, env), `pr-${logFor.pullRequest}.log`);
}

/** The folder of `repo` (`owner/name`) inside `filesDir`, which holds its pull requests' log files. */
export function repoFilesDir(repo: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(filesDir(env), ...repo.split('/'));
}

/**
 * A logger writing to `stderr` and to the log file: the pull request's own, or today's shared log without `logFor`. With
 * `stderr` undefined, it writes only to the file (for the setup screen, which owns the terminal), and a problem with the
 * shared log is shown nowhere. An unknown PR_FEEDBACK_LOG value is reported and treated as `info`, so a typo can't hide
 * errors.
 */
export function createLogger(
  stderr: Writable | undefined,
  logFor?: LogFor,
  env: NodeJS.ProcessEnv = process.env,
): Logger {
  const wanted = LevelSchema(env['PR_FEEDBACK_LOG'] ?? 'info');
  const stderrLevel = wanted instanceof type.errors ? 'info' : wanted;
  const people = stderr === undefined ? undefined : forPeople(stderr, stderrLevel === 'debug');
  const log = pino(
    {
      level: stderrLevel === 'debug' ? 'debug' : 'info',
      base: undefined,
      // ISO times in the log file (2026-12-11T20:56:14.415Z) instead of milliseconds since 1970.
      timestamp: pino.stdTimeFunctions.isoTime,
      redact: { paths: ['token', '*.token', 'privateKey', '*.authorization'], censor: '[hidden]' },
    },
    pino.multistream([
      ...(people === undefined ? [] : [{ level: stderrLevel, stream: people }]),
      { level: 'info', stream: logFor === undefined ? sharedLog(people, env) : ownLog(logFor, env) },
    ]),
  );
  if (wanted instanceof type.errors) {
    log.warn(
      `PR_FEEDBACK_LOG is "${env['PR_FEEDBACK_LOG'] ?? ''}", so using info: it can be debug, info, warn or error`,
    );
  }
  return log;
}

/**
 * The shared log. Its own problems go only to `people`, because going through the logger would write them to the same
 * log. They show even when PR_FEEDBACK_LOG is `error`: nothing else says that the log misses lines.
 */
function sharedLog(people: DestinationStream | undefined, env: NodeJS.ProcessEnv): DestinationStream {
  mkdirSync(filesDir(env), { recursive: true });
  return dailyFile(
    filesDir(env),
    people === undefined ? pino({ enabled: false }) : pino({ level: 'warn', base: undefined }, people),
  );
}

function ownLog(logFor: LogFor, env: NodeJS.ProcessEnv): DestinationStream {
  const path = pullRequestLog(logFor, env);
  mkdirSync(dirname(path), { recursive: true });
  return pino.destination({ dest: path, sync: true, mode: 0o600 });
}

const PinoLineSchema = type({ level: 'number', msg: 'string', '[string]': 'unknown' });
/** pino's number for warnings and errors. */
const warnLevel = 40;
const errorLevel = 50;

/** How each level looks on a terminal: an icon, so the level shows even without colour, and a colour. */
const looks: { from: number; icon: string; colour: 'red' | 'yellow' | 'gray' }[] = [
  { from: errorLevel, icon: '✖', colour: 'red' },
  { from: warnLevel, icon: '⚠', colour: 'yellow' },
  // Info
  { from: 30, icon: '›', colour: 'gray' },
  // Debug
  { from: 0, icon: '·', colour: 'gray' },
];

/**
 * Turns pino's JSON lines into one readable line each, e.g. `pr-feedback: Fetching from origin`. Warnings say so;
 * errors read as they always have (`pr-feedback: <what failed>`). At debug, the line's other fields follow it.
 *
 * On a terminal, each line also starts with its level's icon and a bold `pr-feedback:`, and is coloured: steps
 * grey, warnings yellow, errors red, so the command's own output stands out. NO_COLOR turns the colour off but
 * keeps the icons. Anywhere else (piped, a file, Claude Code's output) the line is plain text, as above.
 * pino-pretty does all this too, but brings 13 dependencies for what's a few lines here.
 */
function forPeople(stderr: Writable, withFields: boolean): { write: (line: string) => void } {
  return {
    write(line) {
      const parsed: unknown = JSON.parse(line);
      const entry = PinoLineSchema(parsed);
      if (entry instanceof type.errors) return;
      const { level, msg, time: _time, ...fields } = entry;
      const marker = level >= warnLevel && level < errorLevel ? 'warning: ' : '';
      const extra = withFields && Object.keys(fields).length > 0 ? ` ${JSON.stringify(fields)}` : '';
      const text = `${marker}${msg}${extra}`;
      const look = looks.find(({ from }) => level >= from);
      if (!('isTTY' in stderr && stderr.isTTY === true) || look === undefined) {
        stderr.write(`pr-feedback: ${text}\n`);
        return;
      }
      const style = (format: Parameters<typeof styleText>[0], part: string) =>
        styleText(format, part, { stream: stderr });
      stderr.write(
        `${style(look.colour, look.icon)} ${style(['bold', look.colour], 'pr-feedback:')} ${style(look.colour, text)}\n`,
      );
    },
  };
}
