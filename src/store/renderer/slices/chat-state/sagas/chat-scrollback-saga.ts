import { CHAT_PAGE_SIZE, CONDENSED_CHAT_HISTORY_PAGE_SIZE } from '$shared/constants';
import { selectAgentSessionWorkspaceId } from '../../agent-session/agent-session-selectors';
/**
 * Chat scrollback saga — on-demand history page fetches driven by UI request
 * actions, feeding the bounded scrollback HISTORY SEGMENT (agent-session
 * slice). Tail hydration paths (chat-read-saga) are untouched.
 *
 * Two directions, ONE bounded page per request, deduped per agent per
 * direction by the chat-state fetching flags (takeLeading semantics — the
 * flag is set synchronously before the wire call, so a second request
 * arriving mid-flight is dropped):
 *
 * The transcript is ONE contiguous window (see `AgentHistorySegment`): every
 * page either borders the loaded rows or is dropped, so no gap ever forms.
 *
 *  - OLDER (`olderHistoryPageRequested`): continue the persisted backward
 *    cursor while the oldest loaded row is still the one it was minted
 *    against, else anchor a §5.5 `aroundMessageId` seek at the oldest loaded
 *    row (window's, else the tail's). Pages merge via
 *    `prependHistoryMessages` (normalize/dedup/sort; past the cap the
 *    reducer prunes the newest side and the window detaches from the tail).
 *    A page whose anchor stopped being the oldest loaded row mid-flight is
 *    dropped. `nextToken === null` marks `setHistoryOldestReached`.
 *
 *  - FORWARD (`historyGapFillRequested`): only while the window is detached.
 *    Anchor a seek at the window's newest row, then walk the page's
 *    `prevToken` toward the live tail one page per request. Pages merge via
 *    `appendHistoryMessages`, which attaches the window when rows overlap
 *    the tail or no newer rows remain (`prevToken === null`).
 *
 *  - SEEK (`historySeekRequested`): far-flick jump. ONE `aroundIndex`
 *    (§5.5 ordinal seek, 0-based from oldest, clamped daemon-side) fetch
 *    REPLACES the window with the landing page (`seedHistoryAround`): the
 *    rest of the conversation is abandoned from the transcript, and
 *    scrolling back to the end reloads it. BOTH cursors the landing page
 *    mints persist (backward `nextToken`, forward `prevToken`). A daemon
 *    predating `aroundIndex` rejects with INVALID_PARAMS (-32602): the
 *    settle latches `historySeekUnsupported`, disabling seeks for the agent —
 *    deep scrolls keep exactly the serial-walk behavior.
 *
 * Each settle drops the OTHER direction's cursor: a prepend can cap-prune
 * history's newest side and an append its oldest side, so the other walk's
 * position may no longer border the segment — its next request re-seeks.
 * Continuation state resets when the history segment is cleared out from
 * under the walk (session removal — single, per-workspace bulk, or global
 * clear — explicit segment clear, and the §7.1 `resumed: false` rehydration
 * — whose retained rows are unanchored, so the segment itself is discarded
 * here too). Errors are logged and swallowed (the transcript already
 * rendered); the finally settle always clears the fetching flag.
 */
import {
  all,
  call,
  cancel,
  delay,
  fork,
  put,
  race,
  take,
  takeEvery,
  type SagaGenerator,
} from 'typed-redux-saga';

import { appClient } from '$lib/client';
import { createLogger } from '$lib/utils/client-logger';
import { estimateSeekLandingStartOrdinal } from '$lib/utils/seek-landing-estimate';
import { loadPreviousUserMessage } from '$lib/utils/previous-user-message-page';
import type { AgentMessage } from '$shared/types';
import { dedupeResourceBlocks } from '$shared/types/resource-block-identity';
import { getQuestionFromResourceBlock, type Question } from '$shared/types/question-resource';
import {
  classifyPendingProposalRefs,
  proposalsOf,
} from '$lib/components/chat/proposals/pending-proposals';
import type { Proposal } from '$shared/types/proposal';
import { isAgentDeletionPending } from '$features/agent/utils/pending-agent-deletions';
import { selectCollapseIntermediateOutput } from '../../user-preferences/user-preferences-selectors';
import {
  HISTORY_SEGMENT_MAX,
  appendHistoryMessages,
  clearAllSessions,
  clearHistorySegment,
  prependHistoryMessages,
  removeSession,
  removeWorkspaceSessions,
  seedHistoryAround,
  setHistoryOldestReached,
} from '../../agent-session/agent-session-slice';
import {
  selectAgentHistoryMessages,
  selectAgentMessageById,
  selectAgentMessages,
  selectAgentSession,
  selectHasHistorySegment,
  selectHistorySegmentMeta,
} from '../../agent-session/agent-session-selectors';
import {
  chatTranscriptSnapshotApplied,
  chatInitialHistoryProgressed,
  chatLiveStreamPhaseChanged,
  historyGapFillRequested,
  historySeekRequested,
  olderHistoryPageRequested,
  pendingProposalRecoveryPruned,
  pendingProposalRecoveryRequested,
  pendingProposalRecoverySettled,
  pendingQuestionRecoveryCleared,
  pendingQuestionRecoveryRequested,
  pendingQuestionRecoverySettled,
  previousUserMessageLoadReleased,
  previousUserMessageLoadRequested,
  previousUserMessageLoadSettled,
  scrollbackContinuationReset,
  scrollbackFetchStarted,
  scrollbackGapPageSettled,
  scrollbackOlderPageSettled,
  scrollbackSeekSettled,
  scrollbackSeekReleased,
  historySeekUnsupportedDetected,
} from '../chat-state-slice';
import {
  selectChatAgentIds,
  selectChatAgentState,
  selectTranscriptSnapshotMeta,
} from '../chat-state-selectors';

