// A stand-in for Anthropic's API, so scenarios can check what the gateway sends to Claude and what agents get back,
// without calling (or paying for) the real one. Each scenario that starts the gateway gets its own, on a free port.
import { createAdaptorServer } from '@hono/node-server';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { once } from 'node:events';

/** What the fake Claude got: one entry per call, in order. */
export type ReceivedCall = Readonly<{
  headers: Readonly<Record<string, string>>;
  query: string;
  /** The call's JSON exactly as it was sent. */
  text: string;
  body: unknown;
}>;

/** How the fake Claude answers: with a message, or with an error such as Anthropic's 529 "overloaded". */
export type FakeAnswer = { kind: 'message' } | { kind: 'error'; status: 500 | 529; type: string; message: string };

export type FakeClaude = {
  /** Where it listens, e.g. http://localhost:43123. */
  readonly url: string;
  readonly calls: ReceivedCall[];
  /** How it answers the next calls. A message by default. */
  answer: FakeAnswer;
  /** The text of every answer it gives. */
  readonly text: string;
  /** The headers it sends with every answer, as Anthropic does, besides its content-type. */
  readonly headers: Readonly<Record<string, string>>;
  /** Stops it. Closing it again does nothing. */
  close: () => Promise<void>;
};

const TEXT = 'The 600 shares went to an account the allocation service did not recognise.';

/** Headers Anthropic sends with its answers that agents don't need, and which name the gateway's own account. */
const HEADERS = {
  'request-id': 'req_fake',
  'anthropic-organization-id': 'org-fake',
  'anthropic-ratelimit-requests-remaining': '49',
};

/** Starts a fake Claude on a free port. */
export async function startFakeClaude(): Promise<FakeClaude> {
  const calls: ReceivedCall[] = [];
  // Read by each call, so a step can change how the fake answers after it has started.
  let answerWith: FakeAnswer = { kind: 'message' };
  const app = new Hono().post('/v1/messages', async (c) => {
    const text = await c.req.text();
    const body: unknown = JSON.parse(text);
    calls.push({ headers: c.req.header(), query: new URL(c.req.url).search, text, body });
    const answer = answerWith;
    if (answer.kind === 'error') {
      // A plain Response, because Hono's types don't list Anthropic's own 529 status.
      return Response.json(
        { type: 'error', error: { type: answer.type, message: answer.message } },
        { status: answer.status, headers: HEADERS },
      );
    }
    const model = typeof body === 'object' && body !== null && 'model' in body ? body.model : 'unknown';
    const usage = { input_tokens: 25, output_tokens: 18 };
    const message = { id: 'msg_fake', type: 'message', role: 'assistant', model, stop_sequence: null };
    const wantsStream = typeof body === 'object' && body !== null && 'stream' in body && body.stream === true;
    if (!wantsStream) {
      return c.json(
        { ...message, content: [{ type: 'text', text: TEXT }], stop_reason: 'end_turn', usage },
        200,
        HEADERS,
      );
    }
    // The events Anthropic sends for a streamed answer, in order, with the text split in two.
    const events: [string, unknown][] = [
      ['message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null, usage } }],
      ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
      ...[TEXT.slice(0, 20), TEXT.slice(20)].map((piece): [string, unknown] => [
        'content_block_delta',
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: piece } },
      ]),
      ['content_block_stop', { type: 'content_block_stop', index: 0 }],
      [
        'message_delta',
        {
          type: 'message_delta',
          delta: { stop_reason: 'end_turn', stop_sequence: null },
          usage: { output_tokens: usage.output_tokens },
        },
      ],
      ['message_stop', { type: 'message_stop' }],
    ];
    return streamSSE(c, async (stream) => {
      for (const [event, data] of events) await stream.writeSSE({ event, data: JSON.stringify(data) });
    });
  });
  const server = createAdaptorServer({ fetch: app.fetch });
  server.listen(0);
  await once(server, 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error(`Unexpected server address: ${address}`);
  return {
    url: `http://localhost:${address.port}`,
    calls,
    get answer() {
      return answerWith;
    },
    set answer(answer) {
      answerWith = answer;
    },
    text: TEXT,
    headers: { ...HEADERS, 'content-type': 'application/json' },
    close: async () => {
      if (server.listening) await server[Symbol.asyncDispose]();
    },
  };
}
