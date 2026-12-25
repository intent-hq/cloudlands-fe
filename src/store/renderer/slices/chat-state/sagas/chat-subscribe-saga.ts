import { getItems } from '@themislib/themis/utils/collections/collection-utils';
import { observeSubmissionTranscript } from '$features/agent/submission-evidence';
import { selectCondensedTimelineSupported } from '../../principal/principal-selectors';
import { selectCondensedConversation } from '../../user-preferences/user-preferences-selectors';
import {
  setCondensedConversation,
  toggleCondensedConversation,
} from '../../user-preferences/user-preferences-slice';
import {
  condensedTimelineCleared,
  condensedTimelineStreamEventApplied,
} from '../../condensed-timeline/condensed-timeline-slice';
import { selectCondensedTimelineAgentState } from '../../condensed-timeline/condensed-timeline-selectors';
/**
 * Chat subscribe saga — feeds the STANDING `chat.subscribe` transcript
 * (PROTOCOL §7.1) into the agent-session slice so ChatPanel renders from the
 * live-reconciled stream, sibling to `chat-read-saga.ts`.
 *
 * `chatSubscribeSaga()` observes the concrete subscription lifecycle actions:
 *  - `initializeChatRequested` opens one standing subscription for that agent
 *    (deduped per agent id; skipped while a soft-hidden deletion is pending).
 *  - `retainedChatTranscriptsSet` reference-counts the exact child-agent set
 *    shown by mounted subscription lists. First coverage loads the AgentLite
 *    shell through the existing read saga and opens the standing transcript;
 *    final release closes it unless a normal agent panel still owns it.
 *  - `markAgentAsViewed` swaps subscriptions on agent switch: it closes every
 *    other agent's subscription and (re)opens the viewed agent's when its
 *    session exists — so switching chats never leaks registrations. The swap
 *    is realm-scoped (monorepo#1421): chief-workspace subscriptions (entry
 *    wsId / session workspaceId === CHIEF_WORKSPACE_ID) and ordinary
 *    workspace subscriptions never close each other, because the Chief panel
 *    is a standing sidebar surface that stays open — and must keep rendering
 *    live — while the user views workspace chats (and vice versa). Viewing a
 *    chief thread still closes other chief threads' subscriptions. The
 *    swap's sweep spares same-realm agents holding a chat interest lease
 *    (chat-interest-leases.ts, monorepo#3295): a mounted ChatPanel instance
 *    acquires its lease synchronously at the top of onMount and an
 *    in-flight chat-read hydration holds one for the duration of its
 *    bounded snapshot wait, so a sweep can never close a registration a
 *    live consumer is waiting on. Leases replaced the heuristic spare
 *    conditions (hydration `loading`, still-acquiring slot, open panel tab)
 *    that were defeated one flush-ordering race at a time — the
 *    #2864/#2917/#3073/#3185/#3295 strand family: each heuristic inferred
 *    "still needed" from state that lagged the consumer's existence (the
 *    read saga defers its loading flag by at least one microtask, chat
 *    state survives workspace switches so flags go stale, and an
 *    installed-but-not-yet-emitted reopen looks closable). The spare
 *    defers the close, it never cancels it: each spared agent is recorded
 *    and the deferred close runs when its LAST lease releases
 *    (watchLeaseReleases) — a destroyed panel releases in onDestroy and a
 *    settled, failed, or CANCELLED hydration releases in its finally, so
 *    the subscription cannot leak even when no settle/fail action follows.
 *  - `transcriptHydrationSettled` re-applies the entry's last reconciled
 *    transcript: a slower chat-read hydrate whose pages predate a finalize
 *    would otherwise clobber the finalized row this stream already delivered
 *    (monorepo#1161).
 *  - `refreshChatTranscriptRequested` while hydration sits in `error` (the
 *    retry surface) replays what the registration holds — a deferred
 *    pre-session snapshot or the last reconciled snapshot — or force-cycles
 *    the registration for a fresh seq-0 snapshot, so a manual retry can heal
 *    a subscription that will never re-emit on its own.
 *  - `chatTranscriptSnapshotRerequested` is the same escalation gated on
 *    hydration `loading`: the chat-read saga's bounded wait timed out a
 *    window and re-requests the snapshot before failing the load
 *    (monorepo#2692).
 *  - `clearCurrentlyViewedAgent` (chat close / panel destroy) closes all
 *    non-chief subscriptions — but only when the clear actually applied (no
 *    agent remains viewed after the reducer). A background panel's trailing
 *    scoped clear is ignored by the reducer, so the viewed agent's
 *    subscription survives (monorepo#1215). An applied clear still spares
 *    leased agents (the same lease-based spare as the swap's): on a
 *    same-agent ChatPanel remount the new instance re-initializes (deduped
 *    against the standing subscription) before the old instance's trailing
 *    clear lands, and closing the subscription then would drop the snapshot
 *    meta and strand that hydration (monorepo#2864) — the remounted panel's
 *    lease (and its in-flight hydration's) spares it, whatever the
 *    hydration flag or acquisition state reads (monorepo#3185). Each spared
 *    agent's deferred close runs at its LAST lease release when nothing
 *    keeps it (not re-viewed, no session-level keep) — the spare defers the
 *    teardown, it never cancels it. A clear scoped to a
 *    chief-workspace agent instead closes exactly that subscription,
 *    regardless of which agent remains viewed: the swap exempts chief
 *    subscriptions, so the Chief panel's own destroy (collapse /
 *    thread-switch remount) is their only viewed-lifecycle teardown — and
 *    the chat area's viewed state says nothing about the chief panel.
 *  - `removeSession` (agent-deletion soft-hide), `workspaceDeleted`,
 *    `removeWorkspaceSessions`, and `clearAllSessions` tear down the affected
 *    subscriptions so a deleted agent's stream can never resurrect its state.
 *
 * Each emitted `ChatTranscript` (the seq-0 snapshot reduced with every block
 * delta by `ChatTranscriptReconciler`) is merged into the store via
 * `replaceMessages`: the transcript is canonical for every message it covers,
 * while store-only rows absent from it — the optimistic user row not yet
 * echoed by the daemon, and older paged history beyond the snapshot's newest
 * page — are preserved. `deduplicateAgentMessages` collapses the optimistic
 * user row against the incoming canonical copy by `appMessageId` (PROTOCOL
 * §5.5 `userAppMessageId` lift), so an optimistic send produces exactly one
 * user row with the canonical identity, no flicker.
 *
 * Streaming flags are reconciled from `transcript.isStreaming` (the §7.1
 * snapshot activity-flag overlay / synthetic in-flight message, and the delta
 * stream's terminal `streamingComplete` frame): a rising edge sets
 * isStreaming/isProcessing, a falling edge settles turn activity. An idle
 * snapshot also settles retained activity after reconnect or HMR. A newer local
 * send remains protected until the transcript observes a new assistant identity.
 *
 * SOLE-WRITER INVARIANT: while a standing registration covers an agent (the
 * chat-subscription-registry, marked at install / cleared at close), the
 * subscription is the SOLE writer of that agent's transcript MESSAGE
 * CONTENT. The `agent:*` firehose path keeps accumulating but omits content
 * blocks from its dispatches (`dispatchStreamUpdate`; re-checked at apply
 * time in `agent-stream-saga`), retaining only flag/metadata bookkeeping —
 * so neither a mid-turn `agent:tool:call` tick nor the terminal
 * `agent:stream:end` `complete` can clobber the reconciled transcript. For
 * UNCOVERED agents (background/unviewed) the firehose remains the transcript
 * writer, and its updates merge by block identity
 * (`mergeStreamContentBlocks`, monorepo#2814) so they never delete
 * previously written blocks. The initial hydration (`chat-read-saga`) writes
 * only the persisted history.
 *
 * The root-owned saga takes each lifecycle action after reducers have applied
 * it, preserving the former post-action state-read semantics.
 */
import { buffers, channel as createChannel, type Channel, type Task } from 'redux-saga';
import {
  actionChannel,
  call,
  cancel,
  delay,
  fork,
  put,
  race,
  take,
  type SagaGenerator,
} from 'typed-redux-saga';
import type { ChatLiveStreamPhase, ChatTranscript } from '$lib/client/app-client';
import { AgentStatus, type AgentMessage, type AgentSession } from '$shared/types';
import { isAgentRunningState } from '$shared/utils/agent-runtime-state';
import { appClient } from '$lib/client';
import { store as appStore } from '$store/renderer/store';
import { readAgentSessionAfterCurrent } from '$features/agent/agent-read-service';
import { claimAgentReadOwnership } from '$features/agent/agent-read-ownership';
import { INITIAL_RETRY_DELAY_MS, SNAPSHOT_TIMEOUT_MS } from '$lib/client/live/live-chat-client';
import {
  chatLiveStreamPhaseChanged,
  chatSendStarted,
  streamStatusReceived,
  streamActivityReceived,
  chatSwitchBackRevealTimedOut,
  chatTranscriptSnapshotApplied,
  chatInitialHistoryProgressed,
  chatTranscriptSnapshotRerequested,
  initializeChatRequested,
  retainedChatTranscriptsSet,
  refreshChatTranscriptRequested,
  transcriptHydrationSettled,
} from '$store/renderer/slices/chat-state/chat-state-slice';
import {
  selectAwaitingSwitchBackSnapshot,
  selectTranscriptHydratedOnce,
  selectTranscriptHydration,
  selectInitialChatHistoryPending,
} from '$store/renderer/slices/chat-state/chat-state-selectors';
import {
  bulkUpsertSessions,
  clearAllSessions,
  patchStreamingMessage,
  removeSession,
  removeWorkspaceSessions,
  replaceMessages,
  restoreStoredSessions,
  updateSession,
} from '$store/renderer/slices/agent-session/agent-session-slice';
import { agentStreamUpdateReceived } from '$store/renderer/slices/workspace-agents/workspace-agents-stream-slice';
import { workspaceDeleted } from '$store/renderer/slices/workspace-lifecycle/workspace-lifecycle-slice';
import {
  clearCurrentlyViewedAgent,
  markAgentAsViewed,
} from '$store/renderer/slices/unread-tracking/unread-tracking-slice';
import { createLogger } from '$lib/utils/client-logger';
import { isAgentDeletionPending } from '$features/agent/utils/pending-agent-deletions';
import { CHIEF_WORKSPACE_ID } from '$shared/types/branded-ids';
import {
  clearChatSubscriptionAcquiring,
  clearStandingChatSubscription,
  markChatSubscriptionAcquiring,
  markStandingChatSubscription,
  setReplayableChatSnapshot,
} from '$features/agent/utils/chat-subscription-registry';
import { seedStreamFromSnapshot } from '$features/events/daemon-events-bridge.client';
import {
  reportStreamLifecycle,
  streamTurnCorrelation,
} from '$lib/utils/stream-lifecycle-telemetry';
import {
  hasChatInterestLease,
  onLastChatInterestLeaseReleased,
} from '$features/agent/utils/chat-interest-leases';
import {
  selectAgentMessages,
  selectAgentSession,
  selectAgentSessionProjection,
} from '$store/renderer/slices/agent-session/agent-session-selectors';
import { selectCurrentlyViewedAgentId } from '$store/renderer/slices/unread-tracking/unread-tracking-selectors';

const logger = createLogger('ChatSubscribeSaga');

interface IdleConfirmation {
  projection: ReturnType<typeof selectAgentSessionProjection.select>;
  localStart: object | undefined;
  activityVersion: number;
  phaseVersion: number;
  task?: Task;
}

