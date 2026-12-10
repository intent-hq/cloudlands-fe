import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentMessage } from '$shared/types';

// FAKE seams only: `$lib/client` and `$store/renderer/store` are mocked so no
// request ever reaches the user's real daemon. The triggers dynamically import
// both at fire time; fake timers + advanceTimersByTimeAsync flush the debounce
// and the dynamic-import microtasks together.
const mockMarkSeen = vi.fn(
  async (_params: { workspaceId: string; agentId: string; messageId: string }) => ({
    success: true,
  }),
);
vi.mock('$lib/client', () => ({
  appClient: { agents: { markSeen: mockMarkSeen } },
}));

interface MockSession {
  workspaceId?: string;
  messages: AgentMessage[];
}
const mockState: {
  unreadTracking: { currentlyViewedAgentId: string | null };
  chatState?: { byAgentId: Record<string, { initialHistoryPending?: boolean }> };
  agentSessions: { byAgentId: Record<string, MockSession | undefined> };
} = {
  unreadTracking: { currentlyViewedAgentId: null },
  agentSessions: { byAgentId: {} },
};
// Loaded up front: the store seam's dynamic import must settle within the fake-timer flush.
const { createAppStoreMockModule } = await vi.hoisted(
  () => import('$store/renderer/utils/test-helpers/store-mock'),
);
vi.mock('$store/renderer/store', () => createAppStoreMockModule({ state: () => mockState }));

import {
  MARK_AGENT_SEEN_DEBOUNCE_MS,
  MARK_AGENT_SEEN_DEDUPE_LIMIT,
  cancelPendingMarkAgentSeen,
  markAgentSeenAtBoundary,
  markAgentSeenOnTurnFinish,
  markAgentSeenOnTranscriptHydrated,
  markAgentSeenOnUserSend,
  markAgentSeenOnView,
  newestPersistedMessageId,
  releaseViewAwaitingTranscript,
} from './mark-agent-seen';

function msg(id: string, isStreaming = false, role = 'assistant'): AgentMessage {
  return { id, role, contentBlocks: [], isStreaming } as unknown as AgentMessage;
}

// Distinct agent ids per test: the module keeps a per-agent dedupe map across
// the suite (module-level state, intentional in production).
let agentSeq = 0;
function nextAgentId(): string {
  return `agent-${++agentSeq}`;
}

/** Seed a viewed conversation with a persisted transcript in the mock store. */
function seedSession(
  agentId: string,
  overrides: Partial<MockSession> = {},
  { viewed = true }: { viewed?: boolean } = {},
): void {
  mockState.agentSessions.byAgentId[agentId] = {
    workspaceId: 'ws-1',
    messages: [msg('msg-1')],
    ...overrides,
  };
  if (viewed) mockState.unreadTracking.currentlyViewedAgentId = agentId;
}

async function fireDebounce(): Promise<void> {
  await vi.advanceTimersByTimeAsync(MARK_AGENT_SEEN_DEBOUNCE_MS + 1);
}

