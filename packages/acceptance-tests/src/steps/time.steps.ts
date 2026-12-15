// Steps that set the time a scenario runs at, for any feature. Everything in the test process sees it: Date.now(),
// Temporal.Now, and the gateway, which runs in this process. Postgres keeps its own clock, so code passes times to the
// database rather than letting it read its own (AGENTS.md, Code).
//
// Vitest fakes Date and Temporal (toFake), and vi.setSystemTime sets them both. Timers such as setTimeout stay real,
// so waits and timeouts still work. The clock stands still at the set time until the next time step. It belongs to
// the whole test process, so a @concurrent scenario can't use it.
import { afterEach, vi } from 'vitest';
import type { BreakdeskWorld } from '../world.ts';
import { Given, When } from '../steps.ts';

const TIME = 'an ISO 8601 day or time, such as 2027-02-20 or 2027-02-20T09:00Z';

/**
 * The moment an ISO 8601 day or time stands for, read the same way as the gateway's token expiry
 * (apps/gateway/src/agents.ts, expiryOf; copied, to be shared once a third place needs it). A day is the start of that
 * day, UTC. A time with Z or an offset is that moment; without either, it's UTC, so a scenario means the same moment
 * on every machine. A bare month or year fails.
 */
function instantOf(text: string): Temporal.Instant {
  try {
    return Temporal.Instant.from(text);
  } catch {
    // Not an exact moment: it has no offset or Z. Read it as a day or a time in UTC, below.
  }
  try {
    return Temporal.PlainDateTime.from(text, { overflow: 'reject' }).toZonedDateTime('UTC').toInstant();
  } catch (error) {
    throw new TypeError(`"${text}" must be ${TIME}`, { cause: error });
  }
}

/**
 * The length of time a {duration} stands for: "1 month, 2 days and 3 hours" → P1M2DT3H. A unit named twice fails: it's
 * more likely a typing mistake than a sum.
 */
function durationOf(text: string): Temporal.Duration {
  const parts = new Map<string, number>();
  for (const [, count, unit] of text.matchAll(/(\d+) ([a-z]+?)s?\b/gu)) {
    const name = `${unit}s`;
    if (parts.has(name)) throw new TypeError(`"${text}" names ${name} more than once`);
    parts.set(name, Number(count));
  }
  return Temporal.Duration.from(Object.fromEntries(parts));
}

function setClock(world: BreakdeskWorld, at: Temporal.Instant): void {
  if (world.info.tags.includes('@concurrent')) {
    throw new Error("A @concurrent scenario can't set the time: the clock is shared by every scenario in its file");
  }
  vi.useFakeTimers({ toFake: ['Date', 'Temporal'] });
  vi.setSystemTime(at.epochMilliseconds);
}

Given('the time is {time}', (world, time) => {
  setClock(world, instantOf(time));
});

// From the time the scenario set, or from the real time if it set none. Counted on the UTC calendar, because months and
// years differ in length: a month after 31 January is 28 February (29 in a leap year). Temporal adds the largest unit
// first, whatever order they're written in.
When('{duration} pass(es)', (world, duration) => {
  setClock(world, Temporal.Now.zonedDateTimeISO('UTC').add(durationOf(duration)).toInstant());
});

// Every scenario starts on the real clock, whatever the one before it set. vi.useRealTimers undoes only the fake
// clock, nothing else a scenario mocked. Vitest's afterEach, not QuickPickle's After: QuickPickle stops at the first
// After hook that throws, so a failing database hook would leave the clock set.
afterEach(() => {
  vi.useRealTimers();
});
