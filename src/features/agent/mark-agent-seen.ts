/**
 * Fire-and-forget `agent.markSeen` triggers (PROTOCOL §5.5).
 *
 * The seen marker advances at four DISCRETE moments — never continuously
 * from scroll position:
 *
 *   1. Turn finish — `streamEnded` (terminal `agent:stream:end`) while the
 *      conversation is the currently viewed tab AND the window is focused.
 *   2. User send — the user sends a message in the conversation
 *      (`sendMessage`): composing there is proof they saw the transcript.
 *   3. Stop-looking boundary — the divider-session boundary seam (chat tab
 *      close / active-workspace switch, or `chatViewEnded` from a chat
 *      surface outside the agent tabs such as the Home preview) fires for
 *      the affected agents.
 *   4. View — the conversation becomes the currently viewed tab
 *      (`markAgentAsViewed`) while its newest persisted message is an
 *      assistant reply: opening an already-finished conversation is reading
 *      it, and no later turn-finish will arrive to advance the marker.
 *      The transcript for a newly viewed agent arrives via the
 *      `chat.subscribe` seq-0 snapshot AFTER `markAgentAsViewed`, and on a
 *      remote daemon that can land after the debounce — so a view fire that
 *      finds no persisted message re-arms, and the saga re-fires it once the
 *      transcript hydrates (`markAgentSeenOnTranscriptHydrated`).
 *
 * The unread-tracking root saga observes all four triggers. Each trigger targets the newest
 * PERSISTED message id at fire time — streaming/partial rows are never
 * eligible. The daemon persists `lastSeenMessageId` (served on AgentLite,
 * converging via `agent:updated`), so callers never await the mutation:
 * failures roll back the dedupe record and the next trigger retries.
 *
 * Turn-finish and user-send are debounced per agent so bursts coalesce into
 * one call (and the canonical persisted user-message echo from
 * `chat.subscribe` can replace the optimistic local row before the target id
 * is read); gates are re-evaluated from live store state when the timer
 * fires. Boundary triggers fire immediately — a debounce would outlive the
 * viewing session.
 *
 * Dependency-light per src/store/renderer/AGENTS.md: the appClient seam and
 * store are dynamically imported at fire time; the only module-scope store
 * imports are slice action types (no selector modules).
 */
import type { AgentMessage } from '$shared/types';
import { deriveAgentHasUnread } from '$shared/utils/agent-unread';
import { updateSession } from '$store/renderer/slices/agent-session/agent-session-slice';

/** Debounce window for coalescing turn-finish / user-send bursts. */
export const MARK_AGENT_SEEN_DEBOUNCE_MS = 1000;

/** Gates re-evaluated from live store state when a trigger fires. */
interface FireGates {
  /**
   * Turn-finish and view: the conversation must still be the currently
   * viewed one and the window focused. User-send and boundary triggers carry
   * their own proof of looking, so they skip both gates.
   */
  requireViewedAndFocused: boolean;
  /**
   * View only: the newest persisted message must be an assistant reply —
   * a finished turn the user is reading. Without it a mid-turn view (newest
   * persisted row is the user's own message) would advance the marker for
   * a reply that has not arrived yet; turn-finish covers that case.
   */
  requireAssistantTail?: boolean;
}

interface PendingTrigger {
  timer: ReturnType<typeof setTimeout>;
  gates: FireGates;
}

const VIEW_GATES: FireGates = { requireViewedAndFocused: true, requireAssistantTail: true };

const pendingByAgent = new Map<string, PendingTrigger>();
const lastSentByAgent = new Map<string, string>();
/**
 * The agent whose view trigger fired before its transcript hydrated (no
 * persisted message in the store yet). `markAgentSeenOnTranscriptHydrated`
 * consumes it to re-fire the view gates once the transcript lands. A single
 * slot, not a set: only the currently viewed conversation can be starved this
 * way, so a fresh view of any agent, or the end of the viewing session
 * (boundary / cleared view), releases it — bookkeeping cannot accumulate per
 * agent across a long-lived renderer.
 */
