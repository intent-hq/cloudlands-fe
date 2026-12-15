import { beginSubmissionRead, submissionHistoryEvidence } from './submission-evidence';
import { CHAT_PAGE_SIZE } from '$shared/constants';
import { claimAgentReadOwnership } from './agent-read-ownership';
/**
 * On-demand transcript recovery reads one newest page. Known session metadata
 * stays owned by its push stream; unknown sessions hydrate via agent.get first.
 * Older pages are owned by the active panel's demand-driven scrollback.
 * The daemon's
 * AgentLite projection (from `agents.get`) returns only message COUNTS, so
 * `getConversation` is the sole source of the actual message content.
 * `bulkUpsertSessions` populates the agent-session slice (`byAgentId` + messages
 * = the conversation), and `upsertSession` registers the agent id in the
 * workspace-agents index.
 *
 * READ-ONLY: this module never invokes an agent mutation (no create/send/stop).
 *
 * Loads are coalesced per agent via an in-flight map. A request arriving while
 * a load is already in flight marks a single pending RERUN instead of silently
 * sharing the (possibly already stale) in-flight read (monorepo#1019): when the
 * current load settles, exactly one follow-up load runs. Multiple mid-flight
 * requests collapse into that one rerun, so there is no unbounded loop.
 *
 * Errors are swallowed (logged only) so a failed read leaves any prior session
 * intact rather than clobbering it with an empty transcript. If `agents.get`
 * returns null we skip entirely (do not fabricate a session).
 *
 * Dependency-light per src/store AGENTS.md: imports only the AppClient seam, the
 * configured store, the slice actions, and
 * the logger.
 */
import type { AgentMessage } from '$shared/types';
import type {
  CondensedTimelineItem,
  CondensedTimelinePage,
} from '$shared/types/condensed-timeline';
import { getItems } from '@themislib/themis/utils/collections/collection-utils';
import { appClient } from '$lib/client';
import { onBackendReconnected } from '$lib/client/live/backend-transport';
import { flattenCondensedTimelineMessages } from '$lib/client/live/condensed-timeline-reconciler';
import { store as appStore } from '$store/renderer/store';
import {
  transcriptHydrationStarted,
  transcriptHydrationSettled,
} from '$store/renderer/slices/chat-state/chat-state-slice';
import {
  bulkUpsertSessions,
  clearHistorySegment,
  MAX_MESSAGES_PER_AGENT,
  upsertSession,
} from '$store/renderer/slices/agent-session/agent-session-slice';
import { condensedTimelineStreamEventApplied } from '$store/renderer/slices/condensed-timeline/condensed-timeline-slice';
import { selectCondensedTimelineAgentState } from '$store/renderer/slices/condensed-timeline/condensed-timeline-selectors';
import { deduplicateAgentMessages } from '$shared/utils/message-dedup';
import { createLogger } from '$lib/utils/client-logger';
import { isAgentDeletionPending } from './utils/pending-agent-deletions';
import { readAgentSession } from './agent-read-service';
import { selectInitialChatHistoryPending } from '$store/renderer/slices/chat-state/chat-state-selectors';

const logger = createLogger('ChatReadService');
const DEFAULT_CONDENSED_PAGE_LIMIT = 20;
let connectionGeneration = 0;
let lifecycleInstalled = false;

/** In-flight loads keyed by agent id; coalesces concurrent requests. */
const inFlight = new Map<string, Promise<void>>();

/** Pending follow-up loads keyed by agent id; at most one rerun per in-flight load. */
const pendingRerun = new Map<string, Promise<void>>();

/** Dependency-light one-time read of the store's current transcript (no selector import). */
function readCurrentMessages(agentId: string, workspaceId?: string): AgentMessage[] {
  const state = appStore.state as {
    agentSessions?: {
      byAgentId: Record<string, { workspaceId?: string; messages?: AgentMessage[] }>;
    };
  };
  const session = state.agentSessions?.byAgentId[agentId];
  return session?.workspaceId === workspaceId ? (session?.messages ?? []) : [];
}

