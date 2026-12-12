// The gateway's HTTP server. Routes so far:
// - GET /ready: 200 once the gateway takes calls. Once it's deployed, Kubernetes asks this before sending it calls.
// - GET /budget: the limits in force, in micros (millionths of a dollar).
import { Result } from 'better-result';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { readBudget, type Budget } from './budget.ts';
import type { BudgetFileUnreadable, BudgetInvalid } from './errors.ts';
import type { Logger } from './log.ts';

export type Gateway = Readonly<{
  /** Where it listens, e.g. http://localhost:8080. */
  url: string;
  budget: Budget;
  /** Stops taking calls, and resolves once the server has closed. */
  close: () => Promise<void>;
}>;

export type StartOptions = {
  budgetFile: string;
  /** 0 picks a free port. */
  port: number;
  /** Where BUDGET_MONTHLY_USD and BUDGET_DAILY_USD are read from. */
  env: NodeJS.ProcessEnv;
  log: Logger;
};

/** Starts the gateway, unless its budget is missing or makes no sense. */
export async function startGateway(
  options: StartOptions,
): Promise<Result<Gateway, BudgetFileUnreadable | BudgetInvalid>> {
  const { budgetFile, port, env, log } = options;
  return Result.gen(async function* () {
    const budget = yield* Result.await(readBudget(budgetFile, env));
    const server = createServer((request, response) => route(request, response, budget));
    server.listen(port);
    // Rejects if the port can't be used (e.g. it's taken): broken infrastructure, so it's thrown (ADR 0004).
    await once(server, 'listening');
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error(`Unexpected server address: ${address}`);
    log.info(
      {
        'server.port': address.port,
        'breakdesk.budget.monthly_limit_usd_micros': budget.monthlyLimitMicros,
        'breakdesk.budget.daily_limit_usd_micros': budget.dailyLimitMicros,
      },
      `Gateway ready on port ${address.port}`,
    );
    return Result.ok({
      url: `http://localhost:${address.port}`,
      budget,
      close: () => server[Symbol.asyncDispose](),
    });
  });
}

function route(request: IncomingMessage, response: ServerResponse, budget: Budget): void {
  const path = `${request.method} ${request.url}`;
  if (path === 'GET /ready') return json(response, 200, { ready: true });
  if (path === 'GET /budget') {
    return json(response, 200, {
      monthly_limit_usd_micros: budget.monthlyLimitMicros,
      daily_limit_usd_micros: budget.dailyLimitMicros,
    });
  }
  json(response, 404, { error: `No route for ${path}` });
}

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}