let viewAwaitingTranscript: string | null = null;
/** Gates the deferred trigger(s) re-fire with: the least strict of those deferred. */
let awaitingTranscriptGates: FireGates = VIEW_GATES;

function deferUntilTranscript(agentId: string, gates: FireGates): void {
  awaitingTranscriptGates =
    viewAwaitingTranscript === agentId
      ? {
          requireViewedAndFocused: true,
          requireAssistantTail:
            awaitingTranscriptGates.requireAssistantTail === true &&
            gates.requireAssistantTail === true,
        }
      : gates;
  viewAwaitingTranscript = agentId;
}

/**
 * Release the view re-arm. Without an id (the viewed conversation was
 * cleared) it always drops; with one, only when that agent holds the slot.
 */
export function releaseViewAwaitingTranscript(agentId?: string): void {
  if (agentId === undefined || viewAwaitingTranscript === agentId) {
    viewAwaitingTranscript = null;
  }
}

/**
 * Bound on the per-agent dedupe map so it cannot grow without limit across
 * many agent sessions in a long-lived renderer. Eviction is LRU-ish: Map
 * iteration order is insertion order and `recordLastSent` re-inserts on every
 * write, so the first key is always the least recently sent.
 */
export const MARK_AGENT_SEEN_DEDUPE_LIMIT = 200;

function recordLastSent(agentId: string, messageId: string): void {
  lastSentByAgent.delete(agentId);
  lastSentByAgent.set(agentId, messageId);
  if (lastSentByAgent.size > MARK_AGENT_SEEN_DEDUPE_LIMIT) {
    const oldest = lastSentByAgent.keys().next().value;
    if (oldest !== undefined) lastSentByAgent.delete(oldest);
  }
}

/**
 * Newest persisted message in transcript order — streaming rows (partial
 * assistant output not yet persisted daemon-side) are never eligible: the
 * marker must only ever point at a message the daemon can resolve.
 */
function newestPersistedMessage(messages: readonly AgentMessage[]): AgentMessage | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.isStreaming) continue;
    if (typeof message.id === 'string' && message.id.length > 0) return message;
  }
  return null;
}

/** Id of the newest persisted message, or null when none qualifies. */
export function newestPersistedMessageId(messages: readonly AgentMessage[]): string | null {
  return newestPersistedMessage(messages)?.id ?? null;
}

/**
 * Turn-finish trigger: debounced, and gated at fire time on the conversation
 * still being the currently viewed one AND the window being focused — a tab
 * switch or blur during the debounce window silently drops the request.
 */
export function markAgentSeenOnTurnFinish(agentId: string): void {
  scheduleDebounced(agentId, { requireViewedAndFocused: true });
}

/**
 * User-send trigger: the user just composed a message in this conversation,
 * which is itself proof they were looking — no viewed/focus gate. Debounced
 * so the canonical persisted user-message echo (chat.subscribe) can replace
 * the optimistic local row before the target id is read.
 */
export function markAgentSeenOnUserSend(agentId: string): void {
  scheduleDebounced(agentId, { requireViewedAndFocused: false });
}

/**
 * View trigger: the conversation just became the currently viewed tab
 * (`markAgentAsViewed`). Covers opening an ALREADY-FINISHED conversation —
 * no terminal stream event will ever arrive for it, so without this trigger
 * the agent's marker (and the workspace unread dot derived from it) would
 * only clear at a stop-looking boundary. Debounced with the viewed/focus
 * gates plus the assistant-tail gate: a mid-turn view is left to the
 * turn-finish trigger.
 */
export function markAgentSeenOnView(agentId: string): void {
  // Viewing a conversation ends any other conversation's viewing session.
  releaseViewAwaitingTranscript();
  scheduleDebounced(agentId, VIEW_GATES);
}

