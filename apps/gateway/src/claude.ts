// Passes agents' calls on to Claude. The gateway takes Anthropic's own request (POST /v1/messages), so an agent uses
// Anthropic's SDK with the gateway's URL as its base URL, its own token as the API key, and the case in a header:
//
//   new Anthropic({ baseURL: gatewayUrl, apiKey: agentToken, defaultHeaders: { 'breakdesk-case': caseId } })
//
// Each call goes through five steps, in order, and stops at the first that refuses it:
// 1. `checkToken`: the agent's token is one the gateway knows, and it hasn't expired;
// 2. `limitCalls`: the agent hasn't used up its calls for this minute;
// 3. `checkCase`: the call names its case;
// 4. `limitSize` and `checkPrice`: the call isn't too large, and the gateway can work out what it will cost
//    (priced-call.ts);
// 5. `passOn`: the call goes to Anthropic with the gateway's own API key, and Claude's answer comes back.
import { type } from 'arktype';
import { Result } from 'better-result';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { defineMiddleware } from 'hono/handler';
import { proxy } from 'hono/proxy';
import { rateLimiter, type MemoryStore, type RateLimitInfo } from 'hono-rate-limiter';
import type { Agent, Agents } from './agents.ts';
import type { Budget } from './budget.ts';
import type { Logger } from './log.ts';
import { pricedCall } from './priced-call.ts';

/** Where the gateway sends calls, and the key it sends them with. */
export type Anthropic = Readonly<{ url: URL; apiKey: string }>;

/** What the steps before `passOn` found out about a call. */
type CallVariables = {
  agent: Agent;
  /** True when the agent sent its token as `Authorization: Bearer`, false for `x-api-key`. */
  bearer: boolean;
  caseId: string;
  /** The call to send to Claude, as JSON text, once `checkPrice` has checked it. Never sent back to the agent. */
  checkedCall: string;
  /** How many calls the agent has made this minute, and when the count starts again. Set by `limitCalls`. */
  rateLimit: RateLimitInfo;
};

/** The Hono environment of the route agents call Claude through. */
export type CallEnv = { Variables: CallVariables };

/** What `claudeRoutes` needs. */
export type ClaudeRoutesOptions = Readonly<{
  agents: Agents;
  budget: Budget;
  anthropic: Anthropic;
  /** Where each agent's calls this minute are counted. The caller shuts it down when the gateway closes. */
  callCounts: MemoryStore<CallEnv>;
  log: Logger;
}>;

/** A case ID: letters, digits, dots, dashes and underscores, so it's safe to write in a log line. */
const CASE = /^[A-Za-z0-9._-]{1,100}$/u;

/**
 * The SDK sends the API key as `Authorization: Bearer <key>` (versions 1.x) or `x-api-key` (older versions). HTTP
 * lets the word "Bearer" be written in any case; the token itself is case-sensitive.
 */
const BEARER = 'bearer ';

/** The token in an `Authorization: Bearer <token>` header, or undefined if there's no such header. */
function bearerToken(authorization: string | undefined): string | undefined {
  if (authorization === undefined || !authorization.toLowerCase().startsWith(BEARER)) return undefined;
  const token = authorization.slice(BEARER.length);
  return token === '' ? undefined : token;
}

/**
 * The request headers passed on to Anthropic. Every other header is dropped, so the agent's token, its case and
 * anything else it sends never leave the gateway.
 */
const PASSED_ON = ['content-type', 'accept', 'anthropic-version'];

const BYTES_PER_MB = 1024 * 1024;

/**
 * The response headers passed back to the agent: what the answer is, and how long to wait before trying again.
 * Every other header, such as Anthropic's organization ID and rate limits, stays in the gateway.
 */
const PASSED_BACK = ['content-type', 'retry-after'];

/** How long before a token expires the gateway starts warning about it, on every call. */
const WARN_BEFORE = Temporal.Duration.from({ hours: 14 * 24 });

/** The part of Claude's error the gateway passes back. */
const ClaudeErrorSchema = type({ error: { type: 'string', message: 'string' } });

