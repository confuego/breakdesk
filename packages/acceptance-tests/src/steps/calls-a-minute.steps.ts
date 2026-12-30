// Steps about the gateway's limit on how many calls each agent makes in a minute.
import { APIError } from '@anthropic-ai/sdk';
import { type } from 'arktype';
import { randomBytes } from 'node:crypto';
import { expect } from 'vitest';
import { parse } from 'yaml';
import { agentCalls, agentClient, QUESTION } from '../agent-client.ts';
import { Given, Then, When } from '../steps.ts';

// The limit is read as YAML too: "lots" is text, and an empty one is missing.
Given('the budget file lets each agent make {string} calls a minute', (world, calls) => {
  world.gateway.budgetFile.setIn(['calls_a_minute_per_agent'], parse(calls));
});

Given("the budget file doesn't say how many calls an agent may make a minute", (world) => {
  world.gateway.budgetFile.delete('calls_a_minute_per_agent');
});

Given('there is another agent', (world) => {
  world.gateway.anotherAgentToken = randomBytes(32).toString('base64url');
});

// Each call is made after the one before has its answer. The agent's reply is the last call's, and every reply is
// kept in order, so a later step can check each one.
When('the agent asks Claude {int} question(s) for a case', async (world, count) => {
  for (let call = 0; call < count; call++) {
    await agentCalls(world, () => agentClient(world, { 'breakdesk-case': 'CASE-1' }).messages.create(QUESTION));
    const reply = world.gateway.agentsReply;
    if (reply !== undefined) world.gateway.agentsReplies.push(reply);
  }
});

Then(
  "the (first )agent's first {int} questions get Claude's answer, and its {int}rd is refused",
  (world, answered, refused) => {
    const replies = world.gateway.agentsReplies;
    if (refused !== answered + 1) throw new Error(`The question after the first ${answered} is number ${answered + 1}`);
    for (const reply of replies.slice(0, answered)) {
      if (reply instanceof Error)
        throw new TypeError(`One of the first ${answered} questions was refused: ${reply.message}`);
      expect(reply.content).toEqual([{ type: 'text', text: world.requireClaude().text }]);
    }
    const next = replies[answered];
    if (!(next instanceof APIError)) throw new TypeError(`Question ${refused} wasn't refused: ${JSON.stringify(next)}`);
    expect(next.status).toBe(429);
  },
);

When('the other agent asks Claude a question for a case', (world) => {
  const token = world.gateway.anotherAgentToken;
  if (token === undefined) throw new Error('The scenario has no other agent: add "Given there is another agent"');
  return agentCalls(world, () => agentClient(world, { 'breakdesk-case': 'CASE-1' }, token).messages.create(QUESTION));
});

Then("the other agent gets Claude's answer", (world) => {
  const got = world.gateway.agentsReply;
  if (got === undefined || got instanceof Error) throw new Error(`The other agent got no answer: ${String(got)}`);
  expect(got.content).toEqual([{ type: 'text', text: world.requireClaude().text }]);
});

Then('the agent is told to wait {int} seconds', (world, seconds) => {
  const got = world.gateway.agentsReply;
  if (!(got instanceof APIError)) throw new TypeError(`The agent wasn't refused: ${JSON.stringify(got)}`);
  // `instanceof APIError` can't tell TypeScript the headers' type, so this checks it.
  const headers: unknown = got.headers;
  if (!(headers instanceof Headers)) throw new TypeError('The refusal came with no headers');
  expect(headers.get('retry-after')).toBe(String(seconds));
});

Then('Claude was called {int} times', (world, count) => {
  expect(world.requireClaude().calls).toHaveLength(count);
});

/** Pino's number for the warn level. */
const WARN = 40;
const LogLineSchema = type('string.json.parse').to({ level: 'number', msg: 'string', '+': 'ignore' });

Then('the gateway logs {int} warning(s): {text}', (world, count, message) => {
  const warnings = world.gateway.log
    .map((line) => LogLineSchema.assert(line))
    .filter((line) => line.level === WARN && line.msg.includes(message));
  expect(warnings).toHaveLength(count);
});
