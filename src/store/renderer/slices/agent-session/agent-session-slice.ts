import { applyAgentMetadataPatch } from './agent-metadata-patch';
import { principalContextChanged, principalIdentityChanged } from '../principal/principal-slice';
import { connectionStatusChanged } from '../daemon-health/daemon-health-slice';
import {
  agentNodeUpdates,
  currentAgentCheckpoint,
  currentRemoteSetup,
} from '$shared/utils/agent-node';
import { deepEqual, shallowEqual } from 'fast-equals';
import type { AgentMetadata, AgentSession, AgentMessage, SessionStats } from '$shared/types';
import { AgentStatus } from '$shared/types/agent.types';
import type { CanonicalAgentStatusFields, WorkspaceEvent } from '$features/events/types';
import { createAction, createAsyncAction } from '@themislib/themis/utils/store/create-action';
import { createReducer } from '@themislib/themis/utils/store/create-reducer';
import type {
  AgentHistorySegment,
  AgentSessionForkOptions,
  AgentSessionLaunchConfig,
  AgentSessionLaunchOptions,
  AgentSessionSendMessageOptions,
  AgentSessionState,
  AgentSessionUpdate,
  FeOwnedSessionState,
  StoredAgentSession,
  WireAgentSession,
} from './agent-session-types';
import {
  deduplicateAgentMessages,
  insertAgentMessageWithDedup,
  normalizeAgentMessage,
  normalizeDateValue,
  replaceAgentMessageByIdWithDedup,
} from '$shared/utils/message-dedup';
import { getAgentAttentionRequest } from '$shared/utils/agent-attention';
import { eventReceived } from '../workspace-events/workspace-events-slice';
import { workspaceDeleted } from '../workspace-lifecycle/workspace-lifecycle-slice';
import {
  chatSendStarted,
  chatSendFailed,
  chatInterrupted,
  chatStopCompleted,
  chatReset,
  chatStreamingReconciled,
  chatInitialized,
  chatTranscriptSnapshotApplied,
  streamCompleted,
  streamStatusReceived,
  streamTimedOut,
} from '../chat-state/chat-state-slice';
import { agentStreamUpdateReceived } from '../workspace-agents/workspace-agents-stream-slice';

export {
  computeMessageContentHash,
  hasCanonicalId,
  isTimestampClose,
} from '$shared/utils/message-dedup';

// ============================================================================
// Constants
// ============================================================================

/**
 * Single authoritative transcript cap: the store prunes each agent's messages
 * to the newest 200, and the transcript pagers (chat-read-service,
 * chat-read-saga's older-history fetch) deliberately stop fetching at the same
 * bound — pages past it would only be sliced off by the prune
 * (intent-hq/monorepo#2627). Kept small so a long ACTIVE conversation stays
 * memory-bounded in the renderer — evicted older rows are re-fetched on
 * demand by the scroll-to-load history segment. Keep pager bound and prune
 * cap coupled by importing this constant rather than mirroring the value.
 */
export const MAX_MESSAGES_PER_AGENT = 200;
/** Cap for the on-demand scrollback history segment (rows older than the tail). */
export const HISTORY_SEGMENT_MAX = 500;
const USER_REPLY_ORDER_WINDOW_MS = 1_000;

// ============================================================================
// Normalization helpers (copied from workspace-agents-slice)
// ============================================================================

type AgentFileChange = NonNullable<AgentSession['fileChanges']>[number];

function normalizeAgentFileChange(fileChange: AgentFileChange): AgentFileChange {
  return {
    ...fileChange,
    timestamp: normalizeDateValue(fileChange.timestamp),
  };
}

function normalizeAgentSession(agent: AgentSession): AgentSession {
  return {
    ...agent,
    createdAt: normalizeDateValue(agent.createdAt) ?? agent.createdAt,
    updatedAt: normalizeDateValue(agent.updatedAt) ?? agent.updatedAt,
    lastActivity: normalizeDateValue(agent.lastActivity),
    startedAt: normalizeDateValue(agent.startedAt),
    endedAt: normalizeDateValue(agent.endedAt),
    lastViewedAt: normalizeDateValue(agent.lastViewedAt),
    messages: agent.messages.map(normalizeAgentMessage),
    fileChanges: agent.fileChanges?.map(normalizeAgentFileChange),
  };
}

// ============================================================================
// Normalize / Prune helpers
// ============================================================================

function pruneMessages(messages: AgentMessage[]): AgentMessage[] {
  if (messages.length <= MAX_MESSAGES_PER_AGENT) return messages;
  return messages.slice(messages.length - MAX_MESSAGES_PER_AGENT);
}

function getTimestampMs(message: AgentMessage): number | null {
  const timestamp = message.timestamp;
  const ms = typeof timestamp === 'string' ? new Date(timestamp).getTime() : timestamp?.getTime?.();
  return typeof ms === 'number' && !Number.isNaN(ms) ? ms : null;
}

function areMessagesWithinUserReplyOrderWindow(a: AgentMessage, b: AgentMessage): boolean {
  const aMs = getTimestampMs(a);
  const bMs = getTimestampMs(b);
  if (aMs === null || bMs === null) return false;
  return Math.abs(aMs - bMs) <= USER_REPLY_ORDER_WINDOW_MS;
}

function repairNearSimultaneousOrphanAssistantOrdering(messages: AgentMessage[]): AgentMessage[] {
  let ordered = messages;
  for (let userIndex = 1; userIndex < ordered.length; userIndex++) {
    const userMessage = ordered[userIndex];
    if (userMessage.role !== 'user') continue;

    let runStart = userIndex;
    while (
      runStart > 0 &&
      ordered[runStart - 1].role === 'assistant' &&
      areMessagesWithinUserReplyOrderWindow(ordered[runStart - 1], userMessage)
    ) {
      runStart--;
    }

    if (runStart === userIndex || ordered[runStart - 1]?.role === 'user') continue;

    ordered = [
      ...ordered.slice(0, runStart),
      userMessage,
      ...ordered.slice(runStart, userIndex),
      ...ordered.slice(userIndex + 1),
    ];
  }
  return ordered;
}

/**
 * Order the transcript by the daemon's per-agent monotonic `seq` (PROTOCOL
 * §5.5) when any row carries one: seq-bearing rows sort ascending by seq;
 * rows WITHOUT a seq (optimistic user rows pre-echo, in-flight assistant
 * messages before the terminal frame) sort AFTER all seq-bearing rows,
 * preserving their local insertion order among themselves. `seq` lives in a
 * single clock domain (the daemon's), so this ordering is immune to
 * daemon/renderer clock skew — the idle-send transient inversion where a
 * skewed-ahead daemon timestamp on the user-row echo sorted the
 * renderer-clock in-flight assistant message above it cannot occur.
 *
 * Old-daemon compatibility: when NO row carries a seq (daemons predating the
 * per-message `seq` wire field, or purely-local transcripts), fall back to
 * the previous stable timestamp-ascending sort plus the near-simultaneous
 * orphan-assistant repair.
 */
function messageTimestampKey(message: AgentMessage): string {
  return typeof message.timestamp === 'string'
    ? message.timestamp
    : (message.timestamp?.toISOString?.() ?? '');
}

function orderMessagesForConversation(messages: AgentMessage[]): AgentMessage[] {
  if (messages.length <= 1) return messages;
  if (messages.some((m) => typeof m.seq === 'number')) {
    const withSeq = messages
      .filter((m) => typeof m.seq === 'number')
      .sort((a, b) => (a.seq as number) - (b.seq as number));
    const withoutSeq = messages.filter((m) => typeof m.seq !== 'number');
    return [...withSeq, ...withoutSeq];
  }
  const sorted = [...messages].sort((a, b) => {
    const tsA = messageTimestampKey(a);
    const tsB = messageTimestampKey(b);
    if (tsA < tsB) return -1;
    if (tsA > tsB) return 1;
    return 0;
  });
  return repairNearSimultaneousOrphanAssistantOrdering(sorted);
}

function normalizeSortPruneMessages(messages: AgentMessage[]): AgentMessage[] {
  return pruneMessages(
    orderMessagesForConversation(deduplicateAgentMessages(messages.map(normalizeAgentMessage))),
  );
}

// ============================================================================
// History segment helpers (on-demand scrollback, bounded by HISTORY_SEGMENT_MAX)
// ============================================================================

const EMPTY_HISTORY_SEGMENT: AgentHistorySegment = {
  messages: [],
  detachedFromTail: false,
  oldestReached: false,
};

/**
 * Shift a seek-seeded segment's `startOrdinalEstimate` down by the number of
 * rows a prepend added BEFORE the previous first row (their position in the
 * merged order), floor 0. Untracked (serial-walk) segments stay untracked.
 */
function shiftStartOrdinalForPrepend(
  existing: AgentHistorySegment,
  merged: AgentMessage[],
): number | undefined {
  if (existing.startOrdinalEstimate === undefined) return undefined;
  const previousFirstId = existing.messages[0]?.id;
  if (previousFirstId === undefined) return existing.startOrdinalEstimate;
  const index = merged.findIndex((message) => message.id === previousFirstId);
  const addedOlder = index > 0 ? index : 0;
  return Math.max(0, existing.startOrdinalEstimate - addedOlder);
}

/** History rows use the tail's normalize/dedup/sort pipeline, minus the tail prune. */
function normalizeSortHistoryMessages(messages: AgentMessage[]): AgentMessage[] {
  return orderMessagesForConversation(
    deduplicateAgentMessages(messages.map(normalizeAgentMessage)),
  );
}

/** Keep the previous array identity when every ordered message ref is unchanged. */
function reuseUnchangedHistoryMessages(
  existing: AgentMessage[],
  next: AgentMessage[],
): AgentMessage[] {
  return shallowEqual(existing, next) ? existing : next;
}

/**
 * Drop rows already present in the tail (identity by `id`/`appMessageId`, the
 * same identity keys the dedup helpers use) so a row never renders twice
 * across the two segments.
 */
function dropRowsPresentInTail(messages: AgentMessage[], tail: AgentMessage[]): AgentMessage[] {
  if (messages.length === 0 || tail.length === 0) return messages;
  const tailIds = new Set(tail.map((message) => message.id));
  const tailAppMessageIds = new Set(
    tail
      .map((message) => message.appMessageId)
      .filter((id): id is string => typeof id === 'string' && id.length > 0),
  );
  const filtered = messages.filter(
    (message) =>
      !tailIds.has(message.id) &&
      !(
        typeof message.appMessageId === 'string' &&
        message.appMessageId.length > 0 &&
        tailAppMessageIds.has(message.appMessageId)
      ),
  );
  return filtered.length === messages.length ? messages : filtered;
}

function getHistorySegment(
  state: AgentSessionState,
  agentId: string,
): AgentHistorySegment | undefined {
  return state.historySegmentsByAgentId?.[agentId];
}

function setHistorySegment(
  state: AgentSessionState,
  agentId: string,
  segment: AgentHistorySegment,
): AgentSessionState {
  return {
    ...state,
    historySegmentsByAgentId: { ...state.historySegmentsByAgentId, [agentId]: segment },
  };
}

function removeHistorySegment(state: AgentSessionState, agentId: string): AgentSessionState {
  if (!state.historySegmentsByAgentId || !(agentId in state.historySegmentsByAgentId)) {
    return state;
  }
  const { [agentId]: _, ...rest } = state.historySegmentsByAgentId;
  return { ...state, historySegmentsByAgentId: rest };
}

/** Remove the history segments of every agent in `agentIds`; no-op when none is present. */
function removeHistorySegmentsFor(
  state: AgentSessionState,
  agentIds: Iterable<string>,
): AgentSessionState {
  let next = state;
  for (const agentId of agentIds) {
    next = removeHistorySegment(next, agentId);
  }
  return next;
}

/** Drop detail trust and projection versions when a session is evicted. */
function removeDetailHydrated(state: AgentSessionState, agentId: string): AgentSessionState {
  if (state.projectionVersions?.[agentId]) {
    const { [agentId]: _, ...rest } = state.projectionVersions;
    state = { ...state, projectionVersions: rest };
  }
  if (!state.detailHydrated || !(agentId in state.detailHydrated)) return state;
  const { [agentId]: _, ...rest } = state.detailHydrated;
  return { ...state, detailHydrated: rest };
}

/** Drop the detail-hydrated marker of every agent in `agentIds`; no-op when none is present. */
function removeDetailHydratedFor(
  state: AgentSessionState,
  agentIds: Iterable<string>,
): AgentSessionState {
  let next = state;
  for (const agentId of agentIds) {
    next = removeDetailHydrated(next, agentId);
  }
  return next;
}

/**
 * Reuse prior message object identities when a full replacement contains rows
 * structurally equal to ones already in the store, so a background
 * older-history prepend does not re-render the already-rendered suffix of the
 * transcript. Returns the previous array itself when the replacement is
 * entirely equivalent (position-for-position), letting the reducer no-op.
 *
 * PERF: this runs on every `replaceMessages` dispatch, including per-emit
 * transcript applies during streaming. Its per-emit cost stays O(rows) only
 * because upstream emitters preserve unchanged-row identity — the transcript
 * reconciler reuses unchanged message objects across emits and the
 * older-history saga merges against the store's own rows — so each deepEqual
 * short-circuits on reference-equal nested fields (contentBlocks, metadata).
 * A change that rebuilds row objects per emit would silently degrade this to
 * O(transcript bytes) per streaming tick; keep that invariant upstream.
 */