/** Flush the dynamic-import microtasks behind an immediate (boundary) fire. */
async function flushImmediate(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await vi.advanceTimersByTimeAsync(0);
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  mockState.unreadTracking.currentlyViewedAgentId = null;
  mockState.agentSessions.byAgentId = {};
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('newestPersistedMessageId', () => {
  it('returns the last message id, skipping streaming rows', () => {
    expect(newestPersistedMessageId([msg('m1'), msg('m2'), msg('m3', true)])).toBe('m2');
  });

  it('returns null for an empty or all-streaming transcript', () => {
    expect(newestPersistedMessageId([])).toBeNull();
    expect(newestPersistedMessageId([msg('m1', true)])).toBeNull();
  });
});

describe('markAgentSeenOnTurnFinish (debounced, viewed + focused gates)', () => {
  it('fires agent.markSeen once after the debounce with the newest persisted id', async () => {
    const agentId = nextAgentId();
    seedSession(agentId, { messages: [msg('msg-1'), msg('msg-2'), msg('msg-3', true)] });

    markAgentSeenOnTurnFinish(agentId);
    expect(mockMarkSeen).not.toHaveBeenCalled(); // nothing before the debounce
    await fireDebounce();

    expect(mockMarkSeen).toHaveBeenCalledTimes(1);
    expect(mockMarkSeen).toHaveBeenCalledWith({
      workspaceId: 'ws-1',
      agentId,
      messageId: 'msg-2',
    });
  });

  it('coalesces a burst into one call carrying the fire-time newest id', async () => {
    const agentId = nextAgentId();
    seedSession(agentId);

    markAgentSeenOnTurnFinish(agentId);
    await vi.advanceTimersByTimeAsync(MARK_AGENT_SEEN_DEBOUNCE_MS / 2);
    mockState.agentSessions.byAgentId[agentId]!.messages = [msg('msg-1'), msg('msg-2')];
    markAgentSeenOnTurnFinish(agentId); // restarts the trailing edge
    await fireDebounce();

    expect(mockMarkSeen).toHaveBeenCalledTimes(1);
    expect(mockMarkSeen).toHaveBeenCalledWith({
      workspaceId: 'ws-1',
      agentId,
      messageId: 'msg-2',
    });
  });

  it('drops the request when another agent is the currently viewed one', async () => {
    const agentId = nextAgentId();
    seedSession(agentId, {}, { viewed: false });
    mockState.unreadTracking.currentlyViewedAgentId = 'agent-other';

    markAgentSeenOnTurnFinish(agentId);
    await fireDebounce();
    expect(mockMarkSeen).not.toHaveBeenCalled();
  });

  it('drops the request when the window is not focused at fire time', async () => {
    const agentId = nextAgentId();
    seedSession(agentId);
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);

    markAgentSeenOnTurnFinish(agentId);
    await fireDebounce();
    expect(mockMarkSeen).not.toHaveBeenCalled();
  });

  it('drops the request when there is no persisted message id (streaming-only)', async () => {
    const agentId = nextAgentId();
    seedSession(agentId, { messages: [msg('m1', true)] });

    markAgentSeenOnTurnFinish(agentId);
    await fireDebounce();
    expect(mockMarkSeen).not.toHaveBeenCalled();
  });

  it('drops the request when the session is unknown or has no workspaceId', async () => {
    const unknownAgent = nextAgentId();
    mockState.unreadTracking.currentlyViewedAgentId = unknownAgent;
    markAgentSeenOnTurnFinish(unknownAgent);
    await fireDebounce();

    const noWsAgent = nextAgentId();
    seedSession(noWsAgent, { workspaceId: undefined });
    markAgentSeenOnTurnFinish(noWsAgent);
    await fireDebounce();

    expect(mockMarkSeen).not.toHaveBeenCalled();
  });

  it('dedupes: the same marker id is not re-sent', async () => {
    const agentId = nextAgentId();
    seedSession(agentId);

    markAgentSeenOnTurnFinish(agentId);
    await fireDebounce();
    markAgentSeenOnTurnFinish(agentId); // same msg-1
    await fireDebounce();

    expect(mockMarkSeen).toHaveBeenCalledTimes(1);
  });

  it('advances to a newer marker id after a dedupe hit', async () => {
    const agentId = nextAgentId();
    seedSession(agentId);

    markAgentSeenOnTurnFinish(agentId);
    await fireDebounce();
    mockState.agentSessions.byAgentId[agentId]!.messages = [msg('msg-1'), msg('msg-2')];
    markAgentSeenOnTurnFinish(agentId);
    await fireDebounce();

    expect(mockMarkSeen).toHaveBeenCalledTimes(2);
    expect(mockMarkSeen).toHaveBeenLastCalledWith({
      workspaceId: 'ws-1',
      agentId,
      messageId: 'msg-2',
    });
  });

  it('cancelPendingMarkAgentSeen drops a pending debounce', async () => {
    const agentId = nextAgentId();
    seedSession(agentId);

    markAgentSeenOnTurnFinish(agentId);
    cancelPendingMarkAgentSeen(agentId);
    await fireDebounce();
    expect(mockMarkSeen).not.toHaveBeenCalled();
  });

  it('rolls back the dedupe record on a failed mutation so the next trigger retries', async () => {
    const agentId = nextAgentId();
    seedSession(agentId);
    mockMarkSeen.mockResolvedValueOnce({ success: false } as { success: boolean });

    markAgentSeenOnTurnFinish(agentId);
    await fireDebounce();
    markAgentSeenOnTurnFinish(agentId); // same msg-1 retries
    await fireDebounce();

    expect(mockMarkSeen).toHaveBeenCalledTimes(2);
  });

  it('is error-tolerant: a rejected mutation is swallowed and the id retries', async () => {
    const agentId = nextAgentId();
    seedSession(agentId);
    mockMarkSeen.mockRejectedValueOnce(new Error('daemon offline'));

    markAgentSeenOnTurnFinish(agentId);
    await fireDebounce(); // must not surface an unhandled rejection
    markAgentSeenOnTurnFinish(agentId);
    await fireDebounce();

    expect(mockMarkSeen).toHaveBeenCalledTimes(2);
  });

  it('bounds the dedupe map: evicted agents re-send their marker (no unbounded growth)', async () => {
    // Fill the dedupe map past the limit with other agents; the first agent's
    // record is evicted (insertion-order LRU), so re-triggering the same
    // marker id for it fires again instead of being deduped forever.
    const firstAgentId = nextAgentId();
    seedSession(firstAgentId);
    markAgentSeenOnTurnFinish(firstAgentId);
    await fireDebounce();
    expect(mockMarkSeen).toHaveBeenCalledTimes(1);

    for (let i = 0; i < MARK_AGENT_SEEN_DEDUPE_LIMIT; i++) {
      const otherId = nextAgentId();
      seedSession(otherId);
      markAgentSeenOnTurnFinish(otherId);
      await fireDebounce();
    }

    seedSession(firstAgentId); // same msg-1, re-viewed
    markAgentSeenOnTurnFinish(firstAgentId);
    await fireDebounce();
    expect(mockMarkSeen).toHaveBeenCalledTimes(MARK_AGENT_SEEN_DEDUPE_LIMIT + 2);
  });
});

