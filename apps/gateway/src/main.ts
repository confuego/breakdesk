// Runs the gateway: `pnpm --filter @breakdesk/gateway start`. Settings come from the environment:
// - BUDGET_FILE: the budget file (budget.yaml in this package by default);
// - PORT: where to listen (8080 by default);
// - BUDGET_MONTHLY_USD, BUDGET_DAILY_USD: limits that replace the budget file's;
// - LOG_LEVEL, DEPLOYMENT_ENVIRONMENT: see log.ts.
import { fileURLToPath } from 'node:url';
import { createLogger } from './log.ts';
import { startGateway } from './server.ts';

const env = process.env;
const log = createLogger(env);
const started = await startGateway({
  budgetFile: env['BUDGET_FILE'] ?? fileURLToPath(new URL('../budget.yaml', import.meta.url)),
  port: Number(env['PORT'] ?? 8080),
  env,
  log,
});
if (started.isErr()) {
  log.fatal({ err: started.error }, started.error.message);
  process.exit(1);
}
