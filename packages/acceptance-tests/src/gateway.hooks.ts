// Features or scenarios that start the gateway in this test process ("When the gateway starts") are tagged
// @gateway. After each one, this stops the gateway and deletes the scenario's files. Without the tag, the gateway a
// scenario started keeps running.
import { rm } from 'node:fs/promises';
import { After } from 'quickpickle';
import { BreakdeskWorld } from './world.ts';

After('@gateway', async (world: unknown) => {
  if (!(world instanceof BreakdeskWorld)) throw new TypeError('The @gateway hook got an unexpected world');
  const { running, tempDir } = world.gateway;
  await running?.close();
  if (tempDir !== undefined) await rm(tempDir, { recursive: true, force: true });
});
