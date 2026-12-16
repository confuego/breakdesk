// Data access for the mock OMS. Servers (the MCP server, the API) connect with OmsData and call its
// repositories; they never write SQL. Schema types, migrations and queries all live in this package.
export { OmsData } from './oms-data.ts';
export { MigrationFailed, type Result } from '@breakdesk/migrations';
export type { Order, NewOrder } from './repositories/order-repository.ts';
export type { AllocationSummary, NewAllocation, RejectedAllocation } from './repositories/allocation-repository.ts';
export type { Side, AllocationStatus } from './schema.ts';