function reconcileMessageIdentities(
  previous: AgentMessage[],
  next: AgentMessage[],
): AgentMessage[] {
  const previousById = new Map(previous.map((message) => [message.id, message]));
  let unchanged = next.length === previous.length;
  const reconciled = next.map((message, index) => {
    const prior = previousById.get(message.id);
    if (prior && (prior === message || deepEqual(prior, message))) {
      if (prior !== previous[index]) unchanged = false;
      return prior;
    }
    unchanged = false;
    return message;
  });
  return unchanged ? previous : reconciled;
}

function isOptimisticUserMessage(message: AgentMessage): boolean {
  return (
    message.role === 'user' &&
    typeof message.id === 'string' &&
    message.id.startsWith('optimistic_')
  );
}

function mergeMissingOptimisticUserMessages(
  incomingMessages: AgentMessage[],
  existingMessages: AgentMessage[],
): AgentMessage[] {
  const incomingIds = new Set(incomingMessages.map((message) => message.id));
  const incomingAppMessageIds = new Set(
    incomingMessages.map((message) => message.appMessageId).filter(Boolean),
  );
  const missingOptimisticMessages = existingMessages.filter(
    (message) =>
      isOptimisticUserMessage(message) &&
      !incomingIds.has(message.id) &&
      (!message.appMessageId || !incomingAppMessageIds.has(message.appMessageId)),
  );
  if (missingOptimisticMessages.length === 0) return incomingMessages;
  return normalizeSortPruneMessages([...incomingMessages, ...missingOptimisticMessages]);
}

// ============================================================================
// State helpers
// ============================================================================

/** Normalize incoming session and keep its messages as an ordered array. */
function toStoredSession(session: AgentSession): StoredAgentSession {
  const normalized = normalizeAgentSession(session);
  const messages = normalizeSortPruneMessages(normalized.messages || []);
  return { ...normalized, messages };
}

function getSession(state: AgentSessionState, agentId: string): StoredAgentSession | undefined {
  return state.byAgentId[agentId];
}

function setSession(
  state: AgentSessionState,
  agentId: string,
  session: StoredAgentSession,
): AgentSessionState {
  return {
    ...state,
    byAgentId: { ...state.byAgentId, [agentId]: session },
  };
}

/** `a` sorts before `b` under `orderMessagesForConversation` (seq first, then timestamp). */
function precedesInConversation(a: AgentMessage, b: AgentMessage): boolean {
  const aHasSeq = typeof a.seq === 'number';
  const bHasSeq = typeof b.seq === 'number';
  if (aHasSeq && bHasSeq) return (a.seq as number) < (b.seq as number);
  if (aHasSeq !== bHasSeq) return aHasSeq;
  return messageTimestampKey(a) < messageTimestampKey(b);
}

function isSameRow(a: AgentMessage, b: AgentMessage): boolean {
  return (
    a.id === b.id ||
    (typeof a.appMessageId === 'string' &&
      a.appMessageId.length > 0 &&
      a.appMessageId === b.appMessageId)
  );
}

/**
 * Rows of the PREVIOUS tail that a write dropped from its older side: absent
 * from `next` (identity by `id`/`appMessageId`) and ordered before `next[0]`.
 * Covers the cap prune (live growth past the cap) and any replacement that
 * rebased the tail onto a newer window (cloudlands-fe#4333). Rows a
 * prepend-shaped replacement adds and the cap slices back off were never
 * resident, so they never count. `joinsNext` is true when `next` still holds
 * a previous row: the dropped rows then lead straight into the new tail.
 */
function lostOlderTailRows(
  previous: AgentMessage[],
  next: AgentMessage[],
): { rows: AgentMessage[]; joinsNext: boolean } {
  if (previous.length === 0 || next.length === 0 || previous[0].id === next[0].id) {
    return { rows: [], joinsNext: true };
  }
  const nextIds = new Set(next.map((message) => message.id));
  const nextAppMessageIds = new Set(
    next
      .map((message) => message.appMessageId)
      .filter((id): id is string => typeof id === 'string' && id.length > 0),
  );
  const firstRetained = previous.findIndex(
    (message) =>
      nextIds.has(message.id) ||
      (typeof message.appMessageId === 'string' && nextAppMessageIds.has(message.appMessageId)),
  );
  const joinsNext = firstRetained !== -1;
  // Every row before the first retained one is dropped; when that retained
  // row is still the oldest, all of them were older than the new tail.
  if (joinsNext && isSameRow(previous[firstRetained], next[0])) {
    return { rows: previous.slice(0, firstRetained), joinsNext };
  }
  const candidates = joinsNext ? firstRetained : previous.length;
  const rows = previous
    .slice(0, candidates)
    .filter((message) => precedesInConversation(message, next[0]));
  return { rows, joinsNext };
}

/**
 * The single guard for tail writes: the transcript never holds a gap. When
 * the stored tail lost older resident rows (see `lostOlderTailRows`), latch
 * `tailCapPruned` (older rows exist above the tail), then keep the window
 * contiguous:
 * - attached window, new tail still overlaps the old one: the dropped rows
 *   move into the window's newest side, so window + tail stay one run;
 * - attached window, no overlap: nothing joins the window to the new tail,
 *   so the window is dropped (scrolling up reloads from the new tail);
 * - detached window: the tail is not part of the transcript; serial-walk
 *   windows count the dropped rows into the unloaded rows below them;
 * - empty window: nothing to keep, but a reached start no longer holds.
 * The older-page cursor is re-validated against the oldest loaded row by
 * the scrollback saga, so no cursor state is needed here. Call after every
 * write that replaces or prunes the tail.
 */
function accountLostOlderTailRows(
  state: AgentSessionState,
  agentId: string,
  previous: AgentMessage[],
): AgentSessionState {
  const session = getSession(state, agentId);
  if (!session) return state;
  const lost = lostOlderTailRows(previous, session.messages);
  if (lost.rows.length === 0) return state;
  const next =
    session.tailCapPruned === true
      ? state
      : setSession(state, agentId, { ...session, tailCapPruned: true });
  const segment = getHistorySegment(next, agentId);
  if (!segment) return next;
  if (segment.messages.length === 0) {
    return segment.oldestReached ? removeHistorySegment(next, agentId) : next;
  }
  if (segment.detachedFromTail) {
    if (segment.startOrdinalEstimate !== undefined) return next;
    return setHistorySegment(next, agentId, {
      ...segment,
      holeRowsEstimate: (segment.holeRowsEstimate ?? 0) + lost.rows.length,
    });
  }
  if (!lost.joinsNext) return removeHistorySegment(next, agentId);
  const merged = dropRowsPresentInTail(
    normalizeSortHistoryMessages([...segment.messages, ...lost.rows]),
    session.messages,
  );
  if (merged.length <= HISTORY_SEGMENT_MAX) {
    return setHistorySegment(next, agentId, { ...segment, messages: merged });
  }
  // Live growth keeps feeding an attached window: bound it by pruning the
  // OLDEST side, which keeps window + tail one contiguous run. The older
  // cursor's row is gone, so the next older page re-anchors by itself.
  const prunedOlder = merged.length - HISTORY_SEGMENT_MAX;
  return setHistorySegment(next, agentId, {
    ...segment,
    messages: merged.slice(prunedOlder),
    oldestReached: false,
    ...(segment.startOrdinalEstimate !== undefined
      ? { startOrdinalEstimate: segment.startOrdinalEstimate + prunedOlder }
      : {}),
  });
}

function addMessageToSession(
  state: AgentSessionState,
  agentId: string,
  message: AgentMessage,
): AgentSessionState {
  const session = getSession(state, agentId);
  if (!session) return state;
  const currentList = session.messages;
  const insertedMessages = insertAgentMessageWithDedup(currentList, message);
  if (insertedMessages === currentList) return state;
  const nextMessages = pruneMessages(orderMessagesForConversation(insertedMessages));
  return accountLostOlderTailRows(
    setSession(state, agentId, { ...session, messages: nextMessages }),
    agentId,
    currentList,
  );
}

function replaceSessionMessageById(
  state: AgentSessionState,
  agentId: string,
  oldId: string,
  newMessage: AgentMessage,
): AgentSessionState {
  const session = getSession(state, agentId);
  if (!session) return state;
  if (!session.messages.some((message) => message.id === oldId)) return state;
  const currentList = session.messages;
  const nextMessages = replaceAgentMessageByIdWithDedup(currentList, oldId, newMessage);
  if (nextMessages === currentList) return state;
  return setSession(state, agentId, {
    ...session,
    messages: nextMessages,
  });
}

/** A same-value push is still newer authority than a pending detail response. */
function recordSessionProjection(
  state: AgentSessionState,
  agentId: string,
  updates: AgentSessionUpdate,
): AgentSessionState {
  if (!getSession(state, agentId)) return state;
  const metadataKeys = Object.entries(updates.metadataPatch ?? {})
    .filter(([, op]) => op !== undefined)
    .map(([key]) => key);
  const fieldKeys = Object.keys(updates).filter(
    (key) => key !== 'metadata' && key !== 'metadataPatch' && key !== 'messages',
  );
  if (!fieldKeys.length && !metadataKeys.length) return state;
  const prior = state.projectionVersions?.[agentId];
  const fields = { ...prior?.fields };
  const metadata = {
    ...prior?.metadata,
    ...Object.fromEntries(
      metadataKeys.map((key) => [
        key,
        (prior?.metadata && Object.hasOwn(prior.metadata, key) ? prior.metadata[key] : 0) + 1,
      ]),
    ),
  };
  for (const key of fieldKeys) fields[key] = (fields[key] ?? 0) + 1;
  return {
    ...state,
    projectionVersions: { ...state.projectionVersions, [agentId]: { fields, metadata } },
  };
}

function updateSessionFields(
  state: AgentSessionState,
  agentId: string,
  partial: Partial<Omit<StoredAgentSession, 'messages'>>,
): AgentSessionState {
  const existing = getSession(state, agentId);
  if (!existing) return state;
  const merged = { ...existing, ...partial };
  if (shallowEqual(existing, merged)) return state;
  return setSession(state, agentId, merged);
}

type CanonicalAgentSessionUpdates = {
  status?: AgentSession['status'];
  activationState?: AgentSession['activationState'];
  isActive?: boolean;
  isStreaming?: boolean;
  isProcessing?: boolean;
  isResponding?: boolean;
  turnInFlight?: boolean;
  isWaitingOnTool?: boolean;
  stopReason?: string | null;
  stopReasonTimestamp?: string | null;
  stopReasonErrorCode?: string | null;
  stopReasonProviderId?: string | null;
  sessionCorrupted?: boolean;
  lastAgentResponse?: string;
  processQueueHint?: FeOwnedSessionState['processQueueHint'];
  isWaitingForOtherAgents?: boolean;
  waitingForAgentIds?: string[];
  waitingOnHooks?: AgentSession['waitingOnHooks'];
  waitingOnPrMonitors?: AgentSession['waitingOnPrMonitors'];
  waitingOnScriptMonitors?: AgentSession['waitingOnScriptMonitors'];
  liveTurnOpen?: boolean;
  liveTurnOpenedAt?: string | undefined;
};

/** Wire statuses that mean a turn is running (lowercase IPC + PascalCase enum). */
const RUNNING_STATUSES: ReadonlySet<string> = new Set([
  'active',
  'Active',
  'processing',
  'Processing',
  'responding',
  'Responding',
  'resuming',
]);

/** Wire statuses that mean the turn/session ended (lowercase IPC + PascalCase enum). */
const TERMINAL_STATUSES: ReadonlySet<string> = new Set([
  'idle',
  'Idle',
  'completed',
  'Completed',
  'failed',
  'error',
  'deleted',
  'halted',
]);

// ============================================================================
// FE-owned field carry-forward (session upserts)
// ============================================================================

/**
 * How one FE-owned field survives `applySessionUpsert`. The incoming wire
 * snapshot never carries FE-owned fields, so the stored value always comes
 * from the policy: `existing` is the stored session before the upsert (or
 * undefined for a new session) and `incoming` the wire snapshot being applied.
 * Returning `undefined` drops the field.
 */
type FeOwnedFieldPolicy<K extends keyof FeOwnedSessionState> = (
  existing: Readonly<FeOwnedSessionState> | undefined,
  incoming: AgentSession,
) => FeOwnedSessionState[K] | undefined;

function isTerminalWireStatus(incoming: AgentSession): boolean {
  return typeof incoming.status === 'string' && TERMINAL_STATUSES.has(incoming.status);
}

/** Only `isActive: false` or a terminal status closes the sticky live-turn slot. */
function incomingClosesLiveTurn(incoming: AgentSession): boolean {
  return incoming.isActive === false || isTerminalWireStatus(incoming);
}

/**
 * Exhaustive carry-forward table over `FeOwnedSessionState` — the mapped `-?`
 * type makes a missing entry a compile error, so a new FE-owned field cannot
 * be added without declaring how it survives an `agent.get` refetch
 * (cloudlands-fe#2443 shipped without the processQueueHint block and the
 * slot-wait warning flickered off on every refresh; intent-hq/intent#1815 was
 * the same omission for liveTurnOpen).
 */