const logger = createLogger('ChatScrollbackSaga');
const PAGE_LIMIT = CHAT_PAGE_SIZE;
const MARKED_QUESTION_LIMIT = 1;
const MARKED_QUESTION_RETRY_DELAYS_MS = [250, 1_000] as const;

type ConversationPage = Awaited<ReturnType<typeof appClient.agents.getConversation>>;
type ObservedAction = { type: string; payload?: unknown };

function markedQuestions(message: AgentMessage): Question[] {
  if (message.role !== 'assistant' || message.isStreaming) return [];
  return dedupeResourceBlocks(message.contentBlocks ?? [])
    .map(getQuestionFromResourceBlock)
    .filter((question): question is Question => question !== null);
}

function stopsPendingQuestionRecovery(
  action: ObservedAction,
  agentId: string,
  messageId: string,
): boolean {
  if (!Array.isArray(action.payload) || action.payload[0] !== agentId) return false;
  if (action.type === removeSession.type || action.type === pendingQuestionRecoveryCleared.type) {
    return true;
  }
  return action.type === pendingQuestionRecoveryRequested.type && action.payload[1] !== messageId;
}

function* pendingQuestionRecoveryIsCurrent(
  agentId: string,
  messageId: string,
): SagaGenerator<boolean> {
  const session = yield* selectAgentSession.effect(agentId);
  const chat = yield* selectChatAgentState.effect(agentId);
  return (
    session?.metadata?.pendingQuestionsMessageId === messageId &&
    chat.pendingQuestionRecovery?.messageId === messageId &&
    chat.pendingQuestionRecovery.status === 'loading'
  );
}

/** Tray projection of a recovered carrying message (never transcript state). */
function recoveredProposals(message: AgentMessage): { proposalId: string; proposal: Proposal }[] {
  return [...proposalsOf(message)].map(([proposalId, proposal]) => ({ proposalId, proposal }));
}

function stopsPendingProposalRecovery(
  action: ObservedAction,
  agentId: string,
  messageId: string,
): boolean {
  if (!Array.isArray(action.payload) || action.payload[0] !== agentId) return false;
  if (action.type === removeSession.type) return true;
  return (
    action.type === pendingProposalRecoveryPruned.type &&
    Array.isArray(action.payload[1]) &&
    !action.payload[1].includes(messageId)
  );
}

function* pendingProposalRecoveryIsCurrent(
  agentId: string,
  messageId: string,
): SagaGenerator<boolean> {
  const session = yield* selectAgentSession.effect(agentId);
  const chat = yield* selectChatAgentState.effect(agentId);
  const refs = classifyPendingProposalRefs(session?.metadata?.pendingProposals);
  return (
    refs.some((ref) => ref.messageId === messageId) &&
    chat.pendingProposalRecovery?.[messageId]?.status === 'loading'
  );
}

function oldestRowId(messages: AgentMessage[]): string | undefined {
  for (const message of messages) {
    if (typeof message.id === 'string' && message.id.length > 0) return message.id;
  }
  return undefined;
}

function newestRowId(messages: AgentMessage[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (typeof message.id === 'string' && message.id.length > 0) return message.id;
  }
  return undefined;
}

/** Oldest loaded row: the window's when it holds rows, else the tail's. */
function* oldestLoadedRowId(agentId: string): SagaGenerator<string | undefined> {
  const history: AgentMessage[] = yield* selectAgentHistoryMessages.effect(agentId);
  const tail: AgentMessage[] = yield* selectAgentMessages.effect(agentId);
  return oldestRowId(history) ?? oldestRowId(tail);
}

/**
 * True while a row with this id is loaded at the window's older edge: in
 * the window when it holds rows, else in the tail. A tail row no longer
 * borders the loaded rows once a window holds rows (a detached window may
 * sit far from it).
 */
function* isRowLoaded(agentId: string, id: string | null | undefined): SagaGenerator<boolean> {
  if (!id) return false;
  const history: AgentMessage[] = yield* selectAgentHistoryMessages.effect(agentId);
  if (history.length > 0) return history.some((message) => message.id === id);
  const tail: AgentMessage[] = yield* selectAgentMessages.effect(agentId);
  return tail.some((message) => message.id === id);
}

function* waitForInitialHistory(agentId: string): SagaGenerator<void> {
  while ((yield* selectChatAgentState.effect(agentId)).initialHistoryPending) {
    yield* take([
      chatInitialHistoryProgressed,
      chatTranscriptSnapshotApplied,
      chatLiveStreamPhaseChanged,
    ]);
  }
}

/** One page: token continuation when a cursor is held, else an anchored seek. */
function* fetchPage(
  agentId: string,
  token: string | null,
  anchor: string | undefined,
  workspaceId: string,
  limit?: number,
): SagaGenerator<ConversationPage> {
  const pageLimit =
    limit ??
    ((yield* selectCollapseIntermediateOutput.effect())
      ? CONDENSED_CHAT_HISTORY_PAGE_SIZE
      : PAGE_LIMIT);
  if (token) {
    return yield* call(
      [appClient.agents, appClient.agents.getConversation],
      agentId,
      pageLimit,
      token,
      undefined,
      undefined,
      workspaceId,
    );
  }
  return yield* call(
    [appClient.agents, appClient.agents.getConversation],
    agentId,
    pageLimit,
    undefined,
    anchor,
    undefined,
    workspaceId,
  );
}