/**
 * Resident rows older than a newest-page read that form an unbroken `seq`
 * chain down from the page's oldest row, capped at `limit` rows. Daemon seqs
 * are gapless, so a break means missing rows: stopping there keeps the
 * transcript from joining stale rows to the page across a hidden gap.
 *
 * The daemon reuses seqs after a truncation (edit/regenerate), so seq alone
 * cannot tell an old row from its replacement. The resident rows must share
 * at least one page row (same id at the same seq) and must not hold a
 * different id at any page seq. A page without older history
 * (`nextToken === null`) is the whole conversation, so nothing is kept.
 * `dropped` reports resident rows older than the page that were not kept.
 */
function connectedOlderRows(
  resident: AgentMessage[],
  page: AgentMessage[],
  nextToken: string | null | undefined,
  limit: number,
): { kept: AgentMessage[]; dropped: boolean } {
  const bySeq = new Map<number, AgentMessage>();
  for (const message of resident) {
    if (typeof message.seq === 'number') bySeq.set(message.seq, message);
  }
  let oldest = Infinity;
  let anchored = false;
  let conflicting = false;
  for (const message of page) {
    if (typeof message.seq !== 'number') continue;
    oldest = Math.min(oldest, message.seq);
    const match = bySeq.get(message.seq);
    if (match?.id === message.id) anchored = true;
    else if (match) conflicting = true;
  }
  if (oldest === Infinity) return { kept: [], dropped: false };
  let olderCount = 0;
  for (const seq of bySeq.keys()) if (seq < oldest) olderCount += 1;
  const kept: AgentMessage[] = [];
  if (nextToken && anchored && !conflicting) {
    for (let seq = oldest - 1; bySeq.has(seq) && kept.length < limit; seq -= 1) {
      kept.push(bySeq.get(seq)!);
    }
  }
  return { kept: kept.reverse(), dropped: kept.length < olderCount };
}

function collectLiveStreamingMessages(items: readonly CondensedTimelineItem[]): AgentMessage[] {
  const live: AgentMessage[] = [];
  for (const item of items) {
    if (item.kind === 'reply') {
      for (const message of item.messages) {
        if (message.isStreaming === true) live.push(message);
      }
    } else if (item.kind === 'updates' && item.liveSection?.message.isStreaming === true) {
      live.push(item.liveSection.message);
    }
  }
  return live;
}

function reconcileCondensedTimelinePage(agentId: string, page: CondensedTimelinePage): void {
  const latest = selectCondensedTimelineAgentState.select(appStore.state, agentId);
  if (!latest.active || latest.prevToken !== null) return;

  const residentItems = getItems(latest.items);
  const incomingItems = page.items;
  if (incomingItems.length === 0) {
    if (page.totalMessages === 0 && residentItems.length > 0) {
      appStore.dispatch(
        condensedTimelineStreamEventApplied(agentId, {
          kind: 'snapshot',
          classifierVersion: page.classifierVersion,
          items: [],
          hasOlder: false,
          nextToken: null,
          totalMessages: 0,
          turnInFlight: page.turnInFlight,
          resetsCachedHistory: true,
        }),
      );
    }
    return;
  }

  const residentMessages = flattenCondensedTimelineMessages(residentItems);
  const residentMessageIds = new Set(residentMessages.map((message) => message.id));
  const incomingMessages = flattenCondensedTimelineMessages(incomingItems);
  const incomingMessageIds = new Set(incomingMessages.map((message) => message.id));

  const residentMaxEndSeq = residentItems.reduce((max, item) => Math.max(max, item.endSeq), -1);
  const incomingMaxEndSeq = incomingItems.reduce((max, item) => Math.max(max, item.endSeq), -1);
  const hasMissingIncoming =
    incomingMessages.some((message) => !residentMessageIds.has(message.id)) ||
    incomingItems.some(
      (incoming) =>
        !residentItems.some(
          (resident) => resident.id === incoming.id && resident.endSeq >= incoming.endSeq,
        ),
    );
  if (!hasMissingIncoming && incomingMaxEndSeq <= residentMaxEndSeq) return;

  const preservedLiveMessages = collectLiveStreamingMessages(residentItems).filter(
    (message) => !incomingMessageIds.has(message.id),
  );
  const newestPersistedResidentEndSeq = residentItems.reduce((max, item) => {
    if (item.kind === 'reply' && item.isStreaming) return max;
    if (item.kind === 'updates' && item.liveSection) return max;
    return Math.max(max, item.endSeq);
  }, -1);
  const oldestIncomingSeq = incomingItems[0].startSeq;
  const contiguous =
    residentItems.length > 0 && oldestIncomingSeq <= newestPersistedResidentEndSeq + 1;
  const turnInFlight = page.turnInFlight || preservedLiveMessages.length > 0;

  if (contiguous) {
    appStore.dispatch(
      condensedTimelineStreamEventApplied(agentId, {
        kind: 'timeline_delta',
        classifierVersion: page.classifierVersion,
        replaceFromSeq: oldestIncomingSeq,
        items: incomingItems,
        hasOlder: page.hasOlder,
        nextToken: page.nextToken,
        totalMessages: page.totalMessages,
        turnInFlight,
      }),
    );
  } else {
    appStore.dispatch(
      condensedTimelineStreamEventApplied(agentId, {
        kind: 'snapshot',
        classifierVersion: page.classifierVersion,
        items: incomingItems,
        hasOlder: page.hasOlder,
        nextToken: page.nextToken,
        totalMessages: page.totalMessages,
        turnInFlight,
        resetsCachedHistory: true,
      }),
    );
  }

  if (preservedLiveMessages.length > 0) {
    appStore.dispatch(
      condensedTimelineStreamEventApplied(agentId, {
        kind: 'live_delta',
        classifierVersion: page.classifierVersion,
        items: [],
        updatedMessages: preservedLiveMessages,
        totalMessages: Math.max(page.totalMessages, latest.totalMessages),
        turnInFlight: true,
      }),
    );
  }
}

