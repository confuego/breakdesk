// How the panel shows each value the watcher prints: its words, and for a status also an icon and one of the theme's
// colours. watcher-output.ts also uses the names here to check a value is one the panel can show.
import type { ThemeKey } from 'claude-code';
import type { Ci, EventStreamUse, Review } from '../types';

type Look = { icon: string; color: ThemeKey; words: string };

/** How the PRs tab shows each state of the CI checks. */
export const CI_LOOKS = {
  none: { icon: '○', color: 'inactive', words: 'no CI checks' },
  running: { icon: '↻', color: 'inactive', words: 'CI running' },
  passed: { icon: '✓', color: 'success', words: 'CI passed' },
  failed: { icon: '✗', color: 'error', words: 'CI failed' },
  unknown: { icon: '?', color: 'inactive', words: 'CI unknown' },
} as const satisfies Record<Ci, Look>;

/** How the PRs tab shows where the review stands. */
export const REVIEW_LOOKS = {
  draft: { icon: '○', color: 'inactive', words: 'draft' },
  waiting: { icon: '●', color: 'suggestion', words: 'waiting for your review' },
  approved: { icon: '✓', color: 'success', words: 'approved' },
  'changes-requested': { icon: '●', color: 'warning', words: 'changes requested' },
  'not-required': { icon: '○', color: 'inactive', words: 'no review required' },
  unknown: { icon: '?', color: 'inactive', words: 'review unknown' },
} as const satisfies Record<Review, Look>;

/** How the PRs tab shows a pull request whose status the watcher couldn't read. */
export const STATUS_MISSING = {
  icon: '?',
  color: 'inactive',
  words: "status missing: GitHub didn't give it",
} as const satisfies Look;

/** Why the watcher isn't live, for the Status tab. Null when there's nothing to explain. */
export const WHY_NOT_LIVE = {
  on: null,
  'no-access':
    "Not live: GitHub hasn't given this bot access to its event streams. " +
    'Join the waitlist: https://gh.io/event-streams-signup',
  'no-answer':
    "Not live yet: GitHub didn't say whether this bot has access to its event streams. " +
    'The watcher asks again at the next check.',
} as const satisfies Record<EventStreamUse, string | null>;
