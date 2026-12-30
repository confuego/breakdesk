// The values the plugin keeps in `$.state`, which Claude Code holds for the session.

/** What the watcher is doing. Null when it isn't running. */
export type Status =
  /** At work, with what it's doing in a few words, such as "checking GitHub". */
  | { kind: 'working'; doing: string }
  /**
   * Between two checks. `nextCheck` is a time of day, such as "10:33 PM". When it's live, GitHub's events can bring the
   * check forward; otherwise it checks every `everyMinutes`.
   */
  | { kind: 'waiting'; openPullRequests: number; nextCheck: string; isLive: true }
  | { kind: 'waiting'; openPullRequests: number; nextCheck: string; isLive: false; everyMinutes: number }
  /** It found feedback on this pull request. */
  | { kind: 'found'; number: number }
  /** It stopped after a failure, and has asked the person what to do. */
  | { kind: 'failed' }
  | null;

/**
 * Whether the watcher uses GitHub's event streams, as it prints it: `no-access` when GitHub refused the bot, and
 * `no-answer` when GitHub hasn't said yet (packages/pr-feedback/src/wait-strategy.ts).
 */
export type EventStreamUse = 'on' | 'no-access' | 'no-answer';

/** A pull request's CI checks, taken together, as the watcher prints them (packages/pr-feedback/src/statuses.ts). */
export type Ci = 'none' | 'running' | 'passed' | 'failed' | 'unknown';

/** Where a pull request's review stands, as the watcher prints it. */
export type Review = 'draft' | 'waiting' | 'approved' | 'changes-requested' | 'not-required' | 'unknown';

/** A pull request being watched. `status` is null when the watcher couldn't read it. */
export type WatchedPullRequest = { number: number; title: string; status: { ci: Ci; review: Review } | null };

/** What the panel shows that a click on the row opens. Times are times of day, such as "10:33 PM". */
export type Details = {
  /** Where `/pr-feedback` sends its plans: "inbox", "chat" or "pr". */
  where: string;
  /** The pull requests being watched, as of the last check that found nothing new. */
  pullRequests: WatchedPullRequest[];
  /** Null before the first check that found nothing new. */
  eventStreams: EventStreamUse | null;
  /** When the last check that found nothing new ended. Null before the first one. */
  lastCheck: string | null;
  /** The last feedback it found since `/pr-watch` was typed, if any. */
  lastFound: { number: number; at: string } | null;
} | null;

/** The panel's tabs. */
export type Tab = 'status' | 'prs' | 'log';

/** The numbers of the pull requests whose status the PRs tab shows in words, because the person clicked their line. */
export type Expanded = number[];

/** One line of pr-feedback's log, as the Log tab shows it. */
export type LogLine = {
  /** Where the line starts in the log, in bytes. */
  start: number;
  /** A time of day, such as "9:53:11 PM". Null if the line doesn't say. */
  time: string | null;
  level: 'trace' | 'debug' | 'info' | 'warning' | 'error' | 'fatal';
  message: string;
};

/** One page of the log. Page 1 has the newest lines. */
export type LogPage = {
  /** Where each newer page ends, page 1 first, to go back to them. Empty on page 1. */
  newerEnds: number[];
  /** Where this page ends in the log, in bytes. */
  end: number;
  /** Oldest first. There can be more than fit in the panel, which shows the last ones. */
  lines: LogLine[];
  /** Why the log can't be read, or null. */
  problem: string | null;
};

declare module 'claude-code' {
  interface PluginState {
    'pr-watch': {
      status: Status;
      details: Details;
      tab: Tab;
      expanded: Expanded;
      log: LogPage;
      /** The newest line of the log when the person pressed Clear in the Log tab, or null. */
      cleared: LogLine | null;
    };
  }
}