/**
 * Recover the newest transcript page, hydrating metadata only for unknown
 * sessions. Older pages stay demand-driven. A failed read preserves the
 * current transcript; concurrent requests share one read and a trailing retry.
 */
export async function loadChatTranscript(agentId: string, workspaceId?: string): Promise<void> {
  // A soft-hidden deletion is pending (undo window still open): the daemon
  // still returns the agent, so hydrating would re-upsert the deleted
  // session. Skip entirely.
  if (
    isAgentDeletionPending(agentId) ||
    selectInitialChatHistoryPending.select(appStore.state, agentId)
  )
    return;
  if (!lifecycleInstalled) {
    lifecycleInstalled = true;
    onBackendReconnected(() => {
      connectionGeneration += 1;
      inFlight.clear();
      pendingRerun.clear();
    });
  }
  workspaceId ??= appStore.state.agentSessions?.byAgentId[agentId]?.workspaceId;
  const connection = connectionGeneration;
  const ownership = claimAgentReadOwnership(agentId, workspaceId);
  const key = ownership.key;
  const pending = inFlight.get(key);
  if (pending) {
    // A request arriving mid-load means the in-flight read may already be
    // stale (e.g. the turn finalized after paging began). Returning the
    // pending promise as-is swallowed the refetch (monorepo#1019); instead,
    // schedule exactly ONE follow-up load after the current one settles.
    // Further mid-flight requests coalesce into that same rerun. The rerun
    // clears its map entry before starting, so a request arriving DURING the
    // rerun schedules at most one more — reruns only run when requested,
    // never in an unbounded loop.
    const scheduledRerun = pendingRerun.get(key);
    if (scheduledRerun) return scheduledRerun;
    const rerun = pending.then(() => {
      pendingRerun.delete(key);
      if (connection === connectionGeneration && ownership.isCurrent())
        return loadChatTranscript(agentId, workspaceId);
    });
    pendingRerun.set(key, rerun);
    return rerun;
  }

  // Create a placeholder promise that we'll resolve once the actual work is done
  let resolveRun!: () => void;
  const runPromise = new Promise<void>((resolve) => {
    resolveRun = resolve;
  });

  // Register in inFlight BEFORE dispatching to prevent re-entrant calls
  inFlight.set(key, runPromise);

  // BASELINE snapshot (monorepo#1019): identity set (id + appMessageId) of the
  // store's messages at the moment this read begins. The merge guard below
  // retains only store-only messages ABSENT from this baseline — i.e. exactly
  // the ones the live stream appended DURING the read. Pre-read rows the fetch
  // dropped (BE truncation via edit/regenerate or agent.replaceMessages, from
  // this or any other client) converge to BE state instead of becoming ghosts.
  const baselineIds = new Set<string>();
  for (const message of readCurrentMessages(agentId, workspaceId)) {
    if (typeof message.id === 'string') baselineIds.add(message.id);
    if (typeof message.appMessageId === 'string') baselineIds.add(message.appMessageId);
  }

  // Dispatch loading status synchronously now that we're registered
  // Wrap in try/catch to ensure cleanup if dispatch throws
  try {
    appStore.dispatch(transcriptHydrationStarted(agentId));
  } catch (error) {
    // If dispatch throws, clean up inFlight but do NOT resolve the promise
    // (coalesced callers should see the failure, not a fake success)
    inFlight.delete(key);
    throw error;
  }

  const submissionRead = beginSubmissionRead(agentId, workspaceId, 'history');
  // Actually perform the work
  (async () => {
    try {
      const known = appStore.state.agentSessions?.byAgentId[agentId];
      const session =
        known && known.workspaceId === workspaceId
          ? known
          : await readAgentSession(agentId, workspaceId);
      if (!session || connection !== connectionGeneration || !ownership.isCurrent()) return;
      ownership.bindWorkspace(session.workspaceId);
      workspaceId ??= session.workspaceId;
      // Skip rows carrying the daemon's delete-grace-window deadline (PROTOCOL
      // §5.5 `pendingDeleteAt`) — a deletion scheduled by another
      // window/client (or before an FE restart) is not in the local registry.
      if (session.pendingDeleteAt) return;
      // Re-check after the fetch: a deletion may have become pending while
      // `agent.get` was in flight; hydrating now would resurrect the
      // soft-hidden session (and paging the transcript would be wasted work).
      if (
        isAgentDeletionPending(agentId) ||
        selectInitialChatHistoryPending.select(appStore.state, agentId)
      )
        return;

      // On-demand reads take the same newest window as the live subscription.
      // Older history is fetched only by the visible panel's scrollback driver.
      const resolvedWorkspaceId = workspaceId ?? session.workspaceId;
      const condensedAtStart = selectCondensedTimelineAgentState.select(appStore.state, agentId);
      let condensedPage: CondensedTimelinePage | null = null;
      if (condensedAtStart.active && typeof appClient.agents.getCondensedTimeline === 'function') {
        try {
          const fetched = await appClient.agents.getCondensedTimeline(agentId, {
            workspaceId: resolvedWorkspaceId,
            limit: DEFAULT_CONDENSED_PAGE_LIMIT,
            includeInProgress: true,
          });
          if (fetched && Array.isArray(fetched.items)) {
            condensedPage = fetched;
          }
        } catch (condensedError) {
          logger.debug('Condensed timeline recovery read failed; falling back to getConversation', {
            agentId,
            error: condensedError,
          });
        }
      }

      const page = condensedPage
        ? {
            messages: flattenCondensedTimelineMessages(condensedPage.items),
            nextToken: condensedPage.nextToken,
          }
        : await appClient.agents.getConversation(
            agentId,
            CHAT_PAGE_SIZE,
            undefined,
            undefined,
            undefined,
            resolvedWorkspaceId,
          );
      if (connection !== connectionGeneration || !ownership.isCurrent()) return;
      if (!submissionRead.isCurrent()) {
        void loadChatTranscript(agentId, workspaceId);
        return;
      }
      const allMessages = page.messages;

      // Final re-check before any side effects: the deletion may have become
      // pending during transcript paging above.
      if (
        isAgentDeletionPending(agentId) ||
        selectInitialChatHistoryPending.select(appStore.state, agentId)
      )
        return;

      if (condensedPage) {
        reconcileCondensedTimelinePage(agentId, condensedPage);
      }

      // NOTE: no in-flight assistant merge here — the standing
      // `chat.subscribe` subscription (chat-subscribe saga) is the sole
      // source of the live-turn slot: its seq-0 snapshot carries the CS-0 D5
      // merged in-flight message, it seeds the bridge stream accumulator,
      // and its transcriptHydrationSettled re-apply restores the in-flight
      // row immediately after this hydration settles. Event-router callers
      // (agent:message self-heal, reconnect refresh) don't dispatch that
      // action, so a mid-stream refetch on those paths can drop the
      // in-flight partial until the next delta emit re-applies it — an
      // ACCEPTED flicker window bounded by chunk cadence (and the reconnect
      // path re-registers the subscription, serving a fresh snapshot).
      const finalMessages = allMessages;

      // STALE-HYDRATION MERGE GUARD (monorepo#1019): a store message absent
      // from the fetched set AND from the pre-read baseline was appended by
      // the live stream AFTER this hydration read began; replacing the list
      // wholesale would wipe it. Merge those post-baseline messages with the
      // fetched set by message id (fetched copies win for shared ids).
      // Baseline messages missing from the fetch are deliberately DROPPED so
      // BE-side truncations (edit/regenerate refetch convergence, iOS
      // editAndRegenerate, daemon agent.replaceMessages) still shrink the
      // transcript instead of leaving permanent ghost rows.
      const appendedDuringRead = readCurrentMessages(agentId, workspaceId).filter(
        (m) =>
          !(
            (typeof m.id === 'string' && baselineIds.has(m.id)) ||
            (typeof m.appMessageId === 'string' && baselineIds.has(m.appMessageId))
          ),
      );
      // The page is only the newest window: resident rows older than it are
      // not a BE truncation, so keep the ones that still connect to it.
      const older = connectedOlderRows(
        readCurrentMessages(agentId, workspaceId),
        finalMessages,
        page.nextToken,
        MAX_MESSAGES_PER_AGENT - finalMessages.length - appendedDuringRead.length,
      );
      const mergedMessages =
        appendedDuringRead.length === 0 && older.kept.length === 0
          ? finalMessages
          : deduplicateAgentMessages([...older.kept, ...finalMessages, ...appendedDuringRead]);

      // Render BE state as-is: the daemon is the single source of truth for
      // streaming/responding flags. If a chat opens with "Thinking", that is
      // because the daemon snapshot actually reports a turn is in-flight;
      // any orphan/stale healing belongs in the daemon, not the renderer.
      const current = appStore.state.agentSessions?.byAgentId[agentId];
      const sessionWithMessages = {
        ...(current?.workspaceId === session.workspaceId ? current : session),
        messages: mergedMessages,
      };
      const latestCondensed = selectCondensedTimelineAgentState.select(appStore.state, agentId);
      if (latestCondensed.active && latestCondensed.prevToken === null) {
        if (condensedPage) {
          submissionRead.complete(
            submissionHistoryEvidence(
              flattenCondensedTimelineMessages(getItems(latestCondensed.items)),
            ),
          );
        }
      } else {
        submissionRead.complete(submissionHistoryEvidence(allMessages));
      }
      appStore.dispatch(bulkUpsertSessions([sessionWithMessages]));
      appStore.dispatch(upsertSession(sessionWithMessages));
      // The tail no longer reaches the older history segment, which would
      // otherwise join it with no gap marker. Scroll-back refetches it.
      if (older.dropped) appStore.dispatch(clearHistorySegment(agentId));
    } catch (error) {
      logger.error('Failed to load agent conversation transcript', error);
      // Errors are swallowed (don't reject the promise)
    } finally {
      // Always mark as settled, whether success or error (errors are swallowed)
      // Wrap cleanup in try/finally to ensure inFlight.delete and resolveRun
      // run even if the dispatch throws
      try {
        if (
          connection === connectionGeneration &&
          ownership.isCurrent() &&
          !selectInitialChatHistoryPending.select(appStore.state, agentId)
        )
          appStore.dispatch(transcriptHydrationSettled(agentId));
      } finally {
        inFlight.delete(key);
        resolveRun();
      }
    }
  })();

  return runPromise;
}
