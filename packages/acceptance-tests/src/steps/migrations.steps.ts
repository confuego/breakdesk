// Steps about running migrations on a database that isn't up to date. Each scenario's database starts out fully
// migrated, so they first take the gateway's tables away again. They use the gateway's own migrations, because it has
// more than one.
import { readdir } from 'node:fs/promises';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type } from 'arktype';
import { Client } from 'pg';
import { expect, inject } from 'vitest';
import { withDatabase } from '../postgres.global-setup.ts';
import { Given, Then, When } from '../steps.ts';
import type { BreakdeskWorld } from '../world.ts';

const migrationsFolder = fileURLToPath(new URL('../../../gateway-data/src/migrations/', import.meta.url));

/** A migration that's in no folder, as if a newer version of the gateway had brought it. */
const NEWER_MIGRATION = '999-from-a-newer-version';

const NamesSchema = type({ name: 'string' }).array();

/** The names of the gateway's migrations, in the order they run. */
async function migrationNames(): Promise<string[]> {
  const files = await readdir(migrationsFolder);
  return files.map((file) => basename(file, '.ts')).toSorted();
}

/** Runs SQL in the scenario's own database as Postgres's administrator, and returns the rows. */
async function asAdmin({ dbName }: BreakdeskWorld, sql: string): Promise<unknown[]> {
  const postgres = inject('postgres');
  if (!postgres || dbName === undefined) throw new Error('No database: tag the feature @postgres');
  const client = new Client({ connectionString: withDatabase(postgres.adminUrl, dbName) });
  await client.connect();
  try {
    return (await client.query<Record<string, unknown>>(sql)).rows;
  } finally {
    await client.end();
  }
}

/** The migrations the database says it has had, from the table Kysely keeps. */
async function appliedMigrations(world: BreakdeskWorld): Promise<string[]> {
  const rows = await asAdmin(world, 'SELECT name FROM gateway.kysely_migration ORDER BY name');
  return NamesSchema.assert(rows).map(({ name }) => name);
}

async function runMigrations(world: BreakdeskWorld): Promise<void> {
  world.migrationRun = await world.requireGatewayData().migrate();
}

Given('a database the gateway has never used', async (world) => {
  await asAdmin(world, 'DROP SCHEMA gateway CASCADE');
});

// Postgres runs an event trigger after every ALTER TABLE in this database. The gateway's first migration only creates
// its table, and the second alters it, so the second is the one that fails.
Given("the database refuses changes to the gateway's tables once they exist", async (world) => {
  await asAdmin(
    world,
    `CREATE FUNCTION public.refuse_change() RETURNS event_trigger LANGUAGE plpgsql AS $$
       BEGIN RAISE EXCEPTION 'no changes to tables'; END $$;
     CREATE EVENT TRIGGER refuse_change ON ddl_command_end WHEN TAG IN ('ALTER TABLE')
       EXECUTE FUNCTION public.refuse_change()`,
  );
});

Given("a newer version has added a migration that this one doesn't have", async (world) => {
  await asAdmin(
    world,
    `INSERT INTO gateway.kysely_migration (name, timestamp) VALUES ('${NEWER_MIGRATION}', '2099-01-01T00:00:00.000Z')`,
  );
});

When("the database accepts changes to the gateway's tables again", async (world) => {
  await asAdmin(world, 'DROP EVENT TRIGGER refuse_change');
});

When("the gateway's migrations run", runMigrations);
Given("the gateway's migrations have run", runMigrations);

Then('the second migration has failed', async (world) => {
  const [, second] = await migrationNames();
  expect(world.requireMigrationFailure().migration).toBe(second);
});

Then('only the first migration has been applied', async (world) => {
  const [first] = await migrationNames();
  expect(await appliedMigrations(world)).toEqual([first]);
});

Then('the platform owner is told which migration failed and which one was kept', async (world) => {
  const [first, second] = await migrationNames();
  expect(world.requireMigrationFailure().message).toBe(
    `Migration ${second} failed. Applied before it, and kept: ${first}`,
  );
});

Then('that run has applied every migration except the first', async (world) => {
  const all = await migrationNames();
  expect(world.migrationRun).toEqual({ ok: true, value: all.slice(1) });
  expect(await appliedMigrations(world)).toEqual(all);
});

Then('running the migrations once more applies nothing', async (world) => {
  await runMigrations(world);
  expect(world.migrationRun).toEqual({ ok: true, value: [] });
});

Then("the run fails, and says which migration this version doesn't have", (world) => {
  const { cause } = world.requireMigrationFailure();
  expect(String(cause)).toContain(`${NEWER_MIGRATION} is missing`);
});
