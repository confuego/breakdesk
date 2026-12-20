import type { ColumnType, InsertType, SelectType, UpdateType } from 'kysely';

/**
 * A generated table type with some columns replaced by stricter ones that we write by hand, such as
 * `GeneratedAlways<number>` for an ID that Postgres picks. kysely-codegen marks such an ID only as optional, so code that
 * sets it would compile and then fail when it runs.
 *
 * A stricter column reads as exactly the generated type, and accepts no value on insert or update that the generated
 * one doesn't. So it can only take away what code may write. It doesn't compile otherwise:
 *
 *   Narrow<Allocations, { allocation_id: GeneratedAlways<number> }>           // compiles
 *   Narrow<Allocations, { allocation_idd: GeneratedAlways<number> }>          // error: no such column
 *   Narrow<Allocations, { allocation_id: GeneratedAlways<string> }>           // error: it reads as a number
 *   Narrow<Orders, { side: ColumnType<Side, string, string> }>                // error: it would accept any string
 *   Narrow<Orders, { side: ColumnType<'BUY', Side, Side> }>                   // error: it can read as 'SELL' too
 *
 * It can't refuse `never` or `any`, because both pass any type check. oxlint refuses `any` written in schema.ts, and a
 * reviewer looks for `never` there.
 */
export type Narrow<
  Table,
  Stricter extends {
    [C in keyof Stricter]: C extends keyof Table
      ? SameType<SelectType<Stricter[C]>, SelectType<Table[C]>> extends true
        ? ColumnType<SelectType<Table[C]>, InsertType<Table[C]>, UpdateType<Table[C]>>
        : never
      : never;
  },
> = Omit<Table, keyof Stricter> & Stricter;

/** True when each type is assignable to the other. The brackets stop TypeScript checking a union one member at a time. */
type SameType<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
