import { migrate, type MigrationFailed, type Result } from '@breakdesk/migrations';
import { Kysely, PostgresDialect } from 'kysely';
import { join } from 'node:path';
import { Pool, type PoolConfig } from 'pg';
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
    return new GatewayData(new Kysely<Database>({ dialect: new PostgresDialect({ pool: new Pool(config) }) }));
  }

  /**
   * Applies every pending migration, and returns the names of those it applied or why it failed.
   * Run by the deploy step and by the tests' global setup.
   */
  migrate(): Promise<Result<string[], MigrationFailed>> {
    return migrate(this.db, join(import.meta.dirname, 'migrations'), { schema: 'gateway' });
  }

  async close(): Promise<void> {
    await this.db.destroy();
  }
}
