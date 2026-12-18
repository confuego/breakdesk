// The PRs tab of pr-watch's panel: the pull requests being watched, each with its CI and review status.
import type { Elements, RenderNode } from 'claude-code';
import type { Ci, Details, Review } from '../types';

/** How the tab says each state of the CI checks. */
export const CI_WORDS = {
  none: 'no CI checks',
  running: 'CI running',
  passed: 'CI passed',
  failed: 'CI failed',
  unknown: 'CI unknown',
} as const satisfies Record<Ci, string>;

/** How the tab says where the review stands. */
export const REVIEW_WORDS = {
  draft: 'draft',
  waiting: 'waiting for your review',
  approved: 'approved',
  'changes-requested': 'changes requested',
  'not-required': 'no review required',
  unknown: 'review unknown',
} as const satisfies Record<Review, string>;

/** Draws the tab. The statuses are as old as the last check, so it says when that was. */
export function drawPullRequests(
  { Box, Text }: Pick<Elements['terminal'], 'Box' | 'Text'>,
  { pullRequests, lastCheck }: NonNullable<Details>,
): RenderNode {
  if (lastCheck === null) return <Text>No check has finished yet</Text>;
  return (
    <Box flexDirection="column" gap={1}>
      {pullRequests.length === 0 && <Text>The bot has no open pull requests</Text>}
      {pullRequests.map(({ number, title, status }) => (
        <Box flexDirection="column">
          <Text>
            <Text weight="bold">#{number}</Text> {title}
          </Text>
          <Box paddingLeft={4}>
            <Text>
              {status === null
                ? "status missing: GitHub didn't give it"
                : `${CI_WORDS[status.ci]} · ${REVIEW_WORDS[status.review]}`}
            </Text>
          </Box>
        </Box>
      ))}
      <Text>As of the last check with nothing new: {lastCheck}</Text>
    </Box>
  );
}
