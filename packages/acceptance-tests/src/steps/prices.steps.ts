// Steps about what Claude's models cost, and the calls the gateway refuses because it can't price them.
import { APIError } from '@anthropic-ai/sdk';
import { type } from 'arktype';
import { readFile } from 'node:fs/promises';
import { expect } from 'vitest';
import { parse } from 'yaml';
import { Given, Then, When } from '../steps.ts';
import type { BreakdeskWorld } from '../world.ts';

const MODEL = 'claude-haiku-5-5';
const QUESTION = {
  model: MODEL,
  max_tokens: 200,
  messages: [{ role: 'user', content: 'Why did 600 shares of the order never reach client accounts?' }],
};

/** Options to add to a call, written in a scenario as JSON. */
const OptionsSchema = type('string.json.parse').to('object');
const AnswerSchema = type({ content: type({ type: "'text'", text: 'string' }).array() });

Given('the budget file is the one the gateway comes with', async (world) => {
  const file = new URL('../../../../apps/gateway/budget.yaml', import.meta.url);
  world.gateway.budgetFileText = await readFile(file, 'utf8');
});

// The price is read as YAML, the way it would be if typed into the file: "cheap" is text, and an empty one is missing.
Given("the budget file's {string} price for a model is {string}", (world, kind, price) => {
  const prices = world.gateway.budgetFile.prices_usd_per_million_tokens[MODEL];
  if (prices === undefined) throw new Error(`The scenario's budget file has no prices for ${MODEL}`);
  prices[kind] = parse(price);
});

/**
 * Sends `body` as an agent's call, and keeps the answer or the refusal. It's a plain HTTP request, not the SDK's,
 * because the SDK's types don't allow some of these calls.
 */
async function send(world: BreakdeskWorld, body: string, headers: Record<string, string> = {}) {
  const response = await fetch(`${world.requireGateway().url}/v1/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'anthropic-version': '2023-06-01',
      authorization: `Bearer ${world.gateway.agentToken}`,
      'breakdesk-case': 'CASE-1',
      ...headers,
    },
    body,
  });
  const answer: unknown = await response.json();
  world.gateway.agentsReply = response.ok
    ? AnswerSchema.assert(answer)
    : APIError.generate(response.status, type('object').assert(answer), undefined, response.headers);
}

When('an agent asks {string} a question', (world, model) => send(world, JSON.stringify({ ...QUESTION, model })));

When('an agent asks Claude a question, adding {text}', (world, options) => {
  world.gateway.agentsCall = { ...QUESTION, ...OptionsSchema.assert(options) };
  return send(world, JSON.stringify(world.gateway.agentsCall));
});

When('an agent asks Claude a question using a beta feature', (world) =>
  send(world, JSON.stringify(QUESTION), { 'anthropic-beta': 'a-beta-feature' }),
);

When('an agent sends a call that names {string} first and a model with a price second', (world, unpriced) =>
  send(world, JSON.stringify(QUESTION).replace('{', `{"model":${JSON.stringify(unpriced)},`)),
);

When("an agent sends a call that isn't JSON", (world) => send(world, JSON.stringify(QUESTION).slice(0, -1)));

Then("the gateway's log doesn't show what the agent asked", (world) => {
  expect(world.gateway.log.join('\n')).not.toContain('600 shares');
});

When('an agent sends a call of {int} MB', (world, megabytes) => send(world, ' '.repeat(megabytes * 1024 * 1024)));

Then("Claude got the agent's whole question", (world) => {
  expect(world.requireClaude().calls.map((call) => call.body)).toEqual([world.gateway.agentsCall]);
});

Then('Claude got a call that names only the model with a price', (world) => {
  const [call] = world.requireClaude().calls;
  expect(call?.body).toEqual(QUESTION);
  expect(call?.text.match(/"model"/gu)).toHaveLength(1);
});
