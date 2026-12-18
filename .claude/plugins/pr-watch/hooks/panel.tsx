// The panel that a click on pr-watch's row opens beside the chat, with its Status, PRs and Log tabs.
import { atom, read, update } from 'claude-code';
import type { EngineInterface, Register } from 'claude-code';
import type { EventStreamUse, Tab } from '../types';
import { drawLog, followLog, stopFollowing } from './log-tab';
import { drawPullRequests } from './prs-tab';
import { readDetails, readStatus } from './state';

/** Which of the panel's tabs is shown. */
const tab = atom({ plugin: 'pr-watch', key: 'tab' } as const, 'status');

/** The rows above the open tab: the tabs' names and an empty row. */
const TABS_ROWS = 2;

/** The details panel's name in Claude Code. */
const PANEL = 'pr-watch-details';

/** Why the watcher isn't live, for the panel. Null when there's nothing to explain. */
export const WHY_NOT_LIVE = {
  on: null,
  'no-access':
    "Not live: GitHub hasn't given this bot access to its event streams. " +
    'Join the waitlist: https://gh.io/event-streams-signup',
  'no-answer':
    "Not live yet: GitHub didn't say whether this bot has access to its event streams. " +
    'The watcher asks again at the next check.',
} as const satisfies Record<EventStreamUse, string | null>;

/** Has Claude Code draw the panel when it's open. */
export function registerPanel(on: Parameters<Register>[0]): void {
  on('ui.render', { component: 'Pane', requestId: PANEL }, async ($, e, next) => {
    const state = await readStatus($);
    const now = await readDetails($);
    if (state === null || now === null) return next(e);
    // The window was made narrower, and Claude Code moved the panel above the prompt.
    if (e.props.placement === 'inline') {
      await closePanel($);
      return next(e);
    }
    const { Box, Button, Text } = $.ui.resolve(e);
    const shown = await read($, tab);
    // The open tab has Claude Code's button brackets; the others show the letter that opens them.
    const tabs = (
      <Box gap={2}>
        <Button
          key="status"
          hotkey="s"
          plain={shown === 'status' ? undefined : true}
          onPress={() => openTab($, 'status')}
        >
          Status
        </Button>
        <Button key="prs" hotkey="p" plain={shown === 'prs' ? undefined : true} onPress={() => openTab($, 'prs')}>
          PRs
        </Button>
        <Button key="log" hotkey="l" plain={shown === 'log' ? undefined : true} onPress={() => openLog($)}>
          Log
        </Button>
      </Box>
    );
    if (shown === 'log') {
      return (
        <Box flexDirection="column" paddingX={1} gap={1}>
          {tabs}
          {await drawLog($, { Box, Button, Text }, e.props.scroll.bodyRows - TABS_ROWS, e.props.bodyColumns - 2)}
        </Box>
      );
    }
    if (shown === 'prs') {
      return (
        <Box flexDirection="column" paddingX={1} gap={1}>
          {tabs}
          {drawPullRequests({ Box, Text }, now)}
        </Box>
      );
    }
    const whyNotLive = now.eventStreams && WHY_NOT_LIVE[now.eventStreams];
    // No colours are set, so the panel looks like the rest of Claude Code. The row shows the state.
    return (
      <Box flexDirection="column" paddingX={1} gap={1}>
        {tabs}
        <Box flexDirection="column">
          <Text weight="bold">pr-watch</Text>
          {whyNotLive !== null && <Text>{whyNotLive}</Text>}
          <Text>
            {now.lastCheck === null ? 'No check has finished yet' : `Last check with nothing new: ${now.lastCheck}`}
          </Text>
          {now.lastFound !== null && (
            <Text>
              Last new feedback: #{now.lastFound.number} at {now.lastFound.at}
            </Text>
          )}
          <Text>Plans go to: {now.where}</Text>
        </Box>
      </Box>
    );
  });
}

/** Whether the details panel is open. If Claude Code can't say, it counts as closed, so the row is still drawn. */
export async function isPanelOpen($: EngineInterface): Promise<boolean> {
  const panels = await $.ui.panes().catch(() => []);
  return panels.some(({ id }) => id === PANEL);
}

/** Opens the details panel on its Status tab, or closes it if it's open. */
export async function togglePanel($: EngineInterface): Promise<void> {
  if (await isPanelOpen($)) return closePanel($);
  await openTab($, 'status');
  await $.ui.open({ id: PANEL, title: 'pr-watch' });
}

/** Opens a tab other than Log, which has more to do (see `openLog`). */
async function openTab($: EngineInterface, opened: Exclude<Tab, 'log'>): Promise<void> {
  stopFollowing();
  await update($, tab, () => opened);
}

async function openLog($: EngineInterface): Promise<void> {
  // Claude Code's own close button doesn't go through `closePanel`, so following the log asks if the panel is open.
  await followLog($, () => isPanelOpen($));
  await update($, tab, () => 'log');
}

/** Closes the details panel, if it's open. It never fails: a panel left open mustn't stop anything else. */
export async function closePanel($: EngineInterface): Promise<void> {
  await $.ui.close({ id: PANEL }).catch(() => undefined);
}
