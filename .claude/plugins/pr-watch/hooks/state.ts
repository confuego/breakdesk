// What the plugin remembers while Claude Code runs: what the row above the prompt shows, and what the panel shows.
// Claude Code only lets the file that defines such a value read or change it, so other files go through functions here.
import { atom, read, update } from 'claude-code';
import type { EngineInterface } from 'claude-code';
import type { Details, Status } from '../types';

/** What the row above the prompt shows. Null draws no row. */
const status = atom({ plugin: 'pr-watch', key: 'status' } as const, null);

/** What the details panel shows. Null until the watcher first starts. */
const details = atom({ plugin: 'pr-watch', key: 'details' } as const, null);

/** What the row above the prompt shows now. */
export function readStatus($: EngineInterface): Promise<Status> {
  return read($, status);
}

/** What the details panel shows now. */
export function readDetails($: EngineInterface): Promise<Details> {
  return read($, details);
}

/**
 * Changes what the row above the prompt shows; null removes it. It never fails: the row only informs, so a problem with
 * it, such as the plugin being unloaded, mustn't stop the watching or lose feedback the watcher has found.
 */
export async function show($: EngineInterface, now: Status): Promise<void> {
  await update($, status, () => now).catch(() => undefined);
}

/** Changes what the details say, given the time of day. Like `show`, it never fails, for the same reason. */
export async function note($: EngineInterface, change: (now: Details, time: string) => Details): Promise<void> {
  try {
    const time = await timeOfDay($);
    await update($, details, (now) => change(now, time));
  } catch {
    // The details only inform, so the watching goes on without them.
  }
}

/** The time of day `inSeconds` from now, as the person's computer writes it, such as "10:33 PM". */
export async function timeOfDay($: EngineInterface, inSeconds = 0): Promise<string> {
  const at = (await $.clock.now()) + inSeconds * 1000;
  return new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(at);
}