interface SubscriptionEntry {
  acquisition: SubscriptionAcquisition;
  token: object;
  /** Workspace the chat was opened under (for removeWorkspaceSessions teardown). */
  wsId?: string;
  /** True once the reconciler has emitted (seq-0 snapshot applied). */
  hasEmitted: boolean;
  /** Last emitted transcript.isStreaming, for edge-triggered flag writes. */
  wasStreaming: boolean;
  /** Last reconciled transcript, re-applied on transcriptHydrationSettled. */
  lastTranscript?: ChatTranscript;
  /** Last transcript whose submission evidence actually reached a hydrated session. */
  lastObservedTranscript?: ChatTranscript;
  /** Immutable correlation/bounds evidence, cleared on stream continuity loss. */
  lastSubmissionEvidence?: string;
  /**
   * A seq-0 snapshot that arrived BEFORE the session shell existed (the
   * chat-read saga's `agents.get` was still pending), held back so its meta
   * is never recorded without its messages; replayed on the shell's upsert.
   */
  pendingSnapshot?: ChatTranscript;
  /** Invalidates pending confirmations on activity and stream continuity loss. */
  activityVersion?: number;
  phaseVersion?: number;
  idleConfirmation?: IdleConfirmation;
}

type ChatSubscriptionEvent =
  | {
      kind: 'transcript';
      agentId: string;
      token: object;
      transcript: ChatTranscript;
      replayed?: true;
    }
  | { kind: 'phase'; agentId: string; token: object; phase: ChatLiveStreamPhase };

type MaybePromise<T> = T | Promise<T>;
type AsyncUnsubscribe = () => MaybePromise<void>;

interface SubscriptionAcquisition {
  wait: () => MaybePromise<AsyncUnsubscribe | undefined>;
  cancelPending: () => void;
  dispose: () => MaybePromise<void>;
}

interface TransitionCompletion {
  promise: Promise<void>;
  resolve: () => void;
  settled: boolean;
}

type AgentTransition =
  | {
      kind: 'open';
      token: object;
      wsId?: string;
      waitFor?: TransitionCompletion[];
      completion: TransitionCompletion;
    }
  | { kind: 'close'; clearResumeAnchor?: boolean; completion: TransitionCompletion }
  | { kind: 'hydration-settled'; completion: TransitionCompletion };

interface AgentTransitionSlot {
  channel: Channel<AgentTransition>;
  pendingCount: number;
  desiredToken?: object;
  wsId?: string;
  acquisition?: SubscriptionAcquisition;
}

interface SubscriptionCoordinator {
  subscriptions: Map<string, SubscriptionEntry>;
  slots: Map<string, AgentTransitionSlot>;
  events: Channel<ChatSubscriptionEvent>;
  /** Assistant identities known before a local send; old deliveries cannot settle that send. */
  locallyStartedTurns: Map<
    string,
    {
      priorMessageIds: Set<string>;
      assistantMessageId?: string;
      userAppMessageId?: string;
      userSeq?: number;
    }
  >;
  /** One bounded reveal-gate watcher per agent (see revealGateWatcher). */
  revealGateWatchers: Map<string, Task>;
  /**
   * LAST-lease releases forwarded from the chat-interest-lease registry
   * (monorepo#3295) into the saga runtime; drained by watchLeaseReleases.
   */
  leaseReleases: Channel<string>;
  /**
   * Agents whose close was deferred because a live consumer held a chat
   * interest lease. The close can come from a viewed-agent sweep, an applied
   * or scoped clear, or the final retained-transcript owner release. Revisited
   * when the agent's LAST lease releases (watchLeaseReleases): with no other
   * retention and no re-view, the deferred close runs then instead of leaking
   * the subscription.
   */
  pendingSweepCloses: Set<string>;
  retainedTranscriptOwners: Map<string, { wsId: string; agentIds: Set<string> }>;
  retainedTranscriptAgents: Map<string, { wsId: string; ownerIds: Set<string> }>;
}

function createCompletion(): TransitionCompletion {
  let settlePromise: (value: void | PromiseLike<void>) => void = () => undefined;
  const promise = new Promise<void>((settle) => {
    settlePromise = settle;
  });
  const completion: TransitionCompletion = {
    promise,
    settled: false,
    resolve: () => {
      if (completion.settled) return;
      completion.settled = true;
      settlePromise(undefined);
    },
  };
  return completion;
}

function isPromiseLike<T>(value: unknown): value is PromiseLike<T> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'then' in value &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

function createSubscriptionAcquisition(
  agentId: string,
  onTranscript: (transcript: ChatTranscript) => void,
  onPhase: (phase: ChatLiveStreamPhase) => void,
  options?: {
    sinceMessageId?: string;
    sinceSeq?: number;
    timeline?: 'raw' | 'condensed';
    workspaceId?: string;
  },
): SubscriptionAcquisition {
  let unsubscribe: AsyncUnsubscribe | undefined;
  let disposeRequested = false;
  let disposed = false;
  let disposal: MaybePromise<void> | undefined;

  const disposeResolved = (): MaybePromise<void> => {
    if (disposed || !unsubscribe) return disposal;
    disposed = true;
    try {
      const result = unsubscribe();
      disposal = isPromiseLike<void>(result)
        ? Promise.resolve(result).catch((error) => {
            logger.error('Failed to close chat subscription', error);
          })
        : undefined;
    } catch (error) {
      logger.error('Failed to close chat subscription', error);
    }
    return disposal;
  };

  const subscribe = appClient.chat.subscribe as unknown as (
    agentId: string,
    handler: (transcript: ChatTranscript) => void,
    onPhase: (phase: ChatLiveStreamPhase) => void,
    options?: {
      sinceMessageId?: string;
      sinceSeq?: number;
      timeline?: 'raw' | 'condensed';
      workspaceId?: string;
    },
  ) => MaybePromise<AsyncUnsubscribe>;
  const raw = options
    ? subscribe(agentId, onTranscript, onPhase, options)
    : subscribe(agentId, onTranscript, onPhase);

  if (!isPromiseLike<AsyncUnsubscribe>(raw)) {
    unsubscribe = raw;
    return {
      wait: () => (disposeRequested ? undefined : unsubscribe),
      cancelPending: () => undefined,
      dispose: () => {
        disposeRequested = true;
        return disposeResolved();
      },
    };
  }

  const pending = Promise.resolve(raw).then((acquired) => {
    unsubscribe = acquired;
    if (!disposeRequested) return acquired;
    return Promise.resolve(disposeResolved()).then(() => undefined);
  });

  return {
    wait: () => pending,
    cancelPending: () => {
      disposeRequested = true;
      void pending.catch((error) => {
        logger.error('Failed to open chat subscription', error);
      });
    },
    dispose: () => {
      disposeRequested = true;
      return unsubscribe
        ? disposeResolved()
        : pending.then(
            () => undefined,
            () => undefined,
          );
    },
  };
}

function isCurrentSubscription(
  coordinator: SubscriptionCoordinator,
  agentId: string,
  entry: SubscriptionEntry,
): boolean {
  return (
    coordinator.subscriptions.get(agentId) === entry &&
    coordinator.slots.get(agentId)?.desiredToken === entry.token
  );
}

/**
 * Merge one emitted transcript into the agent-session slice. The transcript
 * is canonical for every message it covers; store-only rows absent from it
 * (by id AND appMessageId) are preserved — optimistic user rows the daemon
 * has not echoed yet, plus older full-history pages beyond the snapshot's
 * newest page. Ordering `[...storeOnly, ...transcript]` lets the transcript
 * copy win identity in the appMessageId merge (canonical row replaces the
 * optimistic one). No-op while the session has not hydrated yet — the next
 * delta emit retries against the hydrated session.
 *
 * `discardStoreOnly` (§7.1 `resumed: false` fallback snapshot only): the
 * daemon declined the resume anchor, so retained rows are unanchored — they
 * may be stale and can sit below an interior gap toward the served window.
 * The protocol mandates discarding the cached transcript and rehydrating
 * from this snapshot as if freshly subscribed; a not-yet-echoed optimistic
 * row is dropped with them and reappears on its daemon echo.
 * A local reconnect reset keeps unacknowledged optimistic user rows while
 * discarding the canonical cache; it does not assert a daemon invalidation.
 */
function findInPlaceStreamingPatch(
  previousTranscript: ChatTranscript | undefined,
  transcript: ChatTranscript,
  sessionMessages: AgentMessage[],
  wasStreaming: boolean,
  discardStoreOnly: boolean,
  restoration: boolean,
): AgentMessage | null {
  if (
    restoration ||
    discardStoreOnly ||
    !wasStreaming ||
    !transcript.isStreaming ||
    transcript.fromSnapshot === true ||
    transcript.fromHistory === true ||
    transcript.resumed !== undefined ||
    transcript.resetCachedTranscript === true ||
    !previousTranscript
  ) {
    return null;
  }
  const prevMessages = previousTranscript.messages;
  const nextMessages = transcript.messages;
  if (nextMessages.length === 0 || prevMessages.length !== nextMessages.length) {
    return null;
  }
  let changedIndex = -1;
  for (let i = 0; i < nextMessages.length; i++) {
    if (prevMessages[i] !== nextMessages[i]) {
      if (changedIndex !== -1) return null;
      changedIndex = i;
    }
  }
  if (changedIndex === -1) return null;
  const prevRow = prevMessages[changedIndex];
  const nextRow = nextMessages[changedIndex];
  if (
    prevRow.id !== nextRow.id ||
    prevRow.role !== 'assistant' ||
    nextRow.role !== 'assistant' ||
    prevRow.isStreaming !== true ||
    nextRow.isStreaming !== true ||
    prevRow.streamingComplete === true ||
    nextRow.streamingComplete === true ||
    prevRow.provisional === true ||
    nextRow.provisional === true ||
    prevRow.seq !== nextRow.seq ||
    prevRow.appMessageId !== nextRow.appMessageId ||
    prevRow.turnNumber !== nextRow.turnNumber
  ) {
    return null;
  }
  let existing: AgentMessage | undefined;
  for (let i = sessionMessages.length - 1; i >= 0; i--) {
    if (sessionMessages[i].id === nextRow.id) {
      existing = sessionMessages[i];
      break;
    }
  }
  if (
    !existing ||
    existing.role !== 'assistant' ||
    existing.isStreaming !== true ||
    existing.streamingComplete === true ||
    existing.provisional === true ||
    existing.seq !== nextRow.seq ||
    existing.appMessageId !== nextRow.appMessageId ||
    existing.turnNumber !== nextRow.turnNumber
  ) {
    return null;
  }
  return nextRow;
}

