// The gateway's tables as TypeScript types. Kysely checks every query against these at compile time. They're all in the
// `gateway` schema, which GatewayData adds to every query, so their names here leave it out.
// Keep them in step with src/migrations/; the acceptance tests run the real migrations, so a drift fails there.
import type { ColumnType, GeneratedAlways } from 'kysely';

/** How far a request has got. Each one is explained in src/migrations/002-request-status.ts. */
export type RequestStatus = 'started' | 'finished' | 'api_rejected' | 'api_failed' | 'gateway_stopped';

/**
 * Empty when the request is saved, and set when it ends. ColumnType's three types are for reading, adding and updating
 * a row. `never` for adding means TypeScript refuses code that sets the column when the request is saved.
 */
type SetAtEnd<T> = ColumnType<T | null, never, T>;

/** One request to Claude. Its columns are explained in src/migrations/. */
export interface RequestsTable {
  request_id: GeneratedAlways<string>;
  agent: string;
  case_id: string;
  model: string;
  /** Always 'started' at first, so it can't be set when the request is saved. */
  status: ColumnType<RequestStatus, never, RequestStatus>;
  claude_request_id: SetAtEnd<string>;
  input_tokens: SetAtEnd<number>;
  cache_write_5m_tokens: SetAtEnd<number>;
  cache_write_1h_tokens: SetAtEnd<number>;
  cache_read_tokens: SetAtEnd<number>;
  output_tokens: SetAtEnd<number>;
  cost_micros: number;
  /** A moment as ISO 8601 text, such as 2027-02-20T09:00:00Z. */
  requested_at: string;
}

export interface Database {
  requests: RequestsTable;
}
