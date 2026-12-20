import type { ColumnType, Selectable } from 'kysely';

/**
 * A generated table type with some columns replaced by stricter ones that we write by hand, such as
 * `GeneratedAlways<number>` for an ID that Postgres picks. kysely-codegen marks such an ID only as optional, so code that
 * sets it would compile and then fail when it runs.
 *
 * It doesn't compile if a stricter column doesn't exist in the table, or reads as a different type:
 *
 *   Narrow<Allocations, { allocation_id: GeneratedAlways<number> }>   // compiles
 *   Narrow<Allocations, { allocation_idd: GeneratedAlways<number> }>  // error: no such column
 *   Narrow<Allocations, { allocation_id: GeneratedAlways<string> }>   // error: it reads as a number
 */
export type Narrow<
  Table,
  Stricter extends {
    [C in keyof Stricter]: C extends keyof Selectable<Table>
      ? ColumnType<Selectable<Table>[C], unknown, unknown>
      : never;
  },
> = Omit<Table, keyof Stricter> & Stricter;
