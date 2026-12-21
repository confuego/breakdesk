// Calling Claude through the gateway the way an agent does, with Anthropic's SDK. Used by the gateway's steps.
import Anthropic from '@anthropic-ai/sdk';
import type { BreakdeskWorld } from './world.ts';

/**
 * Anthropic's SDK as an agent sets it up: the gateway as its base URL, and the agent's token as the API key. The token
 * is "an agent"'s, unless `token` gives another one.
 */
export function agentClient(
  world: BreakdeskWorld,
  headers: Record<string, string>,
  token: string = world.gateway.agentToken,
) {
  return new Anthropic({
    baseURL: world.requireGateway().url,
    apiKey: token,
    defaultHeaders: headers,
    // The SDK retries some errors by default; a scenario checks what one call does.
    maxRetries: 0,
  });
}

export const QUESTION = {
  model: 'claude-haiku-5-5',
  max_tokens: 200,
  messages: [{ role: 'user' as const, content: 'Why did 600 shares of the order never reach client accounts?' }],
};

/** Runs an agent's call, keeping Claude's answer or the error the agent's SDK reported. */
export async function agentCalls(world: BreakdeskWorld, call: () => Promise<Anthropic.Message>) {
  world.gateway.agentsReply = await call().catch((err: unknown) =>
    err instanceof Error ? err : new Error(String(err)),
  );
}
