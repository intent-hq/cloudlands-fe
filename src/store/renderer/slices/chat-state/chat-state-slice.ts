import type { InitialChatHistory } from '$lib/client/app-client';
import { pendingSubmissionSettled } from '../pending-submissions/pending-submissions-slice';
import { sameSubmissionScope } from '../pending-submissions/pending-submissions-model';
import {
  buildQueuedRecordedAttempt,
  buildProcessedRecordedAttempt,
} from '$features/agent/utils/build-recorded-attempt';
import { createAction, createAsyncAction } from '@themislib/themis/utils/store/create-action';
import { createReducer } from '@themislib/themis/utils/store/create-reducer';
import {
  createCollection,
  getItem,
  getItems,
} from '@themislib/themis/utils/collections/collection-utils';
import type {
  ChatAgentState,
  ChatStateSlice,
  HydratedBlockEntry,
  HydratedBlockTruncation,
  StatusEvent,
  LastAttemptedMessage,
  LiveStreamPhase,
  ModelUnavailableInfo,
  QuotaExceededInfo,
  QueuedRetryRecord,
  SendMessagePayload,
  InitializeChatOptions,
  PendingProposalRecovery,
  QueuedMessageSendOutcome,
  StreamStatusContext,
  StreamFailureCorrelation,
  TranscriptSnapshotMeta,
} from './chat-state-types';
import {
  MAX_HYDRATED_BLOCKS,
  MAX_QUEUED_RETRY_RECORDS,
  hydratedBlockKey,
} from './chat-state-types';
import { sanitizeStatusEvent } from './chat-state-serialization';
import {
  agentStreamUpdateReceived,
  type AgentStreamUpdatePayload,
} from '../workspace-agents/workspace-agents-stream-slice';
import { workspaceDeleted } from '../workspace-lifecycle/workspace-lifecycle-slice';
import { eventReceived } from '../workspace-events/workspace-events-slice';
import { markAgentAsViewed } from '../unread-tracking/unread-tracking-slice';
import {
  removeQueuedMessageFromAgentQueue,
  replaceAgentQueue,
} from '../agent-queue/agent-queue-slice';
import type { ContentBlock, QueuedMessage } from '$shared/types';
import type { Question } from '$shared/types/question-resource';
import { m } from '$shared/paraglide/messages.js';

// ============================================================================
// Initial State
// ============================================================================

export const emptyChatAgentState: ChatAgentState = {
  agentId: '',
  isInterrupting: false,
  lastTurnInterrupted: false,
  error: null,
  lastChunkTime: null,
  receivedFirstChunk: false,
  streamingStartTime: null,
  lastAttemptedMessage: null,
  queuedRetryRecords: {},
  modelUnavailable: null,
  quotaExceeded: null,
  statusEvents: [],
  trackedWorkspaceId: null,
  isRebinding: false,
  lastMessageTime: 0,
  lastChunkReceivedAt: 0,
  liveStreamPhase: null,
  fetchingOlderHistory: false,
  scrollbackOlderBlocked: false,
  scrollbackGapBlocked: false,
  fetchingGapFill: false,
  scrollbackOlderToken: null,
  scrollbackOlderTokenAnchorId: null,
  scrollbackWalkStarted: false,
  scrollbackGapToken: null,
  fetchingHistorySeek: false,
  historySeekUnsupported: false,
  scrollbackDiscardEpoch: 0,
};

export const initialState: ChatStateSlice = {
  byAgentId: {},
};

// ============================================================================
// Helpers
// ============================================================================

function getAgent(state: ChatStateSlice, agentId: string): ChatAgentState {
  return state.byAgentId[agentId] ?? emptyChatAgentState;
}

function setAgent(
  state: ChatStateSlice,
  agentId: string,
  agentState: ChatAgentState,
): ChatStateSlice {
  return {
    ...state,
    byAgentId: {
      ...state.byAgentId,
      [agentId]: agentState,
    },
  };
}

function updateAgent(
  state: ChatStateSlice,
  agentId: string,
  partial: Partial<ChatAgentState>,
): ChatStateSlice {
  const current = getAgent(state, agentId);
  return setAgent(state, agentId, {
    ...current,
    ...partial,
    ...('lastAttemptedMessage' in partial &&
    partial.lastAttemptedMessage !== current.lastAttemptedMessage &&
    partial.attemptGeneration === undefined
      ? { attemptGeneration: (current.attemptGeneration ?? 0) + 1 }
      : {}),
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Structural equality over serializable retry payloads (plain objects, arrays,
 * primitives — the only shapes Redux state may hold). Used to avoid replacing
 * unchanged parked payloads, never to identify an attempted send.
 */
function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => deepEqual(item, b[index]));
  }
  if (isRecord(a) && isRecord(b)) {
    const aKeys = Object.keys(a);
    return (
      aKeys.length === Object.keys(b).length && aKeys.every((key) => deepEqual(a[key], b[key]))
    );
  }
  return false;
}

/**
 * Park a retry record under a queued-entry id with the next monotonic park
 * seq (eviction order cannot rely on Record key order — integer-like keys
 * iterate first, breaking insertion order; `seq` serves ONLY the cap
 * eviction below). Shared by the queue-on-send park (#999) and the lifecycle
 * auto-queue park (#1011). Bounded at MAX_QUEUED_RETRY_RECORDS (#973-family
 * memory): records stranded by missed events or per-agent deletion would
 * otherwise accumulate for the app session, each potentially carrying
 * MB-scale base64 imageBlocks — parking beyond the cap evicts the oldest
 * (lowest-seq) records first.
 */
function parkRetryRecord(
  agent: ChatAgentState,
  messageId: string,
  record: LastAttemptedMessage,
  turnId: string,
): Record<string, QueuedRetryRecord> {
  const seq =
    Object.values(agent.queuedRetryRecords).reduce((max, parked) => Math.max(max, parked.seq), 0) +
    1;
  const parked: QueuedRetryRecord = { seq, record, turnId };
  const next = { ...agent.queuedRetryRecords, [messageId]: parked };
  const ids = Object.keys(next);
  if (ids.length > MAX_QUEUED_RETRY_RECORDS) {
    ids.sort((a, b) => next[a].seq - next[b].seq);
    for (const id of ids.slice(0, ids.length - MAX_QUEUED_RETRY_RECORDS)) {
      delete next[id];
    }
  }
  return next;
}

/**
 * Write one hydrated-block entry with the next monotonic seq, evicting the
 * oldest SETTLED (loaded/error) entries beyond MAX_HYDRATED_BLOCKS. In-flight
 * `loading` entries are exempt from eviction — the single-flight dedup
 * depends on them surviving until the fetch settles.
 */
function setHydratedBlock(
  agent: ChatAgentState,
  key: string,
  entry:
    | { status: 'loading' }
    | { status: 'loaded'; block: ContentBlock; truncation?: HydratedBlockTruncation }
    | { status: 'error'; error: string },
): Record<string, HydratedBlockEntry> {
  const current = agent.hydratedBlocks ?? {};
  const seq = Object.values(current).reduce((max, e) => Math.max(max, e.seq), 0) + 1;
  const next: Record<string, HydratedBlockEntry> = {
    ...current,
    [key]: { ...entry, seq } as HydratedBlockEntry,
  };
  const settledIds = Object.keys(next).filter((id) => next[id].status !== 'loading');
  const overflow = Object.keys(next).length - MAX_HYDRATED_BLOCKS;
  if (overflow > 0) {
    settledIds.sort((a, b) => next[a].seq - next[b].seq);
    for (const id of settledIds.slice(0, overflow)) {
      if (id !== key) delete next[id];
    }
  }
  return next;
}

function getModelUnavailableInfo(value: unknown): ModelUnavailableInfo | null {
  if (!isRecord(value) || !isRecord(value.metadata)) return null;
  const { metadata } = value;
  if (metadata.modelUnavailable !== true || typeof metadata.nextAvailableModel !== 'string') {
    return null;
  }
  return {
    failedModel: typeof metadata.failedModel === 'string' ? metadata.failedModel : '',
    nextAvailableModel: metadata.nextAvailableModel,
  };
}

/**
 * Preserve-on-failure predicate for the `agent:idle` reconcile finalize path
 * (#973), mirroring the clear-on-success semantics of the observed terminal
 * `complete` event (see reduceAgentStreamUpdate: cleared unless failureMessage
 * || modelUnavailable). A reconcile cannot observe how the missed turn ended, so
 * it reads the persisted flags instead: `error` set means the failure banner
 * is visible and its "Try again" still needs the record (#941); `modelUnavailable`
 * set means a "Retry with <model>" banner is pending (#964). Those two banners
 * are the record's only consumers — with neither flag set no UI can reach it,
 * so clearing is safe even if the missed turn actually failed (that failure
 * was missed too, so no banner is showing).
 */
function shouldPreserveLastAttemptedMessage(agent: ChatAgentState): boolean {
  return agent.error !== null || agent.modelUnavailable !== null;
}

