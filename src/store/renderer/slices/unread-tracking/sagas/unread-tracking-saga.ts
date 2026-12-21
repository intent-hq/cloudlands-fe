import { takeEveryFromSelector, type SelectorChannelPayload } from '@themislib/themis/saga';
import { all, call, put, takeEvery, type SagaGenerator } from 'typed-redux-saga';
import { CHIEF_WORKSPACE_ID } from '$shared/types/branded-ids';

import {
  markAgentSeenAtBoundary,
  markAgentSeenOnTranscriptHydrated,
  markAgentSeenOnTurnFinish,
  markAgentSeenOnUserSend,
  markAgentSeenOnView,
  markAgentSeenOnWindowFocus,
  newestPersistedMessageId,
  releaseViewAwaitingTranscript,
} from '$features/agent/mark-agent-seen';
import { hasPanelChatInterestLease } from '$features/agent/utils/chat-interest-leases';
import { clearCachedChatScroll } from '$lib/components/chat/chat-scroll-cache';
import {
  selectAgentMessages,
  selectAgentSessionHasStreamingTailMessage,
} from '../../agent-session/agent-session-selectors';
import { replaceMessages } from '../../agent-session/agent-session-slice';
import {
  chatTranscriptSnapshotApplied,
  chatTurnEnded,
  sendMessage,
} from '../../chat-state/chat-state-slice';
import {
  agentStreamUpdateReceived,
  type AgentStreamUpdatePayload,
} from '../../workspace-agents/workspace-agents-stream-slice';
import {
  openTab,
  openTabInAdjacentOrSplit,
  reopenClosedPanelColumn,
  reopenClosedTab,
} from '../../panel-layout/panel-layout-slice';
import { TAB_REMOVAL_ACTIONS } from '../../panel-layout/panel-layout-action-utils';
import {
  closePanel as closeSidebarPanel,
  hydrateSidebarNav,
  openPanel as openSidebarPanel,
} from '../../sidebar-nav/sidebar-nav-slice';
import {
  selectCurrentlyViewedAgentId,
  selectDividerBoundaryStateSnapshot,
  selectDividerSession,
  type DividerBoundarySnapshot,
} from '../unread-tracking-selectors';
import {
  chatViewEnded,
  clearCurrentlyViewedAgent,
  endDividerSession,
  markAgentAsViewed,
  recordWatchedStreamingTail,
} from '../unread-tracking-slice';
import { selectCurrentWorkspaceTabId } from '../../tab-state/tab-state-selectors';
import { workspaceUnmounted } from '../../workspace-lifecycle/workspace-lifecycle-slice';
import { takeEveryFromWindowEvent } from '../../../utils/ipc-channel';

export type DividerSessionBoundary =
  | { kind: 'tab-close'; agentIds: string[] }
  | { kind: 'chief-card-close'; agentIds: string[] }
  | { kind: 'view-end'; agentIds: string[] }
  | {
      kind: 'workspace-switch';
      agentIds: string[];
      previousWorkspaceId: string | null;
      nextWorkspaceId: string | null;
    };

const TAB_BOUNDARY_ACTIONS = [
  ...TAB_REMOVAL_ACTIONS,
  openTab,
  openTabInAdjacentOrSplit,
  reopenClosedPanelColumn,
  reopenClosedTab,
];
const CHIEF_BOUNDARY_ACTIONS = [openSidebarPanel, closeSidebarPanel, hydrateSidebarNav];
const TAB_REMOVAL_ACTION_TYPES = new Set(TAB_REMOVAL_ACTIONS.map((action) => action.type));

type BoundarySnapshotTracker = {
  previous: DividerBoundarySnapshot;
  hasWorkspaceContext: boolean;
};

