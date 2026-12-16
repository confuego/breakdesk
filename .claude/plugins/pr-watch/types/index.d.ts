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

declare module 'claude-code' {
  interface PluginState {
    'pr-watch': { status: Status };
  }
}
