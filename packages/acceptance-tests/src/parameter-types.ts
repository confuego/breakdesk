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
  /** Below: an ISO 8601 day or time such as "2027-02-20T09:00Z", checked and passed on as written. */
  time: string;
  /** Below: a length of time such as "15 days" or "1 month, 2 days and 3 hours", passed on as written. */
  duration: string;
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

// {time}: any ISO 8601 day or time, one word, checked by ArkType and handed to the step as written. Each step reads it
// into what it needs (time.steps.ts reads it into a moment).
const IsoSchema = type('string.date.iso');
defineParameterType({ name: 'time', regexp: /\S+/u, transformer: (text: string) => IsoSchema.assert(text) });

// {duration}: one or more counts of a unit, joined by commas or "and": "15 days", "1 month, 2 days and 3 hours". Handed
// to the step as written (time.steps.ts reads it into a Temporal.Duration).
const COUNT_OF_UNIT = String.raw`\d+ (?:second|minute|hour|day|week|month|year)s?`;
defineParameterType({
  name: 'duration',
  regexp: new RegExp(`${COUNT_OF_UNIT}(?:(?:, and |, | and )${COUNT_OF_UNIT})*`, 'u'),
  transformer: (s: string) => s,
});

// The rest of the line, as written: for text that has its own quotes and apostrophes, such as an error message.
// It must come last in a step's text.
defineParameterType({ name: 'text', regexp: /.+/u, transformer: (s: string) => s });