/**
 * Finalize via `agent:idle` reconcile (#973): when the terminal stream
 * `complete` event was missed (window reload mid-turn, dropped subscription),
 * the successful turn is reconciled through `agent:idle` instead — previously
 * the only path that never cleared `lastAttemptedMessage`, leaving a
 * potentially MB-scale base64 payload (imageBlocks, #965) resident for the
 * app session.
 *
 * Staleness guard: the daemon withholds `agent:idle` while ready-to-send
 * messages remain queued (#969), so an observed idle always belongs to the
 * finished turn DAEMON-side — but client-side transit delay means turn N's
 * idle can arrive AFTER send N+1 already re-set `lastAttemptedMessage`
 * (chatSendStarted cleared the error, so the preserve predicate can't help).
 * The idle's daemon-stamped `timestamp` predates that newer send's
 * `lastMessageTime` in exactly that case, so the finalize is skipped — the
 * newer turn's record must survive for its own failure banner. An
 * unparseable timestamp falls back to clearing (the pre-guard #973
 * semantics), and a fresh post-reload state has `lastMessageTime` 0, which
 * every idle postdates — the reload reconcile is preserved.
 *
 * Boundary/clock notes: the comparison is a strict `<`, so an idle stamped
 * in the SAME millisecond as the send still clears — the deliberate
 * tie-break direction, since the alternative (skipping on equality) would
 * strand an MB-scale payload for a sub-ms turn, and both failure modes here
 * lose a record rather than resend a wrong one. The two sides also come from
 * different clocks (`lastMessageTime` is renderer-stamped, the idle
 * `timestamp` daemon-stamped) — same host over UDS so skew is ~0, and a
 * backward system-clock step between send and idle merely suppresses one
 * finalize until the next postdating idle (self-healing, bounded to one
 * record).
 */
function reduceAgentIdleReconcile(
  state: ChatStateSlice,
  agentId: string,
  eventTimestamp: string,
): ChatStateSlice {
  const agent = state.byAgentId[agentId];
  // agent:idle fires for every agent in subscribed workspaces; never
  // materialize a chat-state entry for a chat that was never opened.
  if (!agent) return state;
  if (agent.lastAttemptedMessage === null || shouldPreserveLastAttemptedMessage(agent)) {
    return state;
  }
  const idleTime = Date.parse(eventTimestamp);
  if (!Number.isNaN(idleTime) && idleTime < agent.lastMessageTime) {
    return state;
  }
  return updateAgent(state, agentId, { lastAttemptedMessage: null });
}

/**
 * Daemon-authoritative content sync for parked retry records (#1011): the
 * `agent:queue:updated` snapshot carries the current content of every queued
 * entry, so a parked record whose entry is still PRESENT syncs its text,
 * attachments and contribution metadata. This preserves a merged send on retry;
 * an edit is reflected even when the save's self-drain (agent idle at save,
 * STAB-27 release awaits the drain BEFORE the RPC response returns) promotes
 * the record before the edit saga's post-response `chatQueuedRetryRecordUpdated`
 * can run. Also covers edits made from another client/window. Present-entry
 * matching is turnId-aware: a terminal-failure requeue mints a NEW entry id
 * but keeps the original turnId, so the requeued entry still counts as
 * "present" for its record.
 *
 * Promotion is NOT inferred from snapshots (monorepo#1057): the exact
 * drain-start signal is `agent:queue:processing` (or the
 * `agent.sendQueuedMessageNow` RPC response as a legacy fallback, §5.5) — see reduceQueueProcessing. A record whose
 * entry vanishes from the snapshot stays PARKED: promoting on the vanishing
 * id would misfire on a requeue (entry re-appears under a new id), and a
 * whole-queue discard (`agent.editAndRegenerate`) drops records at the flow
 * site via `chatQueuedRetryRecordsCleared`. Records stranded by discards
 * with no local flow site (another client's clear) never promote — they
 * leak bounded by MAX_QUEUED_RETRY_RECORDS.
 */
function reduceQueueContentSync(
  state: ChatStateSlice,
  agentId: string,
  queue: QueuedMessage[],
): ChatStateSlice {
  const agent = state.byAgentId[agentId];
  if (!agent) return state;
  const presentById = new Map(queue.map((message) => [message.id, message]));
  const presentByTurnId = new Map<string, QueuedMessage>();
  for (const message of queue) {
    if (message.turnId !== undefined) presentByTurnId.set(message.turnId, message);
  }
  let payloadSynced = false;
  const next: Record<string, QueuedRetryRecord> = {};
  for (const [id, parked] of Object.entries(agent.queuedRetryRecords)) {
    const present = presentById.get(id) ?? presentByTurnId.get(parked.turnId);
    const record = present ? buildQueuedRecordedAttempt(present, parked.record) : parked.record;
    if (!deepEqual(parked.record, record)) {
      payloadSynced = true;
      next[id] = { ...parked, record };
    } else {
      next[id] = parked;
    }
  }
  return payloadSynced ? updateAgent(state, agentId, { queuedRetryRecords: next }) : state;
}

/**
 * Locate the parked record a drain-start / failure event names (monorepo
 * #1057) by its `turnId` — the only attribution key: it survives the
 * `agent.retry` redrive requeue, which mints a NEW entry id but keeps the
 * failed turn's original `turnId`. Returns the record's key, or null when
 * nothing matches (e.g. a redrive of an entry this client never parked —
 * promotion must NOT fall back to approximating with another record).
 */
function findParkedRecordKey(agent: ChatAgentState, turnId: string | undefined): string | null {
  if (turnId === undefined) return null;
  for (const [id, parked] of Object.entries(agent.queuedRetryRecords)) {
    if (parked.turnId === turnId) return id;
  }
  return null;
}

/**
 * Promote retry records using the exact consumed entries and provider turn from
 * processing. Keep this authority for an enqueue acknowledgement that arrives
 * later. A repeated admission after recovery refreshes the same operation;
 * legacy events/Send-now responses can promote a parked record but cannot erase
 * a richer event's payload. Distinct local attempts have their own generation.
 */
function reduceQueueProcessing(
  state: ChatStateSlice,
  agentId: string,
  turnId: string | undefined,
  messages?: QueuedMessage[],
): ChatStateSlice {
  if (turnId === undefined) return state;
  const agent = state.byAgentId[agentId];
  if (!agent) return state;
  const consumedTurns = new Set(messages?.map((entry) => entry.turnId) ?? [turnId]);
  const keys = Object.keys(agent.queuedRetryRecords).filter((key) =>
    consumedTurns.has(agent.queuedRetryRecords[key].turnId),
  );
  const previous = agent.processedQueuedTurn;
  const entryTurns = messages
    ? Object.fromEntries(
        messages.flatMap((message) =>
          message.turnId === undefined ? [] : [[message.id, message.turnId] as const],
        ),
      )
    : undefined;
  // A recovered entry may start processing again with a richer payload under the
  // same turn. Refresh that operation only, never a subsequent local attempt.
  // Send-now's legacy response must not erase authoritative event data.
  if (previous?.turnId === turnId && !keys.length) {
    if (!messages) return state;
    const record = previous.record
      ? buildProcessedRecordedAttempt(messages, previous.record)
      : undefined;
    return updateAgent(state, agentId, {
      processedQueuedTurn: {
        ...previous,
        messages: createCollection('id', messages),
        record,
        entryTurns: { ...previous.entryTurns, ...entryTurns },
      },
      ...(record && previous.attemptGeneration === (agent.attemptGeneration ?? 0)
        ? { lastAttemptedMessage: record, attemptGeneration: previous.attemptGeneration }
        : {}),
    });
  }
  const attemptGeneration = (agent.attemptGeneration ?? 0) + (keys.length ? 1 : 0);
  const processedQueuedTurn = {
    turnId,
    messages: messages ? createCollection('id', messages) : undefined,
    entryTurns,
    attemptGeneration,
  };
  if (!keys.length) return updateAgent(state, agentId, { processedQueuedTurn });
  const parked = agent.queuedRetryRecords[keys[0]];
  const remaining = { ...agent.queuedRetryRecords };
  for (const key of keys) delete remaining[key];
  const processedRecord = messages
    ? buildProcessedRecordedAttempt(messages, parked.record)
    : parked.record;
  return updateAgent(state, agentId, {
    processedQueuedTurn: { ...processedQueuedTurn, record: processedRecord },
    attemptGeneration,
    lastAttemptedMessage: processedRecord,
    queuedRetryRecords: remaining,
    error: null,
    modelUnavailable: null,
    quotaExceeded: null,
  });
}

/**
 * User-initiated queued-message removal (#999): the entry will never drain,
 * so its retry record is dropped WITHOUT promotion. The "Send now" replay
 * (send path with `queuedMessageId`) also flows through here first — its
 * direct lifecycle send then records its own `lastAttemptedMessage`.
 */
function reduceQueuedRecordRemoved(
  state: ChatStateSlice,
  agentId: string,
  messageId: string,
): ChatStateSlice {
  const agent = state.byAgentId[agentId];
  if (!agent || !(messageId in agent.queuedRetryRecords)) return state;
  const remaining = { ...agent.queuedRetryRecords };
  delete remaining[messageId];
  return updateAgent(state, agentId, { queuedRetryRecords: remaining });
}

function getStreamFailureMessage(payload: AgentStreamUpdatePayload): string | null {
  if (payload.error) return payload.error;
  // Scoped to the timeout eventType only: `finishReason` is the OPEN union of
  // abnormal ACP stop reasons from the wire (PROTOCOL §7.3), so a future
  // daemon-side reason spelled "timeout" on a `complete` payload must not
  // surface a stream-failure banner.
  if (payload.eventType === 'timeout') {
    return m.chat_state_timeout_error();
  }
  return null;
}

