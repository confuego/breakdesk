// Expected failures, returned as results (ADR 0004). Each is a real Error with a name, so it keeps a stack trace.
import { TaggedError } from 'better-result';

export class SettingsMissing extends TaggedError('SettingsMissing')<{ path: string; message: string }> {}

export class SettingsInvalid extends TaggedError('SettingsInvalid')<{ path: string; message: string }> {}

export class SettingsUnwritable extends TaggedError('SettingsUnwritable')<{ path: string; message: string }> {}

export class SetupCancelled extends TaggedError('SetupCancelled')<{ message: string }> {}

export class NoBotForRepo extends TaggedError('NoBotForRepo')<{ repo: string; message: string }> {}

export class NotAGitHubRepo extends TaggedError('NotAGitHubRepo')<{ message: string }> {}

export class PrivateKeyUnreadable extends TaggedError('PrivateKeyUnreadable')<{
  path: string;
  cause: unknown;
  message: string;
}> {}

export class AppNotInstalled extends TaggedError('AppNotInstalled')<{ bot: string; repo: string; message: string }> {}

/** The app is installed on the repo, but isn't allowed to do what the bot needs. */
export class AppLacksPermission extends TaggedError('AppLacksPermission')<{ bot: string; message: string }> {}

export class GitHubRequestFailed extends TaggedError('GitHubRequestFailed')<{ cause: unknown; message: string }> {}

/** GitHub refused the bot access to its event streams. `cause` has GitHub's reason. */
export class NoEventStreams extends TaggedError('NoEventStreams')<{ cause: unknown; message: string }> {}

export class PullRequestNotFound extends TaggedError('PullRequestNotFound')<{
  repo: string;
  number: number;
  message: string;
}> {}

/**
 * The watcher couldn't save watch.json, for example because the folder can't be written to. It stops, rather than
 * print the same comments again next time.
 */
export class WatchFileNotSaved extends TaggedError('WatchFileNotSaved')<{
  path: string;
  cause: unknown;
  message: string;
}> {}

/** pr-feedback couldn't save that a Claude session worked on a branch (see worked-on.ts). */
export class WorkNotSaved extends TaggedError('WorkNotSaved')<{ path: string; cause: unknown; message: string }> {}

/** Another `pr-feedback watch` is running for this repo on this computer (see watch-lock.ts). */
export class WatcherAlreadyRunning extends TaggedError('WatcherAlreadyRunning')<{ repo: string; message: string }> {}

/** The watcher couldn't tell whether another one is running, for example because the folder can't be written to. */
export class WatchLockFailed extends TaggedError('WatchLockFailed')<{
  path: string;
  cause: unknown;
  message: string;
}> {}

export class UnexpectedGitHubResponse extends TaggedError('UnexpectedGitHubResponse')<{ message: string }> {}

/** A git command exited with an error. `command` is what ran, without the `git`; the message ends with git's own. */
export class GitCommandFailed extends TaggedError('GitCommandFailed')<{
  command: string[];
  cause: unknown;
  message: string;
}> {}

/** cleanup couldn't tell whether a pull request has a branch's last commit, because a git command failed. */
export class CommitCheckFailed extends TaggedError('CommitCheckFailed')<{
  pullRequest: { number: number; state: 'open' | 'closed' };
  cause: GitCommandFailed;
  message: string;
}> {}

/** `sync` was given a merge to go ahead with, but the pull request or its base branch has changed since. */
export class ReviewOutOfDate extends TaggedError('ReviewOutOfDate')<{ message: string }> {}

/** The bot mustn't update the pull request's branch: it's in a fork, or it's the repo's default branch. */
export class BranchNotAllowed extends TaggedError('BranchNotAllowed')<{ message: string }> {}
