// Runs the business .feature files in /features through QuickPickle, and measures how much of the
// product code those scenarios exercise.
import { defineConfig } from 'vitest/config';
import { quickpickle } from 'quickpickle';
import { globSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const workspaceRoot = fileURLToPath(new URL('../../', import.meta.url));
const here = 'packages/acceptance-tests/src';

export default defineConfig({
  plugins: [quickpickle()],
  // Feature files (repo root) and step files (this package) must share ONE QuickPickle instance,
  // or steps register in a copy the features never see.
  resolve: { dedupe: ['quickpickle', 'vitest'] },
  test: {
    root: workspaceRoot,
    include: ['features/**/*.feature'],
    globalSetup: [`${here}/postgres.global-setup.ts`],
    setupFiles: [
      `${here}/steps.ts`,
      `${here}/parameter-types.ts`,
      `${here}/postgres.hooks.ts`,
      `${here}/gateway.hooks.ts`,
      // Every step file, grouped by domain. Adding a file is enough to use its steps.
      ...globSync(`${here}/steps/*.steps.ts`, { cwd: workspaceRoot }).toSorted(),
    ],
    hookTimeout: 60_000, // first image pull can be slow; the trial measures warm starts
    coverage: {
      provider: 'v8',
      // Product code only: every package and app except this one. Uncovered files count as 0%.
      include: ['packages/*/src/**/*.ts', 'apps/*/src/**/*.ts'],
      exclude: [
        'packages/acceptance-tests/**',
        // Developer tooling, tested by hand rather than by business scenarios (AGENTS.md, "Tests").
        'packages/pr-feedback/**',
        // Migrations run once in global setup, outside the measured test workers. If one breaks, every scenario fails.
        'packages/*/src/migrate.ts',
        'packages/*/src/migrations/**',
        // A program's entry point starts a server that keeps running, and exits the process if it can't start. It
        // only wires settings into code the scenarios run in the test process (e.g. apps/gateway's startGateway).
        'apps/*/src/main.ts',
      ],
      reportsDirectory: 'coverage',
      reporter: ['text', 'json-summary'],
      // CI fails if the business scenarios leave more than 20% of product code unexercised.
      thresholds: { lines: 80, functions: 80, branches: 80, statements: 80 },
    },
  },
});
