// The gateway's HTTP server, built with Hono (ADR 0008). Routes so far:
// - GET /ready: 200 once the gateway takes calls. Once it's deployed, Kubernetes asks this before sending it calls.
// - GET /budget: the limits in force, in micros (millionths of a dollar).
// Anything else gets a 404 with a JSON body.
import { createAdaptorServer } from '@hono/node-server';
import { Result } from 'better-result';
import { Hono } from 'hono';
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
    const server = createAdaptorServer({ fetch: routes(budget).fetch });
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

/** The gateway's routes. Hono matches the method and the path, so a query string doesn't change the route. */
function routes(budget: Budget) {
  return new Hono()
    .get('/ready', (c) => c.json({ ready: true }))
    .get('/budget', (c) =>
      c.json({
        monthly_limit_usd_micros: budget.monthlyLimitMicros,
        daily_limit_usd_micros: budget.dailyLimitMicros,
      }),
    )
    .notFound((c) => c.json({ error: `No route for ${c.req.method} ${c.req.path}` }, 404));
}
