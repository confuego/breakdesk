// The gateway's expected failures (ADR 0004). Each is a named Error, so it keeps its stack trace in logs.
import { TaggedError } from 'better-result';

/** The budget file couldn't be read, for example because it doesn't exist. The gateway doesn't start. */
export class BudgetFileUnreadable extends TaggedError('BudgetFileUnreadable')<{
  path: string;
  cause: unknown;
  message: string;
}> {}

/**
 * The budget file isn't valid YAML or isn't in the expected shape, or a limit in it or in the environment makes no
 * sense. `problem` says which, e.g. "the monthly limit can't be negative". The gateway doesn't start, so a typo
 * can't let calls through unchecked.
 */
export class BudgetInvalid extends TaggedError('BudgetInvalid')<{ path: string; problem: string; message: string }> {}