function* applyTranscript(
  coordinator: SubscriptionCoordinator,
  agentId: string,
  entry: SubscriptionEntry,
  transcript: ChatTranscript,
  discardStoreOnly = false,
  restoration = false,
  previousTranscript?: ChatTranscript,
): SagaGenerator<void> {
  const session = yield* selectAgentSession.effect(agentId);
  if (!isCurrentSubscription(coordinator, agentId, entry)) {
    // A supersede landing across the select yield above: the drop is correct,
    // but a dropped snapshot must not vanish unlogged (see reportSnapshotGuard).
    reportSnapshotGuard(transcript, 'snapshot-dropped-superseded-mid-apply', 'ignored');
    return;
  }
  // Generic activity can announce the next daemon turn before the ordered
  // chat lane delivers the old terminal or idle snapshot. Persisted seq marks
  // a daemon timestamp; provisional renderer times cannot establish ordering.
  const terminal = !transcript.isStreaming
    ? transcript.messages.findLast(
        (message) =>
          message.role === 'assistant' &&
          (message.streamingComplete === true ||
            (transcript.fromSnapshot === true && !claimsLiveness(message))),
      )
    : undefined;
  const terminalTime =
    terminal?.seq !== undefined && typeof terminal.timestamp === 'string'
      ? Date.parse(terminal.timestamp)
      : undefined;
  const openedAt =
    session?.liveTurnOpen === true && session.liveTurnOpenedAt !== undefined
      ? Date.parse(session.liveTurnOpenedAt)
      : undefined;
  const protectsDaemonStart =
    openedAt !== undefined &&
    (terminalTime !== undefined && Number.isFinite(terminalTime) && Number.isFinite(openedAt)
      ? terminalTime < openedAt
      : transcript.fromSnapshot === true);
  // The old terminal may already have consumed the streaming edge. A current
  // authoritative terminal still settles the newer turn's first-frame reply.
  const observesDaemonCompletion =
    !restoration &&
    !transcript.fromHistory &&
    terminalTime !== undefined &&
    openedAt !== undefined &&
    terminalTime >= openedAt;
  // Read before the flag reconcile below consumes the marker: a snapshot that
  // may predate a locally-started turn is not authoritative about liveness.
  const racesLocalStart = coordinator.locallyStartedTurns.has(agentId);
  if (session) {
    const inPlacePatch = findInPlaceStreamingPatch(
      previousTranscript,
      transcript,
      session.messages ?? [],
      entry.wasStreaming,
      discardStoreOnly,
      restoration,
    );
    if (isCurrentSubscription(coordinator, agentId, entry)) {
      // Hydration settlement restores the live transcript after a history read.
      // Re-observing that same evidence would invalidate the read and schedule
      // another refresh forever. Accepted deliveries only preserve settled queue
      // authority when their submission correlation and history bounds agree.
      if (
        (!transcript.fromHistory || transcript.initialHistory?.complete === true) &&
        (!restoration || entry.lastObservedTranscript !== transcript)
      ) {
        entry.lastSubmissionEvidence = observeSubmissionTranscript(
          agentId,
          session.workspaceId,
          transcript,
          entry.lastSubmissionEvidence,
        );
        entry.lastObservedTranscript = transcript;
      }
      if (inPlacePatch) {
        yield* put(patchStreamingMessage(agentId, inPlacePatch));
      } else {
        const transcriptIds = new Set<string>();
        for (const message of transcript.messages) {
          if (typeof message.id === 'string') transcriptIds.add(message.id);
          if (typeof message.appMessageId === 'string') transcriptIds.add(message.appMessageId);
        }
        const removedMessageIds = transcript.removedMessageIds?.length
          ? new Set(transcript.removedMessageIds)
          : undefined;
        const storeOnly = (session.messages ?? []).filter(
          (message) =>
            !(typeof message.id === 'string' && transcriptIds.has(message.id)) &&
            !(typeof message.id === 'string' && removedMessageIds?.has(message.id)) &&
            !(
              typeof message.appMessageId === 'string' && transcriptIds.has(message.appMessageId)
            ) &&
            // Local reconnect recovery invalidates cached canonical history, not
            // unacknowledged sends. A daemon reset still discards everything.
            (!discardStoreOnly ||
              (transcript.resetCachedTranscript === true &&
                transcript.resumed !== false &&
                message.role === 'user' &&
                message.seq === undefined &&
                typeof message.appMessageId === 'string')),
        );
        // A snapshot is the authoritative newest page with the in-flight turn
        // MERGED INTO IT (§7.1), so a retained row the page does not cover cannot
        // still be in flight — settle its streaming flags, exactly as the
        // close-time teardown does (flags only; content is never touched).
        // Otherwise a partial row evicted from the served window (the slim page
        // budget re-mints `truncated` after the live-turn merge) keeps rendering
        // as a live turn beside the daemon's real one, and the firehose cannot
        // clear it while this registration is the sole writer.
        // A snapshot racing a new local send cannot settle that send's optimistic
        // rows. Keep this exemption until a new assistant identity appears; repeated
        // snapshots of the older turn are not evidence of progress on the new turn.
        const retained =
          transcript.fromSnapshot === true &&
          !restoration &&
          !racesLocalStart &&
          !protectsDaemonStart
            ? storeOnly.map((message) =>
                claimsLiveness(message) ? settleStreaming(message) : message,
              )
            : storeOnly;
        const merged =
          retained.length === 0 ? transcript.messages : [...retained, ...transcript.messages];
        yield* put(replaceMessages(agentId, merged));
      }
    } else {
      reportSnapshotGuard(transcript, 'snapshot-dropped-superseded-mid-apply', 'ignored');
    }
  }

  // Consume the streaming edge only when the dispatch actually lands — a
  // pre-hydration emit must not swallow the transition, so the next emit
  // against the hydrated session still sees the edge and dispatches it.
  const streamingChanged = transcript.isStreaming !== entry.wasStreaming;
  // Hydration replay restores content, not a second idle verdict from a
  // snapshot that may already have raced (and spared) a new local send.
  const authoritativeIdleSnapshot =
    transcript.fromSnapshot === true && transcript.isStreaming === false && !restoration;
  const localStart = coordinator.locallyStartedTurns.get(agentId);
  // Legacy callers can omit the send's appMessageId; capture their optimistic
  // user row before its canonical echo replaces it. Supported submissions carry
  // the identity on chatSendStarted because they have no optimistic session row.
  // A completed assistant after that echo also proves this send reached the
  // ordered transcript, even when reconnect skipped every streaming chunk.
  if (localStart && !localStart.userAppMessageId) {
    localStart.userAppMessageId = session?.messages.find(
      (message) =>
        message.role === 'user' &&
        message.seq === undefined &&
        message.appMessageId !== undefined &&
        !localStart.priorMessageIds.has(message.id),
    )?.appMessageId;
  }
  const localUserSeq = localStart?.userAppMessageId
    ? transcript.messages.find(
        (message) =>
          message.role === 'user' && message.appMessageId === localStart.userAppMessageId,
      )?.seq
    : undefined;
  if (localStart && localUserSeq !== undefined) localStart.userSeq = localUserSeq;
  // Retain the confirmed sequence: a bounded recovery snapshot may contain
  // only the completed reply and omit its already-observed user echo.
  const confirmedUserSeq = localStart?.userSeq;
  // A late frame (including a repeated active snapshot of the OLD turn) is
  // not evidence that a new local send has started streaming. Keep protecting
  // it until the ordered transcript introduces its new assistant identity.
  const observesLocalTurn =
    session &&
    localStart &&
    !restoration &&
    !transcript.fromHistory &&
    transcript.messages.some(
      (message) =>
        message.role === 'assistant' &&
        (localStart.assistantMessageId
          ? message.id === localStart.assistantMessageId
          : !localStart.priorMessageIds.has(message.id) &&
            ((transcript.isStreaming && claimsLiveness(message)) ||
              (confirmedUserSeq !== undefined &&
                message.seq !== undefined &&
                message.seq > confirmedUserSeq))),
    );
  if (observesLocalTurn) coordinator.locallyStartedTurns.delete(agentId);
  const protectsLocalStart =
    session && !transcript.isStreaming && coordinator.locallyStartedTurns.has(agentId);
  // Only an idle frame can predate a daemon-started turn; a streaming frame
  // agrees with it, so its rising edge must still reach the session.
  const protectsDaemonStartEdge = protectsDaemonStart && !transcript.isStreaming;
  // Consume the old turn's falling edge even when a newer local send keeps
  // the session active, so replay cannot apply that edge to the new turn.
  if (protectsLocalStart || protectsDaemonStartEdge) entry.wasStreaming = transcript.isStreaming;
  const shouldReconcileStreaming =
    (streamingChanged ||
      authoritativeIdleSnapshot ||
      observesLocalTurn ||
      observesDaemonCompletion) &&
    !protectsLocalStart &&
    !protectsDaemonStartEdge;
  if (session && shouldReconcileStreaming && isCurrentSubscription(coordinator, agentId, entry)) {
    entry.wasStreaming = transcript.isStreaming;
    yield* put(
      updateSession(
        agentId,
        transcript.isStreaming
          ? { isStreaming: true, isProcessing: true }
          : completedActivityFields(session),
      ),
    );
  }
  // A snapshot without current-turn content cannot date its idle verdict.
  // Confirm once after the observation, rather than treating an old row's
  // timestamp as capture time or guessing from elapsed renderer time.
  const daemonAcceptedStart =
    !localStart || localStart.assistantMessageId !== undefined || localStart.userSeq !== undefined;
  if (
    session &&
    authoritativeIdleSnapshot &&
    !transcript.fromHistory &&
    daemonAcceptedStart &&
    (protectsDaemonStart || protectsLocalStart)
  ) {
    yield* confirmSnapshotIdle(coordinator, agentId, entry);
  }
}

function completedActivityFields(session: AgentSession) {
  return {
    isStreaming: false,
    isProcessing: false,
    isResponding: false,
    liveTurnOpen: false,
    liveTurnOpenedAt: undefined,
    turnInFlight: false,
    isWaitingOnTool: false,
    ...(session.lastToolUse?.status?.toLowerCase() === 'running' ? { lastToolUse: undefined } : {}),
    // Completion settles activity, preserving lifecycle and peer-wait state.
    ...(isAgentRunningState({ status: session.status }) ? { status: AgentStatus.RuntimeIdle } : {}),
  };
}

function* confirmSnapshotIdle(
  coordinator: SubscriptionCoordinator,
  agentId: string,
  entry: SubscriptionEntry,
): SagaGenerator<void> {
  const session = yield* selectAgentSession.effect(agentId);
  if (!session || !isCurrentSubscription(coordinator, agentId, entry)) return;
  const projection = yield* selectAgentSessionProjection.effect(agentId);
  const localStart = coordinator.locallyStartedTurns.get(agentId);
  const activityVersion = entry.activityVersion ?? 0;
  const phaseVersion = entry.phaseVersion ?? 0;
  const previous = entry.idleConfirmation;
  if (
    previous &&
    previous.projection === projection &&
    previous.localStart === localStart &&
    previous.activityVersion === activityVersion &&
    previous.phaseVersion === phaseVersion
  )
    return;
  if (previous?.task) yield* cancel(previous.task);
  const confirmation: IdleConfirmation = { projection, localStart, activityVersion, phaseVersion };
  entry.idleConfirmation = confirmation;
  confirmation.task = yield* fork(
    confirmSnapshotIdleWorker,
    coordinator,
    agentId,
    entry,
    confirmation,
    session.workspaceId,
  );
}

function* confirmSnapshotIdleWorker(
  coordinator: SubscriptionCoordinator,
  agentId: string,
  entry: SubscriptionEntry,
  confirmation: IdleConfirmation,
  workspaceId: string,
): SagaGenerator<void> {
  const ownership = claimAgentReadOwnership(agentId, workspaceId);
  let retired = false;
  const isCurrent = () =>
    !retired &&
    ownership.isCurrent() &&
    isCurrentSubscription(coordinator, agentId, entry) &&
    entry.idleConfirmation === confirmation &&
    (entry.activityVersion ?? 0) === confirmation.activityVersion &&
    (entry.phaseVersion ?? 0) === confirmation.phaseVersion &&
    coordinator.locallyStartedTurns.get(agentId) === confirmation.localStart &&
    selectAgentSessionProjection.select(appStore.state, agentId) === confirmation.projection;
  try {
    const incoming = yield* call(readAgentSessionAfterCurrent, agentId, workspaceId, isCurrent);
    if (
      !incoming ||
      !isCurrent() ||
      String(incoming.id) !== agentId ||
      incoming.workspaceId !== workspaceId ||
      incoming.pendingDeleteAt ||
      incoming.isResponding !== false ||
      incoming.turnInFlight !== false ||
      incoming.isWaitingOnTool !== false ||
      incoming.lastToolUse?.status?.toLowerCase() === 'running' ||
      (yield* call(isAgentDeletionPending, agentId))
    )
      return;
    const session = yield* selectAgentSession.effect(agentId);
    if (!session || session.workspaceId !== workspaceId || !isCurrent()) return;
    coordinator.locallyStartedTurns.delete(agentId);
    entry.wasStreaming = false;
    yield* put(updateSession(agentId, completedActivityFields(session)));
    yield* clearStaleStreamingMessageFlags(agentId);
  } catch (error) {
    logger.warn('Could not confirm idle chat snapshot', { agentId, error });
  } finally {
    retired = true;
  }
}

