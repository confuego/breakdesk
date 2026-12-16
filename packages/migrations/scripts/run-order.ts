// Prints migration names as a JSON list, in the order Kysely runs them. CI uses it, through
// .github/scripts/check-migrations.mjs, to refuse a new migration that would run before one on main. The order
// comes from the same Kysely version as a deploy's. If migrate() in src/migrate.ts ever passes Migrator an option that
// changes the order, pass it here too. No database needed.
//
//   node packages/migrations/scripts/run-order.ts 002-a-b 002-a
//   ["002-a","002-a-b"]
import { Command } from 'commander';
import { Kysely } from 'kysely';
import { Migrator } from 'kysely/migration';
import { noDatabase } from './no-database.ts';

await new Command('run-order.ts')
  .description('print migration names in the order Kysely runs them')
  .argument('<names...>', 'names of migrations, without .ts, such as 002-add-notes')
  .action(printRunOrder)
  .parseAsync();

async function printRunOrder(names: string[]): Promise<void> {
  // Only the names matter here, so each migration does nothing.
  const migrations = Object.fromEntries(names.map((name) => [name, { up: () => Promise.resolve() }]));
  const migrator = new Migrator({
    db: new Kysely<unknown>({ dialect: noDatabase }),
    provider: { getMigrations: () => Promise.resolve(migrations) },
  });
  const inOrder = await migrator.getMigrations();
  console.log(JSON.stringify(inOrder.map(({ name }) => name)));
}
