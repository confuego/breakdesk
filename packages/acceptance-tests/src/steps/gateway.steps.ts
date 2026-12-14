// Steps about the gateway every Claude call goes through: its budget, its agents, starting it, and calling Claude
// through it as an agent does, with Anthropic's SDK.
import Anthropic, { APIError } from '@anthropic-ai/sdk';
import { type } from 'arktype';
import { createHash } from 'node:crypto';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rename, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'vitest';
import { parse, stringify } from 'yaml';
import { createLogger, startGateway as gatewayStarted } from '@breakdesk/gateway';
import { startFakeClaude } from '../fake-claude.ts';
import { Given, Then, When } from '../steps.ts';
import type { BreakdeskWorld } from '../world.ts';

const BudgetAnswerSchema = type({ monthly_limit_usd_micros: 'number', daily_limit_usd_micros: 'number' });
/** The parts of Claude's answer the steps check. */
const MessageSchema = type({ content: type({ type: "'text'", text: 'string' }).array() });
/** An error answer, as Anthropic's SDK reads it. */
const ErrorAnswerSchema = type({ type: "'error'", error: { type: 'string', message: 'string' } });
/** One log line, with the fields the steps check. */
const LogLineSchema = type('string.json.parse').to({ level: 'number', msg: 'string', '+': 'ignore' });

/** A real SHA-256 hash, written as HASH in feature files so their tables stay readable. */
const EXAMPLE_HASH = '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08';

/** The agents file for the scenario's one agent, "an-agent", with its token's hash and the day it expires. */
function agentsFileText(world: BreakdeskWorld): string {
  const { agentToken, agentTokenExpires } = world.gateway;
  const hash = createHash('sha256').update(agentToken).digest('hex');
  return stringify({ agents: { 'an-agent': { hash, expires: agentTokenExpires } } });
}

/**
 * Writes the agents file while the gateway runs, and waits until the gateway has read it: it logs a line about the
 * agents file each time, whether it could use it or not.
 */
async function changeAgentsFile(world: BreakdeskWorld, text: string) {
  const { agentsFile, log } = world.gateway;
  if (agentsFile === undefined) throw new Error('No agents file: start the gateway first');
  const before = log.length;
  await writeFile(agentsFile, text);
  await expect.poll(() => log.slice(before).some((line) => line.includes('agents file')), { timeout: 5000 }).toBe(true);
}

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

Given("the environment doesn't set {word}", (world, name) => {
  delete world.gateway.env[name];
});

Given('there is no agents file', (world) => {
  world.gateway.agentsFileText = null;
});

Given('the agents file is {string}', (world, text) => {
  world.gateway.agentsFileText = text.replaceAll('HASH', EXAMPLE_HASH);
});

// An exact time, with Z: the token stops working at that moment, not at the start of a day.
Given("the agent's token expired an hour ago, written as an exact time", (world) => {
  world.gateway.agentTokenExpires = Temporal.Now.instant().subtract({ hours: 1 }).toString();
});

// An exact time with an offset, such as 2027-03-01T20:00:00+05:00. Read without its offset it would be 4 hours from
// now, so the token would still work.
Given("the agent's token expired an hour ago, written with an offset of +05:00", (world) => {
  world.gateway.agentTokenExpires = Temporal.Now.instant().subtract({ hours: 1 }).toString({ timeZone: '+05:00' });
});

Given("the agent's token expired yesterday", (world) => {
  world.gateway.agentTokenExpires = Temporal.Now.plainDateISO('UTC').subtract({ days: 1 }).toString();
});

Given("the agent's token expires in {int} days", (world, days) => {
  world.gateway.agentTokenExpires = Temporal.Now.plainDateISO('UTC').add({ days }).toString();
});

When('the agents file is changed to give the agent a new token', async (world) => {
  world.gateway.oldAgentToken = world.gateway.agentToken;
  world.gateway.agentToken = randomBytes(32).toString('base64url');
  await changeAgentsFile(world, agentsFileText(world));
});

When('the agents file is changed to {string}', (world, text) => changeAgentsFile(world, text));

Given('the gateway is running', startGateway);

