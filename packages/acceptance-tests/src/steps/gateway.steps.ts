// Steps about the gateway every Claude call goes through: its budget, and starting it.
import { type } from 'arktype';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'vitest';
import { parse, stringify } from 'yaml';
import { createLogger, startGateway } from '@breakdesk/gateway';
import { Given, Then, When } from '../steps.ts';

const BudgetAnswerSchema = type({ monthly_limit_usd_micros: 'number', daily_limit_usd_micros: 'number' });

Given('the budget file sets the monthly limit to {dollars}', (world, monthly) => {
  world.gateway.budgetFile.limits.monthly_usd = monthly / 1_000_000;
});

// Each value is read as YAML, the way it would be if typed into the file: "fifty" is text, "-1.00" a number, and an
// empty value means "not set".
Given('the budget file sets the monthly limit to {string} and the daily limit to {string}', (world, monthly, daily) => {
  world.gateway.budgetFile.limits = { monthly_usd: parse(monthly), daily_usd: parse(daily) };
});

Given('there is no budget file', (world) => {
  world.gateway.budgetFileText = null;
});

Given('the budget file is {string}', (world, text) => {
  world.gateway.budgetFileText = text;
});

Given('the environment sets {word} to {word}', (world, name, value) => {
  world.gateway.env[name] = value;
});

When('the gateway starts', async (world) => {
  const gateway = world.gateway;
  // One gateway per scenario: the @gateway hook closes only `running`, so a second one would be left running.
  if (gateway.running !== undefined) throw new Error('The gateway is already running in this scenario');
  gateway.tempDir ??= await mkdtemp(join(tmpdir(), 'breakdesk-gateway-'));
  const budgetFile = join(gateway.tempDir, 'budget.yaml');
  if (gateway.budgetFileText !== null) {
    await writeFile(budgetFile, gateway.budgetFileText ?? stringify(gateway.budgetFile));
  }
  const log = createLogger(
    {},
    {
      write: (line) => {
        gateway.log.push(line);
      },
    },
  );
  // Port 0 asks the operating system for any free port, so scenarios running at the same time never clash. The
  // gateway's `url` says which port it got.
  const started = await startGateway({ budgetFile, port: 0, env: gateway.env, log });
  if (started.isOk()) gateway.running = started.value;
  else gateway.refusal = started.error;
});

Then('the monthly limit is {dollars}', async (world, monthly) => {
  const response = await fetch(`${world.requireGateway().url}/budget`);
  const budget = BudgetAnswerSchema.assert(await response.json());
  expect(budget.monthly_limit_usd_micros).toBe(monthly);
});

Then('the daily limit is {dollars}', async (world, daily) => {
  const response = await fetch(`${world.requireGateway().url}/budget`);
  const budget = BudgetAnswerSchema.assert(await response.json());
  expect(budget.daily_limit_usd_micros).toBe(daily);
});

Then("it says it's ready for calls", async (world) => {
  const response = await fetch(`${world.requireGateway().url}/ready`);
  expect(response.status).toBe(200);
});

Then("asking it for {string} says there's no such route", async (world, request) => {
  const [method, path] = request.split(' ');
  const response = await fetch(`${world.requireGateway().url}${path}`, { method });
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: `No route for ${method} ${path}` });
});

Then("asking it for {string} says it's ready", async (world, request) => {
  const [method, path] = request.split(' ');
  const response = await fetch(`${world.requireGateway().url}${path}`, { method });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ready: true });
});

Then('it refuses to start, saying: {text}', (world, problem) => {
  expect(world.gateway.running).toBeUndefined();
  expect(world.gateway.refusal?.message).toContain(problem);
});