function* fetchOlderPageWorker(
  action: ReturnType<typeof olderHistoryPageRequested>,
): SagaGenerator<void> {
  const [workspaceId, agentId, purpose] = action.payload;
  if (yield* call(isAgentDeletionPending, agentId)) return;
  const chat = yield* selectChatAgentState.effect(agentId);
  if (chat.initialHistoryPending || chat.fetchingOlderHistory || chat.fetchingGapFill) return;
  // Mirror of the seek worker's serial guard: a settling seek REPLACES the
  // segment, so a page anchored at the pre-seek segment must never merge
  // into the seeded one. The panel re-classifies once the seek settles.
  if (chat.fetchingHistorySeek) return;
  const meta = yield* selectHistorySegmentMeta.effect(agentId);
  if (meta.oldestReached) return;
  const history: AgentMessage[] = yield* selectAgentHistoryMessages.effect(agentId);
  // Passive fill must not prune the opposite edge and then refill it forever.
  // User edge paging can continue beyond this resident-window boundary.
  const limit =
    purpose === 'viewport' && (yield* selectCollapseIntermediateOutput.effect())
      ? Math.min(CONDENSED_CHAT_HISTORY_PAGE_SIZE, HISTORY_SEGMENT_MAX - history.length)
      : undefined;
  if (limit !== undefined && limit <= 0) return;
  // A held cursor continues directly below the row it was minted against.
  // Honor it only while that row is still loaded: a tail write or cap prune
  // that dropped it would make the page land below unloaded rows — a gap.
  // Otherwise anchor a seek at the oldest loaded row, whose page always
  // contains that row. The cursor can be the walk's only way to make
  // progress: a page whose rows are all already tail-resident merges to an
  // EMPTY window but keeps its row loaded, so the advanced cursor stays
  // valid and the identical page is never refetched.
  const cursorAnchor = chat.scrollbackOlderTokenAnchorId;
  const token =
    chat.scrollbackOlderToken !== null && (yield* isRowLoaded(agentId, cursorAnchor))
      ? chat.scrollbackOlderToken
      : null;
  const anchor = token ? (cursorAnchor ?? undefined) : yield* oldestLoadedRowId(agentId);
  // No cursor and no anchorable row anywhere: empty conversation.
  if (!token && !anchor) return;
  const epoch = chat.scrollbackDiscardEpoch;
  yield* put(scrollbackFetchStarted(agentId, 'older'));
  let continuation: string | null = null;
  let continuationAnchor: string | null = null;
  let blocked = true;
  let gapBoundaryChanged = false;
  try {
    const page = yield* fetchPage(agentId, token, anchor, workspaceId, limit);
    if (yield* call(isAgentDeletionPending, agentId)) return;
    // A §7.1 discard landed while the wire call was in flight: the page was
    // fetched against the discarded transcript — drop it entirely (the
    // reducer already reset the flags/cursors atomically with the snapshot).
    if (yield* discardedSince(agentId, epoch)) return;
    // The row the page borders was dropped while the page was in flight:
    // the page no longer joins the loaded rows. Drop it; the next request
    // re-anchors at the oldest loaded row.
    if (!(yield* isRowLoaded(agentId, anchor))) {
      blocked = false;
      return;
    }
    // Keep a segment record even for filtered/empty pages so its advancing
    // continuation survives the post-settle hygiene check.
    yield* put(prependHistoryMessages(agentId, page.messages));
    // Cap rotation changes the next forward request's anchor. A stopped
    // request for the previous edge must not block this different window.
    const current = yield* selectAgentHistoryMessages.effect(agentId);
    gapBoundaryChanged = newestRowId(history) !== newestRowId(current);
    continuation = page.nextToken;
    // The cursor continues below the page's oldest row (an empty page keeps
    // the row the request continued below).
    continuationAnchor = oldestRowId(page.messages) ?? anchor ?? null;
    blocked = token !== null && page.nextToken === token;
    if (page.nextToken === null) {
      yield* put(setHistoryOldestReached(agentId));
    }
  } catch (error) {
    logger.error('Failed to fetch older scrollback page', error);
  } finally {
    if (!(yield* discardedSince(agentId, epoch))) {
      yield* put(
        scrollbackOlderPageSettled(
          agentId,
          continuation,
          blocked,
          continuationAnchor,
          gapBoundaryChanged,
        ),
      );
      yield* dropContinuationIfSegmentGone(agentId, blocked);
    }
  }
}

