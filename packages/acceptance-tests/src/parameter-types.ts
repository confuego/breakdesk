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
}

// "10,000" reads naturally to Maya; {shares} turns it into 10000.
defineParameterType({
  name: 'shares',
  regexp: /\d{1,3}(?:,\d{3})+|\d+/,
  transformer: (s: string) => Number(s.replaceAll(',', '')),
});
