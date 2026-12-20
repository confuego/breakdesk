// Only features or scenarios tagged @postgres get a database: their own clone of the migrated template.
// Options, also as tags (documented in features/README.md):
//   @db-seed:<name>    load the shared seed src/seeds/<name>.seed.ts
//   @db-seed:./<name>  load <name>.seed.ts from the feature file's own folder
//   @db-role:<name>    after seeding, connect as this role from values.yaml postgres.roles (default: the owner)
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { inject } from 'vitest';
import { Before, After } from 'quickpickle';
import { GatewayData } from '@breakdesk/gateway-data';
import { OmsData } from '@breakdesk/oms-data';
import { BreakdeskWorld } from './world.ts';
import type { PostgresInfo } from './postgres.global-setup.ts';
import { OWNER, connectionConfig } from './test-postgres.ts';
import { Seed } from './seed.ts';

const sharedSeeds = fileURLToPath(new URL('./seeds/', import.meta.url));

Before('@postgres', async (world: unknown) => {
  if (!(world instanceof BreakdeskWorld)) throw new TypeError('Unexpected world');
  const postgres = inject('postgres');
  if (!postgres) throw new Error('Postgres was not started: no feature file is tagged @postgres');

  const name = `scenario_${randomUUID().replaceAll('-', '')}`;
  await withAdmin(postgres.adminUrl, (admin) =>
    admin.query(`CREATE DATABASE ${name} TEMPLATE ${postgres.templateDb} OWNER ${OWNER}`),
  );
  world.dbName = name;

  // Seeds write as the owner over TLS, like the deploy job will.
  world.oms = OmsData.connect(connectionConfig(postgres, OWNER, name));
  world.gatewayData = GatewayData.connect(connectionConfig(postgres, OWNER, name));
  for (const seed of tagValues(world, '@db-seed:')) {
    await world.seed(await loadSeed(seed, world.context.task.file.filepath));
  }

  const roles = tagValues(world, '@db-role:');
  if (roles.length > 1) throw new Error(`A scenario connects as one role, got ${roles.join(', ')}`);
  const [role] = roles;
  if (role !== undefined) {
    if (!postgres.roles.includes(role)) {
      throw new Error(`@db-role:${role} is not in values.yaml postgres.roles (${postgres.roles.join(', ')})`);
    }
    await Promise.all([world.oms.close(), world.gatewayData.close()]);
    world.oms = OmsData.connect(connectionConfig(postgres, role, name));
    world.gatewayData = GatewayData.connect(connectionConfig(postgres, role, name));
  }
});

After('@postgres', async (world: unknown) => {
  if (!(world instanceof BreakdeskWorld)) return;
  await Promise.all([world.oms?.close(), world.gatewayData?.close()]);
  const postgres = inject('postgres');
  const name = world.dbName;
  if (postgres === null || postgres === undefined || name === undefined || name === '') return;
  await withAdmin(postgres.adminUrl, (admin) => admin.query(`DROP DATABASE IF EXISTS ${name}`));
});

/** Values of every tag with this prefix: '@db-seed:' and tags [@db-seed:a, @db-seed:./b] → ['a', './b']. */
function tagValues(world: BreakdeskWorld, prefix: string): string[] {
  return world.info.tags.filter((t) => t.startsWith(prefix)).map((t) => t.slice(prefix.length));
}

async function loadSeed(name: string, featureFile: string): Promise<Seed> {
  const path = name.startsWith('./')
    ? join(dirname(featureFile), `${name.slice(2)}.seed.ts`)
    : join(sharedSeeds, `${name}.seed.ts`);
  const module: unknown = await import(path);
  if (typeof module === 'object' && module !== null && 'default' in module && module.default instanceof Seed) {
    return module.default;
  }
  throw new Error(`${path} must \`export default defineSeed(...)\``);
}

async function withAdmin(url: PostgresInfo['adminUrl'], fn: (c: Client) => Promise<unknown>): Promise<void> {
  const admin = new Client({ connectionString: url });
  await admin.connect();
  try {
    await fn(admin);
  } finally {
    await admin.end();
  }
}