export const FE_OWNED_FIELD_POLICY: { [K in keyof FeOwnedSessionState]-?: FeOwnedFieldPolicy<K> } =
  {
    // Latch: an upsert must not clear it. An incoming snapshot itself
    // overflowing the cap also latches (its overflow rows were just dropped
    // client-side). No hole accounting here — a re-delivered snapshot must
    // not double-count.
    tailCapPruned: (existing, incoming) =>
      existing?.tailCapPruned === true || (incoming.messages?.length ?? 0) > MAX_MESSAGES_PER_AGENT
        ? true
        : undefined,
    // Sticky: a racy `turnInFlight: false` snapshot cannot close the slot.
    liveTurnOpen: (existing, incoming) =>
      existing?.liveTurnOpen === true && !incomingClosesLiveTurn(incoming) ? true : undefined,
    // Rides with liveTurnOpen (ordering signal for the monorepo#1815 guard).
    liveTurnOpenedAt: (existing, incoming) =>
      existing?.liveTurnOpen === true && !incomingClosesLiveTurn(incoming)
        ? existing.liveTurnOpenedAt
        : undefined,
    // Set from agent:process:queued, so a snapshot refresh triggered by an
    // unrelated agent event must not drop it while the agent is still parked
    // — otherwise the chat slot-wait warning flickers off. Carry it forward
    // unless the snapshot itself shows the wait is over (same signals as
    // canonicalSessionUpdates).
    processQueueHint: (existing, incoming) => {
      if (existing?.processQueueHint?.waiting !== true) return undefined;
      const waitOver =
        incoming.isStreaming === true ||
        incoming.isResponding === false ||
        incoming.isActive === false ||
        isTerminalWireStatus(incoming);
      return waitOver ? undefined : existing.processQueueHint;
    },
  };

const FE_OWNED_FIELD_KEYS = Object.keys(FE_OWNED_FIELD_POLICY) as Array<keyof FeOwnedSessionState>;

function applyFeOwnedFieldPolicy<K extends keyof FeOwnedSessionState>(
  target: FeOwnedSessionState,
  key: K,
  existing: Readonly<FeOwnedSessionState> | undefined,
  incoming: AgentSession,
): void {
  const policy = FE_OWNED_FIELD_POLICY[key] as FeOwnedFieldPolicy<K>;
  const value = policy(existing, incoming);
  if (value === undefined) delete target[key];
  else target[key] = value;
}

function restoreFeOwnedField<K extends keyof FeOwnedSessionState>(
  target: FeOwnedSessionState,
  key: K,
  saved: Readonly<FeOwnedSessionState>,
): void {
  const value = saved[key];
  if (value === undefined) delete target[key];
  else target[key] = value;
}

/**
 * Comparison key for the FE-owned fields, driven by the same key set as the
 * policy table so a drop-only refresh of any FE-owned field is never swallowed
 * as a no-op. `false` collapses to absent (like the wire booleans in
 * `toSessionComparisonSnapshot`) so a false↔absent flip is not a change.
 */
function feOwnedFieldsComparisonKey(session: Readonly<FeOwnedSessionState>): string {
  return JSON.stringify(
    FE_OWNED_FIELD_KEYS.map((key) => (session[key] === false ? undefined : session[key])),
  );
}

// ============================================================================
// Detail-only field carry-forward (list-projection upserts)
// ============================================================================

/**
 * Session fields served only by the detail reads (`agent.get` /
 * `agent.getSession`) and stripped from `agent.list` rows (§5.5 list
 * projection, intent-hq/intent#5383). A list row omits them whether or not
 * the session has a value, so a list-projection upsert keeps whatever an
 * earlier detail read stored instead of clearing it. A detail read stays
 * authoritative: it omits e.g. `metadata.pendingProposals` exactly when the
 * set is empty, so its omissions must clear. Older daemons still serve these
 * fields on list rows — a value present on the incoming row always wins.
 * `contextReferences` / `fileBlocks` ride the wire row untyped.
 */
const DETAIL_ONLY_SESSION_FIELDS: readonly string[] = [
  'harnessFeatures',
  'effortLevels',
  'stats',
  'contextReferences',
  'fileBlocks',
];
const DETAIL_ONLY_METADATA_FIELDS = [
  'pendingProposals',
  'proposalResolutions',
  'proposalCreatedWorkspaces',
  'secretRequestResolutions',
] as const;

function carryForwardDetailFields(
  target: StoredAgentSession,
  existing: Readonly<StoredAgentSession>,
  incoming: AgentSession,
): void {
  const targetRecord = target as unknown as Record<string, unknown>;
  const existingRecord = existing as unknown as Record<string, unknown>;
  const incomingRecord = incoming as unknown as Record<string, unknown>;
  for (const key of DETAIL_ONLY_SESSION_FIELDS) {
    if (incomingRecord[key] !== undefined || existingRecord[key] === undefined) continue;
    targetRecord[key] = existingRecord[key];
  }
  const existingMetadata = existing.metadata;
  if (!existingMetadata) return;
  let metadata = target.metadata;
  for (const key of DETAIL_ONLY_METADATA_FIELDS) {
    if (incoming.metadata?.[key] !== undefined) continue;
    const value = existingMetadata[key];
    if (value === undefined) continue;
    metadata = { ...metadata, [key]: value };
  }
  if (metadata !== target.metadata) target.metadata = metadata;
}

/**
 * Comparison key for the detail-only fields so a detail read that only fills
 * them in over a slim list row is never swallowed as a no-op (the two rows
 * share `updatedAt`). `harnessFeatures` has its own key below.
 */
function detailFieldsComparisonKey(session: Readonly<StoredAgentSession>): string {
  const record = session as unknown as Record<string, unknown>;
  const metadata = session.metadata;
  return JSON.stringify([
    ...DETAIL_ONLY_SESSION_FIELDS.filter((key) => key !== 'harnessFeatures').map(
      (key) => record[key],
    ),
    ...DETAIL_ONLY_METADATA_FIELDS.map((key) => metadata?.[key]),
  ]);
}

type CanonicalAgentStatusWithSummary = CanonicalAgentStatusFields & {
  lastResponseSummary?: unknown;
  isWaitingForOtherAgents?: unknown;
  waitingForAgentIds?: unknown;
};

function canonicalSessionUpdates(
  fields: CanonicalAgentStatusWithSummary,
  eventTimestamp?: string,
): CanonicalAgentSessionUpdates {
  const updates: CanonicalAgentSessionUpdates = {};
  if (fields.status !== null && fields.status !== undefined) {
    updates.status = fields.status as AgentSession['status'];
  }
  if (fields.activationState !== null && fields.activationState !== undefined) {
    updates.activationState = fields.activationState as AgentSession['activationState'];
  }
  if (fields.isActive !== null && fields.isActive !== undefined) updates.isActive = fields.isActive;
  if (fields.isStreaming !== null && fields.isStreaming !== undefined) {
    updates.isStreaming = fields.isStreaming;
  }
  if (fields.isProcessing !== null && fields.isProcessing !== undefined) {
    updates.isProcessing = fields.isProcessing;
  }
  if (fields.isResponding !== null && fields.isResponding !== undefined) {
    updates.isResponding = fields.isResponding;
  }
  // Only update stopReason when the key exists on the payload to avoid
  // clobbering a previously-set error text from agent:failed when
  // agent:status-changed arrives without a stopReason field.
  if (Object.prototype.hasOwnProperty.call(fields, 'stopReason')) {
    updates.stopReason = fields.stopReason;
    // Classification is coupled to stopReason: a payload that writes or clears
    // stopReason without stopReasonErrorCode/stopReasonProviderId clears any
    // stale classification (e.g. an ordinary error overwriting a quota error,
    // or an older daemon clearing stopReason: null).
    if (!Object.prototype.hasOwnProperty.call(fields, 'stopReasonErrorCode')) {
      updates.stopReasonErrorCode = null;
    }
    if (!Object.prototype.hasOwnProperty.call(fields, 'stopReasonProviderId')) {
      updates.stopReasonProviderId = null;
    }
  }
  if (Object.prototype.hasOwnProperty.call(fields, 'stopReasonTimestamp')) {
    updates.stopReasonTimestamp = fields.stopReasonTimestamp;
  }
  if (Object.prototype.hasOwnProperty.call(fields, 'stopReasonErrorCode')) {
    updates.stopReasonErrorCode = fields.stopReasonErrorCode;
  }
  if (Object.prototype.hasOwnProperty.call(fields, 'stopReasonProviderId')) {
    updates.stopReasonProviderId = fields.stopReasonProviderId;
  }
  // sessionCorrupted is omitted-when-false on the wire (monorepo#940): apply
  // it when present, and clear any stale flag on a status transition that
  // arrives without it (e.g. after agent.retry recreates the provider session).
  if (fields.sessionCorrupted === true) {
    updates.sessionCorrupted = true;
  } else if (fields.status !== null && fields.status !== undefined) {
    updates.sessionCorrupted = false;
  }
  if (typeof fields.lastResponseSummary === 'string' && fields.lastResponseSummary.trim()) {
    updates.lastAgentResponse = fields.lastResponseSummary;
  }

  if (typeof fields.isWaitingForOtherAgents === 'boolean') {
    updates.isWaitingForOtherAgents = fields.isWaitingForOtherAgents;
  }
  if (Array.isArray(fields.waitingForAgentIds)) {
    updates.waitingForAgentIds = fields.waitingForAgentIds.filter(
      (id): id is string => typeof id === 'string',
    );
  }
  // waitingOnHooks/waitingOnPrMonitors (§3.1/§5.42): fold the live event's
  // list straight onto the session so HUD idle-bucketing (hud-selectors.ts)
  // doesn't have to wait on the async agent.list re-hydration. Presence-only
  // (same convention as waitingForAgentIds above) — the `agent:idle` branch
  // of canonicalFieldsFromWorkspaceEvent defaults the field to `[]` when
  // absent (protocol stamps it on every idle emit site, omitted only when
  // empty), so an idle event always clears a stale list; other canonical
  // event types that don't carry the field leave the existing value alone.
  if (Array.isArray(fields.waitingOnHooks)) updates.waitingOnHooks = fields.waitingOnHooks;
  if (Array.isArray(fields.waitingOnScriptMonitors))
    updates.waitingOnScriptMonitors = fields.waitingOnScriptMonitors;
  if (Array.isArray(fields.waitingOnPrMonitors)) {
    updates.waitingOnPrMonitors = fields.waitingOnPrMonitors;
  }

  const isRunningTransition =
    fields.isActive === true &&
    typeof fields.status === 'string' &&
    RUNNING_STATUSES.has(fields.status);
  if (isRunningTransition && typeof fields.isWaitingForOtherAgents !== 'boolean') {
    updates.isWaitingForOtherAgents = false;
    if (!Array.isArray(fields.waitingForAgentIds)) updates.waitingForAgentIds = [];
  }
  if (isRunningTransition) {
    updates.liveTurnOpen = true;
    // Stamp the daemon's own event timestamp (never renderer-generated) so
    // the monorepo#1815 stale-snapshot guard has an ordering signal.
    if (typeof eventTimestamp === 'string') updates.liveTurnOpenedAt = eventTimestamp;
  }

  // When the status indicates a terminal/idle state, default streaming flags
  // to false unless the caller explicitly provided them.
  if (
    fields.isActive === false ||
    (typeof fields.status === 'string' && TERMINAL_STATUSES.has(fields.status))
  ) {
    updates.isStreaming = fields.isStreaming ?? false;
    updates.isProcessing = fields.isProcessing ?? false;
    updates.isResponding = fields.isResponding ?? false;
    // Snapshots can leave these busy until the next detail read; idle ends them too.
    updates.turnInFlight = false;
    updates.isWaitingOnTool = false;
    updates.liveTurnOpen = false;
    updates.liveTurnOpenedAt = undefined;
  }

  // Clear processQueueHint only on genuine evidence the turn got past admission
  // (streaming started), on a terminal status, or when the session goes idle
  // (`isResponding`/`isActive` false — the reconnect safety net for a missed
  // `agent:process:resumed`). `isResponding === true` / `isActive === true` are
  // NOT clearing signals: an agent parked waiting for a slot (§6.5) IS
  // responding — its turn is open — so an ordinary status tick landing while it
  // is still queued would wipe the hint and flicker the chat warning off.
  if (
    fields.isStreaming === true ||
    fields.isResponding === false ||
    fields.isActive === false ||
    (typeof fields.status === 'string' && TERMINAL_STATUSES.has(fields.status))
  ) {
    updates.processQueueHint = undefined;
  }

  if (fields.status === AgentStatus.Halted) {
    updates.isActive = false;
    updates.isStreaming = false;
    updates.isProcessing = false;
    updates.isResponding = false;
  }
  return updates;
}

