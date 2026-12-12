// The gateway every Claude call goes through (ADR 0007). Tests start it in the test process with startGateway.
// Run as a program, it starts from main.ts.
export { startGateway, type Gateway, type StartOptions } from './server.ts';
export { createLogger, type Logger } from './log.ts';
export type { Budget } from './budget.ts';
export { BudgetFileUnreadable, BudgetInvalid } from './errors.ts';
