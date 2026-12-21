// The gateway's budget: the monthly and daily limits on spending with Claude, what each model costs, the largest call
// it takes, and how many calls each agent may make in a minute. They're read from the budget file (YAML) when the
// gateway starts. BUDGET_MONTHLY_USD and BUDGET_DAILY_USD in the environment replace the file's limits on spending,
// so a deployment can change one without changing the file.
//
// Amounts are whole millionths of a dollar ("micros"), never fractions of a dollar, so adding them up is exact:
// $0.10 + $0.20 is 300_000 micros, where in dollars it would be 0.30000000000000004.
import { type } from 'arktype';
import { Result } from 'better-result';
import { readFile } from 'node:fs/promises';
import { parse } from 'yaml';
import { BudgetFileUnreadable, BudgetInvalid } from './errors.ts';

/**
 * A number of dollars, as micros: 5, 5.5 or "5.00" become 5_000_000, 5_500_000 and 5_000_000. It refuses, with
 * the reason ArkType gives:
 * - anything that isn't a number or a number written as text, such as "fifty" or "$5";
 * - a negative amount;
 * - an amount too large to count exactly in micros (over about $9 billion), where sums of costs could be wrong.
 */
const DollarsSchema = type('number | string.numeric.parse')
  .describe('a number of dollars')
  .to(type('number >= 0').describe("a number of dollars that isn't negative"))
  .pipe((amount) => Math.round(amount * 1_000_000))
  .to(type('number.safe').describe('a number of dollars small enough to count exactly'));

/**
 * The highest price to take, in dollars per million tokens. The highest on Anthropic's price list on 2026-12-18 was $80
 * (an answer from Claude Fable 5.2 in fast mode), so a price above this is most likely a typo, such as 2000 for 20.00.
 */
const HIGHEST_PRICE_USD = 100;

/**
 * A price in dollars per million tokens, as micros per million tokens: 0.125 becomes 125_000. It refuses zero, so a
 * price nobody filled in can't make a call look free, and a price over HIGHEST_PRICE_USD.
 */
const PriceSchema = DollarsSchema.to(type('number > 0').describe('a price above zero')).to(
  type.number
    .atMost(HIGHEST_PRICE_USD * 1_000_000)
    .describe(`a price of at most $${HIGHEST_PRICE_USD} per million tokens`),
);

/** What each kind of token costs, in micros per million tokens. Anthropic charges a different price for each kind. */
const TokenPricesSchema = type({
  /** The question, except any part of it that's cached. */
  input: PriceSchema,
  /** Storing part of a question for 5 minutes, so later calls can reuse it. */
  cache_write_5m: PriceSchema,
  /** The same, for 1 hour. */
  cache_write_1h: PriceSchema,
  /** Reusing a stored part, which costs much less than sending it again. */
  cache_read: PriceSchema,
  /** Claude's answer, its thinking included. */
  output: PriceSchema,
});

/** One model's prices. */
const ModelPricesSchema = TokenPricesSchema.and({
  /** Some models cost more when the question is long. These prices then replace all the others for that call. */
  'long_prompt?': TokenPricesSchema.and({
    /** A question with more tokens than this, cached ones included, costs these prices. It isn't refused. */
    threshold_tokens: 'number.integer > 0',
  }),
});

/** The largest call to take, in MB. Anthropic refuses calls over 128, so a higher limit would be no use. */
const CallSizeSchema = type('1 <= number.integer <= 128').describe('a whole number of MB from 1 to 128');

/** How many calls each agent may make in a minute: a whole number, at least 1. */
const CallsAMinuteSchema = type('number.integer >= 1').describe('a whole number of calls, at least 1');

/** A model agents can call: what it costs, and the largest call to take for it. */
export type Model = Readonly<{ prices: typeof ModelPricesSchema.infer; maxCallMb: number }>;

/** The models agents can call, by ID, such as claude-opus-5-5. */
export type Models = ReadonlyMap<string, Model>;

/** The limits in force, and the models. The limits are whole micros, and the daily one is never above the monthly. */
export type Budget = Readonly<{
  monthlyLimitMicros: number;
  dailyLimitMicros: number;
  /** How many calls each agent may make in a minute. */
  callsAMinutePerAgent: number;
  models: Models;
}>;

/**
 * The budget file's shape. The limits' values are checked one by one below, to say exactly what's wrong.
 *
 * A key the shape doesn't list is refused, at every level, so a misspelt setting isn't silently ignored. For
 * example, `limits: { monthly_usd: 50, weekly_usd: 1 }` is refused with "limits.weekly_usd must be removed".
 */
const BudgetFileSchema = type({
  'limits?': { 'monthly_usd?': 'unknown', 'daily_usd?': 'unknown' },
  /** For every model that doesn't have its own. */
  'max_call_mb?': CallSizeSchema,
  'calls_a_minute_per_agent?': CallsAMinuteSchema,
  'anthropic?': {
    models: { '[string]': { prices_usd_per_million_tokens: ModelPricesSchema, 'max_call_mb?': CallSizeSchema } },
  },
}).onDeepUndeclaredKey('reject');

/** The budget file as it's written, before its prices are read as micros. */
export type BudgetFile = typeof BudgetFileSchema.inferIn;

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
    const file = BudgetFileSchema(yaml);
    if (file instanceof type.errors) return Result.err(invalid(`it isn't in the expected shape: ${file.summary}`));
    const monthly = yield* limit('monthly', env['BUDGET_MONTHLY_USD'], file.limits?.monthly_usd).mapError(invalid);
    const daily = yield* limit('daily', env['BUDGET_DAILY_USD'], file.limits?.daily_usd).mapError(invalid);
    if (daily > monthly) return Result.err(invalid("the daily limit can't be more than the monthly limit"));
    const listed = Object.entries(file.anthropic?.models ?? {});
    if (listed.length === 0) return Result.err(invalid("the budget file must list at least one model's prices"));
    const { max_call_mb: forEveryModel } = file;
    if (forEveryModel === undefined) return Result.err(invalid('the budget file must set max_call_mb'));
    const { calls_a_minute_per_agent: callsAMinutePerAgent } = file;
    if (callsAMinutePerAgent === undefined) {
      return Result.err(invalid('the budget file must set calls_a_minute_per_agent'));
    }
    const models = new Map(
      listed.map(([id, { prices_usd_per_million_tokens: prices, max_call_mb: maxCallMb = forEveryModel }]) => [
        id,
        { prices, maxCallMb },
      ]),
    );
    return Result.ok({ monthlyLimitMicros: monthly, dailyLimitMicros: daily, callsAMinutePerAgent, models });
  });
}

/** A limit in micros: from the environment if it's set there, otherwise from the budget file. */
function limit(name: 'monthly' | 'daily', fromEnv: string | undefined, fromFile: unknown): Result<number, string> {
  if (fromEnv !== undefined) return dollars(`BUDGET_${name.toUpperCase()}_USD`, fromEnv);
  if (fromFile === undefined || fromFile === null) return Result.err(`the budget file must set a ${name} limit`);
  return dollars(`the ${name} limit`, fromFile);
}

/**
 * `value` as micros (see DollarsSchema), or why it can't be used, naming it as `what`. For example,
 * dollars('the monthly limit', -1) is the error 'the monthly limit must be a number of dollars that isn't negative, not -1'.
 */
function dollars(what: string, value: unknown): Result<number, string> {
  const micros = DollarsSchema(value);
  if (micros instanceof type.errors) {
    return Result.err(
      `${what} ${micros.summary}, not ${typeof value === 'string' ? JSON.stringify(value) : String(value)}`,
    );
  }
  return Result.ok(micros);
}
