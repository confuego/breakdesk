// Writes the SQL each migration runs to <out-dir>/<migration>.sql, so Squawk can lint it (CI runs this through
// .github/scripts/check-migrations.mjs). No database needed: Kysely compiles every statement as usual, and a
// dummy driver records it instead of sending it.
//
// To accept a Squawk warning for one migration, add a comment to it explaining why, e.g.
//   // squawk-ignore require-concurrent-index-creation: the table is new and empty
// It becomes a `-- squawk-ignore-file` line at the top of that migration's SQL.
//
//   pnpm --filter @breakdesk/oms-data migrations:sql <out-dir>
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DummyDriver, Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler } from 'kysely';
import { setMigrationTimeouts } from '../src/migrate.ts';

const outDir = process.argv[2];
if (outDir === undefined || outDir === '') throw new Error('usage: to-migration-sql.ts <out-dir>');
const folder = fileURLToPath(new URL('../src/migrations', import.meta.url));
const IGNORE_COMMENT = /^\s*\/\/ squawk-ignore ([a-z-]+(?:, *[a-z-]+)*):/gmu;

await mkdir(outDir, { recursive: true });
for (const file of (await readdir(folder)).filter((f) => f.endsWith('.ts')).toSorted()) {
  const source = path.join(folder, file);
  const ignores = [...(await readFile(source, 'utf8')).matchAll(IGNORE_COMMENT)].map(
    (m) => `-- squawk-ignore-file ${m[1]}`,
  );

  const statements: string[] = [];
  const db = new Kysely<unknown>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new DummyDriver(),
      createIntrospector: (k) => new PostgresIntrospector(k),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
    log: (event) => {
      if (event.level === 'query') statements.push(`${event.query.sql};`);
    },
  });
  const migration: unknown = await import(pathToFileURL(source).href);
  if (!isMigration(migration)) throw new Error(`${file} has no exported up function`);
  // migrate() runs these before every migration; include them so Squawk sees the same SQL.
  await setMigrationTimeouts(db);
  await migration.up(db);
  await writeFile(path.join(outDir, file.replace(/\.ts$/u, '.sql')), [...ignores, ...statements].join('\n\n') + '\n');
}

/** Whether a migration file's exports include the `up` function every migration has. */
function isMigration(value: unknown): value is { up: (db: Kysely<unknown>) => Promise<void> } {
  return typeof value === 'object' && value !== null && 'up' in value && typeof value.up === 'function';
}
