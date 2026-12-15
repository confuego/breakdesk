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

/**
 * The call in `body`, as text to send to Claude, or why the gateway can't price it. The text is written from what was
 * checked, not copied from `body`: JSON can repeat a key, and Claude might read the one the gateway didn't check.
 */
export function pricedCall(body: string, prices: Prices): Result<string, string> {
  const call = CallSchema(body);
  if (call instanceof type.errors) return Result.err(`The call isn't a request Claude understands: ${call.summary}`);
  if (!prices.has(call.model)) {
    return Result.err(
      `The gateway has no price for the model ${JSON.stringify(call.model)}. It has prices for: ${[...prices.keys()].join(', ')}`,
    );
  }
  const unpriced = Object.keys(call).find((option) => !CHARGED_BY_TOKEN.has(option));
  if (unpriced !== undefined) {
    return Result.err(`The gateway can't price the option ${JSON.stringify(unpriced.slice(0, 100))}`);
  }
  // A tool the agent runs itself has no type, or the type "custom". Every other type is one of Anthropic's own tools,
  // and some of those, such as web search, are charged per use.
  const tool = call.tools?.find(({ type: kind }) => kind !== undefined && kind !== null && kind !== 'custom');
  if (tool !== undefined) {
    return Result.err(
      `The gateway can't price Anthropic's own tools, only tools the agent runs itself: ${JSON.stringify(tool.type?.slice(0, 100))}`,
    );
  }
  return Result.ok(JSON.stringify(call));
}