describe('markAgentSeenOnUserSend (debounced, no viewed/focus gates)', () => {
  it('fires even when the window is blurred and another agent is viewed', async () => {
    const agentId = nextAgentId();
    seedSession(agentId, {}, { viewed: false });
    mockState.unreadTracking.currentlyViewedAgentId = 'agent-other';
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);

    markAgentSeenOnUserSend(agentId);
    await fireDebounce();

    expect(mockMarkSeen).toHaveBeenCalledTimes(1);
    expect(mockMarkSeen).toHaveBeenCalledWith({
      workspaceId: 'ws-1',
      agentId,
      messageId: 'msg-1',
    });
  });

  it('a user send during a pending turn-finish window replaces its gates', async () => {
    const agentId = nextAgentId();
    seedSession(agentId, {}, { viewed: false }); // never the viewed agent

    markAgentSeenOnTurnFinish(agentId); // would be dropped by the viewed gate
    await vi.advanceTimersByTimeAsync(MARK_AGENT_SEEN_DEBOUNCE_MS / 2);
    markAgentSeenOnUserSend(agentId); // proof of looking — replaces the pending trigger
    await fireDebounce();

    expect(mockMarkSeen).toHaveBeenCalledTimes(1);
  });

  it('never targets streaming rows (optimistic/streaming-only transcript is dropped)', async () => {
    const agentId = nextAgentId();
    seedSession(agentId, { messages: [msg('m1', true)] });

    markAgentSeenOnUserSend(agentId);
    await fireDebounce();
    expect(mockMarkSeen).not.toHaveBeenCalled();
  });
});

