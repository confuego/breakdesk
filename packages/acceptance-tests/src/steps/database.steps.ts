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
  required: 'boolean',
  default: 'string | null',
}).array();

/** Every column in the database's own tables, with its type in full: "timestamp with time zone" is a timestamptz. */
const COLUMNS = `
  SELECT format('%s.%s', a.attrelid::regclass, a.attname) AS name,
         format_type(a.atttypid, a.atttypmod) AS type,
         a.attnotnull AS required,
         pg_get_expr(d.adbin, d.adrelid) AS default
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid AND c.relkind IN ('r', 'p')
    JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
   WHERE a.attnum > 0 AND NOT a.attisdropped`;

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
    .filter((column) => /^(?:date|time)/u.test(column.type))
    .flatMap((column) => [
      ...(column.type === 'timestamp with time zone' || column.type === 'date'
        ? []
        : [`${column.name} is a ${column.type}, not a timestamptz`]),
      ...(column.required ? [] : [`${column.name} can be left empty`]),
      ...(column.default === null ? [] : [`${column.name} fills itself in with ${column.default}`]),
    ]);
  expect(problems, 'See "Times in the database" in AGENTS.md').toEqual([]);
});