function canonicalFieldsFromWorkspaceEvent(event: {
  type?: string;
  data?: any;
}): [string, CanonicalAgentStatusFields] | null {
  const data = event.data;
  if (!data || typeof data !== 'object') return null;
  const agentId = data.agentId ?? data.sessionId;
  if (!agentId) return null;

  if (event.type === 'agent:idle') {
    return [
      agentId,
      {
        ...data,
        status: data.status ?? 'idle',
        activationState: data.activationState ?? null,
        isActive: data.isActive ?? false,
        isStreaming: data.isStreaming ?? false,
        isProcessing: data.isProcessing ?? false,
        isResponding: data.isResponding ?? false,
        stopReason: data.stopReason ?? data.finishReason ?? null,
        stopReasonTimestamp: data.stopReasonTimestamp ?? null,
        stopReasonErrorCode: data.stopReasonErrorCode ?? null,
        stopReasonProviderId: data.stopReasonProviderId ?? null,
        // waitingOnHooks/waitingOnPrMonitors (§3.1/§5.42) are stamped on
        // EVERY idle emit site, omitted only when empty (never absent for
        // lack-of-support — an older daemon simply never populates them) —
        // default to [] so a stale list from a prior idle is cleared.
        waitingOnHooks: data.waitingOnHooks ?? [],
        waitingOnPrMonitors: data.waitingOnPrMonitors ?? [],
        waitingOnScriptMonitors: data.waitingOnScriptMonitors ?? [],
      },
    ];
  }
  if (event.type === 'agent:failed') {
    return [
      agentId,
      {
        ...data,
        status: data.status ?? 'error',
        activationState: data.activationState ?? 'error',
        isActive: data.isActive ?? false,
        isStreaming: data.isStreaming ?? false,
        isProcessing: data.isProcessing ?? false,
        isResponding: data.isResponding ?? false,
        stopReason: data.stopReason ?? data.error ?? null,
        stopReasonTimestamp: data.stopReasonTimestamp ?? null,
        stopReasonErrorCode: data.stopReasonErrorCode ?? data.errorCode ?? null,
        stopReasonProviderId:
          data.stopReasonProviderId ??
          (typeof data.errorCode === 'string' && data.errorCode.length > 0
            ? (data.providerId ?? null)
            : null),
      },
    ];
  }
  if (event.type === 'agent:session-completed') {
    return [
      agentId,
      {
        ...data,
        status: data.status ?? 'completed',
        activationState: data.activationState ?? null,
        isActive: data.isActive ?? false,
        isStreaming: data.isStreaming ?? false,
        isProcessing: data.isProcessing ?? false,
        isResponding: data.isResponding ?? false,
        stopReason: data.stopReason ?? data.finishReason ?? null,
        stopReasonTimestamp: data.stopReasonTimestamp ?? null,
        stopReasonErrorCode: data.stopReasonErrorCode ?? null,
        stopReasonProviderId: data.stopReasonProviderId ?? null,
      },
    ];
  }
  if (
    event.type === 'agent:status-changed' ||
    event.type === 'agent:session-updated' ||
    event.type === 'agent:updated'
  ) {
    return [agentId, data];
  }
  if (event.type === 'agent:subscriptions-changed') {
    return [agentId, data];
  }
  return null;
}

/**
 * `agent:updated` question-marker projection (PROTOCOL §6.5 "Pending-question
 * `agent:updated` payloads"): a committed marker mutation carries the mutated
 * value in `event.data` — a set is the message id, a clear is a WRITTEN empty
 * string, and a legacy marker-less session omits the field. Mirror exactly the
 * string fields present so the store reflects the marker in the same
 * synchronous step the event is applied (the follow-up `agent.get` refresh is
 * async and can land after a later `agent:queue:updated` shrink, which would
 * otherwise reopen a just-answered question set for one event interval).
 * Omitted / non-string fields are left untouched — never fabricated.
 */
type PendingQuestionMarkerFields = Partial<
  Pick<AgentMetadata, 'pendingQuestionsMessageId' | 'dismissedQuestionsMessageId'>
>;

export function pendingQuestionMarkersFromWorkspaceEvent(event: {
  type?: string;
  data?: any;
}): [string, PendingQuestionMarkerFields] | null {
  if (event.type !== 'agent:updated') return null;
  const data = event.data;
  if (!data || typeof data !== 'object') return null;
  const agentId = data.agentId;
  if (typeof agentId !== 'string' || agentId.length === 0) return null;
  const fields: PendingQuestionMarkerFields = {};
  if (typeof data.pendingQuestionsMessageId === 'string') {
    fields.pendingQuestionsMessageId = data.pendingQuestionsMessageId;
  }
  if (typeof data.dismissedQuestionsMessageId === 'string') {
    fields.dismissedQuestionsMessageId = data.dismissedQuestionsMessageId;
  }
  if (Object.keys(fields).length === 0) return null;
  return [agentId, fields];
}

function userMessageFromWorkspaceEvent(event: WorkspaceEvent): [string, AgentMessage] | null {
  if (event.type !== 'agent:user-message:sent') return null;
  const data = event.data;
  if (!data || typeof data !== 'object') return null;
  const { agentId, messageId, appMessageId, content } = data;
  if (
    typeof agentId !== 'string' ||
    typeof messageId !== 'string' ||
    typeof content !== 'string' ||
    typeof event.timestamp !== 'string'
  ) {
    return null;
  }

  const contentBlocks: NonNullable<AgentMessage['contentBlocks']> = [
    { type: 'text', text: content },
  ];
  if (Array.isArray(data.imageBlocks)) {
    contentBlocks.push(...data.imageBlocks);
  }
  // Attachment-reference file blocks ride the event too, so other clients
  // render the file chips without waiting for a conversation refetch.
  if (Array.isArray(data.fileBlocks)) {
    contentBlocks.push(...data.fileBlocks);
  }

  return [
    agentId,
    {
      id: messageId,
      ...(typeof appMessageId === 'string' && appMessageId.length > 0 ? { appMessageId } : {}),
      role: 'user',
      contentBlocks,
      timestamp: event.timestamp,
    },
  ];
}

/**
 * Extract the `(agentId, stats)` pair from an `agent:session-stats-changed`
 * event (PROTOCOL §5.24). The payload prefers `agentId` and falls back to
 * `sessionId` since the daemon keys the FE session by agent id.
 */
function statsFromWorkspaceEvent(event: WorkspaceEvent): [string, SessionStats] | null {
  if (event.type !== 'agent:session-stats-changed') return null;
  const data = event.data;
  if (!data || typeof data !== 'object') return null;
  const agentId = data.agentId ?? data.sessionId;
  if (typeof agentId !== 'string' || agentId.length === 0) return null;
  const stats = data.stats;
  if (!stats || typeof stats !== 'object') return null;
  const { creditsUsed, messageCount, toolCount } = stats;
  if (
    (creditsUsed !== null && typeof creditsUsed !== 'number') ||
    typeof messageCount !== 'number' ||
    typeof toolCount !== 'number'
  ) {
    return null;
  }
  return [agentId, { creditsUsed, messageCount, toolCount }];
}

function registerInWorkspaceIndex(
  state: AgentSessionState,
  agentId: string,
  wsId: string,
): AgentSessionState {
  const existing = state.agentIdsByWorkspace[wsId] ?? [];
  if (existing.includes(agentId)) return state;
  return {
    ...state,
    agentIdsByWorkspace: {
      ...state.agentIdsByWorkspace,
      [wsId]: [...existing, agentId],
    },
  };
}

type SessionComparisonSnapshot = Pick<
  StoredAgentSession,
  | 'status'
  | 'name'
  | 'model'
  | 'isStreaming'
  | 'isProcessing'
  | 'isResponding'
  | 'isWaitingOnTool'
  | 'isWaitingForOtherAgents'
  | 'digest'
  | 'lastMessageRole'
  | 'lastUserMessage'
  | 'lastAgentResponse'
  | 'backendSessionId'
  | 'acpSessionId'
  | 'createdAt'
  | 'updatedAt'
  | 'retiredAt'
  | 'lastActivity'
  | 'hasUnread'
  | 'currentTurnNumber'
  | 'isBackground'
  | 'activationState'
  | 'isActive'
  | 'stopReason'
  | 'stopReasonTimestamp'
  | 'stopReasonErrorCode'
  | 'stopReasonProviderId'
  | 'sessionCorrupted'
  | 'permissionPolicy'
  | 'effectivePermissionPolicy'
  | 'autoApproveProposedWorkspaces'
  | 'goal'
  | 'steerable'
  | 'compactable'
> & {
  contextUsageKey: string | undefined;
  messageCount: number;
  wireMessageCount: number | undefined;
  goalSetByPrincipalId: string | undefined;
  goalSetByDisplayName: string | null | undefined;
  goalSetByLogin: string | null | undefined;
  lastMessageId: AgentMessage['id'] | undefined;
  wireLastMessageId: string | undefined;
  lastMessageBlockCount: number;
  attentionRequestKind: string | undefined;
  attentionRequestReason: string | undefined;
  attentionRequestTimestamp: string | undefined;
  attentionRequestReasonTruncated: boolean;
  specialist: string | undefined;
  chiefPromptVersion: number | undefined;
  completionReport: string | undefined;
  taskNoteId: string | undefined;
  dismissedQuestionsMessageId: string | undefined;
  pendingQuestionsMessageId: string | undefined;
  lastSeenMessageId: string | undefined;
  waitingForAgentIdsKey: string | undefined;
  turnInFlight: boolean | undefined;
  feOwnedFieldsKey: string;
  harnessVersion: string | undefined;
  harnessFeaturesKey: string | undefined;
  detailFieldsKey: string;
  nodeFieldsKey: string;
};

function toSessionComparisonSnapshot(session: StoredAgentSession): SessionComparisonSnapshot {
  const messages = session.messages;
  const attentionRequest = getAgentAttentionRequest(session);
  const metadata = session.metadata;
  return {
    status: session.status,
    name: session.name,
    model: session.model,
    isStreaming: session.isStreaming,
    isProcessing: session.isProcessing,
    isResponding: session.isResponding,
    isWaitingOnTool: session.isWaitingOnTool,
    isWaitingForOtherAgents: session.isWaitingForOtherAgents,
    digest: session.digest,
    lastMessageRole: session.lastMessageRole,
    lastUserMessage: session.lastUserMessage,
    lastAgentResponse: session.lastAgentResponse,
    // Wire lastMessageId (§5.5 AgentLite, monorepo#1597) — one input of the
    // hasUnread derivation; distinct key because `lastMessageId` below is the
    // transcript-derived last message id.
    wireLastMessageId:
      typeof session.lastMessageId === 'string' ? session.lastMessageId : undefined,
    backendSessionId: session.backendSessionId,
    acpSessionId: session.acpSessionId,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    retiredAt: session.retiredAt,
    lastActivity: session.lastActivity,
    hasUnread: session.hasUnread,
    currentTurnNumber: session.currentTurnNumber,
    isBackground: session.isBackground,
    activationState: session.activationState,
    isActive: session.isActive,
    stopReason: session.stopReason,
    stopReasonTimestamp: session.stopReasonTimestamp,
    stopReasonErrorCode: session.stopReasonErrorCode,
    stopReasonProviderId: session.stopReasonProviderId,
    sessionCorrupted: session.sessionCorrupted,
    // A daemon-wide `agents.permissionPolicy` change or a failed per-chat write
    // re-reads the agent without bumping `updatedAt`; the read must still land.
    permissionPolicy: session.permissionPolicy,
    effectivePermissionPolicy: session.effectivePermissionPolicy,
    // A preference toggle never advances `updatedAt`; a read carrying it must land.
    autoApproveProposedWorkspaces: session.autoApproveProposedWorkspaces,
    // A goal write never advances `updatedAt`; a read carrying it must land.
    goal: session.goal,
    // A handshake flips `steerable` without advancing `updatedAt`.
    steerable: session.steerable,
    // Context usage and the compact command change without advancing `updatedAt`.
    compactable: session.compactable,
    contextUsageKey: session.contextUsage ? JSON.stringify(session.contextUsage) : undefined,
    goalSetByPrincipalId: session.goalSetBy?.principalId,
    goalSetByDisplayName: session.goalSetBy?.displayName,
    goalSetByLogin: session.goalSetBy?.login,
    attentionRequestKind: attentionRequest?.kind,
    attentionRequestReason: attentionRequest?.reason,
    attentionRequestTimestamp: attentionRequest?.timestamp,
    attentionRequestReasonTruncated: attentionRequest?.reasonTruncated === true,
    specialist: typeof metadata?.specialist === 'string' ? metadata.specialist : undefined,
    chiefPromptVersion: metadata?.chiefPromptVersion,
    completionReport:
      typeof metadata?.completionReport === 'string' ? metadata.completionReport : undefined,
    taskNoteId: typeof metadata?.taskNoteId === 'string' ? metadata.taskNoteId : undefined,
    dismissedQuestionsMessageId:
      typeof metadata?.dismissedQuestionsMessageId === 'string'
        ? metadata.dismissedQuestionsMessageId
        : undefined,
    pendingQuestionsMessageId:
      typeof metadata?.pendingQuestionsMessageId === 'string'
        ? metadata.pendingQuestionsMessageId
        : undefined,
    lastSeenMessageId:
      typeof metadata?.lastSeenMessageId === 'string' ? metadata.lastSeenMessageId : undefined,
    waitingForAgentIdsKey: Array.isArray(session.waitingForAgentIds)
      ? session.waitingForAgentIds.join(',')
      : undefined,
    turnInFlight: session.turnInFlight === true ? true : undefined,
    feOwnedFieldsKey: feOwnedFieldsComparisonKey(session),
    // Harness stamp (§5.5, additive): normally immutable, but a daemon
    // upgrade backfills harnessVersion on legacy rows and first activation
    // materializes harnessFeatures — those upserts must not be swallowed
    // (e.g. the AgentCard "Harness vX.Y" menu item would never appear).
    harnessVersion: typeof session.harnessVersion === 'string' ? session.harnessVersion : undefined,
    harnessFeaturesKey: session.harnessFeatures
      ? Object.entries(session.harnessFeatures)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([k, v]) => `${k}=${v}`)
          .join(',')
      : undefined,
    detailFieldsKey: detailFieldsComparisonKey(session),
    nodeFieldsKey: JSON.stringify(agentNodeUpdates(session)),
    messageCount: messages.length,
    wireMessageCount: typeof session.messageCount === 'number' ? session.messageCount : undefined,
    lastMessageId: messages.length === 0 ? undefined : messages[messages.length - 1]?.id,
    // The daemon can append trailing blocks to an already-stored message
    // (e.g. the §7.1 lifted proposal-resource block the live accumulator
    // missed), leaving count/id unchanged — include the last message's block
    // count so re-hydration is not swallowed as a no-op.
    lastMessageBlockCount:
      messages.length === 0 ? 0 : (messages[messages.length - 1]?.contentBlocks?.length ?? 0),
  };
}