function detectWorkspaceBoundary(
  previous: DividerBoundarySnapshot,
  current: DividerBoundarySnapshot,
): DividerSessionBoundary | null {
  if (previous.activeWorkspaceId === current.activeWorkspaceId) return null;
  const chiefIds = new Set(current.chiefSessionAgentIds);
  const agentIds = current.dividerSessionAgentIds.filter((id) => !chiefIds.has(id));
  return agentIds.length > 0
    ? {
        kind: 'workspace-switch',
        agentIds,
        previousWorkspaceId: previous.activeWorkspaceId,
        nextWorkspaceId: current.activeWorkspaceId,
      }
    : null;
}

function detectChiefCardBoundary(
  previous: DividerBoundarySnapshot,
  current: DividerBoundarySnapshot,
): DividerSessionBoundary | null {
  return previous.chiefCardVisible &&
    !current.chiefCardVisible &&
    current.chiefSessionAgentIds.length > 0
    ? { kind: 'chief-card-close', agentIds: current.chiefSessionAgentIds }
    : null;
}

function detectTabBoundary(
  previous: DividerBoundarySnapshot,
  current: DividerBoundarySnapshot,
): DividerSessionBoundary | null {
  const previouslyOpen = new Set(previous.openAgentTabIds);
  const currentlyOpen = new Set(current.openAgentTabIds);
  const agentIds = current.dividerSessionAgentIds.filter(
    (id) => previouslyOpen.has(id) && !currentlyOpen.has(id),
  );
  return agentIds.length > 0 ? { kind: 'tab-close', agentIds } : null;
}

export function detectDividerSessionBoundary(
  previous: DividerBoundarySnapshot,
  current: DividerBoundarySnapshot,
  actionType: string,
): DividerSessionBoundary | null {
  if (previous.activeWorkspaceId !== current.activeWorkspaceId) {
    return detectWorkspaceBoundary(previous, current);
  }
  if (actionType.startsWith('sidebarNav/')) {
    return detectChiefCardBoundary(previous, current);
  }
  if (!TAB_REMOVAL_ACTION_TYPES.has(actionType)) return null;
  return detectTabBoundary(previous, current);
}

function* readDividerBoundarySnapshot(
  activeWorkspaceId: string | null,
): SagaGenerator<DividerBoundarySnapshot> {
  const stateSnapshot = yield* selectDividerBoundaryStateSnapshot.effect();
  return { ...stateSnapshot, activeWorkspaceId };
}

function* finishBoundary(boundary: DividerSessionBoundary): SagaGenerator<void> {
  yield* call(markAgentSeenAtBoundary, boundary.agentIds);
  // Leaving the agent (workspace switch / tab close / chat view end) ends the reading
  // session: drop the cached transcript scroll so the next entry lands at
  // the bottom or the unread divider, never a stale clamped position.
  // Chief-card close keeps its cache — the hover card is not a workspace
  // surface remount. Ordering contract: markAgentSeenAtBoundary is
  // synchronous fire-and-forget, so this clear runs in the boundary
  // dispatch tick, BEFORE Svelte's microtask teardown flush destroys the
  // departing ChatPanel. That panel cannot repopulate the entries cleared
  // here because its destroy-time cache write is suppressed state-side:
  // endDividerSession (dispatched below, in this same tick) ends the
  // agent's divider session, and canRecordChatScroll refuses to record
  // once the session has ended. A 'view-end' boundary is the exception: its
  // host dispatches AFTER the teardown flush, so the departing panel has
  // already written its destroy-time cache entry and this clear removes it.
  if (boundary.kind !== 'chief-card-close') {
    yield* call(clearCachedChatScroll, boundary.agentIds);
  }
  for (const agentId of boundary.agentIds) {
    const hasStreamingTailMessage =
      yield* selectAgentSessionHasStreamingTailMessage.effect(agentId);
    if (hasStreamingTailMessage) {
      const messages = yield* selectAgentMessages.effect(agentId);
      const messageId = newestPersistedMessageId(messages);
      if (messageId) yield* put(recordWatchedStreamingTail(agentId, messageId));
    }
    yield* put(endDividerSession(agentId));
  }
}

