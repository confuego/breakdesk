// Checks this branch's migrations against main's, so production never meets a migration it can't apply.
// Migrations are forward-only (docs/adr/0002-forward-only-migrations.md), which means:
//
//   1. A migration on main is never edited, renamed or deleted: production has already run it,
//      and Kysely never runs a migration twice, so the edit would only reach fresh databases.
//      Moving the folder they're in counts too.
//   2. A new migration's name sorts after every migration on main. Kysely refuses to run a migration
//      that sorts before one it already ran, so a PR that falls behind would fail its deploy.
//      Rebase and renumber instead.
//   3. A new migration sits directly in its folder, with a name like 002-add-notes.ts. Kysely never runs one in a
//      subfolder, and one with characters such as [ or é in its name could get past Squawk unchecked.
//   4. A new migration passes Squawk (.squawk.toml), which flags changes that lock busy tables, lose data
//      or break the running app. Its SQL comes from packages/migrations/scripts/to-migration-sql.ts.
//
//   node .github/scripts/check-migrations.mjs origin/main
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { glob } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, matchesGlob, relative } from 'node:path';
import { DiffNameStatus, simpleGit } from 'simple-git';

// Each data package keeps its migrations in one folder; Kysely runs every file in it, in name order.
const MIGRATION_FOLDERS = 'packages/*-data/src/migrations';

/**
 * A new migration's path inside its folder: a number of three digits, then lowercase words joined by dashes. It's
 * checked against the path, not only the file's name: `drafts/003-drop-symbol.ts` has a good name, but the `drafts/`
 * in front means it doesn't match.
 */
const MIGRATION_NAME = /^\d{3}-[a-z0-9]+(?:-[a-z0-9]+)*\.ts$/u;

const base = process.argv[2];
if (!base) throw new Error('usage: check-migrations.mjs <base-ref>');

const git = simpleGit();
const problems = [];
let added = 0;

for (const folder of await migrationFolders()) {
  const latestOnMain = (await migrationsOnMain(folder)).toSorted().at(-1);
  const { files } = await git.diffSummary(['--name-status', base, '--', folder]);
  const newMigrations = [];

  for (const { file, status } of files) {
    const name = basename(file, '.ts');
    if (status !== DiffNameStatus.ADDED) {
      problems.push(`${file} is on main and was changed (${status}). Add a new migration instead.`);
    } else if (!MIGRATION_NAME.test(relative(folder, file))) {
      problems.push(`${file} must be directly in ${folder}, with a name like 002-add-notes.ts.`);
    } else if (latestOnMain !== undefined && name <= latestOnMain) {
      problems.push(`${file} sorts before ${latestOnMain}.ts, which main already has. Rename it to come after.`);
    } else {
      newMigrations.push(name);
    }
  }

  if (newMigrations.length > 0 && !squawkPasses(folder, newMigrations)) {
    problems.push(`Squawk found problems in ${newMigrations.join(', ')} (above).`);
  }
  added += newMigrations.length;
}

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`Migrations OK: ${added} new, all passing Squawk; none on main changed.`);

/**
 * The migration folders on main and on this branch. Main's are included because a folder this branch moved or deleted
 * is only there, and every migration in it needs refusing.
 */
async function migrationFolders() {
  const filesOnMain = (await git.raw(['ls-tree', '-r', '-z', '--name-only', base])).split('\0');
  const onMain = filesOnMain.map((file) => dirname(file)).filter((folder) => matchesGlob(folder, MIGRATION_FOLDERS));
  return new Set([...onMain, ...(await Array.fromAsync(glob(MIGRATION_FOLDERS)))]);
}

/**
 * Names of the migrations in this folder on main; none if the package is new in this PR. They're without `.ts`, as in
 * Kysely, because it changes the order: Kysely runs `002-a` before `002-a-b`, but `002-a-b.ts` sorts before `002-a.ts`.
 */
async function migrationsOnMain(folder) {
  const listing = await git.raw(['ls-tree', '--name-only', `${base}:${folder}`]).catch(() => '');
  return listing
    .split('\n')
    .filter((file) => file.endsWith('.ts'))
    .map((file) => basename(file, '.ts'));
}

/** Writes the package's migrations as SQL, and runs Squawk on the new ones. Squawk prints what it finds. */
function squawkPasses(folder, names) {
  const sqlDir = mkdtempSync(join(tmpdir(), 'migration-sql-'));
  execFileSync('node', ['packages/migrations/scripts/to-migration-sql.ts', folder, sqlDir], { stdio: 'inherit' });
  try {
    execFileSync(
      'squawk',
      names.map((name) => join(sqlDir, `${name}.sql`)),
      { stdio: 'inherit' },
    );
    return true;
  } catch {
    return false; // Squawk exits non-zero when it reports a problem
  }
}