function* fetchGapFillWorker(
  action: ReturnType<typeof historyGapFillRequested>,
): SagaGenerator<void> {
  const [workspaceId, agentId] = action.payload;
  if (yield* call(isAgentDeletionPending, agentId)) return;
  const chat = yield* selectChatAgentState.effect(agentId);
  if (chat.initialHistoryPending || chat.fetchingGapFill || chat.fetchingOlderHistory) return;
  // Mirror of the seek worker's serial guard (see fetchOlderPageWorker).
  if (chat.fetchingHistorySeek) return;
  const meta = yield* selectHistorySegmentMeta.effect(agentId);
  if (!meta.detachedFromTail) return;
  const history: AgentMessage[] = yield* selectAgentHistoryMessages.effect(agentId);
  const anchor = newestRowId(history);
  if (!anchor) return;
  const token = chat.scrollbackGapToken;
  const epoch = chat.scrollbackDiscardEpoch;
  yield* put(scrollbackFetchStarted(agentId, 'gap'));
  let continuation: string | null = null;
  let blocked = true;
  let olderBoundaryChanged = false;
  try {
    const page = yield* fetchPage(agentId, token, anchor, workspaceId);
    if (yield* call(isAgentDeletionPending, agentId)) return;
    // Mid-flight §7.1 discard: drop the stale page (see fetchOlderPageWorker).
    if (yield* discardedSince(agentId, epoch)) return;
    // The window's newest row changed (window dropped or replaced) while the
    // page was in flight: it no longer borders the window — drop it.
    const current: AgentMessage[] = yield* selectAgentHistoryMessages.effect(agentId);
    if (newestRowId(current) !== anchor) {
      blocked = false;
      return;
    }
    // No newer rows left: the window now reaches the newest persisted row
    // and attaches, even when no row overlaps the tail by identity. Treating
    // that page as a stall left the window detached for good behind a
    // "Load more" button that only refetched the same page.
    const reachedEnd = page.prevToken === null;
    if (page.messages.length > 0 || reachedEnd) {
      yield* put(appendHistoryMessages(agentId, page.messages, reachedEnd));
    }
    const updated = yield* selectAgentHistoryMessages.effect(agentId);
    olderBoundaryChanged = oldestRowId(history) !== oldestRowId(updated);
    continuation = page.prevToken;
    blocked = !reachedEnd && token !== null && page.prevToken === token;
  } catch (error) {
    logger.error('Failed to fetch scrollback gap-refill page', error);
  } finally {
    if (!(yield* discardedSince(agentId, epoch))) {
      yield* put(scrollbackGapPageSettled(agentId, continuation, blocked, olderBoundaryChanged));
      yield* dropContinuationIfSegmentGone(agentId, blocked);
    }
  }
}

/**
 * INVALID_PARAMS (-32602) from either transport: a strict daemon rejecting
 * the `aroundIndex` param it does not know. Deliberately over-matches: the
 * daemon serves other -32602s on this method (e.g. agent not found), so a
 * seek racing a daemon-side agent deletion can latch `historySeekUnsupported`
 * from an unrelated rejection — accepted, since the latch is per-agent and
 * that agent is gone anyway.
 */
function isInvalidParamsError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { rpcCode?: unknown; code?: unknown };
  return candidate.rpcCode === -32602 || candidate.code === 'INVALID_PARAMS';
}

function* historySeekWorker(action: ReturnType<typeof historySeekRequested>): SagaGenerator<void> {
  const [workspaceId, agentId, targetOrdinal] = action.payload;
  yield* waitForInitialHistory(agentId);
  if (yield* call(isAgentDeletionPending, agentId)) return;
  const chat = yield* selectChatAgentState.effect(agentId);
  if (chat.fetchingHistorySeek || chat.historySeekUnsupported) return;
  // Never race a seek against an in-flight serial page: the landing REPLACES
  // the segment, and a page settling afterwards would merge into the wrong
  // segment. The panel re-classifies once the in-flight fetch settles.
  if (chat.initialHistoryPending || chat.fetchingOlderHistory || chat.fetchingGapFill) return;
  const target = Math.max(0, Math.round(targetOrdinal));
  yield* put(scrollbackFetchStarted(agentId, 'seek'));
  const epoch = (yield* selectChatAgentState.effect(agentId)).scrollbackDiscardEpoch;
  let tokens: ScrollbackTokens = {
    nextToken: null,
    prevToken: null,
  };
  let unsupported = false;
  try {
    const page: ConversationPage = yield* call(
      [appClient.agents, appClient.agents.getConversation],
      agentId,
      PAGE_LIMIT,
      undefined,
      undefined,
      target,
      workspaceId,
    );
    if (yield* call(isAgentDeletionPending, agentId)) return;
    // Mid-flight §7.1 discard: the landing was fetched against the discarded
    // transcript — drop it (see fetchOlderPageWorker).
    if (yield* discardedSince(agentId, epoch)) return;
    if (page.prevToken === null) {
      // No forward cursor: either the daemon predates `aroundIndex` (its
      // router ignores unknown params and returned the legacy NEWEST page),
      // or the seek legitimately clamped at the newest edge. Distinguish by
      // coverage — on both daemon generations the returned page is the
      // newest slice here, so its start ordinal is exact.
      const newestPageStart = Math.max(0, page.totalMessages - page.messages.length);
      if (target >= newestPageStart && page.messages.length > 0) {
        yield* put(seedHistoryAround(agentId, page.messages, newestPageStart));
        tokens = {
          nextToken: page.nextToken,
          prevToken: null,
          olderAnchorId: oldestRowId(page.messages) ?? null,
        };
        if (page.nextToken === null) yield* put(setHistoryOldestReached(agentId));
      } else {
        // The page cannot contain the target — old daemon. Discard it and
        // disable seeks for this agent (serial walk keeps working).
        unsupported = true;
        logger.warn('Daemon ignored aroundIndex (predates the param); disabling seek', {
          agentId,
        });
      }
    } else if (page.messages.length > 0) {
      yield* put(
        seedHistoryAround(
          agentId,
          page.messages,
          estimateSeekLandingStartOrdinal(target, page.messages.length, page.totalMessages),
        ),
      );
      tokens = {
        nextToken: page.nextToken,
        prevToken: page.prevToken,
        olderAnchorId: oldestRowId(page.messages) ?? null,
      };
      if (page.nextToken === null) yield* put(setHistoryOldestReached(agentId));
    }
  } catch (error) {
    if (isInvalidParamsError(error)) {
      unsupported = true;
      logger.warn('Daemon rejected aroundIndex (INVALID_PARAMS); disabling seek', { agentId });
    } else {
      logger.error('Failed to fetch scrollback seek page', error);
    }
  } finally {
    // After a mid-flight discard the settle only runs to latch
    // `historySeekUnsupported` (a daemon capability, not walk state — it
    // survives the discard); a stale token settle must not overwrite the
    // post-discard walk.
    if (!(yield* discardedSince(agentId, epoch))) {
      yield* put(scrollbackSeekSettled(agentId, tokens, unsupported));
      yield* dropContinuationIfSegmentGone(agentId);
    } else if (unsupported) {
      yield* put(historySeekUnsupportedDetected(agentId));
    }
  }
}