/** True while a row still presents itself as mid-stream. */
function claimsLiveness(message: AgentMessage): boolean {
  return message.isStreaming === true || message.streamingComplete === false;
}

/**
 * The same row with its streaming flags settled; content untouched. The
 * settle is the renderer's, not a §7.1 terminal delivery, so the row is
 * `provisional` until a snapshot/delta replaces it by id.
 */
function settleStreaming(message: AgentMessage): AgentMessage {
  return { ...message, isStreaming: false, streamingComplete: true, provisional: true };
}

/**
 * Clear stale message-level streaming flags left behind when a standing
 * subscription closes mid-turn. Message content is untouched; a re-view's
 * seq-0 snapshot re-canonicalizes the same message id.
 */
function* clearStaleStreamingMessageFlags(agentId: string): SagaGenerator<void> {
  const session = yield* selectAgentSession.effect(agentId);
  const messages = session?.messages;
  if (!messages?.length) return;
  if (!messages.some(claimsLiveness)) return;
  const normalized = messages.map((message) =>
    claimsLiveness(message) ? settleStreaming(message) : message,
  );
  yield* put(replaceMessages(agentId, normalized));
}

/**
 * One `stream-lifecycle` breadcrumb for a snapshot a guard below drops or
 * holds. A snapshot is the only emit that can displace a stale in-flight turn
 * (§7.1 serves the newest page with the live turn merged in), so each guard
 * names itself — a distinct event per structurally distinct guard — instead
 * of returning silently: the next stuck-transcript report is then
 * diagnosable from the log. The transcript's own liveness is implied by
 * `pushKind: 'snapshot'` plus the `turnCorrelation`/`blockCount` presence;
 * `storeStreamState` is deliberately omitted — its other producers report
 * the store's actual state, which this callback cannot cheaply read.
 * Content-free: the correlation is the hashed message id, never its text.
 */
function reportSnapshotGuard(
  transcript: ChatTranscript,
  event: string,
  callbackResult: 'ignored' | 'buffered',
): void {
  if (transcript.fromSnapshot !== true) return;
  const inFlight = transcript.messages.find(
    (message) => message.role === 'assistant' && message.isStreaming === true,
  );
  reportStreamLifecycle({
    stage: 'subscription',
    event,
    ...(inFlight ? { turnCorrelation: streamTurnCorrelation(inFlight.id) } : {}),
    correlationBasis: inFlight ? 'assistant-message' : 'unjoinable',
    pushKind: 'snapshot',
    ...(inFlight?.contentBlocks ? { blockCount: inFlight.contentBlocks.length } : {}),
    callbackResult,
  });
}

function* handleSubscriptionEvent(
  coordinator: SubscriptionCoordinator,
  event: ChatSubscriptionEvent,
): SagaGenerator<void> {
  const entry = coordinator.subscriptions.get(event.agentId);
  if (!entry || entry.token !== event.token) {
    if (event.kind === 'transcript') {
      // A queued event whose registration rotated before the saga drained it
      // (vs `-emit`: a wire callback outliving its registration).
      reportSnapshotGuard(
        event.transcript,
        'snapshot-dropped-stale-registration-queued',
        'ignored',
      );
    }
    return;
  }
  if (!isCurrentSubscription(coordinator, event.agentId, entry)) {
    if (event.kind === 'transcript') {
      reportSnapshotGuard(event.transcript, 'snapshot-dropped-superseded-registration', 'ignored');
    }
    return;
  }
  try {
    if (event.kind === 'phase') {
      if (event.phase !== 'live') {
        entry.phaseVersion = (entry.phaseVersion ?? 0) + 1;
        if (entry.idleConfirmation?.task) yield* cancel(entry.idleConfirmation.task);
      }
      if (isCurrentSubscription(coordinator, event.agentId, entry)) {
        if (event.phase !== 'live') entry.lastSubmissionEvidence = undefined;
        yield* put(chatLiveStreamPhaseChanged(event.agentId, event.phase));
      }
      return;
    }
    if (yield* call(isAgentDeletionPending, event.agentId)) {
      reportSnapshotGuard(event.transcript, 'snapshot-dropped-deletion-pending', 'ignored');
      return;
    }
    if (!isCurrentSubscription(coordinator, event.agentId, entry)) {
      reportSnapshotGuard(event.transcript, 'snapshot-dropped-superseded-registration', 'ignored');
      return;
    }
    if (event.transcript.isStreaming && !event.replayed && !event.transcript.fromHistory) {
      entry.activityVersion = (entry.activityVersion ?? 0) + 1;
    }
    const previousTranscript = entry.lastTranscript;
    entry.hasEmitted = true;
    entry.lastTranscript = event.transcript;
    // Pre-session seq-0 race: `initializeChatRequested` starts this saga and
    // the chat-read saga concurrently, so the snapshot can arrive while
    // `agents.get` is still pending. Applying it now would record snapshot
    // meta the store's rows don't back (applyTranscript no-ops without a
    // session), stranding the read saga waiting on a second snapshot a
    // healthy subscription never emits. Defer the WHOLE application until
    // the session shell upserts (replayed by the lifecycle loop), so meta is
    // only ever recorded after the messages actually landed.
    if (event.transcript.fromSnapshot === true || event.transcript.initialHistory !== undefined) {
      const preSession = yield* selectAgentSession.effect(event.agentId);
      if (!preSession) {
        entry.pendingSnapshot = event.transcript.fromSnapshot
          ? event.transcript
          : { ...entry.pendingSnapshot, ...event.transcript, fromSnapshot: true };
        entry.lastTranscript = entry.pendingSnapshot;
        setReplayableChatSnapshot(event.agentId, true);
        reportSnapshotGuard(event.transcript, 'snapshot-held-pre-session', 'buffered');
        return;
      }
      entry.pendingSnapshot = undefined;
    }
    // Mirror of emitOrCycleSnapshot's no-wire paths: a held pre-session
    // snapshot or a snapshot-typed lastTranscript can answer a re-request
    // without a fresh emit. The chat-read saga consults this to escalate
    // immediately instead of stranding a wait window (monorepo#2864).
    setReplayableChatSnapshot(
      event.agentId,
      entry.pendingSnapshot !== undefined ||
        event.transcript.fromSnapshot === true ||
        event.transcript.fromHistory === true,
    );
    if (
      event.transcript.initialHistory?.complete === false &&
      event.transcript.fromSnapshot !== true
    ) {
      yield* put(chatInitialHistoryProgressed(event.agentId, event.transcript.initialHistory));
    }
    // §7.1 `resumed: false` snapshot: the retained transcript MUST be
    // discarded (see applyTranscript). Snapshot emits only — the settled
    // re-apply of the same transcript must not wipe the background
    // older-history pages fetched after it.
    const resetsCachedHistory =
      event.transcript.resumed === false || event.transcript.resetCachedTranscript === true;
    const discardStoreOnly =
      !event.replayed && event.transcript.fromSnapshot === true && resetsCachedHistory;
    // Retry re-emits an already-applied snapshot to restore hydration, not to
    // deliver new idle evidence. Deferred pre-session snapshots omit replayed
    // because their first application must still reconcile stale activity.
    yield* applyTranscript(
      coordinator,
      event.agentId,
      entry,
      event.transcript,
      discardStoreOnly,
      event.replayed === true,
      previousTranscript,
    );
    if (event.transcript.condensedTimeline) {
      const condensedEvent = event.transcript.condensedTimeline;
      const alreadyActive = (yield* selectCondensedTimelineAgentState.effect(event.agentId)).active;
      if (!(event.replayed === true && alreadyActive)) {
        const forwardedEvent =
          condensedEvent.kind === 'snapshot' && resetsCachedHistory
            ? { ...condensedEvent, resetsCachedHistory: true }
            : condensedEvent;
        yield* put(condensedTimelineStreamEventApplied(event.agentId, forwardedEvent));
      }
    } else if (
      event.transcript.fromSnapshot === true &&
      (yield* selectCondensedTimelineAgentState.effect(event.agentId)).active
    ) {
      yield* put(condensedTimelineCleared(event.agentId));
    }
    // Seq-0 snapshot applied (single-transfer hydration): seed the firehose
    // stream accumulator with the snapshot's in-flight assistant message so
    // subsequent agent:stream:chunk dispatches carry the full block prefix,
    // then record the snapshot metadata for the chat-read saga (it settles
    // hydration on it and anchors the background older-history fetch).
    if (
      event.transcript.fromSnapshot === true ||
      (event.transcript.fromHistory === true && event.transcript.initialHistory?.complete)
    ) {
      const session = yield* selectAgentSession.effect(event.agentId);
      const wsId = entry.wsId ?? session?.workspaceId;
      const inFlight = event.transcript.messages.find(
        (message) => message.role === 'assistant' && message.isStreaming === true,
      );
      if (inFlight && wsId) {
        yield* call(seedStreamFromSnapshot, event.agentId, inFlight, wsId);
      }
      const oldest = event.transcript.messages.find(
        (message) => typeof message.id === 'string' && message.id.length > 0,
      );
      yield* put(
        chatTranscriptSnapshotApplied(
          event.agentId,
          {
            ...(event.transcript.initialHistory
              ? { initialHistory: event.transcript.initialHistory }
              : {}),
            truncated: event.transcript.truncated,
            ...(event.transcript.nextToken !== undefined
              ? { nextToken: event.transcript.nextToken }
              : {}),
            totalMessages: event.transcript.totalMessages,
            ...(oldest ? { oldestMessageId: oldest.id } : {}),
            ...(resetsCachedHistory
              ? { resumed: false }
              : event.transcript.resumed === undefined
                ? {}
                : { resumed: event.transcript.resumed }),
          },
          event.replayed,
        ),
      );
      // §7.1 resume fallback: the daemon did not honor the requested
      // `sinceMessageId` (unknown/pruned anchor) and served the standard
      // newest page instead — the retained older history may be stale, so
      // trigger a full rehydration through the chat-read saga.
      if (!event.replayed && resetsCachedHistory && wsId) {
        yield* put(refreshChatTranscriptRequested(wsId, event.agentId));
      }
    }
  } catch (error) {
    logger.error('Failed to process chat subscription event', error);
  }
}

/**
 * Resume anchors captured at subscription close (§7.1 `sinceMessageId`),
 * keyed by agentId. Captured BEFORE `clearStaleStreamingMessageFlags`
 * normalizes the store rows: after normalization a formerly-partial
 * assistant row is indistinguishable from a complete one, and anchoring past
 * a partial row would freeze its stale content (the resumed delta snapshot
 * carries only messages AFTER the anchor). `""` records "close happened but
 * nothing was anchorable" (every row still streaming) so the reopen falls
 * back to the full snapshot instead of scanning the normalized rows.
 * Transient saga-lifecycle state (like pending-agent-deletions), never
 * Redux; dropped on session teardown and root-saga cancel.
 */
const resumeAnchors = new Map<string, string>();
const condensedResumeSeqs = new Map<string, number>();

function maxSettledCondensedEndSeq(
  items: readonly import('$shared/types/condensed-timeline').CondensedTimelineItem[],
): number | undefined {
  let maxSeq: number | undefined;
  for (const item of items) {
    if (item.kind === 'reply' && item.isStreaming) continue;
    if (item.kind === 'updates' && item.liveSection) continue;
    if (maxSeq === undefined || item.endSeq > maxSeq) maxSeq = item.endSeq;
  }
  return maxSeq;
}