function reduceChunkReceived(
  state: ChatStateSlice,
  agentId: string,
  isTextChunk: boolean,
  timestamp: number,
): ChatStateSlice {
  if (!isTextChunk) {
    return updateAgent(state, agentId, {
      lastChunkTime: timestamp,
      lastChunkReceivedAt: timestamp,
    });
  }

  const agent = getAgent(state, agentId);
  return updateAgent(state, agentId, {
    lastChunkTime: timestamp,
    receivedFirstChunk: true,
    lastChunkReceivedAt: timestamp,
    statusEvents: !agent.receivedFirstChunk
      ? [
          ...agent.statusEvents,
          {
            phase: 'streaming',
            message: m.chat_state_streaming_status(),
            level: 'info' as const,
            timestamp,
          },
        ]
      : agent.statusEvents,
  });
}

function reduceAgentStreamUpdate(
  state: ChatStateSlice,
  payload: AgentStreamUpdatePayload,
): ChatStateSlice {
  const timestamp = payload.timestamp ?? 0;
  if (payload.eventType === 'started') {
    return updateAgent(state, payload.agentId, {
      error: null,
      modelUnavailable: null,
      quotaExceeded: null,
      lastChunkTime: timestamp,
      receivedFirstChunk: false,
      statusEvents: [],
    });
  }
  if (payload.eventType === 'chunk') {
    return reduceChunkReceived(state, payload.agentId, true, timestamp);
  }
  if (payload.eventType === 'content-blocks') {
    return reduceChunkReceived(state, payload.agentId, false, timestamp);
  }
  if (payload.eventType === 'complete' || payload.eventType === 'timeout') {
    const failureMessage = getStreamFailureMessage(payload);
    const modelUnavailable = getModelUnavailableInfo(payload.completeMessage);
    return updateAgent(state, payload.agentId, {
      streamingStartTime: null,
      lastChunkTime: null,
      receivedFirstChunk: false,
      statusEvents: [],
      // This terminal maps the daemon's `agent:stream:end`, which is
      // disposition-NEUTRAL (PROTOCOL §7: the complete/error payloads are
      // identical by design) — a failed turn ends its stream the same way and
      // only the follow-up lifecycle event carries the disposition
      // (`agent:idle` on success, `agent:failed` on error). Clearing the
      // retry payload here therefore raced ahead of the failure banner and
      // left "Try again" a no-op (#984). Preserve the record and defer the
      // success-clear to the `agent:idle` finalize (reduceAgentIdleReconcile,
      // whose error/modelUnavailable guards keep the #941/#964 preserve-on-
      // failure semantics). The one disposition this event DOES carry is the
      // user interrupt (`stopReason: "interrupted"`, §7.2) — clear the
      // abandoned payload inline here (#965), because the synthetic
      // post-interrupt `agent:idle` (agent_manager.rs interrupt_inner,
      // STAB-28) is SUPPRESSED when a ready-to-send queue exists or the
      // interrupt carries a message, so the idle finalize can't be relied on.
      // When the synthetic idle does arrive, its reconcile is a harmless
      // no-op on the already-cleared record.
      lastAttemptedMessage:
        !failureMessage && !modelUnavailable && payload.stopReason === 'interrupted'
          ? null
          : getAgent(state, payload.agentId).lastAttemptedMessage,
      modelUnavailable,
      quotaExceeded: null,
      error: failureMessage,
    });
  }
  if (payload.eventType === 'error') {
    return updateAgent(state, payload.agentId, {
      streamingStartTime: null,
      statusEvents: [],
      modelUnavailable: null,
      quotaExceeded: null,
      error: getStreamFailureMessage(payload) || m.chat_state_interrupted_error(),
    });
  }
  return state;
}

// ============================================================================
// Actions
// ============================================================================

/** Initialize chat session with loaded data (session/messages now live in agent-session slice) */
export const chatInitialized = createAction<
  [
    agentId: string,
    payload: {
      isStreaming: boolean;
      lastAttemptedMessage: LastAttemptedMessage | null;
    },
  ]
>('chatState/initialized');

/** Set error on chat init failure */
export const chatInitFailed =
  createAction<[agentId: string, error: string]>('chatState/initFailed');

/** Begin a turn; daemon stream starts additionally identify the assistant row. */
export const chatSendStarted = createAction(
  'chatState/sendStarted',
  (
    agentId: string,
    wsId?: string,
    timestamp = Date.now(),
    assistantMessageId?: string,
    userAppMessageId?: string,
  ) => ({
    agentId,
    wsId,
    ...(assistantMessageId ? { assistantMessageId } : {}),
    ...(userAppMessageId ? { userAppMessageId } : {}),
    timestamp,
    timestampIso: new Date(timestamp).toISOString(),
  }),
);

/**
 * Record the exact message content a send attempt carried so the error
 * banner's "Try again" can resend it verbatim (#941). Dispatched by the
 * send paths (chat-send-service, edit-regenerate-service) alongside
 * `chatSendStarted`.
 */
export const chatLastAttemptedMessageSet = createAction<
  [agentId: string, lastAttemptedMessage: LastAttemptedMessage | null]
>('chatState/lastAttemptedMessageSet');

/**
 * Record a retry payload for a successfully daemon-queued send, keyed by the
 * returned QueuedMessage id (#999). The record stays parked until the drain
 * starts (promotion into `lastAttemptedMessage`, see reduceQueueProcessing)
 * or the entry is removed (dropped). Dispatched by chat-send-service's
 * queue-on-send success branch. `turnId` (monorepo#1057) is the enqueue RPC's
 * turn-correlation id — the ONLY attribution key: records promote/pair
 * exactly on `agent:queue:processing` / `chatSendFailed` turnId matches. The
 * pinned daemon (≥0.2.12) returns it on every enqueue path.
 */
/** Open local tracking before the enqueue RPC can race with queue events. */
export const chatQueuedSendStarted = createAction<[agentId: string]>('chatState/queuedSendStarted');

export const chatQueuedRetryRecordSet = createAction<
  [
    agentId: string,
    messageId: string,
    record: LastAttemptedMessage,
    turnId: string,
    onlyIfProcessed?: boolean,
  ]
>('chatState/queuedRetryRecordSet');

/**
 * Park a retry payload for a send the DAEMON auto-queued mid-flight (#1011):
 * `agent.sendMessage` answered `{ queued: true, queuedMessage }` instead of
 * running a turn (agent mid-turn, quarantined session, or the turn-startup
 * race). The caller already overwrote `lastAttemptedMessage` with this payload
 * before the wire call — but no turn is running it, so leaving it there pairs
 * an in-flight turn's failure banner with the WRONG message. This action parks
 * the record under the queued entry's id (drain-start promotion then
 * re-activates it for the turn that actually runs it, see
 * reduceQueueProcessing) and undoes the mid-turn overwrite:
 * `lastAttemptedMessage` is cleared only for the same explicit attempt generation
 * (or the same object for legacy callers), never a distinct identical submission.
 * Dispatched by the agent-stream-lifecycle queued branch. `turnId`
 * (monorepo#1057) — see `chatQueuedRetryRecordSet`; here it comes from the
 * auto-queued `agent.sendMessage` response's top-level `turnId` (or the
 * echoed `queuedMessage.turnId`). The optional canonicalRecord supplies the
 * reconciled payload; null only clears the optimistic attempt when the row
 * has already drained, preserving any record promoted by its processing event.
 */
export const chatQueuedRetryRecordParked = createAction<
  [
    agentId: string,
    messageId: string,
    record: LastAttemptedMessage,
    turnId: string,
    canonicalRecord?: LastAttemptedMessage | null,
    onlyIfProcessed?: boolean,
    attemptGenerationAtSend?: number,
  ]
>('chatState/queuedRetryRecordParked');

/**
 * Sync a parked retry record after `agent.editQueuedMessage` succeeds (#1011):
 * the daemon's queued entry now carries the edited content, so the parked
 * payload must match — otherwise a post-drain "Try again" resends the
 * PRE-edit text. Only the text changes (the edit RPC carries no
 * model/noteIds/imageBlocks); `seq` and recorded options are preserved. A
 * no-op when nothing is parked under the id (e.g. the entry predates this
 * chat's records). Dispatched by the queued-edit saga from the daemon's echoed entry.
 */
export const chatQueuedRetryRecordUpdated = createAction<
  [agentId: string, messageId: string, text: string]
>('chatState/queuedRetryRecordUpdated');

/**
 * Drop ALL parked retry records without promotion (#999). Dispatched by the
 * flow site that KNOWS the daemon discarded the whole queue —
 * `agent.editAndRegenerate` calls `clear_queue` (PROTOCOL §5.5) — so the
 * discarded entries never run and no `agent:queue:processing` will ever
 * promote their records; dropping them eagerly prevents a bounded leak
 * (records only otherwise leave via promotion, user removal, or reset).
 */
export const chatQueuedRetryRecordsCleared = createAction<[agentId: string]>(
  'chatState/queuedRetryRecordsCleared',
);

/**
 * Send failed (activation or network error). `turnId` is the daemon's
 * turn-correlation id from the `agent:failed` event (PROTOCOL §6.6) when
 * present (monorepo#1057): when a PARKED record carries the same turnId, the
 * reducer promotes it into `lastAttemptedMessage` alongside setting the error
 * — exact failure pairing, covering the `agent.retry` redrive where the
 * failed turn's record may still be parked (its requeued entry has a new id,
 * so no drain-start event under this client's key ever promoted it).
 */
