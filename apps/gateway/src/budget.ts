// The gateway's budget: the monthly and daily limits on spending with Claude. They're read from the budget file
// (YAML) when the gateway starts. BUDGET_MONTHLY_USD and BUDGET_DAILY_USD in the environment replace the file's
// limits, so a deployment can change a limit without changing the file.
//
// Amounts are whole millionths of a dollar ("micros"), never fractions of a dollar, so adding them up is exact:
// $0.10 + $0.20 is 300_000 micros, where in dollars it would be 0.30000000000000004.
import { type } from 'arktype';
import { Result } from 'better-result';
import { readFile } from 'node:fs/promises';
import { parse } from 'yaml';
import { BudgetFileUnreadable, BudgetInvalid } from './errors.ts';

/** The limits in force. Each is a whole number of micros, and the daily limit is never more than the monthly. */
export type Budget = Readonly<{ monthlyLimitMicros: number; dailyLimitMicros: number }>;

const microsPerDollar = 1_000_000;

/**
 * The budget file's shape. The limits' values are checked one by one below, to say exactly what's wrong.
 *
 * A key the shape doesn't list is refused, at every level, so a misspelt setting isn't silently ignored. For
 * example, `limits: { monthly_usd: 50, weekly_usd: 1 }` is refused with "limits.weekly_usd must be removed".
 */
const BudgetFile = type({
  'limits?': { 'monthly_usd?': 'unknown', 'daily_usd?': 'unknown' },
}).onDeepUndeclaredKey('reject');

/** Text that's a number, such as "25" or "5.00"; not "fifty" or "$5". */
const NumericText = type('string.numeric.parse');

/** Reads the budget from the file at `path`, with any limits set in `env` replacing the file's. */
export async function readBudget(
  path: string,
  env: NodeJS.ProcessEnv,
): Promise<Result<Budget, BudgetFileUnreadable | BudgetInvalid>> {
  const invalid = (problem: string) =>
    new BudgetInvalid({
      path,
      problem,
      message: `The gateway's budget can't be used: ${problem} (budget file: ${path})`,
    });
  return Result.gen(async function* () {
    const text = yield* Result.await(
      Result.tryPromise({
        try: () => readFile(path, 'utf8'),
        catch: (cause) => new BudgetFileUnreadable({ path, cause, message: `Couldn't read the budget file ${path}` }),
      }),
    );
    const yaml = yield* Result.try({
      try: (): unknown => parse(text),
      catch: (cause) => invalid(`it isn't valid YAML: ${cause instanceof Error ? cause.message : String(cause)}`),
    });
    const file = BudgetFile(yaml);
    if (file instanceof type.errors) return Result.err(invalid(`it isn't in the expected shape: ${file.summary}`));
    const monthly = yield* limit('monthly', env['BUDGET_MONTHLY_USD'], file.limits?.monthly_usd).mapError(invalid);
    const daily = yield* limit('daily', env['BUDGET_DAILY_USD'], file.limits?.daily_usd).mapError(invalid);
    if (daily > monthly) return Result.err(invalid("the daily limit can't be more than the monthly limit"));
    return Result.ok({ monthlyLimitMicros: monthly, dailyLimitMicros: daily });
  });
}

/** A limit in micros: from the environment if it's set there, otherwise from the budget file. */
function limit(name: 'monthly' | 'daily', fromEnv: string | undefined, fromFile: unknown): Result<number, string> {
  if (fromEnv !== undefined) return dollars(`BUDGET_${name.toUpperCase()}_USD`, fromEnv);
  if (fromFile === undefined || fromFile === null) return Result.err(`the budget file must set a ${name} limit`);
  return dollars(`the ${name} limit`, fromFile);
}

/** A number of dollars, as micros: 5, 5.5 or "5.00" → 5_000_000, 5_500_000, 5_000_000. `what` names it in errors. */
function dollars(what: string, value: unknown): Result<number, string> {
  const amount = typeof value === 'string' ? NumericText(value) : value;
  if (typeof amount !== 'number' || !Number.isFinite(amount)) {
    return Result.err(`${what} must be a number of dollars, not ${JSON.stringify(value)}`);
  }
  if (amount < 0) return Result.err(`${what} can't be negative`);
  const micros = Math.round(amount * microsPerDollar);
  // Above this, whole numbers stop being exact, and sums of costs could be wrong.
  if (!Number.isSafeInteger(micros)) return Result.err(`${what} is too large`);
  return Result.ok(micros);
}
