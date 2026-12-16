// Runs a data package's migrations (e.g. packages/oms-data). Each data package keeps its own migrations and passes
// their folder here, so every package applies them the same way.
export { migrate, MigrationFailed } from './migrate.ts';
export type { Result } from './result.ts';