export const chatSendFailed = createAction<
  [
    agentId: string,
    error: string,
    turnId?: string,
    failureCorrelation?: StreamFailureCorrelation,
    /**
     * Present only when the daemon classified the failure as a provider
     * usage/quota exhaustion (`errorCode: "quota-exceeded"`). Drives the
     * retry-on-another-provider banner; absent for every other failure, so
     * older daemons (which never send the code) simply keep today's
     * behavior.
     */
    quotaExceeded?: QuotaExceededInfo,
  ]
>('chatState/sendFailed');

/**
 * `agent:queue:processing` drain-start signal (PROTOCOL §6.5): the daemon
 * dequeued an entry and is starting its turn — carrying the entry's
 * turn-correlation id. This is the EXACT promotion signal for retry records
 * (monorepo#1057): the reducer promotes the parked record whose `turnId`
 * matches; a match survives an `agent.retry` redrive (requeued entry: new
 * id, same turnId). `turnId` stays optional purely as wire defensiveness —
 * the pinned daemon backfills legacy pre-#1022 rows on rehydration
 * (agent_queue_repo COALESCEs NULL turn_id to the row id), so it should
 * always be present; the reducer no-ops if it ever is not. Dispatched by
 * the events bridge (and chat-send-service's "Send now" success branch,
 * whose RPC response carries the turnId instead of the event, §5.5).
 */
export const chatQueueProcessingReceived = createAction<
  [agentId: string, turnId?: string, messages?: QueuedMessage[]]
>('chatState/queueProcessingReceived');

/** Agent was interrupted — clear streaming without error */
export const chatInterrupted = createAction<[agentId: string]>('chatState/interrupted');

/** Clear model unavailable info */
export const chatModelUnavailableCleared = createAction<[agentId: string]>(
  'chatState/modelUnavailableCleared',
);

/** Stop completed — clear all streaming/interrupt flags */
export const chatStopCompleted = createAction<[agentId: string]>('chatState/stopCompleted');

/** Reset chat to initial empty state (destroy) */
export const chatReset = createAction<[agentId: string]>('chatState/reset');

/** Reconcile streaming state when panel remounts */
export const chatStreamingReconciled = createAction(
  'chatState/streamingReconciled',
  (agentId: string) => ({ agentId, timestamp: Date.now() }),
);

// --- Streaming event actions ---

/** Live stream activity tick (`agent:stream:activity` / `agent:tool:call`). */
export const streamActivityReceived = createAction(
  'chatState/streamActivityReceived',
  (
    agentId: string,
    isStreamActivity: boolean,
    timestamp = Date.now(),
  ): [string, boolean, number] => [agentId, isStreamActivity, timestamp],
);

/** Stream completed — finalize streaming flags (messages now in agent-session) */
export const streamCompleted = createAction<
  [
    agentId: string,
    payload: {
      lastAttemptedMessage: LastAttemptedMessage | null;
      modelUnavailable: ModelUnavailableInfo | null;
    },
  ]
>('chatState/streamCompleted');

/** Status event received during streaming */
export const streamStatusReceived = createAction(
  'chatState/streamStatusReceived',
  (
    agentId: string,
    statusEvent: unknown,
    resetFirstChunk: boolean,
    context?: StreamStatusContext,
  ): [string, StatusEvent, boolean, StreamStatusContext?] => [
    agentId,
    sanitizeStatusEvent(statusEvent, Date.now()),
    resetFirstChunk,
    context,
  ],
);

/** Restore status events persisted by chat-state sagas during initialization */
const chatStatusEventsHydrated = createAction<[agentId: string, statusEvents: StatusEvent[]]>(
  'chatState/statusEventsHydrated',
);

/** Stream timed out */
export const streamTimedOut = createAction<[agentId: string]>('chatState/streamTimedOut');

/** Clear error */
export const chatErrorCleared = createAction<[agentId: string]>('chatState/errorCleared');

/**
 * A turn's terminal `agent:stream:end` arrived. Records whether it was
 * interrupted independently of transcript rows: a startup interrupt has no
 * `messageId` and persists no assistant row (PROTOCOL §7.2).
 */
export const chatTurnEnded =
  createAction<[agentId: string, interrupted: boolean]>('chatState/turnEnded');

/** Set isInterrupting flag (stop chat in progress) */
export const chatStopInitiated = createAction<[agentId: string]>('chatState/stopInitiated');

// --- Rebind tracking actions (managed by component $effect, read by sagas) ---

/** Mark workspace rebind as started (async initializeChat in flight) */
export const chatRebindStarted = createAction<[agentId: string]>('chatState/rebindStarted');

/** Mark workspace rebind as completed and record the tracked workspace ID */
export const chatRebindEnded = createAction<[agentId: string]>('chatState/rebindEnded');

/** Update tracked workspace ID (e.g. after recordMount or recordRebind) */
export const chatTrackedWorkspaceSet = createAction<[agentId: string, trackedWsId: string | null]>(
  'chatState/trackedWorkspaceSet',
);

// --- Transcript hydration tracking actions ---

/** Transcript load started for an agent */
export const transcriptHydrationStarted = createAction<[agentId: string]>(
  'chatState/transcriptHydrationStarted',
);

/** A newest-window source completed successfully for an agent. */
export const transcriptHydrationSettled = createAction<[agentId: string]>(
  'chatState/transcriptHydrationSettled',
);

/** Every bounded newest-window source failed; the panel may offer a retry. */
export const transcriptHydrationFailed = createAction<[agentId: string]>(
  'chatState/transcriptHydrationFailed',
);

/**
 * A seq-0 snapshot from the standing `chat.subscribe` subscription was applied
 * to the store (single-transfer hydration). Dispatched by the chat-subscribe
 * saga with the snapshot's page metadata; the reducer stamps a per-agent
 * monotonic `seq` so waiters can both read the latest snapshot from state and
 * `take` this action for the arrival signal. `replayed` marks a local hydration
 * replay, which must not repeat the original snapshot's scrollback discard.
 */
export const chatInitialHistoryProgressed = createAction<
  [agentId: string, progress: InitialChatHistory]
>('chatState/initialHistoryProgressed');

export const chatTranscriptSnapshotApplied = createAction<
  [agentId: string, meta: Omit<TranscriptSnapshotMeta, 'seq' | 'replayed'>, replayed?: true]
>('chatState/transcriptSnapshotApplied');

/** Standing chat.subscribe lifecycle phase reported by the live client. */
export const chatLiveStreamPhaseChanged = createAction<
  [agentId: string, phase: LiveStreamPhase | null]
>('chatState/liveStreamPhaseChanged');

/**
 * Bounded fallback for the switch-back transcript reveal gate. If the fresh
 * seq-0 snapshot never arrives, reveal the retained transcript rather than
 * leaving an indefinite skeleton. A no-op after a snapshot or teardown.
 */
export const chatSwitchBackRevealTimedOut = createAction<[agentId: string]>(
  'chatState/switchBackRevealTimedOut',
);

// --- Initialize chat saga trigger (no reducer state change) ---

/** Trigger the initialize-chat saga. Dispatched from ChatPanel to start chat initialization. */
export const initializeChatRequested = createAction(
  'chatState/initializeChatRequested',
  (agentId: string, payload: { wsId: string; options?: InitializeChatOptions }) => ({
    agentId,
    ...payload,
  }),
);

/**
 * Declare the exact child transcripts needed by one mounted subscription-list
 * owner. The chat subscribe saga reference-counts owners, opens only the listed
 * agent streams, and releases them when the owner updates or unmounts.
 */
export const retainedChatTranscriptsSet = createAction<
  [ownerId: string, wsId: string, agentIds: string[]]
>('chatState/retainedChatTranscriptsSet');

/** Request transcript reconciliation from a daemon event or reconnect path. */
export const refreshChatTranscriptRequested = createAction<[wsId: string, agentId: string]>(
  'chatState/refreshChatTranscriptRequested',
);

/**
 * Mid-hydration snapshot re-request: the chat-read saga's bounded seq-0 wait
 * timed out a window with hydration still `loading`, and asks the subscribe
 * saga to give the next window something to settle on (replay a held
 * snapshot, re-emit the last reconciled one, or force-cycle the
 * registration). Saga trigger only — no reducer state change.
 */
export const chatTranscriptSnapshotRerequested = createAction<[wsId: string, agentId: string]>(
  'chatState/transcriptSnapshotRerequested',
);

// --- Scrollback paging actions (on-demand history segment fetches) ---

/**
 * UI request: fetch ONE older-history page into the scrollback
 * history segment. Deduped per agent by the `fetchingOlderHistory` flag
 * (takeLeading semantics per agent); a no-op once `oldestReached`.
 */
export const olderHistoryPageRequested = createAction<
  [wsId: string, agentId: string, purpose?: 'viewport']
>('chatState/olderHistoryPageRequested');

/**
 * UI request: fetch ONE page refilling the hole between the
 * scrollback history segment and the live tail. Deduped per agent by the
 * `fetchingGapFill` flag; a no-op unless the segment's `detachedFromTail` is open.
 */
export const historyGapFillRequested = createAction<[wsId: string, agentId: string]>(
  'chatState/historyGapFillRequested',
);