/** The route agents call Claude through. */
export function claudeRoutes({ agents, budget, anthropic, callCounts, log }: ClaudeRoutesOptions) {
  const { models, callsAMinutePerAgent } = budget;
  const checkToken = defineMiddleware<{ Variables: CallVariables }>(async (c, next) => {
    const bearer = bearerToken(c.req.header('authorization'));
    const agent = agents.named(bearer ?? c.req.header('x-api-key'));
    if (agent === undefined) {
      return refuse(c, 401, 'authentication_error', 'The gateway needs a valid agent token as the API key');
    }
    const now = Temporal.Now.instant();
    const fields = { 'breakdesk.agent.name': agent.name, 'breakdesk.agent.token_expires': agent.expires.toString() };
    if (Temporal.Instant.compare(agent.expires, now) <= 0) {
      log.warn(fields, 'Refused a call with an expired agent token');
      // The same answer as an unknown token, so a caller can't learn which old tokens were once real.
      return refuse(c, 401, 'authentication_error', 'The gateway needs a valid agent token as the API key');
    }
    if (Temporal.Instant.compare(agent.expires, now.add(WARN_BEFORE)) <= 0) {
      log.warn(fields, 'This agent token expires soon: give the agent a new one');
    }
    c.set('agent', agent);
    c.set('bearer', bearer !== undefined);
    return next();
  });

  // Counts each agent's calls in a minute, by its name, so one agent can't crowd out the others. It comes before the
  // call is read, so a flood of calls costs the gateway little. Calls it refuses count too, until the minute is up.
  const limitCalls = rateLimiter<CallEnv>({
    windowMs: 60_000,
    limit: callsAMinutePerAgent,
    keyGenerator: (c) => c.var.agent.name,
    store: callCounts,
    // Its own headers would tell the agent how many calls it has left; the gateway passes back only Retry-After.
    standardHeaders: false,
    handler: (c) => {
      const { resetTime, used } = c.var.rateLimit;
      // Whole seconds, rounded up, so an agent that waits that long is never refused again for the same minute. The
      // store always sets `resetTime`; a whole minute is the safe answer if it ever didn't.
      const wait =
        resetTime === undefined
          ? 60
          : Math.max(1, Math.ceil((resetTime.getTime() - Temporal.Now.instant().epochMilliseconds) / 1000));
      // Only the first refusal in each minute is logged, so an agent sending calls in a loop can't flood the log.
      if (used === callsAMinutePerAgent + 1) {
        log.warn(
          { 'breakdesk.agent.name': c.var.agent.name, 'breakdesk.agent.calls_a_minute': callsAMinutePerAgent },
          'Refused a call: the agent has made all its calls for this minute. Its next ones this minute are refused without a log line',
        );
      }
      c.header('retry-after', String(wait));
      // The library's type says this returns nothing, so the refusal is set as the answer instead.
      c.res = refuse(
        c,
        429,
        'rate_limit_error',
        `The agent may make ${callsAMinutePerAgent} calls a minute: try again in ${wait} seconds`,
      );
    },
  });

  const checkCase = defineMiddleware<{ Variables: CallVariables }>(async (c, next) => {
    const caseId = c.req.header('breakdesk-case');
    if (caseId === undefined || !CASE.test(caseId)) {
      return refuse(
        c,
        400,
        'invalid_request_error',
        'Every call must name its case in the breakdesk-case header: 1 to 100 letters, digits, dots, dashes or underscores',
      );
    }
    c.set('caseId', caseId);
    return next();
  });

  const refuseTooLarge = (c: Context<{ Variables: CallVariables }>, problem: string) => {
    const fields = { 'breakdesk.agent.name': c.var.agent.name, 'breakdesk.case.id': c.var.caseId };
    log.warn({ ...fields, 'error.message': problem }, "Refused a call that's too large");
    return refuse(c, 413, 'request_too_large', problem);
  };

  // Which model a call is for is only known once it's read, so this stops reading at the largest limit any model has.
  // `checkPrice` then applies the model's own. Every model has a limit here: if the budget file doesn't give it one,
  // `readBudget` gave it the file's `max_call_mb`.
  const largestMb = Math.max(...Array.from(models.values(), ({ maxCallMb }) => maxCallMb));
  const limitSize = defineMiddleware<{ Variables: CallVariables }>((c, next) =>
    bodyLimit({
      maxSize: largestMb * BYTES_PER_MB,
      onError: () => refuseTooLarge(c, `The call is over ${largestMb} MB, the most the gateway takes`),
    })(c, next),
  );

  const checkPrice = defineMiddleware<{ Variables: CallVariables }>(async (c, next) => {
    const body = await c.req.text();
    const call = pricedCall(body, c.req.header('anthropic-beta'), models);
    if (call.isErr()) {
      const { answer, logged } = call.error;
      log.warn(
        { 'breakdesk.agent.name': c.var.agent.name, 'breakdesk.case.id': c.var.caseId, 'error.message': logged },
        "Refused a call the gateway can't price",
      );
      return refuse(c, 400, 'invalid_request_error', answer);
    }
    const { model, text } = call.value;
    if (Buffer.byteLength(body) > model.maxCallMb * BYTES_PER_MB) {
      return refuseTooLarge(c, `The call is over ${model.maxCallMb} MB, the most the gateway takes for this model`);
    }
    c.set('checkedCall', text);
    return next();
  });

  /**
   * Passes Claude's error back with its status and type, but the gateway's own message: Claude's message can name
   * the gateway's Anthropic account or settings. The original message is logged instead.
   */
  async function claudeError(answer: Response, headers: Headers, fields: Readonly<Record<string, string | number>>) {
    const body = ClaudeErrorSchema(await answer.json().catch((): unknown => undefined));
    const errorType = body instanceof type.errors ? 'api_error' : body.error.type;
    log.warn(
      {
        ...fields,
        'http.response.status_code': answer.status,
        'error.type': errorType,
        'error.message': body instanceof type.errors ? 'Claude sent no error in its answer' : body.error.message,
      },
      'Claude answered with an error',
    );
    headers.set('content-type', 'application/json');
    return Response.json(
      { type: 'error', error: { type: errorType, message: `Claude answered with an error: ${errorType}` } },
      { status: answer.status, headers },
    );
  }

  const passOn = async (c: Context<{ Variables: CallVariables }>) => {
    const fields = { 'breakdesk.agent.name': c.var.agent.name, 'breakdesk.case.id': c.var.caseId };
    // The gateway's key goes in the same header the agent used.
    const headers = new Headers(
      c.var.bearer ? { authorization: `Bearer ${anthropic.apiKey}` } : { 'x-api-key': anthropic.apiKey },
    );
    for (const name of PASSED_ON) {
      const value = c.req.header(name);
      if (value !== undefined) headers.set(name, value);
    }
    // The path is always /v1/messages on Anthropic's URL; only the query string (such as the SDK's `?beta=true`)
    // comes from the agent, so a call can't be sent anywhere else.
    const target = new URL(`/v1/messages${new URL(c.req.url).search}`, anthropic.url);
    const started = performance.now();
    // `raw` passes on the method and the agent hanging up; `headers` and `body` replace the agent's entirely.
    const answer = await Result.tryPromise({
      try: () => proxy(target, { raw: c.req.raw, headers, body: c.var.checkedCall }),
      catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
    });
    const duration_ms = Math.round(performance.now() - started);
    if (answer.isErr()) {
      log.error({ err: answer.error, ...fields, duration_ms }, "Couldn't reach Claude");
      return refuse(c, 502, 'api_error', "The gateway couldn't reach Claude");
    }
    const { status } = answer.value;
    const passedBack = new Headers();
    for (const name of PASSED_BACK) {
      const value = answer.value.headers.get(name);
      if (value !== null) passedBack.set(name, value);
    }
    if (status >= 400) return claudeError(answer.value, passedBack, { ...fields, duration_ms });
    // Logged when Claude starts answering: for an answer sent in pieces, before the last piece.
    log.info({ ...fields, 'http.response.status_code': status, duration_ms }, 'Passed a call to Claude');
    return new Response(answer.value.body, { status, headers: passedBack });
  };

  return new Hono<{ Variables: CallVariables }>().post(
    '/v1/messages',
    checkToken,
    limitCalls,
    checkCase,
    limitSize,
    checkPrice,
    passOn,
  );
}

/** Refuses a call with an error in Anthropic's format, so the agent's SDK reports it like one of Claude's own. */
function refuse(c: Context, status: 400 | 401 | 413 | 429 | 502, errorType: string, message: string) {
  return c.json({ type: 'error', error: { type: errorType, message } }, status);
}