function* resolveCondensedResumeSeq(agentId: string): SagaGenerator<number | undefined> {
  const hydration = yield* selectTranscriptHydration.effect(agentId);
  const hydratedOnce = yield* selectTranscriptHydratedOnce.effect(agentId);
  if (hydration !== 'settled' && !(hydration === 'loading' && hydratedOnce)) return undefined;
  const condensed = yield* selectCondensedTimelineAgentState.effect(agentId);
  if (!condensed.active || condensed.prevToken !== null) {
    return undefined;
  }
  const captured = condensedResumeSeqs.get(agentId);
  if (captured !== undefined) return captured >= 0 ? captured : undefined;
  return maxSettledCondensedEndSeq(getItems(condensed.items));
}

/**
 * The newest fully-persisted message id, or undefined when none exists.
 * Partial rows (still streaming) and `provisional` rows are skipped: a
 * provisional row was settled by the renderer (covered-path terminal
 * placeholder, firehose-settled row, close-time normalize) and the §7.1
 * reconcile has not replaced it yet — anchoring on it would make the reopen
 * skip that message's daemon-canonical contents. Anchoring one row earlier
 * only refetches more, never less.
 */
function newestPersistedMessageId(messages: AgentMessage[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message.isStreaming === true || message.streamingComplete === false) continue;
    if (message.provisional === true) continue;
    if (typeof message.id === 'string' && message.id.length > 0) return message.id;
  }
  return undefined;
}

/**
 * Resume anchor for a (re)opened subscription (§7.1 `sinceMessageId`), or
 * `undefined` when the standard full snapshot is wanted. `undefined` until
 * the transcript has hydrated (first open). A close-captured anchor wins
 * when its row is still in the transcript; a captured `""` (nothing was
 * anchorable at close) forces the full snapshot. Otherwise — no close
 * happened, or the transcript was replaced since — the current rows carry
 * accurate streaming flags, so the newest fully-persisted id is scanned
 * directly. A client-minted optimistic row the daemon does not know simply
 * resolves as `resumed: false` (full-rehydration fallback) — safe either way.
 */
function* resolveResumeAnchor(agentId: string): SagaGenerator<string | undefined> {
  const hydration = yield* selectTranscriptHydration.effect(agentId);
  if (hydration !== 'settled' || (yield* selectInitialChatHistoryPending.effect(agentId)))
    return undefined;
  const messages = yield* selectAgentMessages.effect(agentId);
  const captured = resumeAnchors.get(agentId);
  if (captured === '') return undefined;
  if (captured !== undefined && messages.some((message) => message.id === captured)) {
    return captured;
  }
  return newestPersistedMessageId(messages);
}

function* openSubscription(
  coordinator: SubscriptionCoordinator,
  slot: AgentTransitionSlot,
  agentId: string,
  transition: Extract<AgentTransition, { kind: 'open' }>,
): SagaGenerator<void> {
  const pendingBarriers = transition.waitFor?.filter((completion) => !completion.settled);
  if (pendingBarriers?.length) {
    yield* call(() => Promise.all(pendingBarriers.map(({ promise }) => promise)));
  }
  if (slot.desiredToken !== transition.token) return;
  if (yield* call(isAgentDeletionPending, agentId)) {
    if (slot.desiredToken === transition.token) {
      slot.desiredToken = undefined;
      slot.wsId = undefined;
      clearChatSubscriptionAcquiring(agentId);
    }
    return;
  }

  const pending: ChatSubscriptionEvent[] = [];
  let ready = false;
  const emit = (event: ChatSubscriptionEvent) => {
    if (slot.desiredToken !== transition.token) {
      // A superseded registration still holding the wire callback: the drop
      // is correct, but a dropped SNAPSHOT is the one emit that could have
      // displaced a stale in-flight turn, so it leaves a breadcrumb.
      if (event.kind === 'transcript') {
        reportSnapshotGuard(
          event.transcript,
          'snapshot-dropped-stale-registration-emit',
          'ignored',
        );
      }
      return;
    }
    if (ready) coordinator.events.put(event);
    else pending.push(event);
  };

  let acquisition: SubscriptionAcquisition | undefined;
  let installed = false;
  try {
    const wantCondensed =
      (yield* selectCondensedConversation.effect()) &&
      (yield* selectCondensedTimelineSupported.effect());
    const sinceMessageId = wantCondensed ? undefined : yield* resolveResumeAnchor(agentId);
    const sinceSeq = wantCondensed ? yield* resolveCondensedResumeSeq(agentId) : undefined;
    acquisition = yield* call(
      createSubscriptionAcquisition,
      agentId,
      (transcript: ChatTranscript) =>
        emit({ kind: 'transcript', agentId, token: transition.token, transcript }),
      (phase: ChatLiveStreamPhase) =>
        emit({ kind: 'phase', agentId, token: transition.token, phase }),
      {
        ...(wantCondensed ? { timeline: 'condensed' as const } : {}),
        ...(sinceMessageId !== undefined ? { sinceMessageId } : {}),
        ...(sinceSeq !== undefined ? { sinceSeq } : {}),
        ...(transition.wsId !== undefined ? { workspaceId: transition.wsId } : {}),
      },
    );
    slot.acquisition = acquisition;
    const unsubscribe = yield* call(acquisition.wait);
    if (!unsubscribe || slot.desiredToken !== transition.token) return;

    coordinator.subscriptions.set(agentId, {
      acquisition,
      token: transition.token,
      wsId: transition.wsId,
      hasEmitted: false,
      wasStreaming: false,
    });
    // Sole-writer handoff: the firehose stream path consults this registry
    // and stops writing message CONTENT while the registration stands (its
    // accumulator keeps accumulating as the fallback writer). Marked at
    // install — the seq-0 snapshot that follows is canonical for anything
    // the firehose would have written in between.
    markStandingChatSubscription(agentId);
    // Standing coverage supersedes the acquiring marker: the read saga's
    // probe now reads the standing registration directly.
    clearChatSubscriptionAcquiring(agentId);
    installed = true;
    ready = true;
    for (const event of pending) coordinator.events.put(event);
  } catch (error) {
    logger.error('Failed to open chat subscription', error);
  } finally {
    if (!installed && acquisition) {
      void acquisition.dispose();
      if (slot.acquisition === acquisition) slot.acquisition = undefined;
    }
    if (!installed && slot.desiredToken === transition.token) {
      slot.desiredToken = undefined;
      slot.wsId = undefined;
    }
    // An open that never installed (cancelled acquisition, deletion race, or
    // thrown error) leaves no acquisition in flight — clear the marker,
    // unless a NEWER open superseded this one (its desiredToken remains set
    // and it re-marked its own acquisition).
    if (!installed && !slot.desiredToken) {
      clearChatSubscriptionAcquiring(agentId);
    }
  }
}

function* closeSubscription(
  coordinator: SubscriptionCoordinator,
  slot: AgentTransitionSlot,
  agentId: string,
  clearResumeAnchor = false,
): SagaGenerator<void> {
  // A renderer-level detach retires the ordering window that could make the
  // next idle snapshot predate a locally-started turn. If the terminal edge is
  // missed while detached, the next registration's seq-0 snapshot must be
  // authoritative. Transport reconnects do not call this function and keep
  // their in-registration exemption intact.
  coordinator.locallyStartedTurns.delete(agentId);
  if (clearResumeAnchor) {
    resumeAnchors.delete(agentId);
    condensedResumeSeqs.delete(agentId);
  }
  const entry = coordinator.subscriptions.get(agentId);
  if (!entry) {
    // A close can land while the subscription is still being acquired (the
    // enqueued open was cancelled before install): there are no store rows
    // to normalize, but the teardown phase reset must still land — state
    // gated on an open/opening subscription (the switch-back reveal gate)
    // would otherwise stay set with no subscription left to satisfy it.
    try {
      yield* put(chatLiveStreamPhaseChanged(agentId, null));
    } catch (error) {
      logger.error('Failed to reset live stream phase', error);
    }
    return;
  }
  coordinator.subscriptions.delete(agentId);
  if (entry.idleConfirmation?.task) yield* cancel(entry.idleConfirmation.task);
  // Sole-writer handoff back: the firehose stream path resumes writing
  // message content for this agent. Its accumulator kept accumulating the
  // whole time, so a mid-turn close loses nothing the fallback writer would
  // normally carry (post-intentd#775 it never carries assistant text —
  // text streamed after the close renders on the next snapshot/reconcile,
  // same as any non-covered agent).
  clearStandingChatSubscription(agentId);
  yield* call(entry.acquisition.dispose);
  if (slot.acquisition === entry.acquisition) slot.acquisition = undefined;
  try {
    // Capture the resume anchor BEFORE the streaming flags are normalized
    // below — afterwards a partial row can no longer be told apart.
    if (!clearResumeAnchor) {
      const messages = (yield* selectAgentSession.effect(agentId))?.messages ?? [];
      const incomplete = yield* selectInitialChatHistoryPending.effect(agentId);
      resumeAnchors.set(agentId, incomplete ? '' : (newestPersistedMessageId(messages) ?? ''));
      const condensed = yield* selectCondensedTimelineAgentState.effect(agentId);
      const settledSeq = maxSettledCondensedEndSeq(getItems(condensed.items));
      if (condensed.active && condensed.prevToken === null && settledSeq !== undefined) {
        condensedResumeSeqs.set(agentId, settledSeq);
      } else {
        condensedResumeSeqs.set(agentId, -1);
      }
    }
  } catch (error) {
    logger.error('Failed to capture chat resume anchor', error);
  }
  try {
    yield* put(chatLiveStreamPhaseChanged(agentId, null));
  } catch (error) {
    logger.error('Failed to reset live stream phase', error);
  }
  try {
    yield* clearStaleStreamingMessageFlags(agentId);
  } catch (error) {
    logger.error('Failed to clear stale streaming message flags', error);
  }
}

/**
 * True when the agent belongs to the chief virtual workspace, per its
 * subscription entry's wsId or (before a subscription exists) its stored
 * session's workspaceId.
 */
function* isChiefChatAgent(
  coordinator: SubscriptionCoordinator,
  agentId: string,
): SagaGenerator<boolean> {
  const workspaceId =
    coordinator.slots.get(agentId)?.wsId ?? coordinator.subscriptions.get(agentId)?.wsId;
  if (workspaceId !== undefined) return workspaceId === CHIEF_WORKSPACE_ID;
  const session = yield* selectAgentSession.effect(agentId);
  return session?.workspaceId === CHIEF_WORKSPACE_ID;
}

function* applyHydrationSettled(
  coordinator: SubscriptionCoordinator,
  agentId: string,
): SagaGenerator<void> {
  const entry = coordinator.subscriptions.get(agentId);
  if (entry?.hasEmitted && entry.lastTranscript) {
    yield* applyTranscript(coordinator, agentId, entry, entry.lastTranscript, false, true);
  }
}

function canRetireSlot(
  coordinator: SubscriptionCoordinator,
  agentId: string,
  slot: AgentTransitionSlot,
): boolean {
  return (
    slot.pendingCount === 0 &&
    !slot.desiredToken &&
    !slot.acquisition &&
    !coordinator.subscriptions.has(agentId)
  );
}

