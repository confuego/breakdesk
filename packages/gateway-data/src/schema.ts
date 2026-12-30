// The gateway's tables as TypeScript types. Kysely checks every query against these at compile time. They're all in the
// `gateway` schema, which GatewayData adds to every query, so their names here leave it out.
// tables.generated.ts holds the types kysely-codegen writes from the migrated tables
// (`pnpm --filter @breakdesk/acceptance-tests table-types`); CI fails when it's out of date. This file adds only what the
// generated types can't say (docs/adr/0009-generated-database-types.md).
import type { ColumnType, GeneratedAlways } from 'kysely';
import type { Narrow } from '@breakdesk/migrations';
import type { Requests, RequestStatus } from './tables.generated.ts';

/** How far a request has got. Each one is explained in src/migrations/002-request-status.ts. */
export type { RequestStatus } from './tables.generated.ts';

/**
 * A column that's filled in when the request ends, not when it's first saved. Kysely's ColumnType takes three types:
 * what reading the column gives back, what adding a row may set it to, and what updating a row may set it to. `never`
 * for adding means code that sets the column when the row is added doesn't compile:
 *
 *   insertInto('requests').values({ output_tokens: 5, ... })  // refused
 *   updateTable('requests').set({ output_tokens: 5 })         // accepted
 */
type SetAtEnd<Read, Update> = ColumnType<Read, never, Update>;

/**
 * A token count. It's 0 until the request is finished, so only a finished request's count is real. It reads as text:
 * it's a bigint, and pg reads a bigint as text so that it's never rounded.
 */
type TokenCount = SetAtEnd<string, number>;

/**
 * One request to Claude. Its columns are explained in src/migrations/. `requested_at` reads as the text Postgres writes
 * for a time, such as 2027-02-20 09:00:00+00, which `Temporal.Instant.from` accepts.
 */
export type RequestsTable = Narrow<
  Requests,
  {
    /** Postgres picks it, and refuses a row that sets one. */
    request_id: GeneratedAlways<string>;
    /** Always 'started' at first, so it can't be set when the request is saved. */
    status: ColumnType<RequestStatus, never, RequestStatus>;
    /** Empty if Claude never sent one. */
    claude_request_id: SetAtEnd<string | null, string>;
    input_tokens: TokenCount;
    cache_write_5m_tokens: TokenCount;
    cache_write_1h_tokens: TokenCount;
    cache_read_tokens: TokenCount;
    output_tokens: TokenCount;
    /** In millionths of a dollar. Written as a number, and read as text like the token counts. */
    cost_micros: ColumnType<string, number, number>;
  }
>;

export interface Database {
  requests: RequestsTable;
}
