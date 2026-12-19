// The PRs tab of pr-watch's panel: a line for each pull request being watched, with an icon for its CI status and one for
// its review status. Clicking a line shows the statuses in words under it, and clicking it again hides them.
import { atom, read, update } from 'claude-code';
import type { Elements, EngineInterface, RenderNode } from 'claude-code';
import type { Details, WatchedPullRequest } from '../types';
import { CI_LOOKS, REVIEW_LOOKS, STATUS_MISSING } from './words';

/** The numbers of the pull requests whose words are shown. */
const expanded = atom({ plugin: 'pr-watch', key: 'expanded' } as const, []);

/** Draws the tab. The statuses are as old as the last check, so it says when that was. */
export async function drawPullRequests(
  $: EngineInterface,
  { Box, Button, Text }: Pick<Elements['terminal'], 'Box' | 'Button' | 'Text'>,
  { pullRequests, lastCheck }: NonNullable<Details>,
): Promise<RenderNode> {
  if (lastCheck === null) return <Text>No check has finished yet</Text>;
  const open = await read($, expanded);
  // So the titles line up.
  const numberWidth = Math.max(0, ...pullRequests.map(({ number }) => `#${number}`.length));
  return (
    <Box flexDirection="column" gap={1}>
      {pullRequests.length === 0 && <Text>The bot has no open pull requests</Text>}
      <Box flexDirection="column">
        {pullRequests.map(({ number, title, status }) => {
          const looks = looksOf(status);
          const isOpen = open.includes(number);
          return (
            <Box flexDirection="column">
              {/* Pointing at the line makes it bold. A button that holds only text would change its background instead, so
                  this one holds a Box, and Claude Code marks it with a bar on its left. */}
              <Box key={`line-${number}`}>
                <Button key={`pr-${number}`} plain onPress={() => toggle($, number)}>
                  <Box>
                    {/* A long title is cut off to keep to one line, until the line is clicked. */}
                    <Text wrap={isOpen ? 'wrap' : 'truncate-end'} hover={{ bold: true }}>
                      <Text color="inactive">{isOpen ? '▾' : '▸'}</Text>{' '}
                      {looks.map(({ icon, color }) => (
                        <Text color={color}>{icon} </Text>
                      ))}
                      {/* A missing status has one icon, not two. */}
                      {looks.length === 1 && '  '}
                      <Text weight="bold">{`#${number}`.padEnd(numberWidth)}</Text> {title}
                    </Text>
                  </Box>
                </Button>
              </Box>
              {isOpen && (
                <Box paddingLeft={7}>
                  <Text>
                    {looks.map(({ icon, color, words }, i) => (
                      <Text>
                        {i > 0 && ' · '}
                        <Text color={color}>
                          {icon} {words}
                        </Text>
                      </Text>
                    ))}
                  </Text>
                </Box>
              )}
            </Box>
          );
        })}
      </Box>
      <Text>As of the last check with nothing new: {lastCheck}</Text>
    </Box>
  );
}

/** How a pull request's CI and review look, in that order, or one look that says the status is missing. */
function looksOf(status: WatchedPullRequest['status']) {
  return status === null ? [STATUS_MISSING] : [CI_LOOKS[status.ci], REVIEW_LOOKS[status.review]];
}

/** Shows the words under a pull request's line, or hides them if they're shown. */
async function toggle($: EngineInterface, number: number): Promise<void> {
  await update($, expanded, (open) =>
    open.includes(number) ? open.filter((other) => other !== number) : [...open, number],
  );
}