function* runAgentTransitions(
  coordinator: SubscriptionCoordinator,
  agentId: string,
  slot: AgentTransitionSlot,
): SagaGenerator<void> {
  try {
    while (true) {
      const transition = yield* take(slot.channel);
      slot.pendingCount -= 1;
      try {
        if (transition.kind === 'open') {
          yield* openSubscription(coordinator, slot, agentId, transition);
        } else if (transition.kind === 'close') {
          yield* closeSubscription(coordinator, slot, agentId, transition.clearResumeAnchor);
          if (!slot.desiredToken) slot.wsId = undefined;
        } else {
          yield* applyHydrationSettled(coordinator, agentId);
        }
      } catch (error) {
        logger.error('chat-subscribe saga action failed', error);
      } finally {
        transition.completion.resolve();
      }

      if (canRetireSlot(coordinator, agentId, slot)) {
        if (coordinator.slots.get(agentId) === slot) coordinator.slots.delete(agentId);
        slot.channel.close();
        return;
      }
    }
  } finally {
    slot.channel.close();
    slot.acquisition?.dispose();
  }
}

function* ensureSlot(
  coordinator: SubscriptionCoordinator,
  agentId: string,
): SagaGenerator<AgentTransitionSlot> {
  const existing = coordinator.slots.get(agentId);
  if (existing) return existing;
  const slot: AgentTransitionSlot = {
    channel: createChannel(buffers.expanding<AgentTransition>()),
    pendingCount: 0,
  };
  coordinator.slots.set(agentId, slot);
  yield* fork(runAgentTransitions, coordinator, agentId, slot);
  return slot;
}

function enqueue(slot: AgentTransitionSlot, transition: AgentTransition): TransitionCompletion {
  slot.pendingCount += 1;
  slot.channel.put(transition);
  return transition.completion;
}

function resolvedCompletion(): TransitionCompletion {
  const completion = createCompletion();
  completion.resolve();
  return completion;
}

function* enqueueOpen(
  coordinator: SubscriptionCoordinator,
  agentId: string,
  wsId?: string,
  waitFor?: TransitionCompletion[],
): SagaGenerator<TransitionCompletion> {
  const slot = yield* ensureSlot(coordinator, agentId);
  if (slot.desiredToken) return resolvedCompletion();
  const token = {};
  slot.desiredToken = token;
  slot.wsId = wsId;
  // Record the acquisition as in flight (intent-hq/monorepo#3295): a
  // concurrent chat-read hydration probes this to tell a cold open (seq-0
  // emit still coming — keep the plain wait) apart from a dead wait (no
  // standing registration AND no open in flight — escalate immediately).
  markChatSubscriptionAcquiring(agentId);
  const completion = createCompletion();
  return enqueue(slot, { kind: 'open', token, wsId, waitFor, completion });
}

function enqueueClose(
  coordinator: SubscriptionCoordinator,
  agentId: string,
  clearResumeAnchor = false,
): TransitionCompletion {
  const slot = coordinator.slots.get(agentId);
  if (!slot) {
    if (clearResumeAnchor) resumeAnchors.delete(agentId);
    return resolvedCompletion();
  }
  slot.desiredToken = undefined;
  slot.acquisition?.cancelPending();
  // The open this close supersedes is no longer desired — drop its acquiring
  // marker synchronously (a still-queued open transition early-returns at its
  // token check before its own finally can clear it). A force-cycle's paired
  // enqueueOpen re-marks right after, so the net state stays correct.
  clearChatSubscriptionAcquiring(agentId);
  // Any close retires a pending deferred sweep-close — the teardown it
  // deferred is now happening through this path.
  coordinator.pendingSweepCloses.delete(agentId);
  const completion = createCompletion();
  return enqueue(slot, { kind: 'close', clearResumeAnchor, completion });
}

function enqueueHydrationSettled(
  coordinator: SubscriptionCoordinator,
  agentId: string,
): TransitionCompletion {
  const slot = coordinator.slots.get(agentId);
  if (!slot) return resolvedCompletion();
  const completion = createCompletion();
  return enqueue(slot, { kind: 'hydration-settled', completion });
}

function closeMatchingSlots(
  coordinator: SubscriptionCoordinator,
  predicate: (agentId: string, slot: AgentTransitionSlot) => boolean,
  clearResumeAnchor = false,
): TransitionCompletion[] {
  const completions: TransitionCompletion[] = [];
  for (const [agentId, slot] of [...coordinator.slots.entries()]) {
    if (predicate(agentId, slot)) {
      completions.push(enqueueClose(coordinator, agentId, clearResumeAnchor));
    }
  }
  return completions;
}

function isTranscriptRetained(coordinator: SubscriptionCoordinator, agentId: string): boolean {
  return coordinator.retainedTranscriptAgents.has(agentId);
}

function removeRetainedAgent(coordinator: SubscriptionCoordinator, agentId: string): void {
  const retained = coordinator.retainedTranscriptAgents.get(agentId);
  if (!retained) return;
  coordinator.retainedTranscriptAgents.delete(agentId);
  for (const ownerId of retained.ownerIds) {
    const owner = coordinator.retainedTranscriptOwners.get(ownerId);
    owner?.agentIds.delete(agentId);
    if (owner?.agentIds.size === 0) coordinator.retainedTranscriptOwners.delete(ownerId);
  }
}

function removeRetainedWorkspace(coordinator: SubscriptionCoordinator, wsId: string): void {
  for (const [ownerId, owner] of [...coordinator.retainedTranscriptOwners.entries()]) {
    if (owner.wsId !== wsId) continue;
    for (const agentId of owner.agentIds) {
      const retained = coordinator.retainedTranscriptAgents.get(agentId);
      retained?.ownerIds.delete(ownerId);
      if (retained?.ownerIds.size === 0) coordinator.retainedTranscriptAgents.delete(agentId);
    }
    coordinator.retainedTranscriptOwners.delete(ownerId);
  }
}

function* releaseRetainedTranscriptIfUnused(
  coordinator: SubscriptionCoordinator,
  agentId: string,
): SagaGenerator<void> {
  if (isTranscriptRetained(coordinator, agentId)) return;
  if ((yield* selectCurrentlyViewedAgentId.effect()) === agentId) return;
  if (yield* call(hasChatInterestLease, agentId)) {
    coordinator.pendingSweepCloses.add(agentId);
    return;
  }
  enqueueClose(coordinator, agentId);
}

function* setRetainedChatTranscripts(
  coordinator: SubscriptionCoordinator,
  ownerId: string,
  wsId: string,
  agentIds: string[],
): SagaGenerator<void> {
  if (!ownerId || !wsId) return;
  const previous = coordinator.retainedTranscriptOwners.get(ownerId);
  const previousIds = previous?.agentIds ?? new Set<string>();
  const nextIds = new Set(agentIds.filter(Boolean));
  const released: string[] = [];
  const added: string[] = [];

  for (const agentId of previousIds) {
    if (previous?.wsId === wsId && nextIds.has(agentId)) continue;
    const retained = coordinator.retainedTranscriptAgents.get(agentId);
    retained?.ownerIds.delete(ownerId);
    if (retained?.ownerIds.size === 0) {
      coordinator.retainedTranscriptAgents.delete(agentId);
      released.push(agentId);
    }
  }

  for (const agentId of nextIds) {
    if (previous?.wsId === wsId && previousIds.has(agentId)) continue;
    const retained = coordinator.retainedTranscriptAgents.get(agentId);
    if (retained) {
      retained.ownerIds.add(ownerId);
    } else {
      coordinator.retainedTranscriptAgents.set(agentId, { wsId, ownerIds: new Set([ownerId]) });
      added.push(agentId);
    }
  }

  if (nextIds.size > 0) {
    coordinator.retainedTranscriptOwners.set(ownerId, { wsId, agentIds: nextIds });
  } else {
    coordinator.retainedTranscriptOwners.delete(ownerId);
  }

  for (const agentId of added) {
    yield* put(initializeChatRequested(agentId, { wsId }));
  }
  for (const agentId of released) yield* releaseRetainedTranscriptIfUnused(coordinator, agentId);
}

/**
 * Bounded fallback for the switch-back transcript reveal gate. Margin for the
 * healed registration's fresh snapshot to arrive and apply (mirrors the
 * chat-read saga's SNAPSHOT_HEAL_MARGIN_MS derivation).
 */
const SWITCH_BACK_REVEAL_MARGIN_MS = 2_000;
/**
 * Bounded wait for the switch-back reveal gate (armed by the
 * `markAgentAsViewed` reducer case): if the reopening subscription's seq-0
 * snapshot has not applied within this window, the gate clears and the
 * retained transcript shows (today's behavior) rather than an indefinite
 * skeleton. Derived from LiveChatClient's own constants — the same family as
 * the chat-read saga's SNAPSHOT_WAIT_MS — so it stays strictly larger than
 * one full self-heal cycle (seq-0 timeout + first retry delay + the fresh
 * registration's snapshot RTT) and a subscription the client heals on its
 * own reveals with the fresh snapshot, not the fallback.
 */
export const SWITCH_BACK_REVEAL_WAIT_MS =
  SNAPSHOT_TIMEOUT_MS + INITIAL_RETRY_DELAY_MS + SWITCH_BACK_REVEAL_MARGIN_MS;

/**
 * Saga-owned watcher for the switch-back transcript snapshot gate. One bounded
 * timer per agent exits when the fresh snapshot applies (or the subscription
 * closes), and clears the gate on timeout so recovery cannot wedge reveal.
 * `startRevealGateWatcher` cancels a superseded watcher before forking a
 * fresh one, so exactly one runs per agent instead of duplicates racing; the
 * reducer additionally no-ops a stale timeout dispatch, so a superseded
 * watcher can never re-clear a re-armed gate.
 */
function* revealGateWatcher(agentId: string): SagaGenerator<void> {
  const mayChangeGate = (action: { type: string; payload?: unknown }): boolean => {
    switch (action.type) {
      case chatTranscriptSnapshotApplied.type:
      case chatLiveStreamPhaseChanged.type:
      case chatSwitchBackRevealTimedOut.type:
        return Array.isArray(action.payload) && action.payload[0] === agentId;
      default:
        return false;
    }
  };
  function* snapshotSettled(): SagaGenerator<void> {
    while (yield* selectAwaitingSwitchBackSnapshot.effect(agentId)) {
      yield* take(mayChangeGate);
    }
  }
  const { timedOut } = yield* race({
    settled: call(snapshotSettled),
    timedOut: delay(SWITCH_BACK_REVEAL_WAIT_MS),
  });
  if (timedOut && (yield* selectAwaitingSwitchBackSnapshot.effect(agentId))) {
    yield* put(chatSwitchBackRevealTimedOut(agentId));
  }
}

/** Fork the per-agent reveal-gate watcher, superseding any previous one. */
function* startRevealGateWatcher(
  coordinator: SubscriptionCoordinator,
  agentId: string,
): SagaGenerator<void> {
  const existing = coordinator.revealGateWatchers.get(agentId);
  if (existing?.isRunning()) yield* cancel(existing);
  const task = yield* fork(function* runWatcher(): SagaGenerator<void> {
    try {
      yield* call(revealGateWatcher, agentId);
    } finally {
      // Self-prune on completion (settled, timed out, or cancelled) so the
      // map holds only live watchers; a superseded watcher's cancellation
      // runs before the fresh task is stored, so the identity check keeps
      // it from deleting its successor.
      if (coordinator.revealGateWatchers.get(agentId) === task) {
        coordinator.revealGateWatchers.delete(agentId);
      }
    }
  });
  coordinator.revealGateWatchers.set(agentId, task);
}

/**
 * The viewed-agent swap is realm-scoped: it sweeps every other same-realm
 * agent's subscription and opens the newly viewed agent's IMMEDIATELY — the
 * open never waits on the swept agents' closes. `chat.subscribe` is
 * agent-scoped (PROTOCOL §7.1): registrations for different agents are
 * independent on the wire, so gating the new subscribe behind another
 * agent's unsubscribe only added its round-trip to the swap's critical
 * path. Same-agent close→open ordering is unaffected: each agent's
 * transitions run serially through its own slot channel, so a re-viewed
 * agent's reopen still queues behind its own pending close. Chief and
 * ordinary workspace realms remain independent because their standing
 * surfaces intentionally coexist.
 */
