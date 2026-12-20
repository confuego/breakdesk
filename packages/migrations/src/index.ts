// Shared by the data packages (e.g. packages/oms-data). migrate() runs a data package's migrations: each data package
// keeps its own and passes their folder here, so every package applies them the same way. Narrow tightens the table
// types kysely-codegen writes.
export { migrate, MigrationFailed } from './migrate.ts';
export type { Result } from './result.ts';
export type { Narrow } from './narrow.ts';