describe('markAgentSeenAtBoundary (immediate, stop-looking boundary)', () => {
  it('fires immediately for each affected agent without waiting for the debounce', async () => {
    const agentA = nextAgentId();
    const agentB = nextAgentId();
    seedSession(agentA, {}, { viewed: false });
    seedSession(agentB, { messages: [msg('msg-9')] }, { viewed: false });

    markAgentSeenAtBoundary([agentA, agentB]);
    await flushImmediate();

    expect(mockMarkSeen).toHaveBeenCalledTimes(2);
    expect(mockMarkSeen).toHaveBeenCalledWith({
      workspaceId: 'ws-1',
      agentId: agentA,
      messageId: 'msg-1',
    });
    expect(mockMarkSeen).toHaveBeenCalledWith({
      workspaceId: 'ws-1',
      agentId: agentB,
      messageId: 'msg-9',
    });
  });

  it('supersedes a pending debounced trigger (no double send)', async () => {
    const agentId = nextAgentId();
    seedSession(agentId);

    markAgentSeenOnTurnFinish(agentId);
    markAgentSeenAtBoundary([agentId]);
    await flushImmediate();
    expect(mockMarkSeen).toHaveBeenCalledTimes(1);

    await fireDebounce(); // the cancelled debounce never fires
    expect(mockMarkSeen).toHaveBeenCalledTimes(1);
  });

  it('ignores blank ids and unknown sessions', async () => {
    markAgentSeenAtBoundary(['', nextAgentId()]);
    await flushImmediate();
    expect(mockMarkSeen).not.toHaveBeenCalled();
  });
});

describe('markAgentSeenOnView (debounced, viewed + focused + assistant-tail gates)', () => {
  it('clears an already-finished conversation on open (assistant tail)', async () => {
    const agentId = nextAgentId();
    seedSession(agentId, { messages: [msg('user-1', false, 'user'), msg('reply-1')] });

    markAgentSeenOnView(agentId);
    await fireDebounce();

    expect(mockMarkSeen).toHaveBeenCalledTimes(1);
    expect(mockMarkSeen).toHaveBeenCalledWith({
      workspaceId: 'ws-1',
      agentId,
      messageId: 'reply-1',
    });
  });

  it('drops a mid-turn view (newest persisted message is the user send)', async () => {
    const agentId = nextAgentId();
    seedSession(agentId, {
      messages: [msg('reply-1'), msg('user-2', false, 'user'), msg('partial', true)],
    });

    markAgentSeenOnView(agentId);
    await fireDebounce();
    expect(mockMarkSeen).not.toHaveBeenCalled();
  });

  it('drops the request when the conversation is no longer the viewed one', async () => {
    const agentId = nextAgentId();
    seedSession(agentId, {}, { viewed: false });
    mockState.unreadTracking.currentlyViewedAgentId = 'agent-other';

    markAgentSeenOnView(agentId);
    await fireDebounce();
    expect(mockMarkSeen).not.toHaveBeenCalled();
  });

  it('drops the request when the window is not focused at fire time', async () => {
    const agentId = nextAgentId();
    seedSession(agentId);
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);

    markAgentSeenOnView(agentId);
    await fireDebounce();
    expect(mockMarkSeen).not.toHaveBeenCalled();
  });

  it('dedupes against an id already sent by another trigger', async () => {
    const agentId = nextAgentId();
    seedSession(agentId);

    markAgentSeenOnTurnFinish(agentId);
    await fireDebounce();
    markAgentSeenOnView(agentId); // same msg-1 — no re-send
    await fireDebounce();

    expect(mockMarkSeen).toHaveBeenCalledTimes(1);
  });
});

