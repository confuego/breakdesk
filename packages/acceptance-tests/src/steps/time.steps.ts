// Steps that set the time a scenario runs at, for any feature. Everything in the test process sees it: Date.now(),
// Temporal.Now, and the gateway, which runs in this process. Postgres keeps its own clock, so code passes times to the
// database rather than letting it read its own (AGENTS.md, Code).
//
// Vitest's vi.setSystemTime moves Date only, so Temporal.Now's methods are pointed at the faked Date too. Only Date is
// faked: setTimeout and other timers stay real, so waits and timeouts still work. The clock stands still at the set
// time until the next time step. It belongs to the whole test process, so a @concurrent scenario can't use it.
import { afterEach, vi } from 'vitest';
import type { BreakdeskWorld } from '../world.ts';
import { Given, When } from '../steps.ts';

/** The time the scenario set. Temporal.Now's methods read it; vi.setSystemTime gives Date the same time. */
let current = Temporal.Now.instant();

function zoned(zone?: Temporal.TimeZoneLike): Temporal.ZonedDateTime {
  return current.toZonedDateTimeISO(zone ?? Temporal.Now.timeZoneId());
}

function setClock(world: BreakdeskWorld, at: Temporal.Instant): void {
  if (world.info.tags.includes('@concurrent')) {
    throw new Error("A @concurrent scenario can't set the time: the clock is shared by every scenario in its file");
  }
  current = at;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(at.epochMilliseconds);
  vi.spyOn(Temporal.Now, 'instant').mockImplementation(() => current);
  vi.spyOn(Temporal.Now, 'zonedDateTimeISO').mockImplementation(zoned);
  vi.spyOn(Temporal.Now, 'plainDateTimeISO').mockImplementation((zone) => zoned(zone).toPlainDateTime());
  vi.spyOn(Temporal.Now, 'plainDateISO').mockImplementation((zone) => zoned(zone).toPlainDate());
  vi.spyOn(Temporal.Now, 'plainTimeISO').mockImplementation((zone) => zoned(zone).toPlainTime());
}

Given('the time is {time}', (world, time) => {
  setClock(world, time);
});

// From the time the scenario set, or from the real time if it set none.
When('{int} day(s) pass(es)', (world, days) => {
  setClock(world, Temporal.Now.instant().add({ hours: days * 24 }));
});

// Every scenario starts on the real clock, whatever the one before it set. Vitest's afterEach, not QuickPickle's
// After: QuickPickle stops at the first After hook that throws, so a failing database hook would leave the clock set.
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