/**
 * Shallow equivalence check for upsertSession no-op guard.
 * Compares key scalar fields, wire message signals, and loaded transcript
 * count / last message ID / last message content-block count to avoid creating
 * new state references when nothing changed.
 */
function isSessionEquivalent(a: StoredAgentSession, b: StoredAgentSession): boolean {
  return shallowEqual(toSessionComparisonSnapshot(a), toSessionComparisonSnapshot(b));
}

type SessionUpsertStorageOptions = {
  preserveExplicitRuntimeFlags: boolean;
  allowActiveTurnRuntimeFlagClear: boolean;
  /** The incoming snapshot is an `agent.list` row (see `DETAIL_ONLY_SESSION_FIELDS`). */
  listProjection: boolean;
};

function applySessionUpsert(
  state: AgentSessionState,
  session: AgentSession,
  options: SessionUpsertStorageOptions,
): AgentSessionState {
  const finalSession = toStoredSession(session);
  const agentId = String(finalSession.id);
  const wsId = String(session.workspaceId);
  const prior = getSession(state, agentId);
  const existing = prior?.workspaceId === session.workspaceId ? prior : undefined;

  // FE-owned fields never ride the wire snapshot: each one's stored value
  // comes from its FE_OWNED_FIELD_POLICY entry, never from `session`.
  for (const key of FE_OWNED_FIELD_KEYS) {
    applyFeOwnedFieldPolicy(finalSession, key, existing, session);
  }

  if (existing && options.listProjection) {
    carryForwardDetailFields(finalSession, existing, session);
  }

  if (existing) {
    // When a turn is actively in flight (both runtime flags set, e.g. right
    // after chatSendStarted started a queued turn), a session snapshot's
    // explicit `false` is stale for these ephemeral flags and must not clobber
    // the live turn — only explicit clear actions (streamCompleted,
    // setAgentStreaming, chatStopCompleted, …) may end it. Deliberate
    // upsert-based clears (e.g. the stream safety timeout) flip a flag off
    // first, so this pair-guard never blocks them.
    const activeTurnInFlight = existing.isStreaming === true && existing.isProcessing === true;
    if (activeTurnInFlight) {
      finalSession.messages = mergeMissingOptimisticUserMessages(
        finalSession.messages,
        existing.messages,
      );
    }
    if (
      existing.isStreaming &&
      ((activeTurnInFlight && !options.allowActiveTurnRuntimeFlagClear) ||
        options.preserveExplicitRuntimeFlags ||
        finalSession.isStreaming === undefined)
    ) {
      finalSession.isStreaming = true;
    }
    if (
      existing.isProcessing &&
      ((activeTurnInFlight && !options.allowActiveTurnRuntimeFlagClear) ||
        options.preserveExplicitRuntimeFlags ||
        finalSession.isProcessing === undefined)
    ) {
      finalSession.isProcessing = true;
    }

    // Guard: if agent:idle/streamCompleted already cleared the streaming
    // flags (existing is authoritatively idle), don't let stale incoming
    // data from an async saga re-introduce isStreaming=true.
    // Only chatSendStarted should transition idle→streaming.
    const existingStatus = existing.status as string;
    if (
      (existingStatus === AgentStatus.Idle || existingStatus === 'idle') &&
      existing.stopReason &&
      !existing.isStreaming
    ) {
      finalSession.isStreaming = false;
      finalSession.isProcessing = false;
    }

    // Guard: if a live event (agent:failed/agent:idle) already set stopReason,
    // don't let an older hydration snapshot lacking the field clobber it.
    // Only update stopReason when the key exists on the incoming session.
    // This mirrors the canonicalSessionUpdates guard from Phase 1.
    const incomingStatus = finalSession.status as string;
    const incomingIsError = incomingStatus === 'error' || incomingStatus === 'failed';
    if (
      existing.stopReason !== undefined &&
      !Object.prototype.hasOwnProperty.call(session, 'stopReason')
    ) {
      finalSession.stopReason = existing.stopReason;
      if (incomingIsError) {
        if (
          existing.stopReasonErrorCode !== undefined &&
          !Object.prototype.hasOwnProperty.call(session, 'stopReasonErrorCode')
        ) {
          finalSession.stopReasonErrorCode = existing.stopReasonErrorCode;
        }
        if (
          existing.stopReasonProviderId !== undefined &&
          !Object.prototype.hasOwnProperty.call(session, 'stopReasonProviderId')
        ) {
          finalSession.stopReasonProviderId = existing.stopReasonProviderId;
        }
      }
    }
    if (
      existing.stopReasonTimestamp !== undefined &&
      !Object.prototype.hasOwnProperty.call(session, 'stopReasonTimestamp')
    ) {
      finalSession.stopReasonTimestamp = existing.stopReasonTimestamp;
    }
    if (
      existing.lastAgentResponse !== undefined &&
      !Object.prototype.hasOwnProperty.call(session, 'lastAgentResponse')
    ) {
      finalSession.lastAgentResponse = existing.lastAgentResponse;
    }

    // Guard (monorepo#1815): an agents.list snapshot fetched while the daemon
    // still reported a failure can land AFTER the live crash-recovery edges
    // (error→pending→active, stopReason:null) already converged the session
    // onto the redriven turn. When a live running edge opened a turn
    // (liveTurnOpen) and the existing status is running, an incoming
    // failure-status snapshot whose failure PREDATES that live edge
    // (stopReasonTimestamp ≤ liveTurnOpenedAt, both daemon-stamped) is
    // provably stale — keep the recovered live fields instead of regressing
    // status/stopReason (which re-arms the "Response failed" banner over the
    // streaming turn). A failure the ordering signal cannot prove stale still
    // applies: a daemon crash mid-turn (monorepo#1250) emits no terminal edge,
    // so the parked error arrives ONLY via snapshot, with a
    // stopReasonTimestamp recorded after the live edge (or with the signal
    // absent) — that convergence path must never be blocked.
    if (
      existing.liveTurnOpen === true &&
      RUNNING_STATUSES.has(existing.status as string) &&
      incomingIsError &&
      typeof existing.liveTurnOpenedAt === 'string' &&
      typeof finalSession.stopReasonTimestamp === 'string' &&
      finalSession.stopReasonTimestamp <= existing.liveTurnOpenedAt
    ) {
      finalSession.status = existing.status;
      finalSession.activationState = existing.activationState;
      finalSession.isActive = existing.isActive;
      finalSession.stopReason = existing.stopReason;
      finalSession.stopReasonTimestamp = existing.stopReasonTimestamp;
      finalSession.stopReasonErrorCode = existing.stopReasonErrorCode;
      finalSession.stopReasonProviderId = existing.stopReasonProviderId;
      finalSession.sessionCorrupted = existing.sessionCorrupted;
      finalSession.liveTurnOpen = true;
      finalSession.liveTurnOpenedAt = existing.liveTurnOpenedAt;
    }
  }

  // Placement survives wakes. A legacy-shaped or in-flight pre-placement
  // snapshot must not erase known path provenance and re-enable head actions.
  // When a snapshot carries placed-agent fields, however, an omitted
  // `placementError` is authoritative (cleared on the daemon).
  if (existing) {
    const previousNodeFields = agentNodeUpdates(existing);
    const carriesPlacementProjection =
      session.placement !== undefined ||
      session.effectiveIsolation !== undefined ||
      session.nodeId !== undefined ||
      session.nodeName !== undefined ||
      session.cloudStart !== undefined;
    for (const key of [
      'nodeId',
      'leaseId',
      'nodeName',
      'placement',
      'effectiveIsolation',
      'nodeState',
      'nodePath',
      'placementError',
      'setup',
    ] as const) {
      if (key === 'placementError' && carriesPlacementProjection) continue;
      if (
        !Object.prototype.hasOwnProperty.call(session, key) &&
        previousNodeFields[key] !== undefined
      ) {
        Object.assign(finalSession, { [key]: previousNodeFields[key] });
      }
    }
    finalSession.setup = currentRemoteSetup(previousNodeFields.setup, finalSession.setup);
    if (finalSession.setup === undefined) delete finalSession.setup;
  }
  finalSession.checkpoint = currentAgentCheckpoint(existing?.checkpoint, finalSession.checkpoint);
  if (finalSession.status === AgentStatus.Halted) {
    finalSession.isStreaming = false;
    finalSession.isProcessing = false;
    finalSession.isResponding = false;
    finalSession.isActive = false;
    finalSession.turnInFlight = false;
    finalSession.liveTurnOpen = false;
    finalSession.liveTurnOpenedAt = undefined;
  }

  const alreadyIndexed = (state.agentIdsByWorkspace[wsId] ?? []).includes(agentId);
  if (existing && alreadyIndexed && isSessionEquivalent(existing, finalSession)) {
    return state;
  }

  const ownedState = prior && !existing ? removeFromWorkspaceIndex(state, agentId) : state;
  let next = setSession(ownedState, agentId, finalSession);
  next = registerInWorkspaceIndex(next, agentId, wsId);
  return existing ? accountLostOlderTailRows(next, agentId, existing.messages) : next;
}

/**
 * Reinstate a previously stored session (soft-hide undo, failed delete,
 * `agent:delete-cancelled`). Unlike a wire snapshot, the saved session already
 * carries its FE-owned fields, so they are copied back verbatim instead of
 * running the carry-forward policy — that policy seeds from `existing`, which
 * a restore after `removeSession` never has.
 */
function applyStoredSessionRestore(
  state: AgentSessionState,
  session: StoredAgentSession,
): AgentSessionState {
  const finalSession = toStoredSession(session);
  const agentId = String(finalSession.id);
  const wsId = String(session.workspaceId);
  for (const key of FE_OWNED_FIELD_KEYS) {
    restoreFeOwnedField(finalSession, key, session);
  }

  const existing = getSession(state, agentId);
  const alreadyIndexed = (state.agentIdsByWorkspace[wsId] ?? []).includes(agentId);
  if (existing && alreadyIndexed && isSessionEquivalent(existing, finalSession)) {
    return state;
  }

  let next = setSession(state, agentId, finalSession);
  next = registerInWorkspaceIndex(next, agentId, wsId);
  return existing ? accountLostOlderTailRows(next, agentId, existing.messages) : next;
}

function removeFromWorkspaceIndex(state: AgentSessionState, agentId: string): AgentSessionState {
  const agentIdsByWorkspace = { ...state.agentIdsByWorkspace };
  for (const wsId of Object.keys(agentIdsByWorkspace)) {
    const agents = agentIdsByWorkspace[wsId];
    const filtered = agents.filter((id) => id !== agentId);
    if (filtered.length !== agents.length) {
      if (filtered.length === 0) {
        delete agentIdsByWorkspace[wsId];
      } else {
        agentIdsByWorkspace[wsId] = filtered;
      }
    }
  }
  return { ...state, agentIdsByWorkspace };
}

// ============================================================================
// Initial State
// ============================================================================

export const initialState: AgentSessionState = {
  byAgentId: {},
  agentIdsByWorkspace: {},
};

// ============================================================================
// Actions
// ============================================================================

export const setAgentBackgroundPending = createAction<[agentId: string, pending: boolean]>(
  'agentSessions/setAgentBackgroundPending',
);

/**
 * Upsert a wire session — normalize dates, order/prune messages to
 * `MAX_MESSAGES_PER_AGENT`, register in workspace index. The payload rejects
 * FE-owned keys (`WireAgentSession`): a stored row is not an incoming snapshot.
 */
export const upsertSession = createAction<[session: WireAgentSession]>(
  'agentSessions/upsertSession',
);

/** Remove a session by agentId (from byAgentId and agentIdsByWorkspace) */
export const removeSession = createAction<[agentId: string]>('agentSessions/removeSession');

/** Set streaming flag for an agent. Streaming state is agent/session-scoped. */
export const setAgentStreaming = createAction<[agentId: string, isStreaming: boolean]>(
  'agentSessions/setAgentStreaming',
);

/** Add a single message (normalize, exact-ID guard, prune) */
export const addMessage = createAction<[agentId: string, message: AgentMessage]>(
  'agentSessions/addMessage',
);

/** Update a single message by messageId */
export const updateMessage = createAction<
  [agentId: string, messageId: string, updates: Partial<AgentMessage>]
>('agentSessions/updateMessage');

/** Full replacement of messages (normalize/order/prune) */
export const replaceMessages = createAction<[agentId: string, messages: AgentMessage[]]>(
  'agentSessions/replaceMessages',
);

/** Atomically remove a single message by ID */
export const removeMessage = createAction<[agentId: string, messageId: string]>(
  'agentSessions/removeMessage',
);

/**
 * Swaps the message at the matched index in place. Does not re-sort — the
 * caller must ensure the new message is semantically close enough to the old
 * one (same logical turn). Used by the saga's content-match dedup to preserve
 * canonical-ID without reordering.
 *
 * If a duplicate message already exists (same ID, or equivalent canonical
 * assistant content from the same turn), that stale entry is dropped so the
 * list never contains duplicate logical messages.
 */
export const replaceMessageById = createAction<
  [agentId: string, oldId: string, newMessage: AgentMessage]
>('agentSessions/replaceMessageById');