function* handleTabBoundary(tracker: BoundarySnapshotTracker): SagaGenerator<void> {
  const current = yield* call(readDividerBoundarySnapshot, tracker.previous.activeWorkspaceId);
  const boundary = detectTabBoundary(tracker.previous, current);
  tracker.previous = current;
  if (boundary) {
    yield* call(finishBoundary, boundary);
    tracker.previous = yield* call(readDividerBoundarySnapshot, tracker.previous.activeWorkspaceId);
  }
}

function* handleWorkspaceBoundary(
  tracker: BoundarySnapshotTracker,
  { payload: activeWorkspaceId }: SelectorChannelPayload<string | null>,
): SagaGenerator<void> {
  const current = yield* call(readDividerBoundarySnapshot, activeWorkspaceId);
  if (!tracker.hasWorkspaceContext) {
    tracker.hasWorkspaceContext = true;
    tracker.previous = current;
    return;
  }
  const boundary = detectWorkspaceBoundary(tracker.previous, current);
  tracker.previous = current;
  if (boundary) {
    yield* call(finishBoundary, boundary);
    tracker.previous = yield* call(readDividerBoundarySnapshot, activeWorkspaceId);
  }
}

function* watchWorkspaceBoundaries(tracker: BoundarySnapshotTracker): SagaGenerator<void> {
  yield* takeEveryFromSelector(selectCurrentWorkspaceTabId, function* (change) {
    yield* handleWorkspaceBoundary(tracker, change);
  });
}

function* handleChiefBoundary(tracker: BoundarySnapshotTracker): SagaGenerator<void> {
  const current = yield* call(readDividerBoundarySnapshot, tracker.previous.activeWorkspaceId);
  const boundary = detectChiefCardBoundary(tracker.previous, current);
  tracker.previous = current;
  if (boundary) {
    yield* call(finishBoundary, boundary);
    tracker.previous = yield* call(readDividerBoundarySnapshot, tracker.previous.activeWorkspaceId);
  }
}

function* handleChiefUnmount(
  tracker: BoundarySnapshotTracker,
  { payload: [workspaceId] }: ReturnType<typeof workspaceUnmounted>,
): SagaGenerator<void> {
  if (workspaceId !== CHIEF_WORKSPACE_ID) return;
  const current = yield* call(readDividerBoundarySnapshot, tracker.previous.activeWorkspaceId);
  if (current.chiefSessionAgentIds.length === 0) return;
  const boundary: DividerSessionBoundary = {
    kind: 'chief-card-close',
    agentIds: current.chiefSessionAgentIds,
  };
  yield* call(finishBoundary, boundary);
  tracker.previous = yield* call(readDividerBoundarySnapshot, tracker.previous.activeWorkspaceId);
}

/**
 * A chat view outside the panel-layout agent tabs ended (Home preview: the
 * selected workspace or agent changed, the preview closed, or the user left
 * Home). Those surfaces never close an agent tab or switch the active
 * workspace tab, so without this boundary the seen marker never advanced past
 * a reply watched mid-turn and the divider session stayed latched at its
 * stale anchor. Only an agent whose viewing session actually started (first
 * transcript hydration latched a divider session) is affected, and never one
 * another live panel still shows (e.g. its agent tab in a split): that
 * panel's latched session must survive, and its own tab-close / workspace
 * boundary ends it later. Only panel leases count: a background history
 * hydration lease outliving the departed panel must not swallow the boundary.
 * The host dispatches after its teardown flush, so the departing panel has
 * already released its interest lease.
 */
function* handleChatViewEnded({
  payload: [agentId],
}: ReturnType<typeof chatViewEnded>): SagaGenerator<void> {
  if (!agentId) return;
  if ((yield* selectDividerSession.effect(agentId)) === null) return;
  if (hasPanelChatInterestLease(agentId)) return;
  const boundary: DividerSessionBoundary = { kind: 'view-end', agentIds: [agentId] };
  yield* call(finishBoundary, boundary);
}

function* handleSend(action: ReturnType<typeof sendMessage>): SagaGenerator<void> {
  if (action.payload.agentId) yield* call(markAgentSeenOnUserSend, action.payload.agentId);
}