describe('markAgentSeenOnTranscriptHydrated (re-arms a view trigger that beat the transcript)', () => {
  // Regression: on a remote daemon the chat.subscribe seq-0 snapshot can land
  // after the 1 s view debounce, so the view trigger fires against an empty
  // transcript and used to drop silently — the agent stayed unread forever.
  it('sends exactly one markSeen with the newest persisted id once the transcript hydrates', async () => {
    const agentId = nextAgentId();
    seedSession(agentId, { messages: [] });

    markAgentSeenOnView(agentId);
    await fireDebounce();
    expect(mockMarkSeen).not.toHaveBeenCalled(); // nothing to target yet

    mockState.agentSessions.byAgentId[agentId]!.messages = [
      msg('user-1', false, 'user'),
      msg('reply-1'),
    ];
    markAgentSeenOnTranscriptHydrated(agentId);
    await flushImmediate();

    expect(mockMarkSeen).toHaveBeenCalledTimes(1);
    expect(mockMarkSeen).toHaveBeenCalledWith({
      workspaceId: 'ws-1',
      agentId,
      messageId: 'reply-1',
    });

    // The re-arm is one-shot: a later hydration of the same transcript is a no-op.
    markAgentSeenOnTranscriptHydrated(agentId);
    await flushImmediate();
    expect(mockMarkSeen).toHaveBeenCalledTimes(1);
  });

  it('is a no-op when no view trigger was starved of a transcript', async () => {
    const agentId = nextAgentId();
    seedSession(agentId, { messages: [msg('reply-1')] });

    markAgentSeenOnTranscriptHydrated(agentId);
    await flushImmediate();
    expect(mockMarkSeen).not.toHaveBeenCalled();
  });

  it('keeps the viewed gate: no send when another agent is viewed by hydration time', async () => {
    const agentId = nextAgentId();
    seedSession(agentId, { messages: [] });

    markAgentSeenOnView(agentId);
    await fireDebounce();
    mockState.agentSessions.byAgentId[agentId]!.messages = [msg('reply-1')];
    mockState.unreadTracking.currentlyViewedAgentId = 'agent-other';
    markAgentSeenOnTranscriptHydrated(agentId);
    await flushImmediate();

    expect(mockMarkSeen).not.toHaveBeenCalled();
  });

  it('keeps the focus gate: no send when the window is unfocused by hydration time', async () => {
    const agentId = nextAgentId();
    seedSession(agentId, { messages: [] });

    markAgentSeenOnView(agentId);
    await fireDebounce();
    mockState.agentSessions.byAgentId[agentId]!.messages = [msg('reply-1')];
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    markAgentSeenOnTranscriptHydrated(agentId);
    await flushImmediate();

    expect(mockMarkSeen).not.toHaveBeenCalled();
  });

  it('keeps the assistant-tail gate: a hydrated mid-turn transcript is left to turn-finish', async () => {
    const agentId = nextAgentId();
    seedSession(agentId, { messages: [] });

    markAgentSeenOnView(agentId);
    await fireDebounce();
    mockState.agentSessions.byAgentId[agentId]!.messages = [
      msg('reply-1'),
      msg('user-2', false, 'user'),
      msg('partial', true),
    ];
    markAgentSeenOnTranscriptHydrated(agentId);
    await flushImmediate();

    expect(mockMarkSeen).not.toHaveBeenCalled();
  });

  it('does not displace a pending debounced trigger (user send keeps its gates)', async () => {
    const agentId = nextAgentId();
    seedSession(agentId, { messages: [] });

    markAgentSeenOnView(agentId);
    await fireDebounce();
    // The user composes in the still-empty conversation; the canonical echo
    // (user tail) hydrates before the send debounce fires.
    markAgentSeenOnUserSend(agentId);
    mockState.agentSessions.byAgentId[agentId]!.messages = [msg('user-1', false, 'user')];
    markAgentSeenOnTranscriptHydrated(agentId);
    await flushImmediate();
    expect(mockMarkSeen).not.toHaveBeenCalled();

    await fireDebounce();
    expect(mockMarkSeen).toHaveBeenCalledTimes(1);
    expect(mockMarkSeen).toHaveBeenCalledWith({
      workspaceId: 'ws-1',
      agentId,
      messageId: 'user-1',
    });
  });

  // The re-arm is bounded to the ONE conversation currently viewed: only a
  // fresh view can (re-)arm it, and anything that ends the viewing session
  // releases it, so a starved view fire never lingers per agent.
  it('viewing another conversation releases the starved re-arm of the previous one', async () => {
    const previous = nextAgentId();
    const current = nextAgentId();
    seedSession(previous, { messages: [] });
    markAgentSeenOnView(previous);
    await fireDebounce();

    seedSession(current, { messages: [] });
    markAgentSeenOnView(current);
    await fireDebounce();
    expect(mockMarkSeen).not.toHaveBeenCalled();

    // The previous transcript hydrates late and the user is even back on it
    // (without a fresh view trigger): the stale arm must not fire.
    mockState.agentSessions.byAgentId[previous]!.messages = [msg('reply-p')];
    mockState.unreadTracking.currentlyViewedAgentId = previous;
    markAgentSeenOnTranscriptHydrated(previous);
    await flushImmediate();
    expect(mockMarkSeen).not.toHaveBeenCalled();

    // The current conversation's own re-arm is intact.
    mockState.agentSessions.byAgentId[current]!.messages = [msg('reply-c')];
    mockState.unreadTracking.currentlyViewedAgentId = current;
    markAgentSeenOnTranscriptHydrated(current);
    await flushImmediate();
    expect(mockMarkSeen).toHaveBeenCalledTimes(1);
    expect(mockMarkSeen).toHaveBeenCalledWith({
      workspaceId: 'ws-1',
      agentId: current,
      messageId: 'reply-c',
    });
  });

  it('a stop-looking boundary releases the starved re-arm', async () => {
    const agentId = nextAgentId();
    seedSession(agentId, { messages: [] });
    markAgentSeenOnView(agentId);
    await fireDebounce();

    markAgentSeenAtBoundary([agentId]);
    await flushImmediate();
    expect(mockMarkSeen).not.toHaveBeenCalled(); // still nothing to target

    mockState.agentSessions.byAgentId[agentId]!.messages = [msg('reply-1')];
    markAgentSeenOnTranscriptHydrated(agentId);
    await flushImmediate();
    expect(mockMarkSeen).not.toHaveBeenCalled();

    // A fresh view re-arms as usual.
    markAgentSeenOnView(agentId);
    await fireDebounce();
    expect(mockMarkSeen).toHaveBeenCalledTimes(1);
  });

  it('releaseViewAwaitingTranscript drops the re-arm when the viewed conversation is cleared', async () => {
    const agentId = nextAgentId();
    seedSession(agentId, { messages: [] });
    markAgentSeenOnView(agentId);
    await fireDebounce();

    releaseViewAwaitingTranscript();
    mockState.agentSessions.byAgentId[agentId]!.messages = [msg('reply-1')];
    markAgentSeenOnTranscriptHydrated(agentId);
    await flushImmediate();
    expect(mockMarkSeen).not.toHaveBeenCalled();
  });
});

it('defers a viewed seen marker until initial history completes', async () => {
  const agentId = nextAgentId();
  seedSession(agentId);
  mockState.chatState = { byAgentId: { [agentId]: { initialHistoryPending: true } } };
  markAgentSeenOnView(agentId);
  await fireDebounce();
  expect(mockMarkSeen).not.toHaveBeenCalled();
  markAgentSeenOnTranscriptHydrated(agentId);
  await flushImmediate();
  expect(mockMarkSeen).not.toHaveBeenCalled();
  mockState.chatState.byAgentId[agentId].initialHistoryPending = false;
  markAgentSeenOnTranscriptHydrated(agentId);
  await flushImmediate();
  expect(mockMarkSeen).toHaveBeenCalledWith({ workspaceId: 'ws-1', agentId, messageId: 'msg-1' });
  mockState.chatState = undefined;
});
