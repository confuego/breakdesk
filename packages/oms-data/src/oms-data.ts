import { migrate, type MigrationFailed, type Result } from '@breakdesk/migrations';
import { Kysely, PostgresDialect } from 'kysely';
import { join } from 'node:path';
import { Pool, type CustomTypesConfig, type PoolConfig, types } from 'pg';
import { AllocationRepository } from './repositories/allocation-repository.ts';
import { OrderRepository } from './repositories/order-repository.ts';
import type { Database } from './schema.ts';

/**
 * The one way into the mock OMS database. Code outside this package uses the repositories;
 * it never sees Kysely or SQL (oxlint's no-restricted-imports enforces that).
 *
 *   const oms = OmsData.connect({ connectionString });
 *   const summary = await oms.allocations.summaryFor(orderId);
 *   await oms.close();
 */
export class OmsData {
  readonly orders: OrderRepository;
  readonly allocations: AllocationRepository;
  private readonly db: Kysely<Database>;

  private constructor(db: Kysely<Database>) {
    this.db = db;
    this.orders = new OrderRepository(db);
    this.allocations = new AllocationRepository(db);
  }

  static connect(config: PoolConfig): OmsData {
    const pool = new Pool({ ...config, types: bigintAsNumber });
    return new OmsData(new Kysely<Database>({ dialect: new PostgresDialect({ pool }) }));
  }

  /**
   * Applies every pending migration, and returns the names of those it applied or why it failed.
   * Run by the deploy step and by the tests' global setup.
   */
  migrate(): Promise<Result<string[], MigrationFailed>> {
    // `import.meta.dirname` is the folder this file is in, wherever the program was started from.
    return migrate(this.db, join(import.meta.dirname, 'migrations'));
  }

  async close(): Promise<void> {
    await this.db.destroy();
  }
}

/**
 * Quantities and IDs are bigint in Postgres. The pg driver returns bigint as a string, because a JavaScript
 * number holds whole numbers exactly only up to 2^53 (about 9 quadrillion). Ours stay far below that, so this
 * pool reads them as numbers, and fails loudly if one ever doesn't fit rather than silently rounding it.
 */
type TypeId = Parameters<typeof types.getTypeParser>[0];
type TypeFormat = Parameters<typeof types.getTypeParser>[1];
const bigintAsNumber: CustomTypesConfig = {
  getTypeParser: (oid: TypeId, format?: TypeFormat) =>
    // pg types its own getTypeParser as returning `any`; this passes pg's parser on unchanged.
    // oxlint-disable-next-line typescript/no-unsafe-return
    oid === types.builtins.INT8 ? parseBigint : types.getTypeParser(oid, format),
};

function parseBigint(text: string): number {
  const value = Number(text);
  if (!Number.isSafeInteger(value)) throw new RangeError(`bigint ${text} is too large for a JavaScript number`);
  return value;
}
