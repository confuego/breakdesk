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

function setClock(world: BreakdeskWorld, at: Temporal.Instant): void {
  if (world.info.tags.includes('@concurrent')) {
    throw new Error("A @concurrent scenario can't set the time: the clock is shared by every scenario in its file");
  }
  vi.useFakeTimers({ toFake: ['Date', 'Temporal'] });
  vi.setSystemTime(at.epochMilliseconds);
}

/**
 * Moves the clock forward from the time the scenario is at: the one it set or last moved to, or the real time if it
 * has done neither. Counted on the UTC calendar, because months and years differ in length: a month after 31 January
 * is 28 February (29 in a leap year).
 */
function moveClock(world: BreakdeskWorld, by: Temporal.DurationLike): void {
  const duration = Temporal.Duration.from(by);
  if (duration.sign < 0) throw new RangeError('Time can only pass forwards; to go back, use "the time is"');
  setClock(world, Temporal.Now.zonedDateTimeISO('UTC').add(duration).toInstant());
}

// Sets the clock to exactly this time, whatever it was before. Use it at the start of a scenario or partway through:
//   Given the time is 2027-02-20                   → 2027-02-20 00:00 UTC
//   Given the time is 2027-02-20T09:00Z            → 2027-02-20 09:00 UTC
//   When the time is 2027-02-20T09:00:30+05:00     → 2027-02-20 04:00:30 UTC
Given('the time is {time}', (world, time) => {
  setClock(world, instantOf(time));
});

// Moves the clock by one unit. Each step counts from where the one before left it:
//   Given the time is 2027-01-31T09:00Z
//   When 1 month passes                            → 2027-02-28 09:00 UTC
//   And 2 days pass                                → 2027-03-02 09:00 UTC
//   And 90 minutes pass                            → 2027-03-02 10:30 UTC
When('{int} second(s) pass(es)', (world, seconds) => {
  moveClock(world, { seconds });
});
When('{int} minute(s) pass(es)', (world, minutes) => {
  moveClock(world, { minutes });
});
When('{int} hour(s) pass(es)', (world, hours) => {
  moveClock(world, { hours });
});
When('{int} day(s) pass(es)', (world, days) => {
  moveClock(world, { days });
});
When('{int} week(s) pass(es)', (world, weeks) => {
  moveClock(world, { weeks });
});
When('{int} month(s) pass(es)', (world, months) => {
  moveClock(world, { months });
});
When('{int} year(s) pass(es)', (world, years) => {
  moveClock(world, { years });
});

// Moves the clock by every unit at once, the largest first. All seven are needed, so write 0 for the ones that don't
// change:
//   Given the time is 2027-01-31T09:00Z
//   When 0 years, 1 month, 0 weeks, 2 days, 3 hours, 0 minutes and 0 seconds pass   → 2027-03-02 12:00 UTC
When(
  '{int} year(s), {int} month(s), {int} week(s), {int} day(s), {int} hour(s), {int} minute(s) and {int} second(s) pass',
  (world, years, months, weeks, days, hours, minutes, seconds) => {
    moveClock(world, { years, months, weeks, days, hours, minutes, seconds });
  },
);

// Every scenario starts on the real clock, whatever the one before it set. vi.useRealTimers undoes only the fake
// clock, nothing else a scenario mocked. Vitest's afterEach, not QuickPickle's After: QuickPickle stops at the first
// After hook that throws, so a failing database hook would leave the clock set.
afterEach(() => {
  vi.useRealTimers();
});
