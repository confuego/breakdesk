// Runs the gateway: `pnpm --filter @breakdesk/gateway start`. Settings come from the environment:
// - BUDGET_FILE: the budget file (budget.yaml in this package by default);
// - AGENTS_FILE: the agents and their token hashes (agents.ts). Required: there's no default, so a gateway can't
//   start with tokens nobody chose;
// - ANTHROPIC_API_KEY (required) and ANTHROPIC_API_URL: how the gateway calls Anthropic;
// - PORT: where to listen (8080 by default);
// - BUDGET_MONTHLY_USD, BUDGET_DAILY_USD: limits that replace the budget file's;
// - LOG_LEVEL, DEPLOYMENT_ENVIRONMENT: see log.ts.
import { type } from 'arktype';
import { fileURLToPath } from 'node:url';
import { createLogger } from './log.ts';
import { startGateway } from './server.ts';

const env = process.env;
const log = createLogger(env);

/** Logs why the gateway can't start, as the error object so its stack is kept, and stops. */
function stop(err: Error): never {
  log.fatal({ err }, err.message);
  process.exit(1);
}

const PortSchema = type('string.integer.parse').to('1 <= number.integer <= 65535');
const port = PortSchema(env['PORT'] ?? '8080');
if (port instanceof type.errors) stop(new Error(`PORT must be a port number from 1 to 65535: ${port.summary}`));

const agentsFile = env['AGENTS_FILE'];
if (agentsFile === undefined || agentsFile === '') stop(new Error('AGENTS_FILE must be set: see agents.ts'));

// A failure startGateway expects (a bad budget) comes back as a Result. Anything else, such as the port being taken,
// is thrown; it's caught here so it's logged as JSON like everything else, not printed as plain text.
const started = await startGateway({
  budgetFile: env['BUDGET_FILE'] ?? fileURLToPath(new URL('../budget.yaml', import.meta.url)),
  agentsFile,
  port,
  env,
  log,
}).catch((err: unknown) => stop(err instanceof Error ? err : new Error(String(err))));
if (started.isErr()) stop(started.error);