/**
 * UI request: far-flick seek — jump the scrollback history segment to the
 * page containing `targetOrdinal` (0-based from the OLDEST message) with ONE
 * `aroundIndex` fetch, replacing the current segment. Deduped per agent by
 * the `fetchingHistorySeek` flag; a no-op when the daemon already rejected
 * `aroundIndex` (`historySeekUnsupported` — the serial walk applies instead).
 */
export const historySeekRequested = createAction<
  [wsId: string, agentId: string, targetOrdinal: number]
>('chatState/historySeekRequested');

/** Fetch the one authoritative marked question row with a bounded targeted seek. */
export const pendingQuestionRecoveryRequested = createAction<[agentId: string, messageId: string]>(
  'chatState/pendingQuestionRecoveryRequested',
);

export const pendingQuestionRecoverySettled = createAction<
  [
    agentId: string,
    messageId: string,
    outcome: 'found' | 'not-found' | 'error' | 'cancelled',
    questions?: Question[],
  ]
>('chatState/pendingQuestionRecoverySettled');

export const pendingQuestionRecoveryCleared = createAction<[agentId: string]>(
  'chatState/pendingQuestionRecoveryCleared',
);

/** Fetch one pending-proposal carrying message with a bounded targeted seek. */
export const pendingProposalRecoveryRequested = createAction<[agentId: string, messageId: string]>(
  'chatState/pendingProposalRecoveryRequested',
);

export const pendingProposalRecoverySettled = createAction<
  [
    agentId: string,
    messageId: string,
    outcome: 'found' | 'not-found' | 'error' | 'cancelled',
    proposals?: NonNullable<PendingProposalRecovery['proposals']>,
  ]
>('chatState/pendingProposalRecoverySettled');

/** Drop recovery entries for messages the metadata refs no longer name. */
export const pendingProposalRecoveryPruned = createAction<
  [agentId: string, keepMessageIds: string[]]
>('chatState/pendingProposalRecoveryPruned');

/**
 * UI request: resolve the human predecessor of `currentMessageId`, which is
 * outside the loaded transcript, with an anchored backward walk
 * (`aroundMessageId`, then backward cursors). The saga reserves the shared
 * seek slot, commits only the landing page, and holds the slot until
 * `previousUserMessageLoadReleased` with the same `requestId`.
 */
export const previousUserMessageLoadRequested = createAction<
  [wsId: string, agentId: string, requestId: string, currentMessageId: string]
>('chatState/previousUserMessageLoadRequested');

export const previousUserMessageLoadSettled = createAction<
  [
    agentId: string,
    requestId: string,
    outcome: 'found' | 'start' | 'error' | 'cancelled',
    targetId?: string,
  ]
>('chatState/previousUserMessageLoadSettled');

/** The requesting panel took the settled outcome for positioning. */
export const previousUserMessageLoadConsumed = createAction<[agentId: string, requestId: string]>(
  'chatState/previousUserMessageLoadConsumed',
);

/** The requesting panel finished or cancelled: drop the request and free the seek slot. */
export const previousUserMessageLoadReleased = createAction<[agentId: string, requestId: string]>(
  'chatState/previousUserMessageLoadReleased',
);

/** A scrollback page fetch entered flight for the given direction. */
export const scrollbackFetchStarted = createAction<
  [agentId: string, direction: 'older' | 'gap' | 'seek']
>('chatState/scrollbackFetchStarted');

/**
 * An older scrollback page fetch settled (success or swallowed error).
 * Clears `fetchingOlderHistory` and persists the backward continuation
 * cursor (`null` on error or exhaustion ⇒ the next request re-seeks) with
 * the oldest loaded row it continues below (`anchorId`). Also drops the
 * forward cursor: the prepend may have cap-pruned the window's newest side,
 * so a forward walk continuing from the old position would skip those rows.
 * Clear a stopped forward request only when its resident boundary changed.
 */
export const scrollbackOlderPageSettled = createAction<
  [
    agentId: string,
    nextToken: string | null,
    blocked?: boolean,
    anchorId?: string | null,
    gapBoundaryChanged?: boolean,
  ]
>('chatState/scrollbackOlderPageSettled');

/**
 * A gap-refill scrollback page fetch settled (success or swallowed error).
 * Clears `fetchingGapFill` and persists the forward continuation cursor
 * (`null` on error or tail reached ⇒ the next request re-seeks). Also drops
 * the older cursor: the append may have cap-pruned history's oldest side,
 * so a backward walk continuing from the old position would skip the
 * pruned rows.
 * Clear a stopped backward request only when its resident boundary changed.
 */
export const scrollbackGapPageSettled = createAction<
  [agentId: string, prevToken: string | null, blocked?: boolean, olderBoundaryChanged?: boolean]
>('chatState/scrollbackGapPageSettled');

/**
 * An `aroundIndex` seek fetch settled. Clears `fetchingHistorySeek` and — on
 * success — persists BOTH continuation cursors minted by the landing page
 * (backward `nextToken`, forward `prevToken`), so subsequent walks continue
 * in either direction from the landing without re-seeking. `unsupported`
 * latches `historySeekUnsupported` (daemon predates `aroundIndex`).
 */
export const scrollbackSeekSettled = createAction<
  [
    agentId: string,
    tokens: {
      nextToken: string | null;
      prevToken: string | null;
      /** Oldest loaded row the backward `nextToken` continues below. */
      olderAnchorId?: string | null;
    },
    unsupported?: boolean,
  ]
>('chatState/scrollbackSeekSettled');

/** Release an interrupted seek without overwriting a reconnect's cursors. */
export const scrollbackSeekReleased = createAction<[agentId: string]>(
  'chatState/scrollbackSeekReleased',
);

/** Latch daemon capability without settling another request's active window. */
export const historySeekUnsupportedDetected = createAction<[agentId: string]>(
  'chatState/historySeekUnsupportedDetected',
);

/**
 * Drop the agent's scrollback continuation state (both cursors + fetching
 * flags). Dispatched by the scrollback saga whenever the history segment is
 * cleared out from under the walk (session removal, explicit segment clear,
 * §7.1 `resumed: false` rehydration).
 */
export const scrollbackContinuationReset = createAction<[agentId: string]>(
  'chatState/scrollbackContinuationReset',
);

// --- Lazy block hydration (§5.5 slim projection → agent.getMessageBlock) ---

/**
 * Saga trigger + single-flight marker: the user expanded a truncated tool row
 * or asked for a truncated image's original. The reducer records `loading`
 * under `{messageId}|{blockId}` (deduping concurrent expands — the saga
 * ignores triggers whose entry is already loading/loaded), then the
 * chat-read saga fetches via `agent.getMessageBlock`.
 */
export const messageBlockHydrationRequested = createAction<
  [agentId: string, messageId: string, blockId: string]
>('chatState/messageBlockHydrationRequested');

/**
 * The block arrived: cache it for rendering (bounded, oldest evicted).
 * `truncation` is set when a capped read served it cut (§5.5).
 */
export const messageBlockHydrated = createAction<
  [
    agentId: string,
    messageId: string,
    blockId: string,
    block: ContentBlock,
    truncation?: HydratedBlockTruncation,
  ]
>('chatState/messageBlockHydrated');

/** The fetch failed: record the error so the next expand can retry. */
export const messageBlockHydrationFailed = createAction<
  [agentId: string, messageId: string, blockId: string, error: string]
>('chatState/messageBlockHydrationFailed');

// --- Send message saga trigger (no reducer state change) ---

/** Trigger the send-message saga. Dispatched from ChatPanel after DOM serialization. */
export const sendMessage = createAction(
  'chatState/sendMessage',
  (agentId: string, payload: SendMessagePayload & { wsId: string }) => ({ agentId, payload }),
);

/** Snapshot bulk queue actions remain compatibility callers while row mutations use agentQueue. */
export const sendQueuedMessagesNowRequested = createAsyncAction<
  [agentId: string, wsId: string, messageIds: string[]],
  QueuedMessageSendOutcome
>('chatState/sendQueuedMessagesNow', 'chatState/sendQueuedMessagesNowRequested');

export const clearQueuedMessagesRequested = createAsyncAction<
  [agentId: string, wsId: string, messageIds: string[]],
  void
>('chatState/clearQueuedMessages', 'chatState/clearQueuedMessagesRequested');

// ============================================================================
// Reducer
// ============================================================================

export const chatStateReducer = createReducer<ChatStateSlice>(initialState);
chatStateReducer.with(chatInitialized, (state, { payload: [agentId, data] }) =>
  updateAgent(state, agentId, {
    agentId,
    error: null,
    failureCorrelation: undefined,
    lastAttemptedMessage: data.lastAttemptedMessage,
  }),
);
chatStateReducer.with(chatInitFailed, (state, { payload: [agentId, error] }) =>
  updateAgent(state, agentId, {
    error,
    failureCorrelation: undefined,
    modelUnavailable: null,
    quotaExceeded: null,
  }),
);
chatStateReducer.with(chatSendStarted, (state, { payload: { agentId, timestamp } }) =>
  updateAgent(state, agentId, {
    error: null,
    failureCorrelation: undefined,
    modelUnavailable: null,
    quotaExceeded: null,
    streamingStartTime: timestamp,
    lastMessageTime: timestamp,
    lastChunkTime: null,
    receivedFirstChunk: false,
    statusEvents: [],
  }),
);
chatStateReducer.with(
  chatLastAttemptedMessageSet,
  (state, { payload: [agentId, lastAttemptedMessage] }) =>
    updateAgent(state, agentId, {
      lastAttemptedMessage,
      attemptGeneration: (getAgent(state, agentId).attemptGeneration ?? 0) + 1,
    }),
);
chatStateReducer.with(chatQueuedSendStarted, (state, { payload: [agentId] }) =>
  state.byAgentId[agentId] ? state : updateAgent(state, agentId, { agentId }),
);

