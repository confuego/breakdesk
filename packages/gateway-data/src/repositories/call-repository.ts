import { type } from 'arktype';
import { sql, type Insertable, type Kysely } from 'kysely';
import type { CallsTable, Database } from '../schema.ts';

/** A call Claude answered: who made it, the tokens it used, what it cost and when the gateway sent it. */
export type AnsweredCall = Omit<Insertable<CallsTable>, 'called_at'> & { called_at: Temporal.Instant };

/** What calls have cost so far, in millionths of a dollar. */
export type Spending = Readonly<{ todayMicros: number; thisMonthMicros: number }>;

/**
 * The totals as pg returns them. A bigint arrives as text, because it can be larger than a JavaScript number holds
 * exactly. This reads it as a number, and fails if it doesn't fit, so a total is never silently rounded.
 */
const SpendingSchema = type({
  todayMicros: 'string.integer.parse',
  thisMonthMicros: 'string.integer.parse',
});

/** The gateway's calls to Claude, and what they cost. */
export class CallRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /**
   * Saves one call, for good: the gateway's login can't change or delete it. Rejects, with nothing saved, if the
   * database can't be reached or refuses the call, for example because its cost is negative or over $1,000, or
   * its case's ID is longer than 100 characters.
   */
  async record(call: AnsweredCall): Promise<void> {
    // Postgres keeps microseconds and rounds to the nearest, which could move a call made just before midnight into the
    // next day. Rounding down first keeps it in its own.
    const calledAt = call.called_at.round({ smallestUnit: 'microsecond', roundingMode: 'floor' });
    await this.#db
      .insertInto('gateway.calls')
      .values({ ...call, called_at: calledAt.toString() })
      .execute();
  }

  /**
   * What has been spent on the day and in the month that `now` falls in. Both start at midnight UTC: at
   * 2027-03-01T00:01Z, a call made two minutes earlier counts towards neither. A call dated after that day or month
   * doesn't count towards it, so one wrong date can't use up every month's budget.
   */
  async spendingAt(now: Temporal.Instant): Promise<Spending> {
    const day = now.toZonedDateTimeISO('UTC').startOfDay();
    const month = day.with({ day: 1 });
    const dayStart = day.toInstant().toString();
    const dayEnd = day.add({ days: 1 }).toInstant().toString();
    const monthStart = month.toInstant().toString();
    const monthEnd = month.add({ months: 1 }).toInstant().toString();
    const cost = sql`sum(cost_micros)`;
    const totals = await this.#db
      .selectFrom('gateway.calls')
      // A sum of bigints is numeric, and there's no sum at all when no call matches, hence the cast and coalesce.
      .select([
        sql`coalesce(${cost} FILTER (WHERE called_at >= ${dayStart} AND called_at < ${dayEnd}), 0)::bigint`.as(
          'todayMicros',
        ),
        sql`coalesce(${cost}, 0)::bigint`.as('thisMonthMicros'),
      ])
      .where('called_at', '>=', monthStart)
      .where('called_at', '<', monthEnd)
      .executeTakeFirstOrThrow();
    return SpendingSchema.assert(totals);
  }
}