type ScrollbackTokens = {
  nextToken: string | null;
  prevToken: string | null;
  olderAnchorId?: string | null;
};

interface PreviousUserMessageWalk {
  /** Read synchronously by the promise-based walk between pages. */
  stopped: boolean;
  interruptedByInitialHistory: boolean;
  /** Epoch captured after reserving the seek slot; null while unreserved. */
  epoch: number | null;
  tokens: ScrollbackTokens;
}

/** Actions that can free the seek slot, discard the window, or end the request. */
const PREVIOUS_USER_MESSAGE_WAKE_TYPES = [
  chatInitialHistoryProgressed.type,
  chatLiveStreamPhaseChanged.type,
  scrollbackFetchStarted.type,
  scrollbackOlderPageSettled.type,
  scrollbackGapPageSettled.type,
  scrollbackSeekSettled.type,
  scrollbackSeekReleased.type,
  scrollbackContinuationReset.type,
  chatTranscriptSnapshotApplied.type,
  previousUserMessageLoadRequested.type,
  previousUserMessageLoadReleased.type,
  removeSession.type,
  removeWorkspaceSessions.type,
  clearAllSessions.type,
];

function isPreviousUserMessageRelease(
  action: ObservedAction,
  agentId: string,
  requestId: string,
): boolean {
  return (
    action.type === previousUserMessageLoadReleased.type &&
    Array.isArray(action.payload) &&
    action.payload[0] === agentId &&
    action.payload[1] === requestId
  );
}

function* previousUserMessageLoadIsCurrent(
  agentId: string,
  requestId: string,
  epoch: number | null,
): SagaGenerator<boolean> {
  if (yield* call(isAgentDeletionPending, agentId)) return false;
  if (!(yield* selectAgentSession.effect(agentId))) return false;
  const chat = yield* selectChatAgentState.effect(agentId);
  if (chat.previousUserMessageLoad?.requestId !== requestId) return false;
  return epoch === null || (!chat.initialHistoryPending && chat.scrollbackDiscardEpoch === epoch);
}

/** Ordinal (from the oldest message) of the clicked row, for the landing estimate. */
function* previousUserMessageSourceOrdinal(
  agentId: string,
  currentMessageId: string,
): SagaGenerator<number> {
  const history: AgentMessage[] = yield* selectAgentHistoryMessages.effect(agentId);
  const historyIndex = history.findIndex((message) => message.id === currentMessageId);
  if (historyIndex >= 0) {
    const meta = yield* selectHistorySegmentMeta.effect(agentId);
    return (meta.startOrdinalEstimate ?? 0) + historyIndex;
  }
  const tail: AgentMessage[] = yield* selectAgentMessages.effect(agentId);
  const snapshot = yield* selectTranscriptSnapshotMeta.effect(agentId);
  return (
    Math.max(0, (snapshot?.totalMessages ?? tail.length) - tail.length) +
    Math.max(
      0,
      tail.findIndex((message) => message.id === currentMessageId),
    )
  );
}

function* stopPreviousUserMessageWalkWhenStale(
  walk: PreviousUserMessageWalk,
  agentId: string,
  requestId: string,
  epoch: number,
): SagaGenerator<void> {
  while (!walk.stopped) {
    yield* take(PREVIOUS_USER_MESSAGE_WAKE_TYPES);
    // Latch across completion: an old page remains stale even if initial
    // delivery finishes before its response arrives.
    if ((yield* selectChatAgentState.effect(agentId)).initialHistoryPending) {
      walk.interruptedByInitialHistory = true;
      walk.stopped = true;
    } else if (!(yield* previousUserMessageLoadIsCurrent(agentId, requestId, epoch))) {
      walk.stopped = true;
    }
  }
}

function* walkPreviousUserMessage(
  walk: PreviousUserMessageWalk,
  workspaceId: string,
  agentId: string,
  requestId: string,
  currentMessageId: string,
): SagaGenerator<void> {
  // Let any running page settle before reserving the shared seek slot, which
  // excludes serial/gap/ordinal paging for this agent in every panel.
  while (true) {
    if (!(yield* previousUserMessageLoadIsCurrent(agentId, requestId, null))) {
      yield* put(previousUserMessageLoadSettled(agentId, requestId, 'cancelled'));
      return;
    }
    const chat = yield* selectChatAgentState.effect(agentId);
    if (
      !chat.initialHistoryPending &&
      !chat.fetchingOlderHistory &&
      !chat.fetchingGapFill &&
      !chat.fetchingHistorySeek
    )
      break;
    yield* take(PREVIOUS_USER_MESSAGE_WAKE_TYPES);
  }
  yield* put(scrollbackFetchStarted(agentId, 'seek'));
  const epoch = (yield* selectChatAgentState.effect(agentId)).scrollbackDiscardEpoch;
  walk.epoch = epoch;
  const sourceOrdinal = yield* previousUserMessageSourceOrdinal(agentId, currentMessageId);
  const watcher = yield* fork(
    stopPreviousUserMessageWalkWhenStale,
    walk,
    agentId,
    requestId,
    epoch,
  );
  try {
    const result = yield* call(
      loadPreviousUserMessage,
      currentMessageId,
      (token?: string, anchor?: string) =>
        appClient.agents.getConversation(
          agentId,
          PAGE_LIMIT,
          token,
          anchor,
          undefined,
          workspaceId,
        ),
      () => !walk.stopped,
    );
    if (!result || !(yield* previousUserMessageLoadIsCurrent(agentId, requestId, epoch))) {
      yield* put(previousUserMessageLoadSettled(agentId, requestId, 'cancelled'));
      return;
    }
    yield* put(
      seedHistoryAround(
        agentId,
        result.page.messages,
        result.page.nextToken === null ? 0 : Math.max(0, sourceOrdinal - result.rowsBeforeAnchor),
      ),
    );
    yield* put(setHistoryOldestReached(agentId, result.page.nextToken === null));
    walk.tokens = {
      nextToken: result.page.nextToken,
      prevToken: result.page.prevToken,
      olderAnchorId: oldestRowId(result.page.messages) ?? null,
    };
    yield* put(
      result.target
        ? previousUserMessageLoadSettled(agentId, requestId, 'found', result.target.id)
        : previousUserMessageLoadSettled(agentId, requestId, 'start'),
    );
  } catch (error) {
    const current = yield* previousUserMessageLoadIsCurrent(agentId, requestId, epoch);
    if (current) {
      logger.warn('Previous user message walk failed', { agentId, currentMessageId, error });
    }
    yield* put(previousUserMessageLoadSettled(agentId, requestId, current ? 'error' : 'cancelled'));
  } finally {
    yield* cancel(watcher);
  }
}