function* handleTurnEnded(action: ReturnType<typeof chatTurnEnded>): SagaGenerator<void> {
  const [agentId] = action.payload;
  if (agentId) yield* call(markAgentSeenOnTurnFinish, agentId);
}

function* handleWindowFocus(): SagaGenerator<void> {
  const viewedAgentId = yield* selectCurrentlyViewedAgentId.effect();
  if (viewedAgentId) yield* call(markAgentSeenOnWindowFocus, viewedAgentId);
}

function* handleStreamUpdate(
  action: ReturnType<typeof agentStreamUpdateReceived>,
): SagaGenerator<void> {
  const [update] = action.payload as [AgentStreamUpdatePayload];
  if (
    update.eventType === 'complete' ||
    update.eventType === 'error' ||
    update.eventType === 'timeout'
  ) {
    yield* call(markAgentSeenOnTurnFinish, update.agentId);
  }
}

/**
 * View trigger: opening an already-finished conversation must clear that
 * agent's unread — no terminal stream event will arrive for it. The trigger
 * gates itself (viewed + focused + assistant tail) at fire time.
 */
function* handleViewed(action: ReturnType<typeof markAgentAsViewed>): SagaGenerator<void> {
  const [agentId] = action.payload;
  if (agentId) yield* call(markAgentSeenOnView, agentId);
}

/**
 * The viewing session ended with nothing on screen (drawer closed / tab
 * switched away): release the late-transcript re-arm so a starved view fire
 * cannot linger. A scoped clear that the reducer ignored (another agent is
 * viewed by now) leaves the new view's re-arm alone.
 */
function* handleViewCleared(): SagaGenerator<void> {
  const viewedAgentId = yield* selectCurrentlyViewedAgentId.effect();
  if (viewedAgentId === null) yield* call(releaseViewAwaitingTranscript);
}

/**
 * Late-transcript re-arm: the seq-0 snapshot lands in `agentSessions` through
 * `replaceMessages` after `markAgentAsViewed`, and on a remote daemon after
 * the view debounce too — so a view fire that found no transcript would
 * otherwise never retry. Only the agent still on screen is re-fired; the
 * trigger itself no-ops unless a view fire was starved. (The hydration settle
 * signal is owned by the switch-timing saga and is not watched here.)
 */
function* handleTranscriptHydrated(
  action: ReturnType<typeof replaceMessages> | ReturnType<typeof chatTranscriptSnapshotApplied>,
): SagaGenerator<void> {
  const [agentId] = action.payload;
  const viewedAgentId = yield* selectCurrentlyViewedAgentId.effect();
  if (agentId && agentId === viewedAgentId) yield* call(markAgentSeenOnTranscriptHydrated, agentId);
}

export function* unreadTrackingSaga(): SagaGenerator<void> {
  const initialWorkspaceId = yield* selectCurrentWorkspaceTabId.effect();
  const tracker: BoundarySnapshotTracker = {
    previous: yield* call(readDividerBoundarySnapshot, initialWorkspaceId),
    hasWorkspaceContext: initialWorkspaceId !== null,
  };
  yield* all([
    takeEvery(TAB_BOUNDARY_ACTIONS, handleTabBoundary, tracker),
    call(watchWorkspaceBoundaries, tracker),
    takeEvery(CHIEF_BOUNDARY_ACTIONS, handleChiefBoundary, tracker),
    takeEvery(workspaceUnmounted, handleChiefUnmount, tracker),
    takeEvery(chatViewEnded, handleChatViewEnded),
    takeEvery(sendMessage, handleSend),
    takeEvery(chatTurnEnded, handleTurnEnded),
    takeEvery(agentStreamUpdateReceived, handleStreamUpdate),
    takeEveryFromWindowEvent('focus', handleWindowFocus),
    takeEvery(markAgentAsViewed, handleViewed),
    takeEvery(clearCurrentlyViewedAgent, handleViewCleared),
    takeEvery([replaceMessages, chatTranscriptSnapshotApplied], handleTranscriptHydrated),
  ]);
}
