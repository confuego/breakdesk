// Custom {placeholders} usable in any step, and the TypeScript type each placeholder produces.
import { defineParameterType } from 'quickpickle';

/**
 * What each {placeholder} in a step's text becomes. steps.ts reads this to type step arguments,
 * so adding a parameter type means adding it here too, or steps using it won't compile.
 */
export interface ParameterTypes {
  string: string; // built in: "quoted text"
  word: string; // built in: one word, no quotes
  int: number; // built in
  float: number; // built in
  shares: number; // below: "10,000" → 10000
  text: string; // below: the rest of the line, quotes and all
  dollars: number; // below: "$4.99" → 4990000 (millionths of a dollar)
}

// "10,000" reads naturally to Maya; {shares} turns it into 10000.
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

// The rest of the line, as written: for text that has its own quotes and apostrophes, such as an error message.
// It must come last in a step's text.
defineParameterType({ name: 'text', regexp: /.+/u, transformer: (s: string) => s });
