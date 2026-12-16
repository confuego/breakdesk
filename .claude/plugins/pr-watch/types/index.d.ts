// The values the plugin keeps in `$.state`, which Claude Code holds for the session.

/** What the watcher is doing. Null when it isn't running. */
export type Status =
  /** At work, with what it's doing in a few words, such as "checking GitHub". */
  | { kind: 'working'; doing: string }
  /** Between two checks. `nextCheck` is a time of day, such as "10:33 PM". */
  | { kind: 'waiting'; openPullRequests: number; nextCheck: string }
  /** It found feedback on this pull request. */
  | { kind: 'found'; number: number }
  /** It stopped after a failure, and has asked the person what to do. */
  | { kind: 'failed' }
  | null;

/** What `[details]` opens under the row. Times are times of day, such as "10:33 PM". */
export type Details = {
  /** Where `/pr-feedback` sends its plans: "inbox", "chat" or "pr". */
  where: string;
  /** The pull requests being watched, as of the last check that found nothing new. */
  pullRequests: { number: number; title: string }[];
  /** When the last check that found nothing new ended. Null before the first one. */
  lastCheck: string | null;
  /** The last feedback it found since `/pr-watch` was typed, if any. */
  lastFound: { number: number; at: string } | null;
} | null;

declare module 'claude-code' {
  interface PluginState {
    'pr-watch': { status: Status; details: Details; isOpen: boolean };
  }
}
