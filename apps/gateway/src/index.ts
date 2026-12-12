// The gateway every Claude call goes through (ADR 0007). Tests start it in-process with startGateway; in the
// cluster it runs as main.ts.
export { startGateway, type Gateway, type StartOptions } from './server.ts';
export { createLogger, type Logger } from './log.ts';
export type { Budget } from './budget.ts';
export { BudgetFileUnreadable, BudgetInvalid } from './errors.ts';