/** Non-message field updates (plus the FE-owned sticky liveness fields). */
export const updateSession = createAction<
  [
    agentId: string,
    updates: AgentSessionUpdate,
    options?: { reasoningEffortSource?: 'control' | 'encoder'; projectedMetadataKeys?: never },
  ]
>('agentSessions/updateSession');

/** Saga-owned core stop side effect trigger. */
export const agentSessionStopChatRequested = createAsyncAction<[agentId: string], void>(
  'agentSessions/stopChat',
  'agentSessions/stopChatRequested',
);

/** Saga-owned persistent question dismissal trigger. */
export const agentSessionDismissQuestionsRequested = createAsyncAction<
  [agentId: string, wsId: string, messageId: string],
  void
>('agentSessions/dismissQuestions', 'agentSessions/dismissQuestionsRequested');

/**
 * Saga-owned pending-proposal resolution trigger (`agent.resolveProposal`,
 * PROTOCOL §5.5). Success reconciles the proposal-lifecycle slice
 * (`proposalResolutionReconciled`); failure surfaces a toast and leaves the
 * proposal pending.
 */
export const agentProposalResolveRequested = createAsyncAction<
  [
    agentId: string,
    wsId: string,
    request: { proposalId: string; outcome: 'applied' | 'dismissed'; detail?: string },
  ],
  void
>('agentSessions/resolveProposal', 'agentSessions/resolveProposalRequested');

/** Saga-owned agent launch side effect trigger. Resolves with the created session. */
export const agentSessionLaunchAgentRequested = createAsyncAction<
  [wsId: string, config: AgentSessionLaunchConfig, options?: AgentSessionLaunchOptions],
  AgentSession
>('agentSessions/launchAgent', 'agentSessions/launchAgentRequested');

/** Saga-owned edit/regenerate side effect trigger. */
export const agentSessionEditAndRegenerateRequested = createAsyncAction<
  [
    agentId: string,
    wsId: string,
    messageId: string,
    newText: string,
    options?: AgentSessionSendMessageOptions,
  ],
  void
>('agentSessions/editAndRegenerate', 'agentSessions/editAndRegenerateRequested');

/** Saga-owned regenerate-from-message side effect trigger. */
export const agentSessionRegenerateFromMessageRequested = createAsyncAction<
  [
    agentId: string,
    wsId: string,
    assistantMessageId: string,
    options?: AgentSessionSendMessageOptions,
  ],
  void
>('agentSessions/regenerateFromMessage', 'agentSessions/regenerateFromMessageRequested');

/** Saga-owned retry-last-message side effect trigger. */
export const agentSessionRetryLastMessageRequested = createAsyncAction<
  [agentId: string, wsId: string],
  void
>('agentSessions/retryLastMessage', 'agentSessions/retryLastMessageRequested');

/** Saga-owned retry-with-model side effect trigger. */
export const agentSessionRetryWithModelRequested = createAsyncAction<
  [agentId: string, wsId: string, model: string],
  void
>('agentSessions/retryWithModel', 'agentSessions/retryWithModelRequested');

/**
 * Saga-owned retry-on-another-provider side effect trigger (#4455).
 *
 * The quota-exceeded banner offers sibling providers, not models, but
 * `agent.setModel` is the only FE→daemon path that can move a LIVE agent to
 * another provider — and it requires a concrete modelId. So the saga first
 * resolves a model on `providerId` from that provider's `models.list`
 * catalog, switches the session with it, and only then redrives the failed
 * turn through the retry-with-model path with that model as an explicit
 * override (the plain last-message retry would re-send the exhausted
 * provider's recorded model). Kept as its own action (rather than reusing
 * retry-with-model) because the caller genuinely does not know a model id —
 * picking one is the saga's job.
 */
export const agentSessionRetryWithProviderRequested = createAsyncAction<
  [agentId: string, wsId: string, providerId: string],
  void
>('agentSessions/retryWithProvider', 'agentSessions/retryWithProviderRequested');

/**
 * Saga-owned retry-from-stalled side effect trigger (monorepo#3402): cancels
 * the hung turn, waits for the stop to settle, then re-sends the identical
 * last user input. A no-op when the stall is no longer active by the time
 * the command runs (resumed event, stream delta, or turn end).
 */
export const agentSessionRetryFromStalledRequested = createAsyncAction<
  [agentId: string, wsId: string],
  void
>('agentSessions/retryFromStalled', 'agentSessions/retryFromStalledRequested');

/**
 * Saga-owned fork-session side effect trigger. Resolves with the forked agent id.
 * @public not dispatched yet — reserved for the fork feature (intent-hq/intent#3729)
 */
export const agentSessionForkSessionRequested = createAsyncAction<
  [agentId: string, wsId: string, options?: AgentSessionForkOptions],
  string
>('agentSessions/forkSession', 'agentSessions/forkSessionRequested');

/** Update an agent's digest field. Kept on the legacy action type for dispatch compatibility. */
export const updateAgentDigest = createAction<
  [wsId: string, agentId: string, digest: string | null]
>('workspaceAgents/updateAgentDigest');

/**
 * Set process queue hint (agent:process:queued event).
 * Payload: [agentId, used, cap, reason] — `reason` names the admission
 * constraint the spawn queued under ('slots' | 'memory-budget').
 */
export const setProcessQueueHint = createAction<
  [agentId: string, used: number, cap: number, reason: 'slots' | 'memory-budget']
>('agentSessions/setProcessQueueHint');

/**
 * Clear process queue hint (agent:process:resumed or normal state transition).
 * Payload: [agentId]
 */
export const clearProcessQueueHint = createAction<[agentId: string]>(
  'agentSessions/clearProcessQueueHint',
);

/**
 * Agent process evicted (agent:process:evicted, §6.5). The daemon parked the
 * agent's OS process — dropped from the spawn queue, or reaped by the idle
 * TTL sweep (reason "idle-ttl", intent-hq/intentd#1356). The session row
 * survives and the next send transparently respawns the process, so this is
 * NOT an "agent ended" transition. The daemon only evicts idle processes,
 * so any FE busy indicator at that moment is provably stale (monorepo#3040):
 * clear the queue hint and the optimistic busy flags, and demote a stale
 * RUNNING status to 'idle' (waiting/error/terminal statuses stay untouched).
 * Payload: [agentId]
 */
export const processEvicted = createAction<[agentId: string]>('agentSessions/processEvicted');

/**
 * Apply a daemon `agent:renamed` event. `nameExplicitlySet` mirrors the event's
 * persisted flag (§6.5); it defaults to `true` for older daemons that omit it,
 * since every rename path set the flag before it was sent. Assistant thread
 * titles (`getChiefThreadTitle`) show the session name only once it is explicit,
 * and keep the first-message preview otherwise.
 */
export const renameSession = createAction<
  [agentId: string, name: string, nameExplicitlySet?: boolean]
>('agentSessions/renameSession');

/** Rename an agent session. Kept on the legacy action type for dispatch compatibility. */
export const renameAgent = createAction<[wsId: string, agentId: string, name: string]>(
  'workspaceAgents/renameAgent',
);

export type BulkUpsertSessionsOptions = {
  /**
   * Defaults to true for existing disk/snapshot load paths. The batching saga
   * sets this false so queued upsertSession actions preserve prior single-upsert
   * semantics where explicit false clears runtime flags.
   */
  preserveExplicitRuntimeFlags?: boolean;
  /**
   * Restore/load paths may first normalize a snapshot to prove there is no live
   * streaming message/handler. In that narrow case, explicit false flags are
   * authoritative even when the existing session has the historical both-true
   * in-flight pair.
   */
  allowActiveTurnRuntimeFlagClear?: boolean;
  /**
   * Mixed list snapshots may contain both crash-leftover idle rows and live
   * rows. IDs listed here receive the authoritative stale-clear semantics
   * (`preserveExplicitRuntimeFlags: false` plus active-turn clear) without
   * splitting one hydration into multiple reducer commits.
   */
  staleRuntimeFlagClearAgentIds?: string[];
  /**
   * The sessions are `agent.list` rows (§5.5 list projection): the fields in
   * `DETAIL_ONLY_SESSION_FIELDS` / `DETAIL_ONLY_METADATA_FIELDS` are absent
   * regardless of the session's state, so an omitted one keeps the value a
   * previous detail read stored. Never set this for `agent.get` /
   * `agent.getSession` / create-response rows — their omissions are authoritative.
   */
  listProjection?: boolean;
};

/**
 * Bulk upsert wire sessions (initial load / snapshot reconciliation / batched
 * upsert storage). Like `upsertSession`, the payload rejects FE-owned keys.
 */
export const bulkUpsertSessions = createAction<
  [sessions: WireAgentSession[], options?: BulkUpsertSessionsOptions]
>('agentSessions/bulkUpsertSessions');

/**
 * Reinstate saved stored sessions verbatim (FE-owned fields included), or apply
 * a local patch to one (`[{ ...existing, ...patch }]`). Skips the wire-snapshot
 * carry-forward policy entirely.
 *
 * The type boundary is enforced in the data-loss direction only: the wire
 * upserts reject a `StoredAgentSession` (`WireAgentSession`), but this action's
 * `StoredAgentSession[]` input is structurally satisfied by a wire `AgentSession`
 * too — the wire→restore distinction is semantic, so only pass rows previously
 * read from this slice.
 */
export const restoreStoredSessions = createAction<[sessions: StoredAgentSession[]]>(
  'agentSessions/restoreStoredSessions',
);

/**
 * Record that `agentId`'s detail projection (`agent.get` / `agent.getSession`)
 * was read: the detail-only fields the `agent.list` row omits (PROTOCOL §5.5)
 * are now authoritative on the stored row, so an absent `harnessFeatures`
 * means "no snapshot", not "not loaded yet". Dispatched by the read seams
 * after the detail upsert; cleared with the session.
 */
export const markAgentDetailHydrated = createAction<[agentId: string]>(
  'agentSessions/markAgentDetailHydrated',
);

/** Remove all sessions for a workspace */
export const removeWorkspaceSessions = createAction<[wsId: string]>(
  'agentSessions/removeWorkspaceSessions',
);

/** Clear all sessions */
export const clearAllSessions = createAction('agentSessions/clearAllSessions');

/**
 * Prepend OLDER rows to the scrollback window (normalize/dedup/sort). Past
 * `HISTORY_SEGMENT_MAX`, prunes from the NEWEST side and sets
 * `detachedFromTail: true` — the window no longer joins the tail.
 */
export const prependHistoryMessages = createAction<[agentId: string, messages: AgentMessage[]]>(
  'agentSessions/prependHistoryMessages',
);

/**
 * Append NEWER rows to a detached window (forward walk; normalize/dedup/sort).
 * Past `HISTORY_SEGMENT_MAX`, prunes from the OLDEST side. When appended rows
 * overlap rows present in the tail, or `reachedEnd` says no newer persisted
 * rows remain, the overlap is dropped from the window and `detachedFromTail`
 * flips false (window attached).
 */
export const appendHistoryMessages = createAction<
  [agentId: string, messages: AgentMessage[], reachedEnd?: boolean]
>('agentSessions/appendHistoryMessages');

/** Mark that the conversation's true first message has been hydrated into history. */
export const setHistoryOldestReached = createAction<[agentId: string, oldestReached?: boolean]>(
  'agentSessions/setHistoryOldestReached',
);

/**
 * REPLACE the scrollback history segment with a seek landing page
 * (`aroundIndex` far-flick seek): the old segment is discarded wholesale and
 * the landing rows seed a fresh one. `startOrdinalEstimate` is the estimated
 * conversation ordinal of the landing page's first row — it anchors the
 * above/below split of the virtual scroll extent. The window detaches unless
 * the landing rows overlap rows the tail already holds (landed at/near the
 * newest end ⇒ attached, mirroring the append overlap rule).
 */
export const seedHistoryAround = createAction<
  [agentId: string, messages: AgentMessage[], startOrdinalEstimate?: number]
>('agentSessions/seedHistoryAround');

/**
 * O(1) fast path for a pure in-place update of an already-present streaming
 * assistant row (same id, role, streaming state, seq, appMessageId, and
 * turnNumber). Boundary frames (new/removed rows, user echoes, terminal frames,
 * cap-overflowing appends) continue through `replaceMessages`.
 */
export const patchStreamingMessage = createAction<[agentId: string, message: AgentMessage]>(
  'agentSessions/patchStreamingMessage',
);

/** Drop an agent's scrollback history segment entirely. */
export const clearHistorySegment = createAction<[agentId: string]>(
  'agentSessions/clearHistorySegment',
);

// ============================================================================
// Reducer
// ============================================================================