Given("Claude can't be reached", async (world) => {
  await world.requireClaude().close();
});

When('the gateway starts', startGateway);

/**
 * Starts the gateway with the scenario's budget file, agents file and environment. Unless the scenario set
 * ANTHROPIC_API_URL, it also starts a fake Claude for the gateway to call. The gateway keeps why it refused to start,
 * if it did, in `world.gateway.refusal`.
 */
async function startGateway(world: BreakdeskWorld) {
  const gateway = world.gateway;
  // One gateway per scenario: the @gateway hook closes only `running`, so a second one would be left running.
  if (gateway.running !== undefined) throw new Error('The gateway is already running in this scenario');
  gateway.tempDir ??= await mkdtemp(join(tmpdir(), 'breakdesk-gateway-'));
  const budgetFile = join(gateway.tempDir, 'budget.yaml');
  if (gateway.budgetFileText !== null) {
    await writeFile(budgetFile, gateway.budgetFileText ?? stringify(gateway.budgetFile));
  }
  const agentsFile =
    gateway.agentsFileMount === 'secret'
      ? await mountSecret(join(gateway.tempDir, 'secret'), agentsFileText(world))
      : join(gateway.tempDir, 'agents.yaml');
  if (gateway.agentsFileMount === 'file' && gateway.agentsFileText !== null) {
    await writeFile(agentsFile, gateway.agentsFileText ?? agentsFileText(world));
  }
  gateway.agentsFile = agentsFile;
  if (gateway.env['ANTHROPIC_API_URL'] === undefined) {
    gateway.claude = await startFakeClaude();
    gateway.env['ANTHROPIC_API_URL'] = gateway.claude.url;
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
  const started = await gatewayStarted({ budgetFile, agentsFile, port: 0, env: gateway.env, log });
  if (started.isOk()) gateway.running = started.value;
  else gateway.refusal = started.error;
}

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

/** Anthropic's SDK as an agent sets it up: the gateway as its base URL, and its own token as the API key. */
function agentClient(world: BreakdeskWorld, headers: Record<string, string>) {
  return new Anthropic({
    baseURL: world.requireGateway().url,
    apiKey: world.gateway.agentToken,
    defaultHeaders: headers,
    // The SDK retries some errors by default; a scenario checks what one call does.
    maxRetries: 0,
  });
}

const QUESTION = {
  model: 'claude-haiku-5-5',
  max_tokens: 200,
  messages: [{ role: 'user' as const, content: 'Why did 600 shares of the order never reach client accounts?' }],
};

/** Runs an agent's call, keeping Claude's answer or the error the agent's SDK reported. */
async function agentCalls(world: BreakdeskWorld, call: () => Promise<Anthropic.Message>) {
  world.gateway.agentsReply = await call().catch((err: unknown) =>
    err instanceof Error ? err : new Error(String(err)),
  );
}

When('an agent asks Claude a question for a case', (world) =>
  agentCalls(world, async () => {
    const { data, response } = await agentClient(world, { 'breakdesk-case': 'CASE-1' })
      .messages.create(QUESTION)
      .withResponse();
    world.gateway.agentsReplyHeaders = response.headers;
    return data;
  }),
);

When('an agent asks Claude a question for a case, with the answer sent in pieces', (world) =>
  agentCalls(world, () => agentClient(world, { 'breakdesk-case': 'CASE-1' }).messages.stream(QUESTION).finalMessage()),
);

When("an agent asks Claude a question without saying which case it's for", (world) =>
  agentCalls(world, () => agentClient(world, {}).messages.create(QUESTION)),
);

When('an agent asks Claude a question with the case {string}', (world, caseId) =>
  agentCalls(world, () => agentClient(world, { 'breakdesk-case': caseId }).messages.create(QUESTION)),
);

When('an agent asks Claude a question and Claude answers with an error', (world) => {
  world.requireClaude().answer = { kind: 'error', status: 529, type: 'overloaded_error', message: 'Overloaded' };
  return agentCalls(world, () => agentClient(world, { 'breakdesk-case': 'CASE-1' }).messages.create(QUESTION));
});

When("someone asks Claude a question with a token the gateway doesn't know", (world) =>
  callWithToken(world, 'a-made-up-token'),
);

When("someone asks Claude a question with the agent's old token", (world) => {
  const { oldAgentToken } = world.gateway;
  if (oldAgentToken === undefined) throw new Error("The agent's token hasn't been swapped");
  return callWithToken(world, oldAgentToken);
});

/** A call from Anthropic's SDK with the given token as its API key. */
function callWithToken(world: BreakdeskWorld, token: string) {
  return agentCalls(world, () =>
    new Anthropic({
      baseURL: world.requireGateway().url,
      apiKey: token,
      defaultHeaders: { 'breakdesk-case': 'CASE-1' },
      maxRetries: 0,
    }).messages.create(QUESTION),
  );
}

// The SDK won't send a call without a key, so this one is sent as a plain HTTP request, as anyone could.
// Kubernetes mounts a Secret as a folder where each file is a link through `..data`, itself a link to a folder holding
// the current version. An update writes a new version's folder, then swaps the `..data` link in one step.
async function mountSecret(folder: string, text: string): Promise<string> {
  await mkdir(join(folder, '..version-1'), { recursive: true });
  await writeFile(join(folder, '..version-1', 'agents.yaml'), text);
  await symlink('..version-1', join(folder, '..data'));
  await symlink(join('..data', 'agents.yaml'), join(folder, 'agents.yaml'));
  return join(folder, 'agents.yaml');
}

Given('the agents file is mounted the way Kubernetes mounts a Secret', (world) => {
  world.gateway.agentsFileMount = 'secret';
});

When('the Secret is updated to give the agent a new token', async (world) => {
  const { agentsFile, log } = world.gateway;
  if (agentsFile === undefined) throw new Error('No agents file: start the gateway first');
  world.gateway.oldAgentToken = world.gateway.agentToken;
  world.gateway.agentToken = randomBytes(32).toString('base64url');
  const folder = join(agentsFile, '..');
  await mkdir(join(folder, '..version-2'));
  await writeFile(join(folder, '..version-2', 'agents.yaml'), agentsFileText(world));
  const before = log.length;
  await symlink('..version-2', join(folder, '..data_tmp'));
  await rename(join(folder, '..data_tmp'), join(folder, '..data'));
  await expect
    .poll(() => log.slice(before).some((line) => line.includes('Read the changed agents file')), { timeout: 5000 })
    .toBe(true);
});

When('someone asks Claude a question with neither a token nor a case', async (world) => {
  const response = await fetch(`${world.requireGateway().url}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01' },
    body: JSON.stringify(QUESTION),
  });
  const body = ErrorAnswerSchema.assert(await response.json());
  world.gateway.agentsReply = APIError.generate(response.status, body, undefined, response.headers);
});

When('someone asks Claude a question without a token', async (world) => {
  const response = await fetch(`${world.requireGateway().url}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'breakdesk-case': 'CASE-1' },
    body: JSON.stringify(QUESTION),
  });
  const body = ErrorAnswerSchema.assert(await response.json());
  world.gateway.agentsReply = APIError.generate(response.status, body, undefined, response.headers);
});