/**
 * Window-focus retry of the view trigger: re-checks the viewed conversation
 * when OS focus returns so a reply that finished while unfocused is marked
 * seen once the user looks back. Never displaces an already-pending trigger.
 */
export function markAgentSeenOnWindowFocus(agentId: string): void {
  if (pendingByAgent.has(agentId)) return;
  scheduleDebounced(agentId, VIEW_GATES);
}

/**
 * Transcript-hydrated re-arm of the view trigger: the conversation's
 * transcript just landed in the store (`chat.subscribe` seq-0 snapshot /
 * hydration settled). Only re-fires for an agent whose viewed trigger already
 * fired against an empty or still-loading transcript — the user has been
 * looking at the conversation since, so this fires immediately with the
 * deferred trigger's gates re-evaluated from live state. Never
 * displaces a pending debounced trigger: that trigger reads the hydrated
 * transcript itself when it fires, and its own gates must win.
 */
export function markAgentSeenOnTranscriptHydrated(agentId: string): void {
  if (viewAwaitingTranscript !== agentId) return;
  if (pendingByAgent.has(agentId)) return;
  viewAwaitingTranscript = null;
  void fire(agentId, awaitingTranscriptGates);
}

/**
 * Stop-looking boundary trigger (divider-session boundary seam: chat tab
 * close / active-workspace switch). Fires IMMEDIATELY for each affected
 * agent — the user was looking right up to the boundary, and a debounce
 * would outlive the viewing session. Supersedes any pending debounce.
 */
export function markAgentSeenAtBoundary(agentIds: readonly string[]): void {
  for (const agentId of agentIds) {
    if (typeof agentId !== 'string' || agentId.length === 0) continue;
    cancelPendingMarkAgentSeen(agentId);
    releaseViewAwaitingTranscript(agentId);
    void fire(agentId, { requireViewedAndFocused: false });
  }
}

/** Drop any pending debounced trigger for the agent. */
export function cancelPendingMarkAgentSeen(agentId: string): void {
  const pending = pendingByAgent.get(agentId);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingByAgent.delete(agentId);
}

/**
 * Debounce per agent (trailing edge): re-triggering restarts the timer, and
 * the target id + gates are read fresh from the store when it fires, so a
 * burst produces one call carrying the newest persisted id. The LAST
 * trigger's gates win — a user send during a pending turn-finish window
 * drops the viewed/focus gate, since the send is itself proof of looking.
 */
function scheduleDebounced(agentId: string, gates: FireGates): void {
  cancelPendingMarkAgentSeen(agentId);
  releaseViewAwaitingTranscript(agentId);
  const timer = setTimeout(() => {
    pendingByAgent.delete(agentId);
    void fire(agentId, gates);
  }, MARK_AGENT_SEEN_DEBOUNCE_MS);
  pendingByAgent.set(agentId, { timer, gates });
}

/**
 * Fire-time seams, dynamically imported once and shared by every fire —
 * concurrent triggers (e.g. a multi-agent boundary) await the same in-flight
 * import instead of racing duplicate loads.
 */
let seamsPromise: Promise<{
  appStore: (typeof import('$store/renderer/store'))['store'];
  appClient: (typeof import('$lib/client'))['appClient'];
}> | null = null;

function loadSeams(): NonNullable<typeof seamsPromise> {
  seamsPromise ??= Promise.all([import('$store/renderer/store'), import('$lib/client')]).then(
    ([storeModule, clientModule]) => ({
      appStore: storeModule.store,
      appClient: clientModule.appClient,
    }),
  );
  return seamsPromise;
}

type AgentUnreadInputs = Parameters<typeof deriveAgentHasUnread>[0];

type SeenStoreState = {
  unreadTracking?: { currentlyViewedAgentId: string | null };
  chatState?: { byAgentId: Record<string, { initialHistoryPending?: boolean }> };
  agentSessions?: {
    byAgentId: Record<
      string,
      | (AgentUnreadInputs & { workspaceId?: unknown; messages?: readonly AgentMessage[] })
      | undefined
    >;
  };
};

