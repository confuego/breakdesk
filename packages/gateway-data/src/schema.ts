// The gateway's tables as TypeScript types. Kysely checks every query against these at compile time. They're all in the
// `gateway` schema, which GatewayData adds to every query, so their names here leave it out.
// Keep them in step with src/migrations/; the acceptance tests run the real migrations, so a drift fails there.
import type { GeneratedAlways } from 'kysely';

/** One request Claude answered. Its columns are explained in src/migrations/001-requests.ts. */
export interface RequestsTable {
  request_id: GeneratedAlways<string>;
  agent: string;
  case_id: string;
  model: string;
  input_tokens: number;
  cache_write_5m_tokens: number;
  cache_write_1h_tokens: number;
  cache_read_tokens: number;
  output_tokens: number;
  cost_micros: number;
  /** A moment as ISO 8601 text, such as 2027-02-20T09:00:00Z. */
  requested_at: string;
}

export interface Database {
  requests: RequestsTable;
}
