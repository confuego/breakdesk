// Starts ONE Postgres container per test run, only if some feature is tagged @postgres,
// and builds a migrated template database. Each @postgres scenario then clones the
// template (see postgres.hooks.ts), so scenarios never share data and can run in parallel.
//
// The container is set up to match the CloudNativePG cluster (infra/charts/breakdesk),
// so tests can't pass on something the cluster would refuse:
//   - same image (read from the chart's values.yaml) and the same builtin C.UTF-8 locale
//   - the app connects as a NON-superuser that owns its database (CloudNativePG's default)
//   - the extra roles in values.yaml (postgres.roles) exist with the same memberships
//   - the vector extension is created by an admin step, as postInitApplicationSQL does
//   - connections use TLS
import { appendFile, glob, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { type } from 'arktype';
import { Client, type ClientConfig } from 'pg';
import { parse } from 'yaml';
import type { TestProject } from 'vitest/node';
import { GatewayData } from '@breakdesk/gateway-data';
import { OmsData } from '@breakdesk/oms-data';

const workspaceRoot = fileURLToPath(new URL('../../../', import.meta.url));
const TEMPLATE_DB = 'breakdesk_template';
/** The database owner, as CloudNativePG creates it (values.yaml postgres.owner). */
export const OWNER = 'breakdesk';
/** Every test role shares this password. The container only lives for one test run. */
const PASSWORD = 'breakdesk-test-only';

export interface PostgresInfo {
  image: string;
  adminUrl: string;
  host: string;
  port: number;
  /** Roles a scenario may connect as with @db-role:<name>, from values.yaml. */
  roles: string[];
  templateDb: string;
  startMs: number;
}

declare module 'vitest' {
  export interface ProvidedContext {
    /** null when no feature asked for a database. */
    postgres: PostgresInfo | null;
  }
}

let container: StartedPostgreSqlContainer | undefined;

export default async function setup(project: TestProject) {
  if (!(await anyFeatureTagged('@postgres'))) {
    project.provide('postgres', null);
    // nothing started, nothing to stop
    return async () => {};
  }

  const values = await chartValues();
  const image = process.env.POSTGRES_IMAGE ?? values.postgres.image;
  const started = performance.now();
  container = await new PostgreSqlContainer(image)
    .withEnvironment({ POSTGRES_INITDB_ARGS: '--encoding=UTF8 --locale-provider=builtin --builtin-locale=C.UTF-8' })
    .withCommand([
      'postgres',
      '-c',
      'ssl=on',
      '-c',
      'ssl_cert_file=/etc/ssl/certs/ssl-cert-snakeoil.pem',
      '-c',
      'ssl_key_file=/etc/ssl/private/ssl-cert-snakeoil.key',
    ])
    .start();
  const startMs = Math.round(performance.now() - started);
  const server = { host: container.getHost(), port: container.getPort() };

  // superuser: only for setup and cloning
  const adminUrl = container.getConnectionUri();
  await withClient({ connectionString: adminUrl }, async (admin) => {
    await admin.query(`CREATE ROLE ${OWNER} LOGIN PASSWORD '${PASSWORD}' NOSUPERUSER NOCREATEDB NOCREATEROLE`);
    for (const role of values.postgres.roles) {
      await admin.query(`CREATE ROLE ${role.name} LOGIN PASSWORD '${PASSWORD}' NOSUPERUSER NOCREATEDB NOCREATEROLE`);
      for (const member of role.inRoles ?? []) await admin.query(`GRANT ${member} TO ${role.name}`);
    }
    await admin.query(`CREATE DATABASE ${TEMPLATE_DB} OWNER ${OWNER}`);
  });
  await withClient({ connectionString: withDatabase(adminUrl, TEMPLATE_DB) }, async (admin) => {
    await admin.query('CREATE EXTENSION IF NOT EXISTS vector');
  });

  // Migrations run as the owner, exactly as they will in the cluster.
  await withClient(connectionConfig(server, OWNER, TEMPLATE_DB), assertMatchesCluster);
  // The gateway's go first because that's the order that once failed: without a schema of its own named, each package
  // could mistake the other's table of migrations for its own. In a new cluster either can run first.
  for (const DataPackage of [GatewayData, OmsData]) {
    const data = DataPackage.connect(connectionConfig(server, OWNER, TEMPLATE_DB));
    const migrated = await data.migrate();
    await data.close();
    // Global setup can only stop the test run by throwing: Vitest then reports the message and runs nothing.
    if (!migrated.ok) {
      throw new Error(`Test database setup failed. ${migrated.error.message}`, { cause: migrated.error });
    }
  }

  const roles = values.postgres.roles.map((r) => r.name);
  project.provide('postgres', { image, adminUrl, ...server, roles, templateDb: TEMPLATE_DB, startMs });
  // The Testcontainers trial (packages/acceptance-tests/scripts/testcontainers-trial.mjs) collects start times here.
  const timingsFile = process.env.TRIAL_TIMINGS_FILE;
  if (timingsFile !== undefined && timingsFile !== '') await appendFile(timingsFile, `${startMs}\n`);

  return async () => {
    await container?.stop();
  };
}

/** A Postgres identifier we can safely put into SQL: role names come from a file. */
const identifier = type(/^[a-z_][a-z0-9_]*$/u);

/** The part of the chart's values the tests rely on. Validated, so a renamed key fails with a clear message. */
const ChartValuesSchema = type({
  postgres: {
    image: 'string > 0',
    'roles?': type({ name: identifier, 'inRoles?': identifier.array() }).array(),
  },
}).pipe((v) => ({ postgres: { image: v.postgres.image, roles: v.postgres.roles ?? [] } }));

async function chartValues(): Promise<typeof ChartValuesSchema.infer> {
  const values = ChartValuesSchema(parse(await readFile(`${workspaceRoot}infra/charts/breakdesk/values.yaml`, 'utf8')));
  if (values instanceof type.errors) throw new TypeError(`infra/charts/breakdesk/values.yaml: ${values.summary}`);
  return values;
}

async function anyFeatureTagged(tag: string): Promise<boolean> {
  for await (const file of glob('features/**/*.feature', { cwd: workspaceRoot })) {
    const text = await readFile(`${workspaceRoot}${file}`, 'utf8');
    if (new RegExp(`(^|\\s)${tag}(\\s|$)`, 'mu').test(text)) return true;
  }
  return false;
}

/** Fails fast if the test database stops matching the cluster's rules. */
async function assertMatchesCluster(client: Client): Promise<void> {
  const { rows } = await client.query<{ rolsuper: boolean; ssl: boolean }>(
    'SELECT rolsuper, (SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()) AS ssl FROM pg_roles WHERE rolname = current_user',
  );
  const row = rows[0];
  if (!row || row.rolsuper || !row.ssl) {
    throw new Error(`Test database no longer matches the cluster: ${JSON.stringify(row)}`);
  }
}

/** Connection settings for a role. TLS is required; the test certificate is self-signed. */
export function connectionConfig(server: { host: string; port: number }, user: string, database: string): ClientConfig {
  return { ...server, user, password: PASSWORD, database, ssl: { rejectUnauthorized: false } };
}

export function withDatabase(url: string, db: string): string {
  const u = new URL(url);
  u.pathname = `/${db}`;
  return u.toString();
}

async function withClient<T>(config: ClientConfig, fn: (c: Client) => Promise<T>): Promise<T> {
  const client = new Client(config);
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}
