// Reads what `pr-feedback watch --progress` prints, one JSON value a line, and what `pr-feedback cleanup --json` prints.
import type { EventStreamUse, WatchedPullRequest } from '../types';
import { CI_LOOKS, REVIEW_LOOKS, WHY_NOT_LIVE } from './words';

/** How one run of the watcher ended. `reason` is one or more whole sentences. */
export type Ended = { kind: 'found'; number: number } | { kind: 'failed'; reason: string };

/** What the watcher prints after a check that found nothing new. */
export type Checked = {
  checked: {
    pullRequests: WatchedPullRequest[];
    nextCheckInSeconds: number;
    eventStreams: EventStreamUse;
  };
};

/** What the watcher prints when it finds new feedback, as far as the plugin needs it. */
type Found = { pullRequest: { number: number } };

/** What the watcher prints when it fails. There's no `fix` when there's nothing the person can do. */
type Failure = { error: { message: string; fix?: string } };

/** What `pr-feedback cleanup --json` prints, as far as the plugin needs it: a line for each thing it removed. */
type Cleaned = { removed: { text: string }[] };

// A plugin can only import its own files, so these checks are written by hand instead of with ArkType.

export function isChecked(printed: unknown): printed is Checked {
  if (!has(printed, 'checked')) return false;
  const { checked } = printed;
  return (
    has(checked, 'pullRequests') &&
    Array.isArray(checked.pullRequests) &&
    checked.pullRequests.every(isWatchedPullRequest) &&
    has(checked, 'nextCheckInSeconds') &&
    typeof checked.nextCheckInSeconds === 'number' &&
    has(checked, 'eventStreams') &&
    typeof checked.eventStreams === 'string' &&
    Object.hasOwn(WHY_NOT_LIVE, checked.eventStreams)
  );
}

function isWatchedPullRequest(pull: unknown): pull is WatchedPullRequest {
  return (
    has(pull, 'number') &&
    typeof pull.number === 'number' &&
    has(pull, 'title') &&
    typeof pull.title === 'string' &&
    has(pull, 'status') &&
    (pull.status === null || isStatus(pull.status))
  );
}

function isStatus(status: unknown): status is NonNullable<WatchedPullRequest['status']> {
  return (
    has(status, 'ci') &&
    typeof status.ci === 'string' &&
    Object.hasOwn(CI_LOOKS, status.ci) &&
    has(status, 'review') &&
    typeof status.review === 'string' &&
    Object.hasOwn(REVIEW_LOOKS, status.review)
  );
}

export function isCleaned(printed: unknown): printed is Cleaned {
  return (
    has(printed, 'removed') &&
    Array.isArray(printed.removed) &&
    printed.removed.every((line: unknown) => has(line, 'text') && typeof line.text === 'string')
  );
}

function isFound(printed: unknown): printed is Found {
  return (
    has(printed, 'pullRequest') && has(printed.pullRequest, 'number') && typeof printed.pullRequest.number === 'number'
  );
}

function isFailure(printed: unknown): printed is Failure {
  if (!has(printed, 'error') || !has(printed.error, 'message')) return false;
  const { error } = printed;
  return typeof error.message === 'string' && (!has(error, 'fix') || typeof error.fix === 'string');
}

/**
 * The warning in a line of the watcher's stderr, if it's about the log file itself, such as "Couldn't write to the log
 * file, so it misses lines: …" (packages/pr-feedback/src/log-file.ts). Every other step is in the log; these can't be.
 */
export function logProblem(line: string): string | undefined {
  return /^pr-feedback: warning: (Couldn't (?:write to the log file|delete some old log files).*)$/.exec(line)?.[1];
}

/** Whether `value` is an object with a field called `name`. */
function has<Name extends string>(value: unknown, name: Name): value is Record<Name, unknown> {
  return typeof value === 'object' && value !== null && name in value;
}

/** The JSON value in `line`, or undefined if it isn't JSON, such as when the watcher crashed. */
export function parsed(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    // Not JSON: the caller says the watcher ended without a reason, and where its log is.
    return undefined;
  }
}

/**
 * What the watcher reported, from the last JSON it printed; undefined if that was anything else:
 * - new feedback: `{ "pullRequest": { "number": 45, … }, "comments": [1] }`
 * - an error: `{ "error": { "code": "SettingsMissing", "message": "No settings file at …", "fix": "Run …" } }`, where
 *   `fix` can be missing.
 */
export function reported(printed: unknown): Ended | undefined {
  if (isFound(printed)) return { kind: 'found', number: printed.pullRequest.number };
  if (!isFailure(printed)) return undefined;
  const { message: why, fix } = printed.error;
  return { kind: 'failed', reason: fix === undefined ? `${why}.` : `${why}. ${fix}` };
}
