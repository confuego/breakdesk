// Custom {placeholders} usable in any step, and the TypeScript type each placeholder produces.
import { type } from 'arktype';
import { defineParameterType } from 'quickpickle';

/**
 * What each {placeholder} in a step's text becomes. steps.ts reads this to type step arguments,
 * so adding a parameter type means adding it here too, or steps using it won't compile.
 */
export interface ParameterTypes {
  /** Built in: "quoted text". */
  string: string;
  /** Built in: one word, no quotes. */
  word: string;
  /** Built in. */
  int: number;
  /** Built in. */
  float: number;
  /** Below: "10,000" → 10000. */
  shares: number;
  /** Below: the rest of the line, quotes and all. */
  text: string;
  /** Below: "$4.99" → 4990000 (millionths of a dollar). */
  dollars: number;
  /** Below: an ISO 8601 time such as "2027-02-20T09:00Z" → that moment, as a Temporal.Instant. */
  time: Temporal.Instant;
}

// "10,000" reads naturally to the analyst; {shares} turns it into 10000.
defineParameterType({
  name: 'shares',
  regexp: /\d{1,3}(?:,\d{3})+|\d+/u,
  transformer: (s: string) => Number(s.replaceAll(',', '')),
});

// "$4.99" reads naturally; {dollars} turns it into millionths of a dollar (4_990_000), the unit the gateway counts in,
// so amounts compare exactly.
defineParameterType({
  name: 'dollars',
  regexp: /\$\d+(?:\.\d+)?/u,
  transformer: (s: string) => Math.round(Number(s.slice(1)) * 1_000_000),
});

// {time}: any ISO 8601 day or time, one word, read the same way as the gateway's token expiry (apps/gateway/src/agents.ts,
// expiryOf; copied, to be shared once a third place needs it). A day is the start of that day, UTC. A time with Z or an
// offset is that moment; without either, it's UTC, so a scenario means the same moment on every machine. A day that
// doesn't exist, or a bare month or year, fails here.
const IsoSchema = type('string.date.iso');
const TIME = 'an ISO 8601 day or time, such as 2027-02-20 or 2027-02-20T09:00Z';

function isoInstant(text: string): Temporal.Instant {
  IsoSchema.assert(text);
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

defineParameterType({ name: 'time', regexp: /\S+/u, transformer: isoInstant });

// The rest of the line, as written: for text that has its own quotes and apostrophes, such as an error message.
// It must come last in a step's text.
defineParameterType({ name: 'text', regexp: /.+/u, transformer: (s: string) => s });