/**
 * Resolve the gates and the target message id from live store state, then
 * send at most one request. Never throws and never blocks the caller.
 */
async function fire(agentId: string, gates: FireGates): Promise<void> {
  let recordedId: string | null = null;
  let tracked = false;
  let resolvedStore: Awaited<ReturnType<typeof loadSeams>>['appStore'] | null = null;

  const settle = (success: boolean) => {
    if (!success && recordedId !== null && lastSentByAgent.get(agentId) === recordedId) {
      // Roll back the dedupe record so the next trigger retries naturally.
      lastSentByAgent.delete(agentId);
    }
    if (tracked && resolvedStore && recordedId !== null) {
      settleOptimisticMarker(resolvedStore, agentId, recordedId, success);
    }
  };

  try {
    const { appStore, appClient } = await loadSeams();
    resolvedStore = appStore;

    // Dependency-light one-time state read (no selector imports).
    const state = appStore.state as SeenStoreState;

    if (gates.requireViewedAndFocused) {
      // Viewed gate: the conversation must still be the one on screen.
      if (state.unreadTracking?.currentlyViewedAgentId !== agentId) return;
      // Window focus gate: never advance the marker while the app is in the
      // background — the user is not actually seeing the messages.
      if (typeof document !== 'undefined' && !document.hasFocus()) return;
    }

    const session = state.agentSessions?.byAgentId[agentId];
    if (!session) return;
    const workspaceId = typeof session.workspaceId === 'string' ? session.workspaceId : '';
    if (workspaceId.length === 0) return;
    // Preserve the entry unread boundary until older rows carrying its anchor
    // arrive: a viewed trigger (view, focus, or a turn ending mid-transfer) that
    // advanced the marker first would erase the divider the panel is about to
    // latch. The hydration re-fire marks the newest reply once history lands.
    if (
      gates.requireViewedAndFocused &&
      state.chatState?.byAgentId[agentId]?.initialHistoryPending
    ) {
      deferUntilTranscript(agentId, gates);
      return;
    }
    const messages = session.messages ?? [];
    const target = newestPersistedMessage(messages);
    if (!target) {
      // View trigger that beat the transcript: re-arm so the hydration
      // re-fire can target the newest persisted message once it lands.
      if (gates.requireAssistantTail) deferUntilTranscript(agentId, gates);
      return;
    }
    // Assistant-tail gate (view trigger): only a finished assistant reply
    // counts as read-by-viewing; a user-message tail means a turn is in
    // flight and turn-finish will handle it.
    if (gates.requireAssistantTail && target.role !== 'assistant') return;
    const messageId = target.id;

    // Dedupe: the daemon call is idempotent but there is no point re-sending
    // the same marker id.
    if (lastSentByAgent.get(agentId) === messageId) return;
    recordLastSent(agentId, messageId);
    recordedId = messageId;

    // Monotonically advance the cached marker in Redux before awaiting the RPC
    // so a fast workspace switch-back cannot latch a stale divider while the
    // daemon's `agent:updated` push is still in flight.
    const storeMarker =
      typeof session.metadata?.lastSeenMessageId === 'string'
        ? session.metadata.lastSeenMessageId
        : undefined;
    let entry = optimisticByAgent.get(agentId);
    // While older rows load, the open panel may still latch its divider from
    // the current marker; let the daemon push advance it instead.
    const historyPending = state.chatState?.byAgentId[agentId]?.initialHistoryPending === true;
    if (
      !historyPending &&
      storeMarker !== messageId &&
      isNewerMarker(messages, messageId, storeMarker)
    ) {
      if (!entry) {
        entry = { confirmed: storeMarker, written: messageId, pending: 0 };
        optimisticByAgent.set(agentId, entry);
      }
      entry.written = messageId;
      const optimisticMetadata = { ...session.metadata, lastSeenMessageId: messageId };
      appStore.dispatch(
        updateSession(agentId, {
          metadataPatch: { lastSeenMessageId: { op: 'set', value: messageId } },
          hasUnread: deriveAgentHasUnread({ ...session, metadata: optimisticMetadata }),
        }),
      );
    }
    if (entry) {
      entry.pending += 1;
      tracked = true;
    }

    const result = await appClient.agents.markSeen({ workspaceId, agentId, messageId });
    settle(result.success);
  } catch {
    // Fire-and-forget: the marker stays behind and the next trigger retries.
    settle(false);
  }
}

