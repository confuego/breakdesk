// Decides whether the gateway can work out what a call to Claude will cost. It can when the budget file has a price
// for the call's model, and the call uses only options charged by the token. Anything else is refused, because the
// gateway would count it as cheaper than it is.
import { type } from 'arktype';
import { Result } from 'better-result';
import type { Prices } from './budget.ts';

/**
 * The options of Anthropic's Messages API that are charged only by the token, at the model's price. An option that
 * isn't listed is refused, so a new one can't cost money nobody counts. These are some that are left out:
 * - `speed`: fast mode costs twice as much per token;
 * - `inference_geo`: keeping a call in the US costs 10% more;
 * - `container`: running code on Anthropic's servers is charged by the hour.
 */
const CHARGED_BY_TOKEN = new Set([
  'model',
  'max_tokens',
  'messages',
  'system',
  'stream',
  'stop_sequences',
  'thinking',
  'output_config',
  'cache_control',
  'metadata',
  'temperature',
  'top_p',
  'top_k',
  'tools',
  'tool_choice',
]);

/** The parts of a call the gateway looks at. Claude checks the rest. */
const CallSchema = type('string.json.parse').to({
  model: '1 <= string <= 100',
  'tools?': type({ 'type?': 'string | null' }).array(),
});

/** The most problems a refusal lists. A call can have any number of made-up options, and the refusal is logged too. */
const MOST_PROBLEMS = 5;

/**
 * The call in `body`, as text to send to Claude, or everything that stops the gateway pricing it. `beta` is the call's
 * anthropic-beta header, if it has one. The text is written from what was checked, not copied from `body`: JSON can
 * repeat a key, and Claude might read the one the gateway didn't check.
 */
export function pricedCall(body: string, beta: string | undefined, prices: Prices): Result<string, string> {
  const call = CallSchema(body);
  if (call instanceof type.errors) return Result.err(`The call isn't a request Claude understands: ${call.summary}`);
  const problems = [
    ...unpricedModel(call.model, prices),
    ...unpricedOptions(call),
    ...unpricedTools(call.tools ?? []),
    ...unpricedBeta(beta),
  ];
  if (problems.length === 0) return Result.ok(JSON.stringify(call));
  const more = problems.length - MOST_PROBLEMS;
  return Result.err(problems.slice(0, MOST_PROBLEMS).join('; ') + (more > 0 ? `; and ${more} more` : ''));
}

// Each of these returns what's wrong with one part of a call: an empty list if the gateway can price it.

function unpricedModel(model: string, prices: Prices): string[] {
  if (prices.has(model)) return [];
  const known = [...prices.keys()].join(', ');
  return [`The gateway has no price for the model ${JSON.stringify(model)} (it has prices for ${known})`];
}

function unpricedOptions(call: object): string[] {
  return Object.keys(call)
    .filter((option) => !CHARGED_BY_TOKEN.has(option))
    .map((option) => `The gateway can't price the option ${quoted(option)}`);
}

/**
 * A tool the agent runs itself has no type, or the type "custom". Every other type is one of Anthropic's own tools,
 * and some of those, such as web search, are charged per use.
 */
function unpricedTools(tools: readonly { type?: string | null }[]): string[] {
  return tools
    .map((tool) => tool.type ?? 'custom')
    .filter((kind) => kind !== 'custom')
    .map((kind) => `The gateway can't price Anthropic's own tools, only tools the agent runs itself: ${quoted(kind)}`);
}

/** A beta feature can add options inside the call that cost extra, so none is let through until it has a price. */
function unpricedBeta(beta: string | undefined): string[] {
  if (beta === undefined) return [];
  return ["The gateway can't price Anthropic's beta features: leave out the anthropic-beta header"];
}

/** The start of a name the agent chose, in quotes: enough to recognise it, however long it is. */
function quoted(name: string): string {
  return JSON.stringify(name.slice(0, 100));
}
