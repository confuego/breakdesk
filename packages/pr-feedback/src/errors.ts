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

export class GitHubRequestFailed extends TaggedError('GitHubRequestFailed')<{ cause: unknown; message: string }> {}

export class PullRequestNotFound extends TaggedError('PullRequestNotFound')<{
  repo: string;
  number: number;
  message: string;
}> {}

export class StateUnwritable extends TaggedError('StateUnwritable')<{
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
