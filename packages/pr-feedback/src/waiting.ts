// Picks how the watcher waits for its next check: with GitHub's event streams when the bot has access to them, and by
// polling when it doesn't. It asks GitHub when the watcher starts. If GitHub takes access away while it runs, it swaps to
// polling for the rest of the run.
import { NoEventStreams } from './errors.ts';
import { checkAccess, EventStreams, type EventStreamOptions } from './event-streams.ts';
import type { BotSession } from './github-app.ts';
import { Polling } from './polling.ts';
import type { EventStreamUse, WaitStrategy } from './wait-strategy.ts';

export class Waiting {
  private readonly session: BotSession;
  private readonly options: EventStreamOptions;
  /** Polling until GitHub says the bot has access to event streams, because polling always works. */
  private strategy: WaitStrategy;
  private eventStreamUse: EventStreamUse = 'no-answer';

  private constructor(session: BotSession, options: EventStreamOptions) {
    this.session = session;
    this.options = options;
    this.strategy = new Polling(options.intervalSeconds);
  }

  /** Asks GitHub whether the bot has access to event streams, and starts with the strategy that fits. */
  static async start(session: BotSession, options: EventStreamOptions): Promise<Waiting> {
    const waiting = new Waiting(session, options);
    await waiting.chooseStrategy({ level: 'warn' });
    return waiting;
  }

  /** Whether the watcher uses event streams now. It can change during a wait, if GitHub takes access away. */
  get eventStreams(): EventStreamUse {
    return this.eventStreamUse;
  }

  /** Waits until the next check is due, with the strategy that fits now (see WaitStrategy). */
  async untilNextCheck(pullRequests: number[], onWait: (seconds: number) => void): Promise<void> {
    // `start` has already warned that GitHub didn't answer.
    if (this.eventStreamUse === 'no-answer') await this.chooseStrategy({ level: 'debug' });
    await this.strategy.untilNextCheck(pullRequests, onWait);
  }

  /** Stops anything still running. An open stream would keep the program from ending. */
  close(): void {
    this.strategy.close();
  }

  /** Asks GitHub about access, and picks a strategy. With no clear answer, logs why at `level` and keeps polling. */
  private async chooseStrategy({ level }: { level: 'warn' | 'debug' }): Promise<void> {
    const { log } = this.session;
    const access = await checkAccess(this.session);
    if (access.isOk()) {
      this.eventStreamUse = 'on';
      log.info("Using GitHub's event streams, as well as the regular checks");
      this.strategy = new EventStreams(this.session, this.options, (error) => {
        this.poll(error);
      });
    } else if (NoEventStreams.is(access.error)) {
      this.poll(access.error);
    } else {
      log[level]({ err: access.error }, `${access.error.message}. Polling, and asking again at the next check`);
    }
  }

  /** Polls for the rest of this run. The next run asks GitHub again. */
  private poll(error: NoEventStreams): void {
    this.eventStreamUse = 'no-access';
    this.session.log.info({ err: error }, `${error.message}, so only regular checks find reviews`);
    this.strategy.close();
    this.strategy = new Polling(this.options.intervalSeconds);
  }
}