/**
 * Unloaded previous-user-message walk. Owns the `getConversation` wire calls
 * and the shared seek slot from reservation until the requesting panel
 * releases the request (after positioning), then settles the slot with the
 * landing cursors — unless a seek / §7.1 discard or session removal made the
 * window stale, in which case the post-discard walk state is left untouched.
 */
function* previousUserMessageLoadWorker(
  action: ReturnType<typeof previousUserMessageLoadRequested>,
): SagaGenerator<void> {
  const [workspaceId, agentId, requestId, currentMessageId] = action.payload;
  const walk: PreviousUserMessageWalk = {
    stopped: false,
    interruptedByInitialHistory: false,
    epoch: null,
    tokens: { nextToken: null, prevToken: null },
  };
  try {
    const { released } = yield* race({
      walked: call(
        walkPreviousUserMessage,
        walk,
        workspaceId,
        agentId,
        requestId,
        currentMessageId,
      ),
      released: take((candidate: ObservedAction) =>
        isPreviousUserMessageRelease(candidate, agentId, requestId),
      ),
    });
    walk.stopped = true;
    if (released || walk.epoch === null || walk.interruptedByInitialHistory) return;
    while (true) {
      const next = (yield* take(PREVIOUS_USER_MESSAGE_WAKE_TYPES)) as ObservedAction;
      if ((yield* selectChatAgentState.effect(agentId)).initialHistoryPending) {
        walk.interruptedByInitialHistory = true;
        return;
      }
      if (isPreviousUserMessageRelease(next, agentId, requestId)) return;
      if (!(yield* selectAgentSession.effect(agentId))) return;
      if (yield* discardedSince(agentId, walk.epoch)) return;
    }
  } finally {
    walk.stopped = true;
    if (
      walk.epoch !== null &&
      (yield* selectAgentSession.effect(agentId)) &&
      !(yield* discardedSince(agentId, walk.epoch))
    ) {
      yield* put(
        walk.interruptedByInitialHistory
          ? scrollbackSeekReleased(agentId)
          : scrollbackSeekSettled(agentId, walk.tokens),
      );
    }
  }
}

function* recoverPendingQuestionWorker(
  inFlight: Set<string>,
  action: ReturnType<typeof pendingQuestionRecoveryRequested>,
): SagaGenerator<void> {
  const [agentId, messageId] = action.payload;
  const key = `${agentId}\u0000${messageId}`;
  const chat = yield* selectChatAgentState.effect(agentId);
  if (
    chat.pendingQuestionRecovery?.messageId !== messageId ||
    chat.pendingQuestionRecovery.status !== 'loading' ||
    inFlight.has(key)
  ) {
    return;
  }
  const resident = yield* selectAgentMessageById.effect(agentId, messageId);
  if (resident) {
    const questions = markedQuestions(resident);
    yield* put(
      pendingQuestionRecoverySettled(
        agentId,
        messageId,
        questions.length > 0 ? 'found' : 'not-found',
        questions,
      ),
    );
    return;
  }

  const workspaceId = yield* selectAgentSessionWorkspaceId.effect(agentId);
  inFlight.add(key);
  try {
    for (let attempt = 0; attempt <= MARKED_QUESTION_RETRY_DELAYS_MS.length; attempt++) {
      try {
        const { stopped } = yield* race({
          ready: call(waitForInitialHistory, agentId),
          stopped: take((action: ObservedAction) =>
            stopsPendingQuestionRecovery(action, agentId, messageId),
          ),
        });
        if (stopped) {
          yield* put(pendingQuestionRecoverySettled(agentId, messageId, 'cancelled'));
          return;
        }
        const outcome: { page?: ConversationPage; stopped?: ObservedAction } = yield* race({
          page: call(
            [appClient.agents, appClient.agents.getConversation],
            agentId,
            MARKED_QUESTION_LIMIT,
            undefined,
            messageId,
            undefined,
            workspaceId,
          ),
          stopped: take((action: ObservedAction) =>
            stopsPendingQuestionRecovery(action, agentId, messageId),
          ),
        });
        if (outcome.stopped || !outcome.page) {
          yield* put(pendingQuestionRecoverySettled(agentId, messageId, 'cancelled'));
          return;
        }
        if (!(yield* pendingQuestionRecoveryIsCurrent(agentId, messageId))) {
          yield* put(pendingQuestionRecoverySettled(agentId, messageId, 'cancelled'));
          return;
        }
        const marked = outcome.page.messages.find((message) => message.id === messageId);
        if (!marked) {
          yield* put(pendingQuestionRecoverySettled(agentId, messageId, 'not-found'));
          return;
        }
        const questions = markedQuestions(marked);
        yield* put(
          pendingQuestionRecoverySettled(
            agentId,
            messageId,
            questions.length > 0 ? 'found' : 'not-found',
            questions,
          ),
        );
        return;
      } catch (error) {
        if (isInvalidParamsError(error)) {
          yield* put(pendingQuestionRecoverySettled(agentId, messageId, 'not-found'));
          return;
        }
        if (!(yield* pendingQuestionRecoveryIsCurrent(agentId, messageId))) {
          yield* put(pendingQuestionRecoverySettled(agentId, messageId, 'cancelled'));
          return;
        }
        const retryDelay = MARKED_QUESTION_RETRY_DELAYS_MS[attempt];
        if (retryDelay === undefined) {
          logger.error('Failed to recover marked pending question after bounded retries', {
            agentId,
            messageId,
            error,
          });
          yield* put(pendingQuestionRecoverySettled(agentId, messageId, 'error'));
          return;
        }
        logger.warn('Retrying marked pending question recovery', {
          agentId,
          messageId,
          attempt: attempt + 1,
          error,
        });
        const { stopped }: { stopped?: ObservedAction } = yield* race({
          elapsed: delay(retryDelay),
          stopped: take((action: ObservedAction) =>
            stopsPendingQuestionRecovery(action, agentId, messageId),
          ),
        });
        if (stopped || !(yield* pendingQuestionRecoveryIsCurrent(agentId, messageId))) {
          yield* put(pendingQuestionRecoverySettled(agentId, messageId, 'cancelled'));
          return;
        }
      }
    }
  } finally {
    inFlight.delete(key);
  }
}

