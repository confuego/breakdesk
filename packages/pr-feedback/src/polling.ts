// The polling strategy: the watcher checks GitHub at a regular interval. It works for every bot.
import { setTimeout as sleep } from 'node:timers/promises';
import type { WaitStrategy } from './wait-strategy.ts';

export class Polling implements WaitStrategy {
  private readonly intervalSeconds: number;

  /** `intervalSeconds` is the time between checks. */
  constructor(intervalSeconds: number) {
    this.intervalSeconds = intervalSeconds;
  }

  async untilNextCheck(_pullRequests: number[], onWait: (seconds: number) => void): Promise<void> {
    onWait(this.intervalSeconds);
    await sleep(this.intervalSeconds * 1000);
  }

  /** Does nothing: polling leaves nothing running between waits. */
  close(): void {}
}