/**
 * Optimistic marker bookkeeping per agent while `agent.markSeen` requests are
 * in flight. `confirmed` is the newest marker the daemon is known to hold, so
 * a failed optimistic value can never become a rollback baseline; the store is
 * reconciled only once the last overlapping request settles.
 */
interface OptimisticMarker {
  confirmed: string | undefined;
  written: string;
  pending: number;
}

const optimisticByAgent = new Map<string, OptimisticMarker>();

function isNewerMarker(
  messages: readonly AgentMessage[],
  candidate: string,
  baseline: string | undefined,
): boolean {
  if (baseline === undefined) return true;
  const baselineIdx = messages.findIndex((m) => m.id === baseline);
  return baselineIdx === -1 || messages.findIndex((m) => m.id === candidate) > baselineIdx;
}

/**
 * True when both ids are in the loaded transcript and `incoming` comes before
 * `current`. The daemon marker only moves forward (§5.5), so such an inbound
 * marker is a late echo of an earlier `agent.markSeen`.
 */
export function isOlderLoadedMarker(
  messages: readonly { id?: unknown }[],
  incoming: string,
  current: unknown,
): boolean {
  if (typeof current !== 'string' || current === incoming) return false;
  const currentIdx = messages.findIndex((m) => m.id === current);
  if (currentIdx === -1) return false;
  const incomingIdx = messages.findIndex((m) => m.id === incoming);
  return incomingIdx !== -1 && incomingIdx < currentIdx;
}

/**
 * Record a marker the daemon confirmed (an inbound `agent:updated`) so a
 * failed in-flight optimistic write never rolls back past it, even when the
 * push itself was not applied to the store.
 */
export function recordConfirmedSeenMarker(
  agentId: string,
  messageId: string,
  messages: readonly AgentMessage[],
): void {
  const entry = optimisticByAgent.get(agentId);
  if (entry && isNewerMarker(messages, messageId, entry.confirmed)) entry.confirmed = messageId;
}

function settleOptimisticMarker(
  appStore: Awaited<ReturnType<typeof loadSeams>>['appStore'],
  agentId: string,
  messageId: string,
  success: boolean,
): void {
  const entry = optimisticByAgent.get(agentId);
  if (!entry) return;
  const latest = (appStore.state as SeenStoreState).agentSessions?.byAgentId[agentId];
  if (success && isNewerMarker(latest?.messages ?? [], messageId, entry.confirmed)) {
    entry.confirmed = messageId;
  }
  entry.pending -= 1;
  if (entry.pending > 0) return;
  optimisticByAgent.delete(agentId);
  if (entry.confirmed === entry.written) return;
  // Leave a marker some other write (e.g. a daemon `agent:updated`) replaced.
  if (!latest || latest.metadata?.lastSeenMessageId !== entry.written) return;
  const rollbackMetadata = { ...latest.metadata };
  if (entry.confirmed !== undefined) rollbackMetadata.lastSeenMessageId = entry.confirmed;
  else delete rollbackMetadata.lastSeenMessageId;
  appStore.dispatch(
    updateSession(agentId, {
      metadataPatch: {
        lastSeenMessageId:
          entry.confirmed !== undefined ? { op: 'set', value: entry.confirmed } : { op: 'clear' },
      },
      hasUnread: deriveAgentHasUnread({ ...latest, metadata: rollbackMetadata }),
    }),
  );
}
