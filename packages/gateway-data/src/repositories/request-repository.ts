import { type } from 'arktype';
import { sql, type Insertable, type Kysely } from 'kysely';
import type { Database, RequestsTable } from '../schema.ts';

/** A request Claude answered: who made it, the tokens it used, what it cost and when the gateway sent it. */
export type AnsweredRequest = Omit<Insertable<RequestsTable>, 'requested_at'> & { requested_at: Temporal.Instant };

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

/** The requests Claude answered for the gateway, and what they cost. */
export class RequestRepository {
  private readonly db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.db = db;
  }

  /**
   * Saves one request, for good: the gateway's login can't change or delete it. Rejects, with nothing saved, if the
   * database refuses the request, for example because its cost is negative. Also rejects if the connection fails, and
   * then the request may have been saved or not, so trying again could count it twice.
   */
  async insert(request: AnsweredRequest): Promise<void> {
    // Postgres keeps microseconds and rounds to the nearest, which could move a request made just before midnight into
    // the next day. Rounding down first keeps it in its own.
    const requestedAt = request.requested_at.round({ smallestUnit: 'microsecond', roundingMode: 'floor' });
    await this.db
      .insertInto('requests')
      .values({ ...request, requested_at: requestedAt.toString() })
      .execute();
  }

  /**
   * What has been spent on the day and in the month that `now` falls in. Both start at midnight UTC: at
   * 2027-03-01T00:01Z, a request made two minutes earlier counts towards neither. A request dated after that day or
   * month doesn't count towards it, so one wrong date can't use up every month's budget.
   */
  async spendingAt(now: Temporal.Instant): Promise<Spending> {
    const day = now.toZonedDateTimeISO('UTC').startOfDay();
    const month = day.with({ day: 1 });
    const dayStart = day.toInstant().toString();
    const dayEnd = day.add({ days: 1 }).toInstant().toString();
    const monthStart = month.toInstant().toString();
    const monthEnd = month.add({ months: 1 }).toInstant().toString();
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
