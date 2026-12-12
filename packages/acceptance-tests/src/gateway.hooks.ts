// Features or scenarios tagged @gateway can start the gateway in this test process ("When the gateway starts").
// After each one, this stops the gateway and deletes the scenario's files.
import { rm } from 'node:fs/promises';
import { After } from 'quickpickle';
import { BreakdeskWorld } from './world.ts';

After('@gateway', async (world: unknown) => {
  if (!(world instanceof BreakdeskWorld)) return;
  await world.gateway?.close();
  if (world.tempDir !== undefined) await rm(world.tempDir, { recursive: true, force: true });
});