/**
 * Mirror of `recoverPendingQuestionWorker` for pending-proposal carrying
 * messages outside the loaded window: one bounded `aroundMessageId` seek per
 * requested messageId (multiple recoveries may run for one agent — proposals
 * can span carrying messages). Same retry ladder and cancellation triggers
 * (session removal, or a prune dropping the messageId from the tracked set).
 */
function* recoverPendingProposalWorker(
  inFlight: Set<string>,
  action: ReturnType<typeof pendingProposalRecoveryRequested>,
): SagaGenerator<void> {
  const [agentId, messageId] = action.payload;
  const key = `${agentId}\u0000${messageId}`;
  const chat = yield* selectChatAgentState.effect(agentId);
  if (chat.pendingProposalRecovery?.[messageId]?.status !== 'loading' || inFlight.has(key)) {
    return;
  }
  const resident = yield* selectAgentMessageById.effect(agentId, messageId);
  if (resident) {
    const proposals = recoveredProposals(resident);
    yield* put(
      pendingProposalRecoverySettled(
        agentId,
        messageId,
        proposals.length > 0 ? 'found' : 'not-found',
        proposals,
      ),
    );
    return;
  }

  const workspaceId = yield* selectAgentSessionWorkspaceId.effect(agentId);
  inFlight.add(key);
  try {
    for (let attempt = 0; attempt <= MARKED_QUESTION_RETRY_DELAYS_MS.length; attempt++) {
      try {
        const { stopped } = yield* race({
          ready: call(waitForInitialHistory, agentId),
          stopped: take((action: ObservedAction) =>
            stopsPendingProposalRecovery(action, agentId, messageId),
          ),
        });
        if (stopped) {
          yield* put(pendingProposalRecoverySettled(agentId, messageId, 'cancelled'));
          return;
        }
        const outcome: { page?: ConversationPage; stopped?: ObservedAction } = yield* race({
          page: call(
            [appClient.agents, appClient.agents.getConversation],
            agentId,
            MARKED_QUESTION_LIMIT,
            undefined,
            messageId,
            undefined,
            workspaceId,
          ),
          stopped: take((action: ObservedAction) =>
            stopsPendingProposalRecovery(action, agentId, messageId),
          ),
        });
        if (outcome.stopped || !outcome.page) {
          yield* put(pendingProposalRecoverySettled(agentId, messageId, 'cancelled'));
          return;
        }
        if (!(yield* pendingProposalRecoveryIsCurrent(agentId, messageId))) {
          yield* put(pendingProposalRecoverySettled(agentId, messageId, 'cancelled'));
          return;
        }
        const carrying = outcome.page.messages.find((message) => message.id === messageId);
        if (!carrying) {
          yield* put(pendingProposalRecoverySettled(agentId, messageId, 'not-found'));
          return;
        }
        const proposals = recoveredProposals(carrying);
        yield* put(
          pendingProposalRecoverySettled(
            agentId,
            messageId,
            proposals.length > 0 ? 'found' : 'not-found',
            proposals,
          ),
        );
        return;
      } catch (error) {
        if (isInvalidParamsError(error)) {
          yield* put(pendingProposalRecoverySettled(agentId, messageId, 'not-found'));
          return;
        }
        if (!(yield* pendingProposalRecoveryIsCurrent(agentId, messageId))) {
          yield* put(pendingProposalRecoverySettled(agentId, messageId, 'cancelled'));
          return;
        }
        const retryDelay = MARKED_QUESTION_RETRY_DELAYS_MS[attempt];
        if (retryDelay === undefined) {
          logger.error('Failed to recover pending proposal message after bounded retries', {
            agentId,
            messageId,
            error,
          });
          yield* put(pendingProposalRecoverySettled(agentId, messageId, 'error'));
          return;
        }
        logger.warn('Retrying pending proposal message recovery', {
          agentId,
          messageId,
          attempt: attempt + 1,
          error,
        });
        const { stopped }: { stopped?: ObservedAction } = yield* race({
          elapsed: delay(retryDelay),
          stopped: take((action: ObservedAction) =>
            stopsPendingProposalRecovery(action, agentId, messageId),
          ),
        });
        if (stopped || !(yield* pendingProposalRecoveryIsCurrent(agentId, messageId))) {
          yield* put(pendingProposalRecoverySettled(agentId, messageId, 'cancelled'));
          return;
        }
      }
    }
  } finally {
    inFlight.delete(key);
  }
}

