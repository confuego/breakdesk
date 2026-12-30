import { migrate, type MigrationFailed, type Result } from '@breakdesk/migrations';
import { Kysely, PostgresDialect } from 'kysely';
import { join } from 'node:path';
import { Pool, type CustomTypesConfig, type PoolConfig, types } from 'pg';
import { RequestRepository } from './repositories/request-repository.ts';
import type { Database } from './schema.ts';

/**
 * The one way into the gateway's tables. They're in the same database as the mock OMS, in a schema of their own called
 * `gateway`. Code outside this package uses the repositories; it never sees Kysely or SQL (oxlint's
 * no-restricted-imports enforces that).
 *
 *   const data = GatewayData.connect({ connectionString });
 *   const { todayMicros } = await data.requests.spendingAt(Temporal.Now.instant());
 *   await data.close();
 */
export class GatewayData {
  readonly requests: RequestRepository;
  private readonly db: Kysely<Database>;

  private constructor(db: Kysely<Database>) {
    this.db = db;
    // Queries name only the table: this adds the schema, so selectFrom('requests') reads "gateway"."requests".
    this.requests = new RequestRepository(db.withSchema('gateway'));
  }

  static connect(config: PoolConfig): GatewayData {
    const pool = new Pool({ ...config, types: bigintAndTimestamptz });
    return new GatewayData(new Kysely<Database>({ dialect: new PostgresDialect({ pool }) }));
  }

  /**
   * Applies every pending migration, and returns the names of those it applied or why it failed.
   * Run by the deploy step and by the tests' global setup.
   */
  migrate(): Promise<Result<string[], MigrationFailed>> {
    return migrate(this.db, join(import.meta.dirname, 'migrations'), { schema: 'gateway' });
  }

  /** Closes this program's connections to Postgres. The database and its data stay. */
  async close(): Promise<void> {
    await this.db.destroy();
  }
}

/**
 * How this pool reads two of Postgres's types; every other type reads as pg's default.
 * - A bigint (int8): pg reads it as text, because a bigint can be larger than a JavaScript number holds exactly. Every
 *   bigint here (IDs, token counts, millionths of a dollar) stays far below that, so this reads it as a number, and
 *   throws a RangeError if one ever doesn't fit rather than silently rounding it. OmsData does the same.
 * - A timestamptz: pg reads it as a JavaScript Date, which this repo doesn't use (AGENTS.md). This reads Postgres's
 *   text, such as 2027-02-20 09:00:00.123456+00, as a Temporal.Instant instead. `Temporal.Instant.from` reads any
 *   offset Postgres writes, and throws a RangeError on `infinity`, which this package never saves.
 */
type TypeId = Parameters<typeof types.getTypeParser>[0];
type TypeFormat = Parameters<typeof types.getTypeParser>[1];
const bigintAndTimestamptz: CustomTypesConfig = {
  getTypeParser: (oid: TypeId, format?: TypeFormat) =>
    // pg types its own getTypeParser as returning `any`; this passes pg's parser on unchanged.
    // oxlint-disable-next-line typescript/no-unsafe-return
    oid === types.builtins.INT8
      ? parseBigint
      : oid === types.builtins.TIMESTAMPTZ
        ? (text: string) => Temporal.Instant.from(text)
        : types.getTypeParser(oid, format),
};

function parseBigint(text: string): number {
  const value = Number(text);
  if (!Number.isSafeInteger(value)) throw new RangeError(`bigint ${text} is too large for a JavaScript number`);
  return value;
}
