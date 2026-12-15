// Steps about the gateway's agents file: the agent's token, when it expires, and swapping it while the gateway runs.
import { randomBytes } from 'node:crypto';
import { mkdir, rename, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect } from 'vitest';
import { agentsFileText } from '../agents-file.ts';
import { Given, When } from '../steps.ts';
import type { BreakdeskWorld } from '../world.ts';

/** A real SHA-256 hash, written as HASH in feature files so their tables stay readable. */
const EXAMPLE_HASH = '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08';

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

Given('there is no agents file', (world) => {
  world.gateway.agentsFileText = null;
});

Given('the agents file is {string}', (world, text) => {
  world.gateway.agentsFileText = text.replaceAll('HASH', EXAMPLE_HASH);
});

// Written in the agents file exactly as the scenario has it: a day, or an exact time with Z or an offset.
Given("the agent's token expires on/at {time}", (world, time) => {
  world.gateway.agentTokenExpires = time;
});

When('the agents file is changed to give the agent a new token', async (world) => {
  world.gateway.oldAgentToken = world.gateway.agentToken;
  world.gateway.agentToken = randomBytes(32).toString('base64url');
  await changeAgentsFile(world, agentsFileText(world));
});

When('the agents file is changed to {string}', (world, text) => changeAgentsFile(world, text));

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
