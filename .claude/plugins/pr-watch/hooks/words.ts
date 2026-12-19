// The panel's words for each value the watcher prints. watcher-output.ts also uses the names here to check a value is
// one the panel can show.
import type { Ci, EventStreamUse, Review } from '../types';

/** How the PRs tab says each state of the CI checks. */
export const CI_WORDS = {
  none: 'no CI checks',
  running: 'CI running',
  passed: 'CI passed',
  failed: 'CI failed',
  unknown: 'CI unknown',
} as const satisfies Record<Ci, string>;

/** How the PRs tab says where the review stands. */
export const REVIEW_WORDS = {
  draft: 'draft',
  waiting: 'waiting for your review',
  approved: 'approved',
  'changes-requested': 'changes requested',
  'not-required': 'no review required',
  unknown: 'review unknown',
} as const satisfies Record<Review, string>;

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
