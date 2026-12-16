// The values the plugin keeps in `$.state`, which Claude Code holds for the session.

/** What the watcher is doing, in a few words, such as "checking GitHub". Null when it isn't running. */
export type Status = string | null;

declare module 'claude-code' {
  interface PluginState {
    'pr-feedback-watch': { status: Status };
  }
}
