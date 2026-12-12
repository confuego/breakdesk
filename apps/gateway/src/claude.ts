// Passes agents' calls on to Claude. The gateway takes Anthropic's own request (POST /v1/messages), so an agent uses
// Anthropic's SDK with the gateway's URL as its base URL, its own token as the API key, and the case in a header:
//
//   new Anthropic({ baseURL: gatewayUrl, apiKey: agentToken, defaultHeaders: { 'breakdesk-case': caseId } })
//
// The SDK sends the API key as `Authorization: Bearer <key>` (versions 1.x) or as `x-api-key` (older versions), so the
// gateway reads the agent's token from either. It checks the token and the case, then sends the request to Anthropic
// with its own API key, in the same header the agent used, and streams Claude's answer back unchanged, whether it's
// one JSON body or a stream of events.
import { Result } from 'better-result';
import { Hono, type Context } from 'hono';
import { proxy } from 'hono/proxy';
import type { Agents } from './agents.ts';
import type { Logger } from './log.ts';

/** Where the gateway sends calls, and the key it sends them with. */
export type Anthropic = Readonly<{ url: URL; apiKey: string }>;

/** A case ID: letters, digits, dots, dashes and underscores, so it's safe to write in a log line. */
const CASE = /^[A-Za-z0-9._-]{1,100}$/;

/**
 * The request headers passed on to Anthropic. Every other header is dropped, so the agent's token, its case and
 * anything else it sends never leave the gateway.
 */
const PASSED_ON = ['content-type', 'accept', 'anthropic-version', 'anthropic-beta'];

/** The route agents call Claude through. */
export function claudeRoutes(agents: Agents, anthropic: Anthropic, log: Logger) {
  return new Hono().post('/v1/messages', async (c) => {
    const bearer = /^Bearer (.+)$/i.exec(c.req.header('authorization') ?? '')?.[1];
    const agent = agents.named(bearer ?? c.req.header('x-api-key'));
    if (agent === undefined) {
      return refuse(c, 401, 'authentication_error', 'The gateway needs a valid agent token as the API key');
    }
    const caseId = c.req.header('breakdesk-case');
    if (caseId === undefined || !CASE.test(caseId)) {
      return refuse(
        c,
        400,
        'invalid_request_error',
        'Every call must name its case in the breakdesk-case header: 1 to 100 letters, digits, dots, dashes or underscores',
      );
    }
    const fields = { 'breakdesk.agent.name': agent, 'breakdesk.case.id': caseId };
    const headers = new Headers(
      bearer === undefined ? { 'x-api-key': anthropic.apiKey } : { authorization: `Bearer ${anthropic.apiKey}` },
    );
    for (const name of PASSED_ON) {
      const value = c.req.header(name);
      if (value !== undefined) headers.set(name, value);
    }
    // The path is always /v1/messages on Anthropic's URL; only the query string (such as the SDK's `?beta=true`)
    // comes from the agent, so a call can't be sent anywhere else.
    const target = new URL(`/v1/messages${new URL(c.req.url).search}`, anthropic.url);
    const started = performance.now();
    // `raw` passes on the method, the body (as a stream, not read into memory) and the agent hanging up; `headers`
    // replaces the agent's headers entirely.
    const answer = await Result.tryPromise({
      try: () => proxy(target, { raw: c.req.raw, headers }),
      catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
    });
    const duration_ms = Math.round(performance.now() - started);
    if (answer.isErr()) {
      log.error({ err: answer.error, ...fields, duration_ms }, "Couldn't reach Claude");
      return refuse(c, 502, 'api_error', "The gateway couldn't reach Claude");
    }
    // Logged when Claude starts answering: for a stream, before the answer has finished.
    log.info({ ...fields, 'http.response.status_code': answer.value.status, duration_ms }, 'Passed a call to Claude');
    return answer.value;
  });
}

/** Refuses a call with an error in Anthropic's format, so the agent's SDK reports it like one of Claude's own. */
function refuse(c: Context, status: 400 | 401 | 502, type: string, message: string) {
  return c.json({ type: 'error', error: { type, message } }, status);
}
