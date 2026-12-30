import { type } from 'arktype';
import { sql, type Insertable, type Kysely, type Selectable } from 'kysely';
import type { Database, RequestsTable } from '../schema.ts';

/** A request about to be sent to Claude: who made it, the most it could cost, and when the gateway sent it. */
export type StartedRequest = Omit<Insertable<RequestsTable>, 'requested_at'> & { requested_at: Temporal.Instant };

// Kysely leaves a missing count out of the update without an error. It would stay 0, which looks real once the request is
// finished, so every count is checked before it's saved.
const TokensSchema = type({
  input_tokens: 'number.integer >= 0',
  cache_write_5m_tokens: 'number.integer >= 0',
  cache_write_1h_tokens: 'number.integer >= 0',
  cache_read_tokens: 'number.integer >= 0',
  output_tokens: 'number.integer >= 0',
  '+': 'reject',
});

/** The tokens Claude says a request used. Each kind has its own price. */
export type Tokens = Readonly<typeof TokensSchema.infer>;

/**
 * How a request ended:
 * - finished: Claude answered, so its tokens and real cost are known. The cost is more than zero;
 * - api_rejected: Claude's API said no before doing the work, so it cost nothing;
 * - api_failed: Claude's API, or the connection to it, failed. The most it could cost still counts;
 * - gateway_stopped: the gateway gave up on it. The most still counts, unless it's ended again as finished.
 *
 * `claude_request_id` is Anthropic's ID for the request, if Claude sent one.
 */
export type RequestEnd = Readonly<{ claude_request_id?: string | undefined }> &
  (
    | Readonly<{ status: 'finished'; tokens: Tokens; cost_micros: number }>
    | Readonly<{ status: 'api_rejected' | 'api_failed' | 'gateway_stopped' }>
  );

/** A saved request, as it reads back. */
export type SavedRequest = Selectable<RequestsTable>;

/** What requests have cost, in millionths of a dollar. */
export type Spending = Readonly<{ todayMicros: number; thisMonthMicros: number }>;

/**
 * The totals as pg returns them. A bigint arrives as text, because it can be larger than a JavaScript number holds
 * exactly. This reads it as a number, and fails if it doesn't fit, so a total is never silently rounded.
 */
const SpendingSchema = type({
  todayMicros: 'string.integer.parse',
  thisMonthMicros: 'string.integer.parse',
});

/**
 * A moment to compare `requested_at` with. Kysely wants the type the column reads as, a Temporal.Instant. pg doesn't
 * know an Instant, and would send it as JSON, the text in quote marks, which Postgres happens to read but doesn't
 * promise to. So this sends the moment as plain text, such as 2027-03-01T00:00:00Z, and has Postgres read it as a time.
 */
function moment(instant: Temporal.Instant) {
  return sql<Temporal.Instant>`${instant.toString()}::timestamptz`;
}

/** The gateway's requests to Claude, and what they cost. */
export class RequestRepository {
  private readonly db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.db = db;
  }

  /**
   * Saves a request before it's sent to Claude, and returns its ID. `cost_micros` is the most it could cost, which counts
   * as spent from now on. Rejects, with nothing saved, if the database refuses it, for example because its cost is
   * negative. Also rejects if the connection fails, and then it may have been saved or not: don't send the request.
   */
  async start(request: StartedRequest): Promise<string> {
    // Postgres keeps microseconds and rounds to the nearest, which could move a request made just before midnight into
    // the next day. Rounding down first keeps it in its own.
    const requestedAt = request.requested_at.round({ smallestUnit: 'microsecond', roundingMode: 'floor' });
    const { request_id } = await this.db
      .insertInto('requests')
      .values({ ...request, requested_at: requestedAt.toString() })
      .returning('request_id')
      .executeTakeFirstOrThrow();
    return request_id;
  }

  /**
   * The request with this ID, every column of it, or null if there's none. Only the database owner's login can call it. The
   * gateway's login may read only a request's ID, status, cost and time, so Postgres refuses this query for it.
   */
  async byId(requestId: string): Promise<SavedRequest | null> {
    const request = await this.db
      .selectFrom('requests')
      .selectAll()
      .where('request_id', '=', requestId)
      .executeTakeFirst();
    return request ?? null;
  }

  /**
   * Saves how a request ended. Returns true if it did, and false if nothing changed: the request had already ended, or
   * there's none with this ID. The first end is final, except that a gateway_stopped request can still end as finished,
   * in case its real cost turns up late. So it's safe to try again after a lost connection. Rejects, with nothing
   * changed, if the end makes no sense, such as a finished request that cost nothing or
   * is missing a token count.
   */
  async end(requestId: string, end: RequestEnd): Promise<boolean> {
    const { status, claude_request_id } = end;
    // Claude's answers always use tokens, so this is a bug in the gateway. Saving it would hide what the request cost.
    if (end.status === 'finished' && !(end.cost_micros > 0)) {
      throw new Error(`A finished request must cost more than $0, not ${end.cost_micros} millionths of a dollar`);
    }
    const result = await this.db
      .updateTable('requests')
      .set({
        status,
        ...(claude_request_id === undefined ? {} : { claude_request_id }),
        ...(end.status === 'finished' ? { ...TokensSchema.assert(end.tokens), cost_micros: end.cost_micros } : {}),
        ...(end.status === 'api_rejected' ? { cost_micros: 0 } : {}),
      })
      .where('request_id', '=', requestId)
      .where('status', 'in', end.status === 'finished' ? ['started', 'gateway_stopped'] : ['started'])
      .executeTakeFirst();
    return result.numUpdatedRows > 0n;
  }

  /**
   * What has been spent on the day and in the month that `now` falls in. Both start at midnight UTC: at
   * 2027-03-01T00:01Z, a request made two minutes earlier counts towards neither. A request dated after that day or
   * month doesn't count towards it, so one wrong date can't use up every month's budget.
   */
  async spendingAt(now: Temporal.Instant): Promise<Spending> {
    const day = now.toZonedDateTimeISO('UTC').startOfDay();
    const month = day.with({ day: 1 });
    const dayStart = moment(day.toInstant());
    const dayEnd = moment(day.add({ days: 1 }).toInstant());
    const monthStart = moment(month.toInstant());
    const monthEnd = moment(month.add({ months: 1 }).toInstant());
    const cost = sql`sum(cost_micros)`;
    const totals = await this.db
      .selectFrom('requests')
      // A sum of bigints is numeric, and there's no sum at all when no request matches, hence the cast and coalesce.
      .select([
        sql`coalesce(${cost} FILTER (WHERE requested_at >= ${dayStart} AND requested_at < ${dayEnd}), 0)::bigint`.as(
          'todayMicros',
        ),
        sql`coalesce(${cost}, 0)::bigint`.as('thisMonthMicros'),
      ])
      .where('requested_at', '>=', monthStart)
      .where('requested_at', '<', monthEnd)
      .executeTakeFirstOrThrow();
    return SpendingSchema.assert(totals);
  }
}
