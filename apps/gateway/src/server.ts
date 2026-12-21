// The gateway's HTTP server, built with Hono (ADR 0008). Routes so far:
// - GET /ready: 200 once the gateway takes calls. Once it's deployed, Kubernetes asks this before sending it calls.
// - GET /budget: the limits in force, in micros (millionths of a dollar).
// - POST /v1/messages: an agent's call to Claude, passed on to Anthropic (claude.ts).
// Anything else gets a 404 with a JSON body.
import { createAdaptorServer } from '@hono/node-server';
import { Result } from 'better-result';
import { Hono } from 'hono';
import { MemoryStore } from 'hono-rate-limiter';
import { once } from 'node:events';
import { watchAgents } from './agents.ts';
import { readBudget, type Budget } from './budget.ts';
import { claudeRoutes, type Anthropic, type CallEnv } from './claude.ts';
import {
  SettingInvalid,
  type AgentsFileUnreadable,
  type AgentsInvalid,
  type BudgetFileUnreadable,
  type BudgetInvalid,
} from './errors.ts';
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
  /** The agents allowed to call Claude, with a hash of each one's token (agents.ts). Re-read when it changes. */
  agentsFile: string;
  /** 0 picks a free port. */
  port: number;
  /**
   * Where these are read from:
   * - ANTHROPIC_API_KEY: the key the gateway calls Anthropic with. Required.
   * - ANTHROPIC_API_URL: where Anthropic's API is (https://api.anthropic.com by default).
   * - BUDGET_MONTHLY_USD and BUDGET_DAILY_USD: limits that replace the budget file's.
   */
  env: NodeJS.ProcessEnv;
  log: Logger;
};

/** Why the gateway can refuse to start. */
export type StartRefusal = BudgetFileUnreadable | BudgetInvalid | AgentsFileUnreadable | AgentsInvalid | SettingInvalid;

/** Starts the gateway, unless its budget, its agents or its Anthropic settings are missing or make no sense. */
export async function startGateway(options: StartOptions): Promise<Result<Gateway, StartRefusal>> {
  const { budgetFile, agentsFile, port, env, log } = options;
  return Result.gen(async function* () {
    const budget = yield* Result.await(readBudget(budgetFile, env));
    const anthropic = yield* anthropicSettings(env);
    // Last of the checks, because it starts watching the agents file, which must stop if the gateway doesn't start.
    const agents = yield* Result.await(watchAgents(agentsFile, log));
    const callCounts = new MemoryStore<CallEnv>();
    const app = routes(budget).route('/', claudeRoutes({ agents, budget, anthropic, callCounts, log }));
    const server = createAdaptorServer({ fetch: app.fetch });
    server.listen(port);
    // Rejects if the port can't be used (e.g. it's taken): broken infrastructure, so it's thrown (ADR 0004), after
    // the watch is stopped.
    await once(server, 'listening').catch(async (err: unknown) => {
      callCounts.shutdown();
      await agents.close();
      throw err;
    });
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
      close: async () => {
        callCounts.shutdown();
        await agents.close();
        await server[Symbol.asyncDispose]();
      },
    });
  });
}

/**
 * Where Anthropic is and the key to call it with, from ANTHROPIC_API_URL and ANTHROPIC_API_KEY, or why they can't be
 * used: the key is missing or empty, or the URL isn't a URL.
 */
function anthropicSettings(env: NodeJS.ProcessEnv): Result<Anthropic, SettingInvalid> {
  const apiKey = env['ANTHROPIC_API_KEY'];
  if (apiKey === undefined || apiKey === '') return settingInvalid('ANTHROPIC_API_KEY must be set');
  const url = URL.parse(env['ANTHROPIC_API_URL'] ?? 'https://api.anthropic.com');
  if (url === null)
    return settingInvalid(`ANTHROPIC_API_URL must be a URL, not ${JSON.stringify(env['ANTHROPIC_API_URL'])}`);
  return Result.ok({ url, apiKey });
}

function settingInvalid(problem: string): Result<never, SettingInvalid> {
  return Result.err(new SettingInvalid({ problem, message: `The gateway can't call Claude: ${problem}` }));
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