/** Resolve an enqueue acknowledgement only against its exact processed turn. */
function isProcessedEntry(agent: ChatAgentState, messageId: string, turnId: string) {
  const processed = agent.processedQueuedTurn;
  return processed?.messages
    ? processed.entryTurns?.[messageId] === turnId ||
        getItem(processed.messages, messageId)?.turnId === turnId
    : processed?.turnId === turnId;
}

function acknowledgedProcessedAttempt(
  agent: ChatAgentState,
  messageId: string,
  turnId: string,
  record: LastAttemptedMessage,
) {
  const processed = agent.processedQueuedTurn;
  if (
    !processed ||
    !isProcessedEntry(agent, messageId, turnId) ||
    processed.attemptGeneration !== (agent.attemptGeneration ?? 0)
  )
    return undefined;
  // Only entries captured at admission outrank a canonical ACK. Legacy snapshots
  // have no mutation revision and cannot establish a newer payload.
  return processed.messages
    ? (processed.record ?? buildProcessedRecordedAttempt(getItems(processed.messages), record))
    : record;
}

chatStateReducer.with(
  chatQueuedRetryRecordSet,
  (state, { payload: [agentId, messageId, record, turnId, onlyIfProcessed] }) => {
    const agent = getAgent(state, agentId);
    const processed = acknowledgedProcessedAttempt(agent, messageId, turnId, record);
    if (processed && agent.processedQueuedTurn)
      return updateAgent(state, agentId, {
        lastAttemptedMessage: processed,
        attemptGeneration: agent.processedQueuedTurn.attemptGeneration,
        processedQueuedTurn: { ...agent.processedQueuedTurn, record: processed },
      });
    if (onlyIfProcessed || isProcessedEntry(agent, messageId, turnId)) return state;
    return updateAgent(state, agentId, {
      agentId,
      queuedRetryRecords: parkRetryRecord(agent, messageId, record, turnId),
    });
  },
);
chatStateReducer.with(
  chatQueuedRetryRecordParked,
  (
    state,
    {
      payload: [
        agentId,
        messageId,
        record,
        turnId,
        canonicalRecord,
        onlyIfProcessed,
        attemptGenerationAtSend,
      ],
    },
  ) => {
    const agent = getAgent(state, agentId);
    const processed = acknowledgedProcessedAttempt(
      agent,
      messageId,
      turnId,
      canonicalRecord ?? record,
    );
    if (processed && agent.processedQueuedTurn)
      return updateAgent(state, agentId, {
        lastAttemptedMessage: processed,
        attemptGeneration: agent.processedQueuedTurn.attemptGeneration,
        processedQueuedTurn: { ...agent.processedQueuedTurn, record: processed },
      });
    if (isProcessedEntry(agent, messageId, turnId)) return state;
    return updateAgent(state, agentId, {
      agentId,
      queuedRetryRecords:
        canonicalRecord === null || onlyIfProcessed
          ? agent.queuedRetryRecords
          : parkRetryRecord(agent, messageId, canonicalRecord ?? record, turnId),
      // Clear only the exact optimistic attempt belonging to this auto-queued send.
      lastAttemptedMessage: (
        attemptGenerationAtSend === undefined
          ? agent.lastAttemptedMessage === record
          : (agent.attemptGeneration ?? 0) === attemptGenerationAtSend
      )
        ? null
        : agent.lastAttemptedMessage,
    });
  },
);
chatStateReducer.with(
  chatQueuedRetryRecordUpdated,
  (state, { payload: [agentId, messageId, text] }) => {
    const agent = state.byAgentId[agentId];
    const parked = agent?.queuedRetryRecords[messageId];
    if (!parked) return state;
    return updateAgent(state, agentId, {
      queuedRetryRecords: {
        ...agent.queuedRetryRecords,
        [messageId]: { ...parked, record: { ...parked.record, text } },
      },
    });
  },
);
chatStateReducer.with(chatQueuedRetryRecordsCleared, (state, { payload: [agentId] }) => {
  const agent = state.byAgentId[agentId];
  if (!agent || Object.keys(agent.queuedRetryRecords).length === 0) return state;
  return updateAgent(state, agentId, { queuedRetryRecords: {} });
});
chatStateReducer.with(replaceAgentQueue, (state, { payload: [agentId, messages] }) =>
  reduceQueueContentSync(state, agentId, messages),
);
chatStateReducer.with(
  removeQueuedMessageFromAgentQueue,
  (state, { payload: [agentId, messageId] }) =>
    reduceQueuedRecordRemoved(state, agentId, messageId),
);
chatStateReducer.with(
  chatQueueProcessingReceived,
  (state, { payload: [agentId, turnId, messages] }) =>
    reduceQueueProcessing(state, agentId, turnId, messages),
);
chatStateReducer.with(
  chatSendFailed,
  (state, { payload: [agentId, error, turnId, failureCorrelation, quotaExceeded] }) => {
    // monorepo#1057: when the failure names a turn whose record is still
    // PARKED (e.g. an agent.retry redrive that failed again — its requeued
    // entry has a new id, so no processing event promoted it under this
    // client's key), pair the banner with the exact record.
    // An already-promoted or unknown turnId leaves the slot untouched —
    // `lastAttemptedMessage` already holds the right payload (or none).
    const agent = state.byAgentId[agentId];
    const key = agent ? findParkedRecordKey(agent, turnId) : null;
    if (agent && key !== null) {
      const remaining = { ...agent.queuedRetryRecords };
      delete remaining[key];
      return updateAgent(state, agentId, {
        streamingStartTime: null,
        error,
        failureCorrelation,
        modelUnavailable: null,
        quotaExceeded: quotaExceeded ?? null,
        lastAttemptedMessage: agent.queuedRetryRecords[key].record,
        queuedRetryRecords: remaining,
      });
    }
    return updateAgent(state, agentId, {
      streamingStartTime: null,
      error,
      failureCorrelation,
      modelUnavailable: null,
      quotaExceeded: quotaExceeded ?? null,
    });
  },
);
chatStateReducer.with(chatInterrupted, (state, { payload: [agentId] }) =>
  updateAgent(state, agentId, {
    streamingStartTime: null,
  }),
);
chatStateReducer.with(chatModelUnavailableCleared, (state, { payload: [agentId] }) =>
  updateAgent(state, agentId, { modelUnavailable: null }),
);
// `quotaExceeded` (#4455) only qualifies a non-null `error` — it is set by the
// same chatSendFailed that sets the error — so every recovery path that clears
// the error (enqueue-success in chat-send-saga, the daemon-side redrive status
// edge in the events bridge, the agent.retry toast) must drop it too, or
// StreamingStatus keeps offering the provider buttons over the replacement
// turn. Failed-turn idle reconciliation never dispatches this, so the banner
// still survives a reload/reconcile like `modelUnavailable` does.
chatStateReducer.with(chatErrorCleared, (state, { payload: [agentId] }) =>
  updateAgent(state, agentId, { error: null, failureCorrelation: undefined, quotaExceeded: null }),
);
chatStateReducer.with(chatTurnEnded, (state, { payload: [agentId, interrupted] }) =>
  (state.byAgentId[agentId]?.lastTurnInterrupted ?? false) === interrupted
    ? state
    : updateAgent(state, agentId, { lastTurnInterrupted: interrupted }),
);
chatStateReducer.with(chatStopInitiated, (state, { payload: [agentId] }) =>
  updateAgent(state, agentId, { isInterrupting: true }),
);
chatStateReducer.with(chatStopCompleted, (state, { payload: [agentId] }) =>
  updateAgent(state, agentId, {
    isInterrupting: false,
    streamingStartTime: null,
  }),
);
chatStateReducer.with(chatReset, (state, { payload: [agentId] }) =>
  setAgent(state, agentId, { ...emptyChatAgentState }),
);
chatStateReducer.with(chatStreamingReconciled, (state, { payload: { agentId, timestamp } }) => {
  const agent = getAgent(state, agentId);
  // Only update the streamingStartTime (isProcessing/isStreaming are on agent-session now)
  if (!agent.streamingStartTime) {
    return updateAgent(state, agentId, {
      streamingStartTime: timestamp,
    });
  }
  return state;
});
chatStateReducer.with(agentStreamUpdateReceived, (state, { payload: [payload] }) =>
  reduceAgentStreamUpdate(state, payload),
);
chatStateReducer.with(
  streamActivityReceived,
  (state, { payload: [agentId, isStreamActivity, timestamp] }) =>
    reduceChunkReceived(state, agentId, isStreamActivity, timestamp),
);
chatStateReducer.with(streamCompleted, (state, { payload: [agentId, data] }) =>
  updateAgent(state, agentId, {
    streamingStartTime: null,
    lastChunkTime: null,
    receivedFirstChunk: false,
    statusEvents: [],
    lastAttemptedMessage: data.lastAttemptedMessage,
    modelUnavailable: data.modelUnavailable,
  }),
);
chatStateReducer.with(
  streamStatusReceived,
  (state, { payload: [agentId, statusEvent, resetFirstChunk] }) => {
    const agent = getAgent(state, agentId);
    return updateAgent(state, agentId, {
      statusEvents: [...agent.statusEvents, sanitizeStatusEvent(statusEvent)],
      receivedFirstChunk: resetFirstChunk ? false : agent.receivedFirstChunk,
    });
  },
);
chatStateReducer.with(chatStatusEventsHydrated, (state, { payload: [agentId, statusEvents] }) =>
  updateAgent(state, agentId, {
    agentId,
    statusEvents,
  }),
);
chatStateReducer.with(streamTimedOut, (state, { payload: [agentId] }) =>
  updateAgent(state, agentId, {
    streamingStartTime: null,
    error: m.chat_state_timeout_error(),
    failureCorrelation: undefined,
  }),
);
chatStateReducer.with(chatRebindStarted, (state, { payload: [agentId] }) =>
  updateAgent(state, agentId, { isRebinding: true }),
);
chatStateReducer.with(chatRebindEnded, (state, { payload: [agentId] }) =>
  updateAgent(state, agentId, { isRebinding: false }),
);
chatStateReducer.with(chatTrackedWorkspaceSet, (state, { payload: [agentId, trackedWsId] }) =>
  updateAgent(state, agentId, { trackedWorkspaceId: trackedWsId }),
);
chatStateReducer.with(transcriptHydrationStarted, (state, { payload: [agentId] }) =>
  updateAgent(state, agentId, { agentId, transcriptHydration: 'loading' }),
);
chatStateReducer.with(transcriptHydrationSettled, (state, { payload: [agentId] }) => {
  return updateAgent(state, agentId, {
    agentId,
    transcriptHydration: 'settled',
    transcriptHydratedOnce: true,
  });
});
chatStateReducer.with(transcriptHydrationFailed, (state, { payload: [agentId] }) =>
  updateAgent(state, agentId, { agentId, transcriptHydration: 'error' }),
);
chatStateReducer.with(chatInitialHistoryProgressed, (state, { payload: [agentId, progress] }) =>
  updateAgent(state, agentId, {
    initialHistory: progress,
    initialHistoryPending: !progress.complete,
  }),
);
chatStateReducer.with(
  chatTranscriptSnapshotApplied,
  (state, { payload: [agentId, meta, replayed] }) => {
    const agent = getAgent(state, agentId);
    return updateAgent(state, agentId, {
      agentId,
      initialHistory: meta.initialHistory,
      initialHistoryPending: meta.initialHistory?.complete === false,
      transcriptSnapshot: {
        ...meta,
        ...(replayed ? { replayed } : {}),
        seq: (agent.transcriptSnapshot?.seq ?? 0) + 1,
      },
      // A snapshot from the CURRENT subscription is exactly what the
      // switch-back reveal gate waits for — reveal the transcript.
      awaitingSwitchBackSnapshot: false,
      // Replaying a locally retained snapshot is only a hydration signal:
      // its original discard/cursors must not restart an existing walk.
      ...(!replayed ? { scrollbackOlderBlocked: false, scrollbackGapBlocked: false } : {}),
      ...(!agent.scrollbackWalkStarted && meta.resumed !== true && meta.nextToken !== undefined
        ? {
            scrollbackOlderToken: meta.nextToken,
            scrollbackOlderTokenAnchorId: meta.oldestMessageId ?? null,
          }
        : {}),
      // §7.1 `resumed: false` discard: the retained transcript (history
      // segment included) is dropped, so the whole scrollback walk resets
      // ATOMICALLY with the snapshot — stranded fetching flags from a wire
      // call that died with the socket would otherwise freeze the spacer
      // reconcile and suppress every walk driver forever. The epoch bump
      // invalidates workers still awaiting their wire call: a page resolving
      // after the discard must not recreate a segment or persist a cursor
      // minted against the discarded transcript. The saga's
      // `clearHistorySegment` chain still runs (and is idempotent here);
      // the `historySeekUnsupported` latch is a daemon capability, not walk
      // state, and survives.
      ...(!replayed && meta.resumed === false
        ? {
            fetchingOlderHistory: false,
            fetchingGapFill: false,
            fetchingHistorySeek: false,
            scrollbackWalkStarted: false,
            scrollbackOlderToken: meta.nextToken ?? null,
            scrollbackOlderTokenAnchorId: meta.oldestMessageId ?? null,
            scrollbackGapToken: null,
            scrollbackDiscardEpoch: agent.scrollbackDiscardEpoch + 1,
          }
        : {}),
    });
  },
);
chatStateReducer.with(
  messageBlockHydrationRequested,
  (state, { payload: [agentId, messageId, blockId] }) => {
    const agent = getAgent(state, agentId);
    const key = hydratedBlockKey(messageId, blockId);
    const existing = agent.hydratedBlocks?.[key];
    // Single-flight + read-through cache: an in-flight or already-loaded
    // entry ignores the re-request; only absent or errored entries start a
    // fresh fetch (the saga keys off the same predicate).
    if (existing && existing.status !== 'error') return state;
    return updateAgent(state, agentId, {
      agentId,
      hydratedBlocks: setHydratedBlock(agent, key, { status: 'loading' }),
    });
  },
);
chatStateReducer.with(
  messageBlockHydrated,
  (state, { payload: [agentId, messageId, blockId, block, truncation] }) => {
    const agent = getAgent(state, agentId);
    const key = hydratedBlockKey(messageId, blockId);
    return updateAgent(state, agentId, {
      agentId,
      hydratedBlocks: setHydratedBlock(agent, key, {
        status: 'loaded',
        block,
        ...(truncation ? { truncation } : {}),
      }),
    });
  },
);
chatStateReducer.with(
  messageBlockHydrationFailed,
  (state, { payload: [agentId, messageId, blockId, error] }) => {
    const agent = getAgent(state, agentId);
    const key = hydratedBlockKey(messageId, blockId);
    return updateAgent(state, agentId, {
      agentId,
      hydratedBlocks: setHydratedBlock(agent, key, { status: 'error', error }),
    });
  },
);
chatStateReducer.with(chatLiveStreamPhaseChanged, (state, { payload: [agentId, phase] }) => {
  if (phase === null && !state.byAgentId[agentId]) return state;
  // Phase null = subscription closed (teardown reset): the snapshot metadata
  // belongs to that subscription, so drop it — a reopen's hydration must wait
  // for the NEW subscription's snapshot, not settle on the stale one (whose
  // truncated flag may no longer describe the conversation). The switch-back
  // reveal gate clears too: with no open/opening subscription there is no
  // snapshot to wait for, and a background panel whose subscription closed
  // stays on its retained transcript.
  if (phase === null) {
    return updateAgent(state, agentId, {
      agentId,
      liveStreamPhase: null,
      initialHistory: undefined,
      initialHistoryPending: false,
      transcriptSnapshot: undefined,
      awaitingSwitchBackSnapshot: false,
    });
  }
  return updateAgent(state, agentId, {
    agentId,
    liveStreamPhase: phase,
    ...(phase === 'connecting' || phase === 'resyncing'
      ? {
          initialHistoryPending: true,
          initialHistory: undefined,
          transcriptSnapshot: undefined,
        }
      : {}),
  });
});
// Switch-back transcript reveal gate: armed SYNCHRONOUSLY with the view
// switch (same dispatch that triggers the subscribe saga's subscription
// swap), so no frame can paint the retained stale transcript before the
// reopening subscription's fresh seq-0 snapshot lands. Arms only for a
// conversation that hydrated at least once (the first-hydration path keeps
// its existing skeleton logic) and holds no snapshot from a current
// subscription (an already-open live subscription keeps rendering). Never
// materializes chat state for an agent whose chat was never opened.
chatStateReducer.with(markAgentAsViewed, (state, { payload: [agentId] }) => {
  const agent = state.byAgentId[agentId];
  if (!agent) return state;
  if (agent.transcriptHydratedOnce !== true) return state;
  if (agent.transcriptSnapshot !== undefined) return state;
  if (agent.awaitingSwitchBackSnapshot === true) return state;
  return updateAgent(state, agentId, { awaitingSwitchBackSnapshot: true });
});
chatStateReducer.with(chatSwitchBackRevealTimedOut, (state, { payload: [agentId] }) => {
  const agent = state.byAgentId[agentId];
  if (agent?.awaitingSwitchBackSnapshot !== true) return state;
  return updateAgent(state, agentId, { awaitingSwitchBackSnapshot: false });
});
chatStateReducer.with(eventReceived, (state, { payload: [, event] }) => {
  if (event.type !== 'agent:idle') return state;
  const data: unknown = event.data;
  if (!isRecord(data)) return state;
  // PROTOCOL.md: agent:idle always carries data.agentId.
  const agentId = data.agentId;
  if (typeof agentId !== 'string' || agentId.length === 0) return state;
  return reduceAgentIdleReconcile(state, agentId, event.timestamp);
});
chatStateReducer.with(scrollbackFetchStarted, (state, { payload: [agentId, direction] }) =>
  updateAgent(state, agentId, {
    agentId,
    scrollbackWalkStarted: true,
    ...(direction === 'older'
      ? { fetchingOlderHistory: true }
      : direction === 'gap'
        ? { fetchingGapFill: true }
        : {
            fetchingHistorySeek: true,
            fetchingOlderHistory: false,
            fetchingGapFill: false,
            // Every seek owns a new window; late pages from the prior
            // window must not merge or overwrite its continuation cursors.
            scrollbackDiscardEpoch: getAgent(state, agentId).scrollbackDiscardEpoch + 1,
          }),
  }),
);
chatStateReducer.with(
  scrollbackOlderPageSettled,
  (state, { payload: [agentId, nextToken, blocked, anchorId, gapBoundaryChanged] }) =>
    updateAgent(state, agentId, {
      agentId,
      fetchingOlderHistory: false,
      scrollbackOlderToken: nextToken,
      scrollbackOlderTokenAnchorId: nextToken === null ? null : (anchorId ?? null),
      scrollbackWalkStarted: true,
      scrollbackOlderBlocked: blocked === true,
      scrollbackGapToken: null,
      ...(gapBoundaryChanged ? { scrollbackGapBlocked: false } : {}),
    }),
);
chatStateReducer.with(
  scrollbackGapPageSettled,
  (state, { payload: [agentId, prevToken, blocked, olderBoundaryChanged] }) =>
    updateAgent(state, agentId, {
      agentId,
      fetchingGapFill: false,
      scrollbackGapToken: prevToken,
      scrollbackWalkStarted: true,
      scrollbackGapBlocked: blocked === true,
      scrollbackOlderToken: null,
      scrollbackOlderTokenAnchorId: null,
      ...(olderBoundaryChanged ? { scrollbackOlderBlocked: false } : {}),
    }),
);
chatStateReducer.with(scrollbackSeekSettled, (state, { payload: [agentId, tokens, unsupported] }) =>
  updateAgent(state, agentId, {
    agentId,
    fetchingHistorySeek: false,
    scrollbackOlderBlocked: false,
    scrollbackGapBlocked: false,
    scrollbackOlderToken: tokens.nextToken,
    scrollbackOlderTokenAnchorId: tokens.nextToken === null ? null : (tokens.olderAnchorId ?? null),
    scrollbackWalkStarted: true,
    scrollbackGapToken: tokens.prevToken,
    ...(unsupported ? { historySeekUnsupported: true } : {}),
  }),
);
chatStateReducer.with(scrollbackSeekReleased, (state, { payload: [agentId] }) =>
  updateAgent(state, agentId, { fetchingHistorySeek: false }),
);
chatStateReducer.with(historySeekUnsupportedDetected, (state, { payload: [agentId] }) =>
  updateAgent(state, agentId, { historySeekUnsupported: true }),
);
chatStateReducer.with(
  previousUserMessageLoadRequested,
  (state, { payload: [, agentId, requestId, currentMessageId] }) =>
    updateAgent(state, agentId, {
      agentId,
      previousUserMessageLoad: { requestId, currentMessageId, status: 'loading' },
    }),
);
chatStateReducer.with(
  previousUserMessageLoadSettled,
  (state, { payload: [agentId, requestId, outcome, targetId] }) => {
    const agent = state.byAgentId[agentId];
    const load = agent?.previousUserMessageLoad;
    if (!load || load.requestId !== requestId || load.status !== 'loading') return state;
    return updateAgent(state, agentId, {
      previousUserMessageLoad: {
        requestId,
        currentMessageId: load.currentMessageId,
        status: outcome,
        ...(outcome === 'found' && targetId ? { targetId } : {}),
        epoch: agent.scrollbackDiscardEpoch,
      },
    });
  },
);
chatStateReducer.with(
  previousUserMessageLoadConsumed,
  (state, { payload: [agentId, requestId] }) => {
    const load = state.byAgentId[agentId]?.previousUserMessageLoad;
    if (!load || load.requestId !== requestId || load.status === 'loading' || load.consumed) {
      return state;
    }
    return updateAgent(state, agentId, { previousUserMessageLoad: { ...load, consumed: true } });
  },
);
chatStateReducer.with(
  previousUserMessageLoadReleased,
  (state, { payload: [agentId, requestId] }) => {
    const agent = state.byAgentId[agentId];
    if (agent?.previousUserMessageLoad?.requestId !== requestId) return state;
    const { previousUserMessageLoad: _released, ...rest } = agent;
    return setAgent(state, agentId, rest);
  },
);
chatStateReducer.with(scrollbackContinuationReset, (state, { payload: [agentId] }) => {
  const agent = state.byAgentId[agentId];
  if (!agent) return state;
  if (
    !agent.scrollbackWalkStarted &&
    !agent.scrollbackOlderBlocked &&
    !agent.scrollbackGapBlocked &&
    !agent.fetchingOlderHistory &&
    !agent.fetchingGapFill &&
    !agent.fetchingHistorySeek &&
    agent.scrollbackOlderToken === null &&
    agent.scrollbackGapToken === null
  ) {
    return state;
  }
  return updateAgent(state, agentId, {
    scrollbackWalkStarted: false,
    scrollbackOlderBlocked: false,
    scrollbackGapBlocked: false,
    fetchingOlderHistory: false,
    fetchingGapFill: false,
    fetchingHistorySeek: false,
    scrollbackOlderToken: null,
    scrollbackOlderTokenAnchorId: null,
    scrollbackGapToken: null,
    // The window was dropped (e.g. the reader returned to the tail): a page
    // or seek landing still in flight belongs to it and must not land.
    ...(agent.fetchingOlderHistory || agent.fetchingGapFill || agent.fetchingHistorySeek
      ? { scrollbackDiscardEpoch: agent.scrollbackDiscardEpoch + 1 }
      : {}),
  });
});
chatStateReducer.with(
  pendingQuestionRecoveryRequested,
  (state, { payload: [agentId, messageId] }) => {
    const existing = getAgent(state, agentId).pendingQuestionRecovery;
    if (existing?.messageId === messageId) return state;
    return updateAgent(state, agentId, {
      agentId,
      pendingQuestionRecovery: { messageId, status: 'loading' },
    });
  },
);
chatStateReducer.with(
  pendingQuestionRecoverySettled,
  (state, { payload: [agentId, messageId, outcome, questions] }) => {
    const existing = state.byAgentId[agentId]?.pendingQuestionRecovery;
    if (existing?.messageId !== messageId) return state;
    return updateAgent(state, agentId, {
      pendingQuestionRecovery:
        outcome === 'cancelled'
          ? undefined
          : {
              messageId,
              status: outcome,
              ...(outcome === 'found' ? { questions: questions ?? [] } : {}),
            },
    });
  },
);
chatStateReducer.with(pendingQuestionRecoveryCleared, (state, { payload: [agentId] }) => {
  const agent = state.byAgentId[agentId];
  if (!agent?.pendingQuestionRecovery) return state;
  return updateAgent(state, agentId, { pendingQuestionRecovery: undefined });
});
chatStateReducer.with(
  pendingProposalRecoveryRequested,
  (state, { payload: [agentId, messageId] }) => {
    const existing = getAgent(state, agentId).pendingProposalRecovery;
    if (existing?.[messageId]) return state;
    return updateAgent(state, agentId, {
      agentId,
      pendingProposalRecovery: { ...existing, [messageId]: { status: 'loading' } },
    });
  },
);
chatStateReducer.with(
  pendingProposalRecoverySettled,
  (state, { payload: [agentId, messageId, outcome, proposals] }) => {
    const existing = state.byAgentId[agentId]?.pendingProposalRecovery;
    if (!existing?.[messageId]) return state;
    if (outcome === 'cancelled') {
      const { [messageId]: _dropped, ...rest } = existing;
      return updateAgent(state, agentId, { pendingProposalRecovery: rest });
    }
    return updateAgent(state, agentId, {
      pendingProposalRecovery: {
        ...existing,
        [messageId]: {
          status: outcome,
          ...(outcome === 'found' ? { proposals: proposals ?? [] } : {}),
        },
      },
    });
  },
);
chatStateReducer.with(
  pendingProposalRecoveryPruned,
  (state, { payload: [agentId, keepMessageIds] }) => {
    const existing = state.byAgentId[agentId]?.pendingProposalRecovery;
    if (!existing) return state;
    const keep = new Set(keepMessageIds);
    const entries = Object.entries(existing).filter(([messageId]) => keep.has(messageId));
    if (entries.length === Object.keys(existing).length) return state;
    return updateAgent(state, agentId, {
      pendingProposalRecovery: entries.length > 0 ? Object.fromEntries(entries) : undefined,
    });
  },
);
chatStateReducer.with(workspaceDeleted, (state, { payload: [, agentIds] }) => {
  if (agentIds.length === 0) return state;
  let changed = false;
  const byAgentId: Record<string, ChatAgentState> = { ...state.byAgentId };
  for (const agentId of agentIds) {
    if (agentId in byAgentId) {
      delete byAgentId[agentId];
      changed = true;
    }
  }
  return changed ? { ...state, byAgentId } : state;
});

// Keep local delivery provenance without advancing the provider-turn retry generation.
chatStateReducer.with(pendingSubmissionSettled, (state, { payload: [scope, id, outcome] }) => {
  const current = getAgent(state, scope.agentId);
  const attempt = current.lastAttemptedMessage;
  const prior = attempt?.submission;
  if (!prior || prior.reference.id !== id || !sameSubmissionScope(prior.reference.scope, scope))
    return state;
  return updateAgent(state, scope.agentId, {
    lastAttemptedMessage: { ...attempt, submission: { ...prior, outcome } },
    attemptGeneration: current.attemptGeneration,
  });
});