export const agentSessionReducer = createReducer<AgentSessionState>(initialState);
agentSessionReducer.with(setAgentBackgroundPending, (state, { payload: [agentId, pending] }) => {
  if (pending)
    return { ...state, backgroundModePending: { ...state.backgroundModePending, [agentId]: true } };
  const { [agentId]: _removed, ...rest } = state.backgroundModePending ?? {};
  return { ...state, backgroundModePending: rest };
});
agentSessionReducer.with(removeSession, (state, { payload: [agentId] }) => {
  if (!state.byAgentId[agentId]) return state;

  const { [agentId]: _, ...rest } = state.byAgentId;
  let next: AgentSessionState = { ...state, byAgentId: rest };
  next = removeFromWorkspaceIndex(next, agentId);
  next = removeHistorySegment(next, agentId);
  next = removeDetailHydrated(next, agentId);
  return next;
});
// Detail metadata from a previous connection/principal is not authoritative
// for notification flags or detail-only UI fields after re-admission.
function invalidateAgentDetail(state: AgentSessionState): AgentSessionState {
  return state.detailHydrated ? { ...state, detailHydrated: undefined } : state;
}
agentSessionReducer.with(principalContextChanged, invalidateAgentDetail);
agentSessionReducer.with(principalIdentityChanged, invalidateAgentDetail);
agentSessionReducer.with(connectionStatusChanged, invalidateAgentDetail);
agentSessionReducer.with(markAgentDetailHydrated, (state, { payload: [agentId] }) => {
  if (!state.byAgentId[agentId] || state.detailHydrated?.[agentId]) return state;
  return { ...state, detailHydrated: { ...state.detailHydrated, [agentId]: true } };
});
agentSessionReducer.with(addMessage, (state, { payload: [agentId, message] }) =>
  addMessageToSession(state, agentId, message),
);
agentSessionReducer.with(updateMessage, (state, { payload: [agentId, messageId, updates] }) => {
  const session = getSession(state, agentId);
  if (!session) return state;
  const index = session.messages.findIndex((message) => message.id === messageId);
  if (index === -1) return state;
  const nextMessage = { ...session.messages[index], ...updates, id: messageId };
  if (shallowEqual(nextMessage, session.messages[index])) return state;
  const nextMessages = session.messages.slice();
  nextMessages[index] = nextMessage;
  return setSession(state, agentId, { ...session, messages: nextMessages });
});
agentSessionReducer.with(patchStreamingMessage, (state, { payload: [agentId, incoming] }) => {
  const session = getSession(state, agentId);
  if (!session) return state;
  const normalized = normalizeAgentMessage(incoming);
  if (
    normalized.role !== 'assistant' ||
    normalized.isStreaming !== true ||
    normalized.streamingComplete === true ||
    normalized.provisional === true
  ) {
    return state;
  }
  const messages = session.messages;
  let index = messages.length - 1;
  if (index >= 0 && messages[index].id !== normalized.id) {
    index = -1;
    for (let i = messages.length - 2; i >= 0; i--) {
      if (messages[i].id === normalized.id) {
        index = i;
        break;
      }
    }
  }
  if (index === -1) return state;
  const existing = messages[index];
  if (
    existing.role !== 'assistant' ||
    existing.isStreaming !== true ||
    existing.streamingComplete === true ||
    existing.provisional === true ||
    existing.seq !== normalized.seq ||
    existing.appMessageId !== normalized.appMessageId ||
    existing.turnNumber !== normalized.turnNumber
  ) {
    return state;
  }
  if (existing === normalized || shallowEqual(existing, normalized)) return state;
  const nextMessages = messages.slice();
  nextMessages[index] = normalized;
  return setSession(state, agentId, { ...session, messages: nextMessages });
});
agentSessionReducer.with(replaceMessages, (state, { payload: [agentId, messages] }) => {
  const session = getSession(state, agentId);
  if (!session) return state;
  const pruned = pruneMessages(normalizeSortHistoryMessages(messages));
  const nextMessages = reconcileMessageIdentities(session.messages, pruned);
  if (nextMessages === session.messages) return state;
  return accountLostOlderTailRows(
    setSession(state, agentId, { ...session, messages: nextMessages }),
    agentId,
    session.messages,
  );
});
agentSessionReducer.with(removeMessage, (state, { payload: [agentId, messageId] }) => {
  const session = getSession(state, agentId);
  if (!session) return state;
  const nextMessages = session.messages.filter((message) => message.id !== messageId);
  if (nextMessages.length === session.messages.length) return state;
  // Removal deletes the row itself; it cannot hide any other resident row, so no gap accounting.
  return setSession(state, agentId, { ...session, messages: nextMessages });
});
agentSessionReducer.with(replaceMessageById, (state, { payload: [agentId, oldId, newMessage] }) =>
  replaceSessionMessageById(state, agentId, oldId, newMessage),
);
agentSessionReducer.with(updateSession, (state, { payload: [agentId, updates] }) => {
  const session = getSession(state, agentId);
  if (!session) return state;
  state = recordSessionProjection(state, agentId, updates);
  const { messages, metadataPatch, ...otherUpdates } = updates;
  let merged: StoredAgentSession = {
    ...session,
    ...otherUpdates,
    metadata: metadataPatch
      ? applyAgentMetadataPatch(session.metadata, metadataPatch)
      : session.metadata,
  };
  if (messages && Array.isArray(messages)) {
    merged = { ...merged, messages: pruneMessages(normalizeSortHistoryMessages(messages)) };
  }
  return accountLostOlderTailRows(setSession(state, agentId, merged), agentId, session.messages);
});
agentSessionReducer.with(eventReceived, (state, { payload: [, event] }) => {
  if (['agent:updated', 'agent:status-changed', 'hub:checkpoint'].includes(event.type)) {
    const agentId = event.data?.agentId;
    const existing = typeof agentId === 'string' ? getSession(state, agentId) : undefined;
    if (existing && existing.workspaceId === event.workspaceId) {
      const fields = agentNodeUpdates(event.data, existing);
      if (
        existing.placementError &&
        !fields.placementError &&
        (fields.effectiveIsolation === 'isolated' || fields.cloudStart !== undefined)
      ) {
        fields.placementError = undefined;
      }
      if (Object.keys(fields).length) state = updateSessionFields(state, agentId, fields);
    }
  }
  const userMessage = userMessageFromWorkspaceEvent(event);
  if (userMessage) {
    return addMessageToSession(state, userMessage[0], userMessage[1]);
  }

  const statsUpdate = statsFromWorkspaceEvent(event);
  if (statsUpdate) {
    const [agentId, stats] = statsUpdate;
    const existing = getSession(state, agentId);
    if (!existing) return state;
    if (existing.stats && shallowEqual(existing.stats, stats)) return state;
    return updateSessionFields(state, agentId, { stats });
  }

  const markers = pendingQuestionMarkersFromWorkspaceEvent(event);
  if (markers) {
    const [agentId, fields] = markers;
    const existing = getSession(state, agentId);
    if (!existing || (event.workspaceId && existing.workspaceId !== event.workspaceId))
      return state;
    const metadataPatch: NonNullable<AgentSessionUpdate['metadataPatch']> = {};
    if (fields.pendingQuestionsMessageId !== undefined)
      metadataPatch.pendingQuestionsMessageId = {
        op: 'set',
        value: fields.pendingQuestionsMessageId,
      };
    if (fields.dismissedQuestionsMessageId !== undefined)
      metadataPatch.dismissedQuestionsMessageId = {
        op: 'set',
        value: fields.dismissedQuestionsMessageId,
      };
    return agentSessionReducer(state, updateSession(agentId, { metadataPatch }));
  }

  const canonical = canonicalFieldsFromWorkspaceEvent(event);
  if (!canonical) return state;
  const [agentId, fields] = canonical;
  const updates = canonicalSessionUpdates(
    fields,
    typeof event.timestamp === 'string' ? event.timestamp : undefined,
  );
  if (Object.keys(updates).length === 0) return state;
  // Idle clears running overlays but keeps persisted tool previews. A fresh
  // running edge clears the previous turn's preview until new activity arrives.
  const existing = getSession(state, agentId);
  if (existing && event.workspaceId && existing.workspaceId !== event.workspaceId) return state;
  const opensLiveTurn = updates.liveTurnOpen === true && existing?.liveTurnOpen !== true;
  const clearsRunningTool =
    updates.liveTurnOpen === false && existing?.lastToolUse?.status?.toLowerCase() === 'running';
  const merged: AgentSessionUpdate = {
    ...updates,
    ...(clearsRunningTool || (opensLiveTurn && existing?.lastToolUse)
      ? { lastToolUse: undefined }
      : {}),
  };
  return updateSessionFields(recordSessionProjection(state, agentId, merged), agentId, merged);
});
agentSessionReducer.with(
  renameSession,
  (state, { payload: [agentId, name, nameExplicitlySet = true] }) => {
    const session = getSession(state, agentId);
    if (
      !session ||
      (session.name === name && (session.nameExplicitlySet ?? false) === nameExplicitlySet)
    ) {
      return state;
    }
    return setSession(state, agentId, { ...session, name, nameExplicitlySet });
  },
);
agentSessionReducer.with(bulkUpsertSessions, (state, { payload: [sessions, options] }) => {
  let next = state;
  const listProjection = options?.listProjection === true;
  const defaultStorageOptions: SessionUpsertStorageOptions = {
    preserveExplicitRuntimeFlags: options?.preserveExplicitRuntimeFlags ?? true,
    allowActiveTurnRuntimeFlagClear: options?.allowActiveTurnRuntimeFlagClear ?? false,
    listProjection,
  };
  const staleClearIds = new Set(options?.staleRuntimeFlagClearAgentIds ?? []);
  for (const session of sessions) {
    const storageOptions: SessionUpsertStorageOptions = staleClearIds.has(String(session.id))
      ? {
          preserveExplicitRuntimeFlags: false,
          allowActiveTurnRuntimeFlagClear: true,
          listProjection,
        }
      : defaultStorageOptions;
    next = applySessionUpsert(next, session, storageOptions);
  }
  return next;
});
agentSessionReducer.with(restoreStoredSessions, (state, { payload: [sessions] }) => {
  let next = state;
  for (const session of sessions) {
    next = applyStoredSessionRestore(next, session);
  }
  return next;
});
agentSessionReducer.with(removeWorkspaceSessions, (state, { payload: [wsId] }) => {
  const agentIds = state.agentIdsByWorkspace[wsId] ?? [];
  if (agentIds.length === 0 && !state.agentIdsByWorkspace[wsId]) return state;
  const byAgentId = { ...state.byAgentId };
  for (const id of agentIds) {
    delete byAgentId[id];
  }

  const { [wsId]: _, ...restWorkspaces } = state.agentIdsByWorkspace;
  return removeDetailHydratedFor(
    removeHistorySegmentsFor(
      { ...state, byAgentId, agentIdsByWorkspace: restWorkspaces },
      agentIds,
    ),
    agentIds,
  );
});
agentSessionReducer.with(workspaceDeleted, (state, { payload: [wsId, agentIds] }) => {
  const indexedAgentIds = state.agentIdsByWorkspace[wsId] ?? [];
  const doomed = new Set<string>([...indexedAgentIds, ...agentIds]);
  if (doomed.size === 0 && !state.agentIdsByWorkspace[wsId]) return state;
  const byAgentId = { ...state.byAgentId };
  let byAgentIdChanged = false;
  for (const id of doomed) {
    if (id in byAgentId) {
      delete byAgentId[id];
      byAgentIdChanged = true;
    }
  }
  if (!byAgentIdChanged && !(wsId in state.agentIdsByWorkspace)) return state;
  const { [wsId]: _, ...restWorkspaces } = state.agentIdsByWorkspace;
  return removeDetailHydratedFor(
    removeHistorySegmentsFor({ ...state, byAgentId, agentIdsByWorkspace: restWorkspaces }, doomed),
    doomed,
  );
});
agentSessionReducer.with(clearAllSessions, () => initialState);
// -----------------------------------------------------------------------
// Cross-slice: handle workspace-agents actions directly (replaces bridge saga)
// -----------------------------------------------------------------------
// Streaming means the process was admitted, so every reducer path that sets
// isStreaming=true also drops the FE-owned processQueueHint. These paths
// (setAgentStreaming, chatSendStarted via agent:stream:start,
// chatStreamingReconciled) bypass canonicalSessionUpdates, so a missed
// agent:process:resumed would otherwise leave the slot-wait warning up while
// the agent streams.
function streamingStartedFields(
  existing: StoredAgentSession | undefined,
): Pick<StoredAgentSession, 'processQueueHint'> | Record<string, never> {
  return existing?.processQueueHint ? { processQueueHint: undefined } : {};
}
agentSessionReducer.with(setAgentStreaming, (state, { payload: [agentId, isStreaming] }) => {
  const session = getSession(state, agentId);
  if (!session) return state;
  return updateSessionFields(state, agentId, {
    isStreaming,
    ...(isStreaming ? streamingStartedFields(session) : {}),
  });
});
agentSessionReducer.with(updateAgentDigest, (state, { payload: [, agentId, digest] }) => {
  const session = getSession(state, agentId);
  const nextDigest = digest ?? undefined;
  if (!session || session.digest === nextDigest) return state;
  return setSession(state, agentId, { ...session, digest: nextDigest });
});
agentSessionReducer.with(renameAgent, (state, { payload: [, agentId, name] }) => {
  const session = getSession(state, agentId);
  if (!session || session.name === name) return state;
  return setSession(state, agentId, { ...session, name });
});
// -----------------------------------------------------------------------
// Cross-slice: handle chat-state actions for isStreaming/isProcessing
// agent-session is the single source of truth for these flags.
// -----------------------------------------------------------------------
agentSessionReducer.with(chatSendStarted, (state, { payload: { agentId, wsId, timestampIso } }) => {
  const existing = getSession(state, agentId);
  if (existing) {
    return updateSessionFields(state, agentId, {
      isStreaming: true,
      isProcessing: true,
      ...streamingStartedFields(existing),
    });
  }
  if (!wsId) return state;
  // Session not yet loaded (e.g. restored workspace where disk load is still in flight).
  // Create a minimal placeholder so the UI can show the processing indicator immediately.
  // The full session will be populated when upsertSession arrives.
  const placeholder: StoredAgentSession = {
    id: agentId as AgentSession['id'],
    backendSessionId: null,
    workspaceId: wsId as AgentSession['workspaceId'],
    name: '',
    status: 'idle' as any,
    messages: [],
    isStreaming: true,
    isProcessing: true,
    createdAt: timestampIso,
    updatedAt: timestampIso,
  };
  let next = setSession(state, agentId, placeholder);
  next = registerInWorkspaceIndex(next, agentId, wsId);
  return next;
});
agentSessionReducer.with(chatSendFailed, (state, { payload: [agentId] }) =>
  updateSessionFields(state, agentId, {
    isStreaming: false,
    isProcessing: false,
    isResponding: false,
  }),
);
agentSessionReducer.with(chatInterrupted, (state, { payload: [agentId] }) =>
  updateSessionFields(state, agentId, {
    isStreaming: false,
    isProcessing: false,
    isResponding: false,
  }),
);
agentSessionReducer.with(chatStopCompleted, (state, { payload: [agentId] }) =>
  updateSessionFields(state, agentId, {
    isStreaming: false,
    isProcessing: false,
    isResponding: false,
  }),
);
agentSessionReducer.with(chatReset, (state, { payload: [agentId] }) =>
  removeHistorySegment(
    updateSessionFields(state, agentId, {
      isStreaming: false,
      isProcessing: false,
      isResponding: false,
      // Full transcript reset — the cap-pruned latch no longer describes the
      // fresh transcript (only written when latched, keeping no-ops no-ops).
      ...(getSession(state, agentId)?.tailCapPruned === true ? { tailCapPruned: false } : {}),
    }),
    agentId,
  ),
);
agentSessionReducer.with(chatStreamingReconciled, (state, { payload: { agentId } }) =>
  updateSessionFields(state, agentId, {
    isStreaming: true,
    isProcessing: true,
    ...streamingStartedFields(getSession(state, agentId)),
  }),
);
// Prompt turns never emit agent:stream:start, and the daemon's turn-start
// budget re-check runs AFTER the send path already set isStreaming=true
// (chatSendStarted), so a queue hint that lands during that window has no
// streaming edge left to clear it. The daemon emits every agent:stream:chunk,
// agent:tool:call and agent:stream:status of a turn after admission, so the
// first of them is concrete evidence the turn got past the gate — drop the
// hint there too. Canonical isResponding alone still never clears it (see
// canonicalSessionUpdates).
agentSessionReducer.with(agentStreamUpdateReceived, (state, { payload: [update] }) => {
  if (update.eventType !== 'chunk' && update.eventType !== 'content-blocks') return state;
  return updateSessionFields(
    state,
    update.agentId,
    streamingStartedFields(getSession(state, update.agentId)),
  );
});
agentSessionReducer.with(streamStatusReceived, (state, { payload: [agentId] }) =>
  updateSessionFields(state, agentId, streamingStartedFields(getSession(state, agentId))),
);
agentSessionReducer.with(chatInitialized, (state, { payload: [agentId, data] }) => {
  const session = getSession(state, agentId);
  if (!session) return state;
  // chatInitialized may only CLEAR streaming flags, never SET them.
  // Setting isStreaming=true is chatSendStarted's responsibility.
  // The saga captures a streaming-state snapshot that can be stale by
  // the time chatInitialized is dispatched — if agent:idle already
  // cleared the flags, re-introducing isStreaming=true causes the UI
  // to think the agent is still streaming and blocks follow-up messages.
  if (!data.isStreaming) {
    if (!session.isStreaming && !session.isProcessing) return state;
    return updateSessionFields(state, agentId, { isStreaming: false, isProcessing: false });
  }
  return state;
});
agentSessionReducer.with(streamCompleted, (state, { payload: [agentId] }) =>
  updateSessionFields(state, agentId, {
    isStreaming: false,
    isProcessing: false,
    isResponding: false,
  }),
);
agentSessionReducer.with(streamTimedOut, (state, { payload: [agentId] }) =>
  updateSessionFields(state, agentId, {
    isStreaming: false,
    isProcessing: false,
    isResponding: false,
  }),
);
agentSessionReducer.with(setProcessQueueHint, (state, { payload: [agentId, used, cap, reason] }) =>
  updateSessionFields(state, agentId, {
    processQueueHint: { waiting: true, used, cap, reason },
  }),
);
agentSessionReducer.with(clearProcessQueueHint, (state, { payload: [agentId] }) =>
  updateSessionFields(state, agentId, {
    processQueueHint: undefined,
  }),
);
// Process parked (queue drop or idle-TTL reap): the daemon only evicts idle
// processes, so besides the queue hint, clear any stale optimistic busy flags
// (and the sticky liveTurnOpen) that would otherwise render a phantom
// "Thinking" indicator until the next canonical event (monorepo#3040). A
// stale RUNNING status ('active'/'processing'/'responding', e.g. a missed
// agent:idle) would keep isAgentRunningState — and thus the Thinking
// indicator — true on its own, and §6.5 guarantees an evicted process is
// idle, so demote it to 'idle' (the same status the agent:idle branch
// defaults to). Non-running statuses (waiting/error/terminal) are BE-owned
// signals the eviction says nothing about and stay untouched.
agentSessionReducer.with(processEvicted, (state, { payload: [agentId] }) => {
  const existing = getSession(state, agentId);
  if (!existing) return state;
  const updates: Partial<Omit<StoredAgentSession, 'messages'>> = {
    processQueueHint: undefined,
    isStreaming: false,
    isProcessing: false,
    isResponding: false,
    liveTurnOpen: false,
    liveTurnOpenedAt: undefined,
  };
  if (RUNNING_STATUSES.has(existing.status as string)) {
    updates.status = AgentStatus.RuntimeIdle;
  }
  return updateSessionFields(state, agentId, updates);
});
// -----------------------------------------------------------------------
// Scrollback history segment (bounded, on-demand; tail semantics untouched)
// -----------------------------------------------------------------------
agentSessionReducer.with(prependHistoryMessages, (state, { payload: [agentId, messages] }) => {
  const session = getSession(state, agentId);
  if (!session) return state;
  const segment = getHistorySegment(state, agentId) ?? EMPTY_HISTORY_SEGMENT;
  const sorted = normalizeSortHistoryMessages([...segment.messages, ...messages]);
  const merged = dropRowsPresentInTail(sorted, session.messages);
  const existing: AgentHistorySegment = segment;
  // Seek-seeded segments track the estimated ordinal of the first row: rows
  // landing BEFORE the previous first row shift the estimate down by their
  // count (floor 0). An estimate only — oldestReached pins it to exactly 0.
  const startOrdinalEstimate = shiftStartOrdinalForPrepend(existing, merged);
  if (merged.length <= HISTORY_SEGMENT_MAX) {
    const { trailingBoundaryMessage: _droppedBoundary, ...rest } = existing;
    return setHistorySegment(state, agentId, {
      ...rest,
      messages: reuseUnchangedHistoryMessages(existing.messages, merged),
      startOrdinalEstimate,
      ...(existing.detachedFromTail && existing.trailingBoundaryMessage
        ? { trailingBoundaryMessage: existing.trailingBoundaryMessage }
        : {}),
    });
  }
  // Past the cap: prune from the NEWEST side (viewport is walking up). The
  // window stays one contiguous run but no longer joins the tail, so it
  // detaches: the transcript shows the window alone. Serial-walk windows
  // (untracked start ordinal) count the pruned rows into the hole estimate so
  // the virtual extent attributes them BELOW the segment, not above.
  const prunedNewer = merged.length - HISTORY_SEGMENT_MAX;
  return setHistorySegment(state, agentId, {
    ...existing,
    messages: reuseUnchangedHistoryMessages(
      existing.messages,
      merged.slice(0, HISTORY_SEGMENT_MAX),
    ),
    detachedFromTail: true,
    startOrdinalEstimate,
    trailingBoundaryMessage: merged[HISTORY_SEGMENT_MAX],
    ...(startOrdinalEstimate === undefined
      ? { holeRowsEstimate: (existing.holeRowsEstimate ?? 0) + prunedNewer }
      : {}),
  });
});
agentSessionReducer.with(
  appendHistoryMessages,
  (state, { payload: [agentId, messages, reachedEnd] }) => {
    const session = getSession(state, agentId);
    if (!session) return state;
    const existing = getHistorySegment(state, agentId) ?? EMPTY_HISTORY_SEGMENT;
    const incoming = normalizeSortHistoryMessages(messages);
    const incomingWithoutTailRows = dropRowsPresentInTail(incoming, session.messages);
    // Appended rows overlapping rows the tail already holds mean the forward
    // walk reached the tail — the window attaches (overlap stays in the tail).
    // So does a page with no newer rows left: the window then ends at the
    // newest persisted row, and any tail row it lacks is newer still.
    const overlapsTail = reachedEnd === true || incomingWithoutTailRows.length !== incoming.length;
    const merged = dropRowsPresentInTail(
      normalizeSortHistoryMessages([...existing.messages, ...incomingWithoutTailRows]),
      session.messages,
    );
    const detachedFromTail = overlapsTail ? false : existing.detachedFromTail;
    // Loaded rows left the unloaded region below the window: shrink the
    // serial-walk estimate by the actual row gain (floor 0); attaching drops it.
    const holeRowsEstimate =
      !detachedFromTail || existing.holeRowsEstimate === undefined
        ? undefined
        : Math.max(0, existing.holeRowsEstimate - (merged.length - existing.messages.length));
    if (merged.length <= HISTORY_SEGMENT_MAX) {
      const {
        holeRowsEstimate: _dropped,
        trailingBoundaryMessage: _droppedBoundary,
        ...rest
      } = existing;
      return setHistorySegment(state, agentId, {
        ...rest,
        messages: reuseUnchangedHistoryMessages(existing.messages, merged),
        detachedFromTail,
        ...(holeRowsEstimate !== undefined ? { holeRowsEstimate } : {}),
      });
    }
    // Past the cap: prune from the OLDEST side (viewport is walking down). The
    // true first message may be evicted, so oldestReached no longer holds; a
    // tracked start ordinal shifts up by the pruned row count.
    const prunedOlder = merged.length - HISTORY_SEGMENT_MAX;
    return setHistorySegment(state, agentId, {
      messages: reuseUnchangedHistoryMessages(existing.messages, merged.slice(prunedOlder)),
      detachedFromTail,
      oldestReached: false,
      ...(existing.startOrdinalEstimate !== undefined
        ? { startOrdinalEstimate: existing.startOrdinalEstimate + prunedOlder }
        : {}),
      ...(holeRowsEstimate !== undefined ? { holeRowsEstimate } : {}),
    });
  },
);
agentSessionReducer.with(
  setHistoryOldestReached,
  (state, { payload: [agentId, oldestReached] }) => {
    const existing = getHistorySegment(state, agentId) ?? EMPTY_HISTORY_SEGMENT;
    const next = oldestReached ?? true;
    if (existing.oldestReached === next && getHistorySegment(state, agentId)) return state;
    // The true first row is resident — the estimate becomes exact.
    const startOrdinalEstimate =
      next && existing.startOrdinalEstimate !== undefined ? 0 : existing.startOrdinalEstimate;
    return setHistorySegment(state, agentId, {
      ...existing,
      oldestReached: next,
      startOrdinalEstimate,
    });
  },
);
agentSessionReducer.with(
  seedHistoryAround,
  (state, { payload: [agentId, messages, startOrdinalEstimate] }) => {
    const session = getSession(state, agentId);
    if (!session) return state;
    const incoming = normalizeSortHistoryMessages(messages);
    const seeded = dropRowsPresentInTail(incoming, session.messages).slice(0, HISTORY_SEGMENT_MAX);
    // Landing rows overlapping the tail mean the seek landed at/near the
    // newest end — the window joins the tail (attached), same
    // overlap rule as the forward append.
    const overlapsTail = seeded.length !== incoming.length;
    if (seeded.length === 0) {
      // Every landing row is already tail-resident: nothing older to show.
      return removeHistorySegment(state, agentId);
    }
    const existing = getHistorySegment(state, agentId);
    return setHistorySegment(state, agentId, {
      messages: existing ? reuseUnchangedHistoryMessages(existing.messages, seeded) : seeded,
      detachedFromTail: !overlapsTail,
      // An estimated 0 start is still an estimate — exact only via the
      // walk's nextToken === null (setHistoryOldestReached).
      oldestReached: false,
      ...(startOrdinalEstimate === undefined
        ? {}
        : { startOrdinalEstimate: Math.max(0, Math.round(startOrdinalEstimate)) }),
    });
  },
);
agentSessionReducer.with(clearHistorySegment, (state, { payload: [agentId] }) =>
  removeHistorySegment(state, agentId),
);
// Cross-slice: a §7.1 `resumed: false` seq-0 snapshot discards the retained
// transcript, so the history segment — unanchored against the fresh
// transcript — is dropped in the SAME dispatch the chat-state reducer resets
// the walk cursors and fetching flags in (atomic walk reset; the scrollback
// saga's clearHistorySegment chain still runs and is idempotent here).
agentSessionReducer.with(
  chatTranscriptSnapshotApplied,
  (state, { payload: [agentId, meta, replayed] }) => {
    // Local replay retains the walk cursor, so its history and cap latch must survive too.
    if (replayed || meta.resumed !== false) return state;
    // Fresh (non-resumed) transcript: clear the FE-owned cap-pruned latch with
    // the segment — both described the discarded transcript. Only touch the
    // session when actually latched so an unlatched apply stays a state no-op.
    const next =
      getSession(state, agentId)?.tailCapPruned === true
        ? updateSessionFields(state, agentId, { tailCapPruned: false })
        : state;
    return removeHistorySegment(next, agentId);
  },
);
