// What the watcher (watch.ts) needs from a way of waiting for its next check. There are two: polling.ts, and
// event-streams.ts for bots that GitHub gives access to its event streams. waiting.ts picks between them.

/**
 * Whether the watcher uses GitHub's event streams:
 * - `on`: yes, so it hears about a review straight away;
 * - `no-access`: GitHub refused the bot access, so only regular checks find reviews for the rest of this run;
 * - `no-answer`: GitHub hasn't said whether the bot has access. It polls, and asks again before each wait.
 */
export type EventStreamUse = 'on' | 'no-access' | 'no-answer';

/** Decides when the watcher checks next. */
export type WaitStrategy = {
  /**
   * Waits until the next check is due, given the pull requests that are open now. Before it starts waiting, calls
   * `onWait` with the longest the wait can take, in seconds.
   */
  untilNextCheck(pullRequests: number[], onWait: (seconds: number) => void): Promise<void>;
  /** Stops anything still running. */
  close(): void;
};
