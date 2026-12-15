// The gateway's agents file, as the scenarios write it: its text, and the folder Kubernetes would mount it in.
import { createHash } from 'node:crypto';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { stringify } from 'yaml';
import type { BreakdeskWorld } from './world.ts';

/** The agents file for the scenario's one agent, "an-agent", with its token's hash and the day it expires. */
export function agentsFileText(world: BreakdeskWorld): string {
  const { agentToken, agentTokenExpires } = world.gateway;
  const hash = createHash('sha256').update(agentToken).digest('hex');
  return stringify({ agents: { 'an-agent': { hash, expires: agentTokenExpires } } });
}

/**
 * Writes the agents file into `folder` the way Kubernetes mounts a Secret, and returns the file's path. Each file there
 * is a link through `..data`, itself a link to a folder holding the current version. To update a Secret, Kubernetes
 * writes the new version's folder, then swaps the `..data` link in one step.
 */
export async function mountSecret(folder: string, text: string): Promise<string> {
  await mkdir(join(folder, '..version-1'), { recursive: true });
  await writeFile(join(folder, '..version-1', 'agents.yaml'), text);
  await symlink('..version-1', join(folder, '..data'));
  await symlink(join('..data', 'agents.yaml'), join(folder, 'agents.yaml'));
  return join(folder, 'agents.yaml');
}
