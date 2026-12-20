// Stops waiting for GitHub after a while, for the requests that only inform, so they don't hold up the watcher.
import { once } from 'node:events';

/**
 * What `ask` resolves to, or a failure when `ms` milliseconds pass first. `ask` gives the signal to its request, which
 * cancels it. That isn't enough on its own: Octokit may renew the bot's token before the request, and it treats an
 * answer cut off halfway as an empty one. So this also fails by itself when the time is up.
 */
export function withTimeLimit<T>(ms: number, ask: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const signal = AbortSignal.timeout(ms);
  const timeIsUp = once(signal, 'abort').then((): never => {
    throw signal.reason;
  });
  return Promise.race([timeIsUp, ask(signal)]);
}
