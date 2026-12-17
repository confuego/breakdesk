// What the watcher (watch.ts) needs from a way of waiting for its next check. There are two: polling.ts, and
// event-streams.ts for bots that GitHub gives access to its event streams. waiting.ts picks between them.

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

/** How long the strategies wait. */
export type WaitOptions = {
  /** The time between regular checks. */
  intervalSeconds: number;
  /** The shortest time between a check and one that an event asks for. Only event streams use it. */
  gapSeconds: number;
};