function* handleViewed(coordinator: SubscriptionCoordinator, agentId: string): SagaGenerator<void> {
  const viewedIsChief = yield* isChiefChatAgent(coordinator, agentId);
  // Spare same-realm agents holding a chat interest lease (monorepo#3295):
  // a mounted ChatPanel instance or an in-flight chat-read hydration is a
  // live consumer of the standing registration, and sweeping it clears the
  // slot's desiredToken (token-dropping the seq-0 snapshot of a
  // still-acquiring or installed-but-not-yet-emitted open) — the
  // #2864/#2917/#3073/#3185/#3295 strand family. Leases are maintained
  // synchronously by the consumers themselves (panel onMount before its
  // init/viewed dispatches, hydration worker before its bounded wait), so
  // unlike the heuristic spares they replaced (hydration `loading`,
  // still-acquiring slot, hosted panel tab — each defeated by a
  // flush-ordering race in turn) they cannot lag the consumer's existence
  // at sweep time. Unleased agents (nothing mounted, nothing hydrating)
  // keep closing as before, and their resume anchor makes the eventual
  // re-view cheap. The spare defers the close, it never cancels it: each
  // spared agent is recorded and revisited when its LAST lease releases
  // (runDeferredSweepCloseIfUnleased), so a panel genuinely closed
  // mid-load still tears the subscription down.
  const spared = new Set<string>();
  for (const [slotAgentId, slot] of [...coordinator.slots.entries()]) {
    if (slotAgentId === agentId) continue;
    if ((slot.wsId === CHIEF_WORKSPACE_ID) !== viewedIsChief) continue;
    if (yield* call(hasChatInterestLease, slotAgentId)) spared.add(slotAgentId);
  }
  for (const slotAgentId of spared) coordinator.pendingSweepCloses.add(slotAgentId);
  closeMatchingSlots(
    coordinator,
    (otherId, slot) =>
      otherId !== agentId &&
      (slot.wsId === CHIEF_WORKSPACE_ID) === viewedIsChief &&
      !isTranscriptRetained(coordinator, otherId) &&
      !spared.has(otherId),
  );
  const session = yield* selectAgentSession.effect(agentId);
  if (session) {
    yield* enqueueOpen(coordinator, agentId, session.workspaceId);
  }
}

/**
 * Revisit an agent whose close was deferred because a lease was held, now
 * that its LAST lease has released (every panel instance destroyed, every
 * hydration settled/failed/cancelled). A re-viewed agent stays: the view is
 * an authoritative keep the swap will retire on the next switch. A tab
 * persisted in a panel layout without a live lease holds nothing open — an
 * unmounted (backgrounded/cached) panel is not waiting on the subscription,
 * and its remount re-initializes the chat. Otherwise the sweep's deferred
 * close runs now instead of leaking the subscription until an unrelated
 * swap or session teardown.
 */
function* runDeferredSweepCloseIfUnleased(
  coordinator: SubscriptionCoordinator,
  agentId: string,
): SagaGenerator<void> {
  if (!coordinator.pendingSweepCloses.has(agentId)) return;
  if (yield* call(hasChatInterestLease, agentId)) return;
  coordinator.pendingSweepCloses.delete(agentId);
  if (isTranscriptRetained(coordinator, agentId)) return;
  if ((yield* selectCurrentlyViewedAgentId.effect()) === agentId) return;
  enqueueClose(coordinator, agentId);
}

/**
 * Replay a deferred pre-session seq-0 snapshot now that the agent's session
 * exists in the store. Re-enqueued through the events channel so it runs
 * through the same entry/token/deletion guards as a live emit. When newer
 * delta emits landed while the snapshot was held back (they no-op without a
 * session too), the latest one is replayed after it so the store ends on the
 * newest reconciled transcript.
 */
function replayPendingSnapshot(coordinator: SubscriptionCoordinator, agentId: string): void {
  const entry = coordinator.subscriptions.get(agentId);
  const pending = entry?.pendingSnapshot;
  if (!entry || !pending) return;
  entry.pendingSnapshot = undefined;
  // Capture BEFORE putting: a waiting taker consumes the put synchronously,
  // and processing the replayed snapshot resets entry.lastTranscript to it.
  const newerDelta =
    entry.lastTranscript && entry.lastTranscript !== pending ? entry.lastTranscript : undefined;
  coordinator.events.put({ kind: 'transcript', agentId, token: entry.token, transcript: pending });
  if (newerDelta) {
    coordinator.events.put({
      kind: 'transcript',
      agentId,
      token: entry.token,
      transcript: newerDelta,
    });
  }
}

/**
 * Manual retry / forced rehydration support: the error surface's retry
 * dispatches `refreshChatTranscriptRequested`, which the chat-read saga
 * answers by re-entering its bounded snapshot wait — but that wait alone
 * cannot heal a subscription that will never (re-)emit: a dead registration,
 * or a healthy one whose only snapshot was consumed while it could not
 * apply. When hydration sits in `error`, give the wait something to settle
 * on: replay a deferred pre-session snapshot if one is held; re-emit the
 * entry's last reconciled snapshot if one applied (meta exists but the store
 * rows were lost); otherwise force a resnapshot by closing and reopening the
 * registration (fresh `chat.subscribe` → fresh seq-0 snapshot). Strictly a
 * no-op outside the error state, so the §7.1 `resumed: false` rehydration —
 * which dispatches this same action right after its snapshot applied — never
 * cycles the registration it just opened (and a re-emitted `resumed: false`
 * snapshot cannot re-trigger itself).
 */
function* handleTranscriptRefresh(
  coordinator: SubscriptionCoordinator,
  agentId: string,
  wsId: string,
): SagaGenerator<void> {
  const hydration = yield* selectTranscriptHydration.effect(agentId);
  if (hydration !== 'error') return;
  yield* emitOrCycleSnapshot(coordinator, agentId, wsId);
}

/**
 * Mid-hydration snapshot re-request (intent-hq/monorepo#2692): the chat-read
 * saga's bounded seq-0 wait timed out a window while hydration still sits in
 * `loading` — before failing the load it asks for something to settle on.
 * Same escalation as the manual retry, but gated on `loading` so a stale
 * dispatch (hydration already settled or failed by delivery time) is a
 * strict no-op and never cycles a healthy registration.
 */
function* handleSnapshotRerequest(
  coordinator: SubscriptionCoordinator,
  agentId: string,
  wsId: string,
): SagaGenerator<void> {
  const hydration = yield* selectTranscriptHydration.effect(agentId);
  if (hydration !== 'loading') return;
  yield* emitOrCycleSnapshot(coordinator, agentId, wsId);
}

/** Shared escalation: replay held → re-emit last snapshot → force-cycle. */
function* emitOrCycleSnapshot(
  coordinator: SubscriptionCoordinator,
  agentId: string,
  wsId: string,
): SagaGenerator<void> {
  const entry = coordinator.subscriptions.get(agentId);
  if (entry?.pendingSnapshot) {
    replayPendingSnapshot(coordinator, agentId);
    return;
  }
  // Incomplete history has its own progress watchdog. Replaying it cannot settle
  // hydration, and cycling here would abort a healthy transfer after a fast burst.
  if (entry?.lastTranscript?.initialHistory?.complete === false) return;
  if (entry?.lastTranscript?.fromSnapshot === true || entry?.lastTranscript?.fromHistory === true) {
    coordinator.events.put({
      kind: 'transcript',
      agentId,
      token: entry.token,
      transcript: entry.lastTranscript,
      replayed: true,
    });
    return;
  }
  const close = enqueueClose(coordinator, agentId);
  yield* enqueueOpen(coordinator, agentId, wsId, [close]);
}

type ChatSubscribeAction =
  | ReturnType<typeof initializeChatRequested>
  | ReturnType<typeof retainedChatTranscriptsSet>
  | ReturnType<typeof chatSendStarted>
  | ReturnType<typeof streamStatusReceived>
  | ReturnType<typeof streamActivityReceived>
  | ReturnType<typeof agentStreamUpdateReceived>
  | ReturnType<typeof markAgentAsViewed>
  | ReturnType<typeof transcriptHydrationSettled>
  | ReturnType<typeof refreshChatTranscriptRequested>
  | ReturnType<typeof chatTranscriptSnapshotRerequested>
  | ReturnType<typeof clearCurrentlyViewedAgent>
  | ReturnType<typeof bulkUpsertSessions>
  | ReturnType<typeof restoreStoredSessions>
  | ReturnType<typeof removeSession>
  | ReturnType<typeof removeWorkspaceSessions>
  | ReturnType<typeof workspaceDeleted>
  | ReturnType<typeof clearAllSessions>
  | ReturnType<typeof setCondensedConversation>
  | ReturnType<typeof toggleCondensedConversation>;

