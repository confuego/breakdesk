import { Kysely } from 'kysely';
import { Migrator } from 'kysely/migration';
import { noDatabase } from './no-database.ts';

/**
 * Puts migration names in the order Kysely runs them: `['002-a-b', '002-a']` becomes `['002-a', '002-a-b']`.
 *
 * CI uses it (.github/scripts/check-migrations.mjs) to refuse a new migration that would run before one on main. The
 * order comes from the same Kysely version as a deploy's. If migrate() in src/migrate.ts ever passes Migrator an option
 * that changes the order, pass it here too. No database needed.
 */
export async function runOrder(names: string[]): Promise<string[]> {
  // Only the names matter here, so each migration does nothing.
  const migrations = Object.fromEntries(names.map((name) => [name, { up: () => Promise.resolve() }]));
  const migrator = new Migrator({
    db: new Kysely<unknown>({ dialect: noDatabase }),
    provider: { getMigrations: () => Promise.resolve(migrations) },
  });
  const inOrder = await migrator.getMigrations();
  return inOrder.map(({ name }) => name);
}