// Older versions of Anthropic's SDK send the key as x-api-key. The current one can't be made to, so this call is a
// plain HTTP request, as those versions send it.
When('an agent asks Claude a question for a case, sending its token as x-api-key', async (world) => {
  const response = await fetch(`${world.requireGateway().url}/v1/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'anthropic-version': '2023-06-01',
      'x-api-key': world.gateway.agentToken,
      'breakdesk-case': 'CASE-1',
    },
    body: JSON.stringify(QUESTION),
  });
  world.gateway.agentsReply = MessageSchema.assert(await response.json());
});

Then("the agent gets Claude's answer", (world) => {
  const got = world.gateway.agentsReply;
  if (got === undefined || got instanceof Error) throw new Error(`The agent got no answer: ${String(got)}`);
  expect(got.content).toEqual([{ type: 'text', text: world.requireClaude().text }]);
});

Then("Claude got the call with the gateway's own API key, not the agent's token", (world) => {
  const [call] = world.requireClaude().calls;
  // Anthropic's SDK sends the key as a bearer token, so the gateway sends its own key the same way.
  expect(call?.headers['authorization']).toBe(`Bearer ${world.gateway.env['ANTHROPIC_API_KEY']}`);
  expect(Object.values(call?.headers ?? {})).not.toContain(world.gateway.agentToken);
});

Then("Claude got the call with the gateway's own API key in x-api-key", (world) => {
  const [call] = world.requireClaude().calls;
  expect(call?.headers['x-api-key']).toBe(world.gateway.env['ANTHROPIC_API_KEY']);
  expect(call?.headers).not.toHaveProperty('authorization');
});

Then("Claude wasn't told which case the call was for", (world) => {
  const [call] = world.requireClaude().calls;
  expect(call?.headers).not.toHaveProperty('breakdesk-case');
});

Then('the agent is refused with status {int}: {text}', (world, status, message) => {
  const got = world.gateway.agentsReply;
  if (!(got instanceof APIError)) throw new TypeError(`The agent wasn't refused: ${JSON.stringify(got)}`);
  expect(got.status).toBe(status);
  expect(got.message).toContain(message);
});

Then("the agent gets Claude's error: status {int}, {word}", (world, status, errorType) => {
  const got = world.gateway.agentsReply;
  if (!(got instanceof APIError)) throw new TypeError(`The agent got no error: ${JSON.stringify(got)}`);
  expect(got.status).toBe(status);
  expect(got.type).toBe(errorType);
});

Then('Claude was not called', (world) => {
  expect(world.requireClaude().calls).toHaveLength(0);
});

Then('the gateway logs the call with the agent, the case and the status {int}', (world, status) => {
  const lines = world.gateway.log.map((line): unknown => JSON.parse(line));
  expect(lines).toContainEqual(
    expect.objectContaining({
      msg: 'Passed a call to Claude',
      'breakdesk.agent.name': 'an-agent',
      'breakdesk.case.id': 'CASE-1',
      'http.response.status_code': status,
    }),
  );
  expect(world.gateway.log.join('\n')).not.toContain(world.gateway.agentToken);
});

Then("the gateway logs Claude's error message with the agent, the case and the status {int}", (world, status) => {
  const lines = world.gateway.log.map((line): unknown => JSON.parse(line));
  expect(lines).toContainEqual(
    expect.objectContaining({
      msg: 'Claude answered with an error',
      'breakdesk.agent.name': 'an-agent',
      'breakdesk.case.id': 'CASE-1',
      'http.response.status_code': status,
      'error.message': claudesErrorMessage(world),
    }),
  );
});

/** The message the fake Claude's error carried. */
function claudesErrorMessage(world: BreakdeskWorld): string {
  const { answer } = world.requireClaude();
  if (answer.kind !== 'error') throw new Error("Claude didn't answer with an error");
  return answer.message;
}

Then("the agent's answer has only the content-type header from Claude", (world) => {
  const headers = world.gateway.agentsReplyHeaders;
  if (headers === undefined) throw new Error("The agent's answer had no headers kept");
  // Claude's other headers, such as its organization ID and rate limits, stay in the gateway.
  const fromClaude = Object.keys(world.requireClaude().headers);
  const passed = fromClaude.filter((name) => headers.has(name));
  expect(passed).toEqual(['content-type']);
});

/** Pino's levels: 40 is warn, 50 is error. */
const LEVELS = { warning: 40, error: 50 } as const;

Then('the gateway logs a(n) {word}: {text}', (world, levelName, message) => {
  const level = levelName === 'warning' || levelName === 'error' ? LEVELS[levelName] : undefined;
  if (level === undefined) throw new Error(`Unknown log level ${levelName}: use "a warning" or "an error"`);
  const said = world.gateway.log.map((line) => LogLineSchema.assert(line)).filter((line) => line.level === level);
  const messages = said.map((line) => line.msg);
  expect(
    messages.some((msg) => msg.includes(message)),
    `No ${levelName} saying "${message}". The ${levelName}s logged: ${messages.join(' | ')}`,
  ).toBe(true);
});