function* routeLifecycleAction(
  coordinator: SubscriptionCoordinator,
  action: ChatSubscribeAction,
): SagaGenerator<void> {
  if (action.type === initializeChatRequested.type) {
    const { agentId, wsId } = action.payload as ReturnType<
      typeof initializeChatRequested
    >['payload'];
    if (agentId) yield* enqueueOpen(coordinator, agentId, wsId);
  } else if (
    action.type === streamStatusReceived.type ||
    action.type === streamActivityReceived.type
  ) {
    const [agentId] = action.payload as ReturnType<typeof streamActivityReceived>['payload'];
    const entry = coordinator.subscriptions.get(agentId);
    if (entry) entry.activityVersion = (entry.activityVersion ?? 0) + 1;
  } else if (action.type === agentStreamUpdateReceived.type) {
    const [update] = action.payload as ReturnType<typeof agentStreamUpdateReceived>['payload'];
    const entry = coordinator.subscriptions.get(update.agentId);
    if (entry) entry.activityVersion = (entry.activityVersion ?? 0) + 1;
  } else if (action.type === retainedChatTranscriptsSet.type) {
    const [ownerId, wsId, agentIds] = action.payload as ReturnType<
      typeof retainedChatTranscriptsSet
    >['payload'];
    yield* setRetainedChatTranscripts(coordinator, ownerId, wsId, agentIds);
  } else if (action.type === chatSendStarted.type) {
    const { agentId, assistantMessageId, userAppMessageId } = action.payload as ReturnType<
      typeof chatSendStarted
    >['payload'];
    if (coordinator.slots.has(agentId)) {
      const localStart = coordinator.locallyStartedTurns.get(agentId);
      // A delayed start for a known prior assistant must not replace the
      // newer send's protection. Same-turn starts may arrive after content,
      // so compare against the send's original boundary, not today's rows.
      if (assistantMessageId && localStart) {
        if (
          localStart.priorMessageIds.has(assistantMessageId) &&
          localStart.assistantMessageId !== assistantMessageId
        )
          return;
        coordinator.locallyStartedTurns.set(agentId, { ...localStart, assistantMessageId });
        return;
      }
      const session = yield* selectAgentSession.effect(agentId);
      coordinator.locallyStartedTurns.set(agentId, {
        priorMessageIds: new Set(session?.messages.map((message) => message.id)),
        assistantMessageId,
        userAppMessageId,
      });
    }
  } else if (action.type === markAgentAsViewed.type) {
    const [agentId] = action.payload as ReturnType<typeof markAgentAsViewed>['payload'];
    // The reducer armed the switch-back snapshot gate synchronously with this
    // action (when the transcript hydrated before and no current-subscription
    // snapshot exists); own its bounded fallback here so a missing snapshot
    // cannot leave an indefinite skeleton.
    if (yield* selectAwaitingSwitchBackSnapshot.effect(agentId)) {
      yield* startRevealGateWatcher(coordinator, agentId);
    }
    yield* handleViewed(coordinator, agentId);
  } else if (action.type === transcriptHydrationSettled.type) {
    const [agentId] = action.payload as ReturnType<typeof transcriptHydrationSettled>['payload'];
    enqueueHydrationSettled(coordinator, agentId);
  } else if (action.type === refreshChatTranscriptRequested.type) {
    const [wsId, agentId] = action.payload as ReturnType<
      typeof refreshChatTranscriptRequested
    >['payload'];
    yield* handleTranscriptRefresh(coordinator, agentId, wsId);
  } else if (action.type === chatTranscriptSnapshotRerequested.type) {
    const [wsId, agentId] = action.payload as ReturnType<
      typeof chatTranscriptSnapshotRerequested
    >['payload'];
    yield* handleSnapshotRerequest(coordinator, agentId, wsId);
  } else if (action.type === clearCurrentlyViewedAgent.type) {
    const [scopeAgentId] = action.payload as ReturnType<
      typeof clearCurrentlyViewedAgent
    >['payload'];
    if (scopeAgentId && (yield* isChiefChatAgent(coordinator, scopeAgentId))) {
      if (!isTranscriptRetained(coordinator, scopeAgentId)) enqueueClose(coordinator, scopeAgentId);
    } else if ((yield* selectCurrentlyViewedAgentId.effect()) === null) {
      // Same-agent remount hole in the monorepo#1215 guard (monorepo#2864):
      // on a ChatPanel remount for the SAME agent, the new instance's
      // initializeChatRequested dedupes against the standing subscription and
      // its markAgentAsViewed is a reducer no-op (already viewed) — so the
      // old instance's trailing scoped clear APPLIES (viewed → null) and
      // would close the very subscription the remounted panel depends on,
      // dropping the snapshot meta with no seq-0 emit coming (the remount's
      // open was consumed by the dedup). Spare leased agents: the remounted
      // panel acquired its lease synchronously at mount (before this
      // trailing clear could land in any flush ordering) and its in-flight
      // hydration holds one too, while the departing instance released its
      // OWN lease before dispatching this clear — so a genuine final close
      // leaves the agent unleased and the sweep closes it immediately. The
      // spare defers the close, it never cancels it: each spared agent is
      // revisited when its last lease releases
      // (runDeferredSweepCloseIfUnleased), so a close-mid-load still tears
      // the subscription down instead of leaking it.
      const leased = new Set<string>();
      for (const slotAgentId of coordinator.slots.keys()) {
        if (yield* call(hasChatInterestLease, slotAgentId)) leased.add(slotAgentId);
      }
      for (const [slotAgentId, slot] of coordinator.slots.entries()) {
        if (slot.wsId !== CHIEF_WORKSPACE_ID && leased.has(slotAgentId)) {
          coordinator.pendingSweepCloses.add(slotAgentId);
        }
      }
      closeMatchingSlots(
        coordinator,
        (agentId, slot) =>
          slot.wsId !== CHIEF_WORKSPACE_ID &&
          !isTranscriptRetained(coordinator, agentId) &&
          !leased.has(agentId),
      );
    } else if (scopeAgentId) {
      // Another agent is still viewed, so this scoped clear was a reducer
      // no-op (monorepo#1215's cross-agent guard) — but the CLEARED agent's
      // own slot may still be standing: a sibling spared from the viewed
      // -agent swap (monorepo#2917) whose subscription outlived the swap.
      // When its tab later deactivates or its panel destroys (both dispatch
      // this scoped clear), no sweep would otherwise reach the sibling and
      // its subscription would leak until an unrelated swap or session
      // teardown. Close the scoped agent's OWN slot — never the viewed
      // agent's, preserving the #1215 guard: immediately when no lease
      // remains (the dispatching panel was the last consumer and released
      // in onDestroy first), deferred through the spare-then-revisit
      // contract while a lease is still held (a cached-but-mounted
      // deactivated panel, a remounting instance, or an in-flight
      // hydration).
      if (isTranscriptRetained(coordinator, scopeAgentId)) {
        coordinator.pendingSweepCloses.delete(scopeAgentId);
      } else if (!(yield* call(hasChatInterestLease, scopeAgentId))) {
        enqueueClose(coordinator, scopeAgentId);
      } else {
        coordinator.pendingSweepCloses.add(scopeAgentId);
      }
    }
  } else if (
    action.type === bulkUpsertSessions.type ||
    action.type === restoreStoredSessions.type
  ) {
    // Reducers commit the entire session batch before saga observers receive
    // this action. It is the sole shell-ready signal for pending snapshots;
    // membership-only per-agent upserts must not replay against a missing shell.
    // A stored-snapshot restore reinstates the shell the same way.
    const [sessions] = action.payload as [AgentSession[]];
    for (const session of sessions) replayPendingSnapshot(coordinator, session.id);
  } else if (action.type === removeSession.type) {
    const [agentId] = action.payload as ReturnType<typeof removeSession>['payload'];
    removeRetainedAgent(coordinator, agentId);
    enqueueClose(coordinator, agentId, true);
  } else if (action.type === removeWorkspaceSessions.type) {
    const [wsId] = action.payload as ReturnType<typeof removeWorkspaceSessions>['payload'];
    removeRetainedWorkspace(coordinator, wsId);
    closeMatchingSlots(coordinator, (_agentId, slot) => slot.wsId === wsId, true);
  } else if (action.type === workspaceDeleted.type) {
    const [wsId, agentIds] = action.payload as ReturnType<typeof workspaceDeleted>['payload'];
    removeRetainedWorkspace(coordinator, wsId);
    for (const agentId of agentIds) {
      resumeAnchors.delete(agentId);
      condensedResumeSeqs.delete(agentId);
    }
    closeMatchingSlots(
      coordinator,
      (agentId, slot) => slot.wsId === wsId || agentIds.includes(agentId),
      true,
    );
  } else if (
    action.type === setCondensedConversation.type ||
    action.type === toggleCondensedConversation.type
  ) {
    if (!(yield* selectCondensedTimelineSupported.effect())) return;
    const wantCondensed = yield* selectCondensedConversation.effect();
    const activeSlots = [...coordinator.slots.entries()].filter(
      ([, slot]) => slot.desiredToken !== undefined,
    );
    for (const [agentId, slot] of activeSlots) {
      const condensedActive = (yield* selectCondensedTimelineAgentState.effect(agentId)).active;
      if (condensedActive === wantCondensed) continue;
      const wsId =
        slot.wsId ??
        coordinator.subscriptions.get(agentId)?.wsId ??
        (yield* selectAgentSession.effect(agentId))?.workspaceId;
      const close = enqueueClose(coordinator, agentId, true);
      // Suppress resume across Condensed <-> Raw mode switches so a Raw open
      // never resumes from the sparse flattened subset and drops collapsed history.
      resumeAnchors.set(agentId, '');
      condensedResumeSeqs.set(agentId, -1);
      yield* enqueueOpen(coordinator, agentId, wsId, [close]);
    }
  } else {
    coordinator.retainedTranscriptOwners.clear();
    coordinator.retainedTranscriptAgents.clear();
    closeMatchingSlots(coordinator, () => true, true);
  }
}

function* watchSubscriptionEvents(coordinator: SubscriptionCoordinator): SagaGenerator<void> {
  while (true) {
    const event = yield* take(coordinator.events);
    yield* handleSubscriptionEvent(coordinator, event);
  }
}

/**
 * Drain LAST-lease releases into the deferred sweep-close revisit. The lease
 * registry notifies synchronously (a panel's onDestroy, a hydration worker's
 * finally — including on saga CANCELLATION, where no settle/fail action
 * follows); the channel re-enters the saga runtime so the revisit runs with
 * ordinary effect semantics after the release completes.
 */
function* watchLeaseReleases(coordinator: SubscriptionCoordinator): SagaGenerator<void> {
  while (true) {
    const agentId = yield* take(coordinator.leaseReleases);
    yield* runDeferredSweepCloseIfUnleased(coordinator, agentId);
  }
}

function disposeCoordinator(coordinator: SubscriptionCoordinator): string[] {
  const agentIds = [...coordinator.subscriptions.keys()];
  coordinator.events.close();
  for (const [slotAgentId, slot] of coordinator.slots.entries()) {
    slot.desiredToken = undefined;
    slot.channel.close();
    slot.acquisition?.dispose();
    // Slots may hold an open in flight that never installed a standing
    // registration — clear its acquiring marker so the read-saga probe
    // cannot see a stale acquisition after the coordinator is torn down.
    clearChatSubscriptionAcquiring(slotAgentId);
  }
  for (const entry of coordinator.subscriptions.values()) entry.acquisition.dispose();
  for (const agentId of agentIds) clearStandingChatSubscription(agentId);
  coordinator.subscriptions.clear();
  coordinator.slots.clear();
  // Watcher tasks are forked children of the root saga — cancellation
  // retires them; only the bookkeeping map needs clearing.
  coordinator.revealGateWatchers.clear();
  coordinator.pendingSweepCloses.clear();
  coordinator.retainedTranscriptOwners.clear();
  coordinator.retainedTranscriptAgents.clear();
  return agentIds;
}

/** Root-owned standing chat subscription lifecycle. */
export function* chatSubscribeSaga(): SagaGenerator<void> {
  const coordinator: SubscriptionCoordinator = {
    subscriptions: new Map(),
    slots: new Map(),
    events: createChannel(buffers.expanding<ChatSubscriptionEvent>()),
    locallyStartedTurns: new Map(),
    revealGateWatchers: new Map(),
    leaseReleases: createChannel(buffers.expanding<string>()),
    pendingSweepCloses: new Set(),
    retainedTranscriptOwners: new Map(),
    retainedTranscriptAgents: new Map(),
  };
  const unsubscribeLeaseReleases = onLastChatInterestLeaseReleased((agentId) =>
    coordinator.leaseReleases.put(agentId),
  );
  const lifecycleActions = yield* actionChannel(
    [
      initializeChatRequested,
      retainedChatTranscriptsSet,
      chatSendStarted,
      streamStatusReceived,
      streamActivityReceived,
      agentStreamUpdateReceived,
      markAgentAsViewed,
      transcriptHydrationSettled,
      refreshChatTranscriptRequested,
      chatTranscriptSnapshotRerequested,
      clearCurrentlyViewedAgent,
      bulkUpsertSessions,
      restoreStoredSessions,
      removeSession,
      removeWorkspaceSessions,
      workspaceDeleted,
      clearAllSessions,
      setCondensedConversation,
      toggleCondensedConversation,
    ],
    buffers.expanding<ChatSubscribeAction>(),
  );
  yield* fork(watchSubscriptionEvents, coordinator);
  yield* fork(watchLeaseReleases, coordinator);
  try {
    while (true) {
      const action = (yield* take(lifecycleActions)) as ChatSubscribeAction;
      try {
        yield* routeLifecycleAction(coordinator, action);
      } catch (error) {
        logger.error('chat-subscribe saga action failed', error);
      }
    }
  } finally {
    unsubscribeLeaseReleases();
    lifecycleActions.close();
    coordinator.leaseReleases.close();
    const agentIds = disposeCoordinator(coordinator);
    for (const agentId of agentIds) {
      yield* put(chatLiveStreamPhaseChanged(agentId, null));
      yield* clearStaleStreamingMessageFlags(agentId);
    }
    resumeAnchors.clear();
    condensedResumeSeqs.clear();
    coordinator.locallyStartedTurns.clear();
  }
}
