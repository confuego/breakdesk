// Starts ONE Postgres container per test run, only if some feature is tagged @postgres,
// and builds a migrated template database (see test-postgres.ts). Each @postgres scenario then clones the
// template (see postgres.hooks.ts), so scenarios never share data and can run in parallel.
import { appendFile, glob, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { TestProject } from 'vitest/node';
import { startTestPostgres, type TestPostgres } from './test-postgres.ts';

const workspaceRoot = fileURLToPath(new URL('../../../', import.meta.url));

export type PostgresInfo = Omit<TestPostgres, 'container'>;

declare module 'vitest' {
  export interface ProvidedContext {
    /** null when no feature asked for a database. */
    postgres: PostgresInfo | null;
  }
}

export default async function setup(project: TestProject) {
  if (!(await anyFeatureTagged('@postgres'))) {
    project.provide('postgres', null);
    // nothing started, nothing to stop
    return async () => {};
  }

  // Global setup can only stop the test run by throwing: Vitest then reports the message and runs nothing.
  const { container, ...postgres } = await startTestPostgres();
  project.provide('postgres', postgres);
  // The Testcontainers trial (packages/acceptance-tests/scripts/testcontainers-trial.mjs) collects start times here.
  const timingsFile = process.env.TRIAL_TIMINGS_FILE;
  if (timingsFile !== undefined && timingsFile !== '') await appendFile(timingsFile, `${postgres.startMs}\n`);

  return async () => {
    await container.stop();
  };
}

async function anyFeatureTagged(tag: string): Promise<boolean> {
  for await (const file of glob('features/**/*.feature', { cwd: workspaceRoot })) {
    const text = await readFile(`${workspaceRoot}${file}`, 'utf8');
    if (new RegExp(`(^|\\s)${tag}(\\s|$)`, 'mu').test(text)) return true;
  }
  return false;
}
