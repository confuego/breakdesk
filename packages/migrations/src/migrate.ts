import { promises as fs } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { sql, type Kysely } from 'kysely';
import { FileMigrationProvider, Migrator, type Migration } from 'kysely/migration';
import type { Result } from './result.ts';

/**
 * Run at the start of every migration, inside its transaction, so no migration can freeze the app:
 * - lock_timeout: give up after waiting 5 s for a table lock (while it waits, the app's queries on that table
 *   queue behind it);
 * - statement_timeout: no single statement runs longer than 60 s.
 * Either one failing rolls the migration back and the deploy fails cleanly. SET LOCAL lasts until the
 * transaction ends. scripts/to-migration-sql.ts adds the same statements, so Squawk sees them too.
 */
export async function setMigrationTimeouts(db: Kysely<unknown>): Promise<void> {
  await sql`SET LOCAL lock_timeout = '5s'`.execute(db);
  await sql`SET LOCAL statement_timeout = '60s'`.execute(db);
}

/** A migration failed, or the migrations folder holds something that isn't one. Nothing was applied. */
export class MigrationFailed extends Error {
  override readonly name = 'MigrationFailed';
  /** The migration (file name without extension) that failed, if the failure belongs to one. */
  readonly migration: string | undefined;

  constructor(message: string, migration: string | undefined, cause?: unknown) {
    super(message, { cause });
    this.migration = migration;
  }
}

/**
 * Applies every pending migration in `folder`, in one transaction: on failure nothing is applied.
 * Returns the names of the migrations it applied (none if the database was up to date).
 * Every file in the folder is a migration, named by its file name and applied in name order.
 *
 *   await migrate(db, join(import.meta.dirname, 'migrations'));
 *
 * Kysely keeps a table of the migrations that have run. Two packages that share a database each need their own, or each
 * would find the other's migrations in it and refuse to run. Pass `schema` to keep it in that schema, which is made if
 * it's missing; otherwise it's in `public`. Never change it later: the table would start empty, and every migration
 * would run again.
 *
 *   await migrate(db, join(import.meta.dirname, 'migrations'), { schema: 'gateway' });
 */
export async function migrate<DB>(
  db: Kysely<DB>,
  folder: string,
  { schema = 'public' }: { schema?: string } = {},
): Promise<Result<string[], MigrationFailed>> {
  const migrations = await readMigrations(folder);
  if (!migrations.ok) return migrations;

  const withTimeouts = Object.fromEntries(
    Object.entries(migrations.value).map(([name, migration]): [string, Migration] => [
      name,
      {
        up: async (tx) => {
          await setMigrationTimeouts(tx);
          await migration.up(tx);
        },
      },
    ]),
  );
  const migrator = new Migrator({
    db,
    provider: { getMigrations: () => Promise.resolve(withTimeouts) },
    // Always named. Without it, Kysely takes a table of this name in any schema for its own, then can't read it.
    migrationTableSchema: schema,
  });
  const { error, results = [] } = await migrator.migrateToLatest();
  if (error !== undefined) {
    const failed = results.find((r) => r.status === 'Error')?.migrationName;
    const message = `Migration ${failed ?? '(before any ran)'} failed`;
    return { ok: false, error: new MigrationFailed(message, failed, error) };
  }
  return { ok: true, value: results.map((r) => r.migrationName) };
}

/**
 * The migrations in `folder`, by name (the file name without its extension). A code file with no `up` function is an
 * error, because skipping it would hide that it never runs.
 */
export async function readMigrations(folder: string): Promise<Result<Record<string, Migration>, MigrationFailed>> {
  const notMigrations: string[] = [];
  const provider = new FileMigrationProvider({
    fs,
    path,
    migrationFolder: folder,
    import: (file) => import(pathToFileURL(file).href),
    onFileIgnored: (file, reason) => {
      if (reason === 'NotMigration') notMigrations.push(file);
    },
  });
  // A file in the folder that isn't a migration would be skipped silently, so refuse to run at all.
  const migrations = await provider.getMigrations();
  if (notMigrations.length > 0) {
    const message = `Not a migration (no exported up function): ${notMigrations.join(', ')}`;
    return { ok: false, error: new MigrationFailed(message, undefined) };
  }
  return { ok: true, value: migrations };
}
