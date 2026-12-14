// Typed Given/When/Then. The argument types come from the step's own text:
//   Given('order {string} filled {shares} shares', (world, orderId, filled) => ...)
// infers orderId: string and filled: number. At run time each argument is checked against
// that type before the step runs, and the world is checked to be a BreakdeskWorld, so
// step code needs no `any`, no casts and no annotations.
import { Given as qpGiven, When as qpWhen, Then as qpThen, setWorldConstructor } from 'quickpickle';
import type { ParameterTypes } from './parameter-types.ts';
import { BreakdeskWorld } from './world.ts';

setWorldConstructor(BreakdeskWorld);

/** 'order {string} filled {shares} shares' → [string, number]. An unknown {placeholder} is a compile error. */
export type StepArgs<Text extends string> = Text extends `${string}{${infer Name}}${infer Rest}`
  ? Name extends keyof ParameterTypes
    ? [ParameterTypes[Name], ...StepArgs<Rest>]
    : [`Unknown parameter type {${Name}}: add it to ParameterTypes`]
  : [];

export type Step<Text extends string> = (world: BreakdeskWorld, ...args: StepArgs<Text>) => void | Promise<void>;

const runtimeType = {
  string: 'string',
  word: 'string',
  int: 'number',
  float: 'number',
  shares: 'number',
  dollars: 'number',
  time: 'instant',
  text: 'string',
} satisfies Record<keyof ParameterTypes, 'string' | 'number' | 'instant'>;

function hasType(value: unknown, expected: 'string' | 'number' | 'instant'): boolean {
  return expected === 'instant' ? value instanceof Temporal.Instant : typeof value === expected;
}

function isParameterName(name: string): name is keyof ParameterTypes {
  return Object.hasOwn(runtimeType, name);
}

/** Runtime half of StepArgs: do the values QuickPickle passed have the types the step's text promises? */
function argsMatch<Text extends string>(text: Text, args: unknown[]): args is StepArgs<Text> {
  const names = [...text.matchAll(/\{(\w+)\}/gu)].map((m) => m[1] ?? '');
  return (
    names.length === args.length &&
    names.every((name, i) => isParameterName(name) && hasType(args[i], runtimeType[name]))
  );
}

function typed(register: typeof qpGiven) {
  return <Text extends string>(text: Text, step: Step<Text>): void => {
    register(text, (world: unknown, ...args: unknown[]) => {
      if (!(world instanceof BreakdeskWorld))
        throw new TypeError('Step received an unexpected world; is steps.ts in setupFiles?');
      // QuickPickle appends the step's data table or doc string (undefined when there is none).
      // Typed steps don't take those yet; when one needs to, add it to StepArgs.
      const placeholderCount = text.match(/\{\w+\}/gu)?.length ?? 0;
      const values = args.slice(0, placeholderCount);
      if (args.slice(placeholderCount).some((extra) => extra !== undefined)) {
        throw new Error(`Step "${text}" got a data table or doc string, which typed steps don't support yet`);
      }
      if (!argsMatch(text, values))
        throw new Error(`Step "${text}" got arguments of the wrong type: ${JSON.stringify(values)}`);
      return step(world, ...values);
    });
  };
}

export const Given = typed(qpGiven);
export const When = typed(qpWhen);
export const Then = typed(qpThen);
