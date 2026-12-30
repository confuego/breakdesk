// Writes each data package's table types from a database that has only our migrations applied
// (docs/adr/0009-generated-database-types.md). It starts the same throwaway Postgres container as the tests, so it
// needs no secret and never connects to a shared database. Docker must already be running. Testcontainers, the
// library that starts the container, stops with an error if it can't find Docker. It never starts Docker itself.
//
//   pnpm --filter @breakdesk/acceptance-tests table-types            # write the files
//   pnpm --filter @breakdesk/acceptance-tests table-types --verify   # fail if a file is out of date (CI runs this)
import { join } from 'node:path';
import { Command } from 'commander';
import { Cli } from 'kysely-codegen';
import { startTestPostgres, withDatabase } from '../src/test-postgres.ts';

const workspaceRoot = join(import.meta.dirname, '../../..');

/** One data package's generated file, and what its connection returns for each kind of column. */
interface TablesFile {
  /** From the repo's root. */
  outFile: string;
  /** The Postgres schema its tables are in. */
  schema: string;
  /**
   * The TypeScript type for a Postgres type, where the package's connection doesn't return pg's default. Keep it in step
   * with the connection's type parsers: kysely-codegen can't see them.
   */
  typeMapping: Record<string, string>;
}

const files: TablesFile[] = [
  // OmsData.connect reads a bigint (int8) as a number.
  { outFile: 'packages/oms-data/src/tables.generated.ts', schema: 'public', typeMapping: { int8: 'number' } },
  // GatewayData.connect reads a bigint as a number, as OmsData does, and a timestamptz as a Temporal.Instant. A time
  // is still written as text: pg doesn't know an Instant, and sends it as JSON, the text in quote marks. Postgres
  // happens to read that, but nothing promises it.
  {
    outFile: 'packages/gateway-data/src/tables.generated.ts',
    schema: 'gateway',
    typeMapping: { int8: 'number', timestamptz: 'ColumnType<Temporal.Instant, string, string>' },
  },
];

const { verify } = new Command()
  .description("Write each data package's table types from a freshly migrated throwaway database.")
  .option('--verify', 'write nothing, and fail if a file differs from what would be written', false)
  .parse()
  .opts<{ verify: boolean }>();

const postgres = await startTestPostgres();
try {
  const url = withDatabase(postgres.adminUrl, postgres.templateDb);
  for (const file of files) {
    // Throws when --verify finds a difference, after logging it.
    await new Cli().generate({
      url,
      dialect: 'postgres',
      outFile: join(workspaceRoot, file.outFile),
      defaultSchemas: [file.schema],
      // Only this schema's tables, and not Kysely's own tables that record which migrations ran.
      includePattern: `${file.schema}.*`,
      excludePattern: `${file.schema}.kysely_migration*`,
      typeMapping: file.typeMapping,
      verify,
      logLevel: 'info',
    });
  }
} finally {
  await postgres.container.stop();
}
