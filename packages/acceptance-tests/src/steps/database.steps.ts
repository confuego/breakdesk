// Steps about the shape of the database itself, rather than what's in it.
import { type } from 'arktype';
import { Client } from 'pg';
import { expect, inject } from 'vitest';
import { OWNER, connectionConfig } from '../postgres.global-setup.ts';
import { Then } from '../steps.ts';
import type { BreakdeskWorld } from '../world.ts';

const ColumnsSchema = type({
  name: 'string',
  type: 'string',
  precision: 'number | null',
  canBeEmpty: 'boolean',
  default: 'string | null',
}).array();

/**
 * Every column in the database's own tables, from Postgres's standard views. `type` is the type's full name, such as
 * "timestamp with time zone" for a timestamptz. `precision` is how many digits of a second a time keeps: 6, unless the
 * column rounds it, as timestamptz(0) does.
 */
const COLUMNS = `
  SELECT table_name || '.' || column_name AS name,
         data_type AS type,
         datetime_precision AS precision,
         is_nullable = 'YES' AS "canBeEmpty",
         column_default AS default
    FROM information_schema.columns
    JOIN information_schema.tables USING (table_schema, table_name)
   WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema')`;

/** Every type that holds a day or a time, by the names the view uses. */
const TIME_TYPES = new Set([
  'date',
  'time with time zone',
  'time without time zone',
  'timestamp with time zone',
  'timestamp without time zone',
]);

/** Reads every column in the scenario's own database. */
async function readColumns({ dbName }: BreakdeskWorld): Promise<typeof ColumnsSchema.infer> {
  const postgres = inject('postgres');
  if (!postgres || dbName === undefined) throw new Error('No database: tag the feature @postgres');
  const client = new Client(connectionConfig(postgres, OWNER, dbName));
  await client.connect();
  try {
    return ColumnsSchema.assert((await client.query(COLUMNS)).rows);
  } finally {
    await client.end();
  }
}

// A plain `date` is allowed: a day, such as a settlement date, isn't a moment. It still can't fill itself in.
Then('every time column in the database is a timestamptz that the program must fill in', async (world) => {
  const columns = await readColumns(world);
  expect(columns, 'The database has no tables, so there was nothing to check').not.toEqual([]);

  const problems = columns
    .filter((column) => TIME_TYPES.has(column.type))
    .flatMap((column) => [
      ...(column.type === 'timestamp with time zone' || column.type === 'date'
        ? []
        : [`${column.name} is a ${column.type}, not a timestamptz`]),
      ...(column.type === 'timestamp with time zone' && column.precision !== 6
        ? [`${column.name} rounds its times`]
        : []),
      ...(column.canBeEmpty ? [`${column.name} can be left empty`] : []),
      ...(column.default === null ? [] : [`${column.name} fills itself in with ${column.default}`]),
    ]);
  expect(problems, 'See "Times in the database" in AGENTS.md').toEqual([]);
});
