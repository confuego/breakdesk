// Writes the SQL each migration in a folder runs, so Squawk can lint it (.github/scripts/check-migrations.mjs calls
// this in CI). No database needed: Kysely compiles every statement as usual, and a dummy driver records it instead of
// sending it.
//
// To accept a Squawk warning for one migration, add a comment to it explaining why, e.g.
//   // squawk-ignore require-concurrent-index-creation: the table is new and empty
// It becomes a `-- squawk-ignore-file` line at the top of that migration's SQL.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { readMigrations, setMigrationTimeouts } from '../src/migrate.ts';
import { noDatabase } from './no-database.ts';

/**
 * Writes the SQL of each migration in `folder`, such as packages/oms-data/src/migrations, to `<outDir>/<migration>.sql`.
 * Makes `outDir` if it's missing. Throws if it can't read the folder, a file there isn't a migration, or one fails.
 */
export async function writeMigrationSql(folder: string, outDir: string): Promise<void> {
  const migrations = await readMigrations(folder);
  if (!migrations.ok) throw migrations.error;
  await mkdir(outDir, { recursive: true });
  for (const [name, migration] of Object.entries(migrations.value)) {
    const source = await readFile(path.join(folder, `${name}.ts`), 'utf8');
    const lines = [...squawkIgnores(source), ...(await sqlOf(migration))];
    await writeFile(path.join(outDir, `${name}.sql`), `${lines.join('\n\n')}\n`);
    console.log(`Wrote the SQL of ${name}`);
  }
}

/**
 * The Squawk warnings a migration's comments accept, as the lines Squawk reads. For example,
 * `// squawk-ignore prefer-robust-stmts: the table is new` becomes `-- squawk-ignore-file prefer-robust-stmts`.
 */
function squawkIgnores(source: string): string[] {
  const comments = source.matchAll(/^\s*\/\/ squawk-ignore ([a-z-]+(?:, *[a-z-]+)*):/gmu);
  return Array.from(comments, ([, rules]) => `-- squawk-ignore-file ${rules}`);
}

/** The SQL `migration` runs. The dummy driver sends it nowhere, so we keep each statement as Kysely runs it. */
async function sqlOf(migration: Migration): Promise<string[]> {
  const statements: string[] = [];
  const db = new Kysely<unknown>({
    dialect: noDatabase,
    // Not for logging: this is how Kysely hands over each statement it runs. A failure is also thrown.
    log: (event) => {
      if (event.level === 'query') statements.push(`${event.query.sql};`);
    },
  });
  // migrate() runs these before every migration; include them so Squawk sees the same SQL.
  await setMigrationTimeouts(db);
  await migration.up(db);
  return statements;
}