/**
 * True when a seek or §7.1 `resumed: false` discard landed after the caller captured
 * `epoch` (before its wire call). The discard reducer already reset the
 * fetching flags + cursors atomically with the snapshot, so a worker
 * observing a bumped epoch must drop its result wholesale — no page
 * mutation, no settle — or it would recreate a history segment / persist a
 * cursor minted against the discarded transcript.
 */
function* discardedSince(agentId: string, epoch: number): SagaGenerator<boolean> {
  const chat = yield* selectChatAgentState.effect(agentId);
  return chat.scrollbackDiscardEpoch !== epoch;
}

/**
 * Post-settle hygiene: when the history segment RECORD was cleared out from
 * under an in-flight fetch (session removal / `resumed: false` rehydration),
 * the just-persisted cursor was minted against the discarded segment — drop
 * it so a future walk re-seeks instead of continuing from a stale position.
 * A record that exists with ZERO rows is different: the page's rows were all
 * already tail-resident (prependHistoryMessages keeps the record), and the
 * persisted cursor is the walk's only way to make progress — keep it.
 */
function* dropContinuationIfSegmentGone(agentId: string, blocked = false): SagaGenerator<void> {
  // A first-page error has no segment yet; preserve its stop signal while
  // the session exists. Deletions still clear every continuation field.
  if (blocked && (yield* selectAgentSession.effect(agentId))) return;
  if (!(yield* selectHasHistorySegment.effect(agentId))) {
    yield* put(scrollbackContinuationReset(agentId));
  }
}

/** Segment gone (session removal / explicit clear) ⇒ drop continuation state. */
function* continuationResetWorker(
  action: ReturnType<typeof removeSession> | ReturnType<typeof clearHistorySegment>,
): SagaGenerator<void> {
  const [agentId] = action.payload;
  yield* put(scrollbackContinuationReset(agentId));
}

/**
 * Bulk session removal (`removeWorkspaceSessions` / `clearAllSessions`)
 * dropped every affected agent's session AND history segment in one reducer
 * pass, without touching chat-state — so persisted cursors would go stale
 * and get honored unconditionally if the same agent were hydrated again.
 * The removal reducer runs before this watcher, so the affected set is
 * exactly the chat-state entries whose agent session no longer exists;
 * unaffected agents (other workspaces) keep their session and are skipped,
 * and the reset reducer no-ops on entries with nothing to clear.
 */
function* bulkContinuationResetWorker(): SagaGenerator<void> {
  const agentIds = yield* selectChatAgentIds.effect();
  for (const agentId of agentIds) {
    const session = yield* selectAgentSession.effect(agentId);
    if (!session) yield* put(scrollbackContinuationReset(agentId));
  }
}

/**
 * §7.1 `resumed: false` fallback snapshot: the daemon declined the resume
 * anchor, so retained rows — the history segment included — are unanchored
 * and must be discarded (the tail is replaced by the subscribe saga). The
 * `clearHistorySegment` watcher above then resets the continuation state.
 */
function* snapshotResetWorker(
  action: ReturnType<typeof chatTranscriptSnapshotApplied>,
): SagaGenerator<void> {
  const [agentId, meta, replayed] = action.payload;
  if (replayed || meta.resumed !== false) return;
  yield* put(clearHistorySegment(agentId));
  if (meta.nextToken !== undefined) {
    yield* put(
      scrollbackOlderPageSettled(agentId, meta.nextToken, undefined, meta.oldestMessageId ?? null),
    );
  }
}

/** Previous-user-message walk watcher; also started alone by focused navigation hosts. */
export function* previousUserMessageLoadSaga(): SagaGenerator<void> {
  yield* takeEvery(previousUserMessageLoadRequested, previousUserMessageLoadWorker);
}

export function* chatScrollbackSaga(): SagaGenerator<void> {
  const pendingQuestionRecoveries = new Set<string>();
  const pendingProposalRecoveries = new Set<string>();
  try {
    yield* all([
      takeEvery(olderHistoryPageRequested, fetchOlderPageWorker),
      takeEvery(historyGapFillRequested, fetchGapFillWorker),
      takeEvery(historySeekRequested, historySeekWorker),
      call(previousUserMessageLoadSaga),
      takeEvery(
        pendingQuestionRecoveryRequested,
        recoverPendingQuestionWorker,
        pendingQuestionRecoveries,
      ),
      takeEvery(
        pendingProposalRecoveryRequested,
        recoverPendingProposalWorker,
        pendingProposalRecoveries,
      ),
      takeEvery(removeSession, continuationResetWorker),
      takeEvery(clearHistorySegment, continuationResetWorker),
      takeEvery(removeWorkspaceSessions, bulkContinuationResetWorker),
      takeEvery(clearAllSessions, bulkContinuationResetWorker),
      takeEvery(chatTranscriptSnapshotApplied, snapshotResetWorker),
    ]);
  } finally {
    pendingQuestionRecoveries.clear();
    pendingProposalRecoveries.clear();
  }
}
