// Decides whether the gateway can work out what a call to Claude will cost. It can when the budget file has a price
// for the call's model, and the call uses only options charged by the token. Anything else is refused, because the
// gateway would count it as cheaper than it is.
import { type } from 'arktype';
import { Result } from 'better-result';
import type { Model, Models } from './budget.ts';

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

/** The parts of a call the gateway looks at. Claude checks the rest, and `checkTools` checks each tool. */
const CallSchema = type('string.json.parse').to({ model: '1 <= string <= 100', 'tools?': 'unknown[]' });

const ToolSchema = type({ 'type?': 'string | null' });
type Tool = typeof ToolSchema.infer;

/** What an agent is told when its call is badly formed. The log says exactly what was wrong. */
const BADLY_FORMED = "The call must be JSON with a model's name, and any tools must be a list of objects";

/**
 * The most problems a refusal lists. The agent decides how many options and tools a call has: without a limit, one call
 * could fill the answer and the log with hundreds of thousands of lines.
 */
const MOST_PROBLEMS = 5;

/** A call the gateway can price: its model, and the text to send to Claude. */
export type PricedCall = Readonly<{ model: Model; text: string }>;

/** Why a call is refused: what to tell the agent, and what to log. */
export type Refusal = Readonly<{ answer: string; logged: string }>;

/**
 * Checks that the gateway can work out what a call costs. `body` is the call as the agent sent it, and `beta` is its
 * anthropic-beta header, if it has one.
 *
 * Send Claude the text this returns, never `body`. JSON can name the model twice:
 *
 *   {"model": "claude-opus-5-5", "model": "claude-haiku-5-5"}
 *
 * The gateway reads the last one and uses Haiku's price, but Claude might read the first and charge for Opus. The text
 * returned is written from what the gateway read, so it names only Haiku.
 */
export function pricedCall(body: string, beta: string | undefined, models: Models): Result<PricedCall, Refusal> {
  const call = CallSchema(body);
  if (call instanceof type.errors) return Result.err({ answer: BADLY_FORMED, logged: call.summary });
  const tools = checkTools(call.tools ?? []);
  if (tools.isErr()) return Result.err({ answer: BADLY_FORMED, logged: tools.error });
  const model = models.get(call.model);
  const problems = [
    ...(model === undefined ? [unpricedModel(call.model, models)] : []),
    ...unpricedOptions(call),
    ...unpricedTools(tools.value),
    ...unpricedBeta(beta),
  ];
  if (model === undefined || problems.length > 0) {
    const listed = list(problems);
    return Result.err({ answer: listed, logged: listed });
  }
  return Result.ok({ model, text: JSON.stringify(call) });
}

/**
 * The tools, or what's wrong with the first bad one. ArkType could check the whole list, but it would collect every
 * problem in it: for a call with millions of bad tools, that takes gigabytes of memory.
 */
function checkTools(tools: readonly unknown[]): Result<Tool[], string> {
  const checked: Tool[] = [];
  for (const [index, item] of tools.entries()) {
    const tool = ToolSchema(item);
    if (tool instanceof type.errors) return Result.err(`tools[${index}]: ${tool.summary}`);
    checked.push(tool);
  }
  return Result.ok(checked);
}

/** The first few problems, and how many more there are. */
function list(problems: readonly string[]): string {
  const more = problems.length - MOST_PROBLEMS;
  return problems.slice(0, MOST_PROBLEMS).join('; ') + (more > 0 ? `; and ${more} more` : '');
}

function unpricedModel(model: string, models: Models): string {
  const known = [...models.keys()].join(', ');
  return `The gateway has no price for the model ${JSON.stringify(model)} (it has prices for ${known})`;
}

// Each of these returns what's wrong with one part of a call: an empty list if the gateway can price it.

function unpricedOptions(call: object): string[] {
  return Object.keys(call)
    .filter((option) => !CHARGED_BY_TOKEN.has(option))
    .map((option) => `The gateway can't price the option ${quoted(option)}`);
}

/**
 * A tool the agent runs itself has no type, or the type "custom". Every other type is one of Anthropic's own tools,
 * and some of those, such as web search, are charged per use.
 */
function unpricedTools(tools: readonly Tool[]): string[] {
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
