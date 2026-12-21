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
  metadata?: { lastSeenMessageId?: string };
  lastMessageId?: string;
  lastMessageRole?: string;
}
const mockState: {
  unreadTracking: { currentlyViewedAgentId: string | null };
  chatState?: { byAgentId: Record<string, { initialHistoryPending?: boolean }> };
  agentSessions: { byAgentId: Record<string, MockSession | undefined> };
} = {
  unreadTracking: { currentlyViewedAgentId: null },
  agentSessions: { byAgentId: {} },
};
const mockDispatch = vi.fn((action: unknown) => {
  const candidate = action as {
    type?: string;
    payload?: [
      string,
      {
        metadataPatch?: {
          lastSeenMessageId?: { op: 'set'; value: string } | { op: 'clear' };
        };
      },
    ];
  };
  if (candidate?.type === 'agentSessions/updateSession' && Array.isArray(candidate.payload)) {
    const [agentId, updates] = candidate.payload;
    const session = mockState.agentSessions.byAgentId[agentId];
    const op = updates?.metadataPatch?.lastSeenMessageId;
    if (session && op) {
      const nextMetadata = { ...session.metadata };
      if (op.op === 'set') nextMetadata.lastSeenMessageId = op.value;
      else delete nextMetadata.lastSeenMessageId;
      session.metadata = nextMetadata;
    }
  }
  return action;
});
// Loaded up front: the store seam's dynamic import must settle within the fake-timer flush.
const { createAppStoreMockModule } = await vi.hoisted(
  () => import('$store/renderer/utils/test-helpers/store-mock'),
);
vi.mock('$store/renderer/store', () =>
  createAppStoreMockModule({ state: () => mockState, dispatch: mockDispatch }),
);

import {
  MARK_AGENT_SEEN_DEBOUNCE_MS,
  MARK_AGENT_SEEN_DEDUPE_LIMIT,
  cancelPendingMarkAgentSeen,
  markAgentSeenAtBoundary,
  markAgentSeenOnTurnFinish,
  markAgentSeenOnTranscriptHydrated,
  markAgentSeenOnUserSend,
  markAgentSeenOnView,
  markAgentSeenOnWindowFocus,
  newestPersistedMessageId,
  recordConfirmedSeenMarker,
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

describe('markAgentSeenOnWindowFocus (debounced retry when window regains focus)', () => {
  it('advances a finished assistant reply after the turn ended while unfocused', async () => {
    const agentId = nextAgentId();
    seedSession(agentId, {
      messages: [msg('user-1', false, 'user'), msg('reply-1')],
      metadata: { lastSeenMessageId: 'user-1' },
    });

    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    markAgentSeenOnTurnFinish(agentId);
    await fireDebounce();
    expect(mockMarkSeen).not.toHaveBeenCalled();

    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    markAgentSeenOnWindowFocus(agentId);
    await fireDebounce();
    expect(mockMarkSeen).toHaveBeenCalledTimes(1);
    expect(mockMarkSeen).toHaveBeenCalledWith({
      workspaceId: 'ws-1',
      agentId,
      messageId: 'reply-1',
    });
  });

  it('does not displace an already-pending trigger (e.g. user send keeps its gates)', async () => {
    const agentId = nextAgentId();
    seedSession(agentId, { messages: [msg('user-1', false, 'user')] });

    markAgentSeenOnUserSend(agentId);
    markAgentSeenOnWindowFocus(agentId);
    await fireDebounce();

    expect(mockMarkSeen).toHaveBeenCalledTimes(1);
    expect(mockMarkSeen).toHaveBeenCalledWith({
      workspaceId: 'ws-1',
      agentId,
      messageId: 'user-1',
    });
  });
});

describe('optimistic metadata.lastSeenMessageId update and rollback', () => {
  it('patches metadata.lastSeenMessageId and hasUnread in Redux before the RPC resolves', async () => {
    const agentId = nextAgentId();
    seedSession(agentId, {
      messages: [msg('msg-1', false, 'user'), msg('msg-2', false, 'assistant')],
      metadata: { lastSeenMessageId: 'msg-1' },
      lastMessageId: 'msg-2',
      lastMessageRole: 'assistant',
    });

    let resolveRpc!: (value: { success: boolean }) => void;
    mockMarkSeen.mockImplementationOnce(
      () =>
        new Promise<{ success: boolean }>((resolve) => {
          resolveRpc = resolve;
        }),
    );

    markAgentSeenAtBoundary([agentId]);
    await flushImmediate();

    expect(mockMarkSeen).toHaveBeenCalledTimes(1);
    expect(mockState.agentSessions.byAgentId[agentId]?.metadata?.lastSeenMessageId).toBe('msg-2');
    expect(mockDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'agentSessions/updateSession',
        payload: [
          agentId,
          expect.objectContaining({
            metadataPatch: { lastSeenMessageId: { op: 'set', value: 'msg-2' } },
            hasUnread: false,
          }),
        ],
      }),
    );

    resolveRpc({ success: true });
    await flushImmediate();
    expect(mockState.agentSessions.byAgentId[agentId]?.metadata?.lastSeenMessageId).toBe('msg-2');
  });

  it('is monotonic: does not regress metadata.lastSeenMessageId when store marker is already newer', async () => {
    const agentId = nextAgentId();
    seedSession(agentId, {
      messages: [msg('msg-1'), msg('msg-2', true)],
      metadata: { lastSeenMessageId: 'msg-2' },
    });

    markAgentSeenAtBoundary([agentId]);
    await flushImmediate();

    expect(mockState.agentSessions.byAgentId[agentId]?.metadata?.lastSeenMessageId).toBe('msg-2');
    expect(mockDispatch).not.toHaveBeenCalled();
  });

  it('rolls back optimistic metadata.lastSeenMessageId on RPC failure when unchanged in store', async () => {
    const agentId = nextAgentId();
    seedSession(agentId, {
      messages: [msg('msg-1', false, 'user'), msg('msg-2', false, 'assistant')],
      metadata: { lastSeenMessageId: 'msg-1' },
      lastMessageId: 'msg-2',
      lastMessageRole: 'assistant',
    });
    mockMarkSeen.mockResolvedValueOnce({ success: false });

    markAgentSeenAtBoundary([agentId]);
    await flushImmediate();

    expect(mockState.agentSessions.byAgentId[agentId]?.metadata?.lastSeenMessageId).toBe('msg-1');
  });

  it('clears optimistic metadata.lastSeenMessageId on RPC failure when no prior marker existed', async () => {
    const agentId = nextAgentId();
    seedSession(agentId, {
      messages: [msg('msg-1', false, 'assistant')],
      lastMessageId: 'msg-1',
      lastMessageRole: 'assistant',
    });
    mockMarkSeen.mockRejectedValueOnce(new Error('network error'));

    markAgentSeenAtBoundary([agentId]);
    await flushImmediate();

    expect(mockState.agentSessions.byAgentId[agentId]?.metadata?.lastSeenMessageId).toBeUndefined();
  });

  it('does not clobber a newer marker written while the failed RPC was in flight', async () => {
    const agentId = nextAgentId();
    seedSession(agentId, {
      messages: [msg('msg-1', false, 'user'), msg('msg-2', false, 'assistant')],
      metadata: { lastSeenMessageId: 'msg-1' },
    });

    let resolveRpc!: (value: { success: boolean }) => void;
    mockMarkSeen.mockImplementationOnce(
      () =>
        new Promise<{ success: boolean }>((resolve) => {
          resolveRpc = resolve;
        }),
    );

    markAgentSeenAtBoundary([agentId]);
    await flushImmediate();
    expect(mockState.agentSessions.byAgentId[agentId]?.metadata?.lastSeenMessageId).toBe('msg-2');

    // Simulate another event advancing the marker further before the RPC fails.
    mockState.agentSessions.byAgentId[agentId]!.metadata = { lastSeenMessageId: 'msg-3' };
    resolveRpc({ success: false });
    await flushImmediate();

    expect(mockState.agentSessions.byAgentId[agentId]?.metadata?.lastSeenMessageId).toBe('msg-3');
  });
  it('holds a turn-finish seen marker until the returning panel finishes loading history', async () => {
    // Returning to a workspace while the agent works: a turn that ends during
    // the progressive history load must not advance the marker before the
    // entry divider latches, or the divider is lost and entry jumps to the end.
    const agentId = nextAgentId();
    seedSession(agentId, {
      messages: [msg('msg-1', false, 'user'), msg('msg-2')],
      metadata: { lastSeenMessageId: 'msg-1' },
    });
    mockState.chatState = { byAgentId: { [agentId]: { initialHistoryPending: true } } };
    try {
      markAgentSeenOnTurnFinish(agentId);
      await fireDebounce();
      await flushImmediate();

      expect(mockMarkSeen).not.toHaveBeenCalled();
      expect(mockState.agentSessions.byAgentId[agentId]?.metadata?.lastSeenMessageId).toBe('msg-1');
      expect(mockDispatch).not.toHaveBeenCalled();

      mockState.chatState.byAgentId[agentId].initialHistoryPending = false;
      markAgentSeenOnTranscriptHydrated(agentId);
      await flushImmediate();

      expect(mockMarkSeen).toHaveBeenCalledWith({
        workspaceId: 'ws-1',
        agentId,
        messageId: 'msg-2',
      });
    } finally {
      mockState.chatState = undefined;
    }
  });

  it('re-fires a deferred turn finish with its own gates once history loads', async () => {
    // A turn that ended on an error leaves a user row newest; turn finish
    // never required an assistant tail, so its deferral must not either.
    const agentId = nextAgentId();
    seedSession(agentId, {
      messages: [msg('a1'), msg('u2', false, 'user')],
      metadata: { lastSeenMessageId: 'a1' },
    });
    mockState.chatState = { byAgentId: { [agentId]: { initialHistoryPending: true } } };
    try {
      markAgentSeenOnTurnFinish(agentId);
      await fireDebounce();
      expect(mockMarkSeen).not.toHaveBeenCalled();

      mockState.chatState.byAgentId[agentId].initialHistoryPending = false;
      markAgentSeenOnTranscriptHydrated(agentId);
      await flushImmediate();

      expect(mockMarkSeen).toHaveBeenCalledWith({ workspaceId: 'ws-1', agentId, messageId: 'u2' });
    } finally {
      mockState.chatState = undefined;
    }
  });

  it('still sends a user-send mark while history loads, without the optimistic write', async () => {
    const agentId = nextAgentId();
    seedSession(agentId, {
      messages: [msg('a1'), msg('u2', false, 'user')],
      metadata: { lastSeenMessageId: 'a1' },
    });
    mockState.chatState = { byAgentId: { [agentId]: { initialHistoryPending: true } } };
    try {
      markAgentSeenOnUserSend(agentId);
      await fireDebounce();
      await flushImmediate();

      expect(mockMarkSeen).toHaveBeenCalledWith({ workspaceId: 'ws-1', agentId, messageId: 'u2' });
      expect(mockState.agentSessions.byAgentId[agentId]?.metadata?.lastSeenMessageId).toBe('a1');
      expect(mockDispatch).not.toHaveBeenCalled();
    } finally {
      mockState.chatState = undefined;
    }
  });

  it('rolls a failed optimistic write back only to the newest daemon-confirmed marker', async () => {
    const agentId = nextAgentId();
    const messages = [msg('m1', false, 'user'), msg('m2'), msg('m3')];
    seedSession(agentId, { messages, metadata: { lastSeenMessageId: 'm1' } });
    let resolveRpc!: (value: { success: boolean }) => void;
    mockMarkSeen.mockImplementationOnce(
      () =>
        new Promise<{ success: boolean }>((resolve) => {
          resolveRpc = resolve;
        }),
    );

    markAgentSeenAtBoundary([agentId]);
    await flushImmediate();
    expect(mockState.agentSessions.byAgentId[agentId]?.metadata?.lastSeenMessageId).toBe('m3');

    // Another client's push (m2) was confirmed by the daemon while ours was in flight.
    recordConfirmedSeenMarker(agentId, 'm2', messages);
    resolveRpc({ success: false });
    await flushImmediate();

    expect(mockState.agentSessions.byAgentId[agentId]?.metadata?.lastSeenMessageId).toBe('m2');
  });

  it('ignores a confirmed marker older than the current rollback baseline', async () => {
    const agentId = nextAgentId();
    const messages = [msg('m1', false, 'user'), msg('m2'), msg('m3')];
    seedSession(agentId, { messages, metadata: { lastSeenMessageId: 'm2' } });
    mockMarkSeen.mockResolvedValueOnce({ success: false });
    recordConfirmedSeenMarker(agentId, 'm1', messages);

    markAgentSeenAtBoundary([agentId]);
    await flushImmediate();

    expect(mockState.agentSessions.byAgentId[agentId]?.metadata?.lastSeenMessageId).toBe('m2');
  });

  describe('overlapping optimistic writes', () => {
    type Outcome = 'ok' | 'fail';

    async function runOverlap(order: ['A' | 'B', Outcome][]): Promise<string | undefined> {
      const agentId = nextAgentId();
      seedSession(agentId, {
        messages: [msg('m0', false, 'user'), msg('m1')],
        metadata: { lastSeenMessageId: 'm0' },
      });
      const resolvers: Record<'A' | 'B', (value: { success: boolean }) => void> = {
        A: () => {},
        B: () => {},
      };
      for (const key of ['A', 'B'] as const) {
        mockMarkSeen.mockImplementationOnce(
          () =>
            new Promise<{ success: boolean }>((resolve) => {
              resolvers[key] = resolve;
            }),
        );
      }

      markAgentSeenAtBoundary([agentId]);
      await flushImmediate();
      mockState.agentSessions.byAgentId[agentId]!.messages = [
        msg('m0', false, 'user'),
        msg('m1'),
        msg('m2'),
      ];
      markAgentSeenAtBoundary([agentId]);
      await flushImmediate();
      expect(mockMarkSeen).toHaveBeenCalledTimes(2);
      expect(mockState.agentSessions.byAgentId[agentId]?.metadata?.lastSeenMessageId).toBe('m2');

      for (const [key, outcome] of order) {
        resolvers[key]({ success: outcome === 'ok' });
        await flushImmediate();
      }
      return mockState.agentSessions.byAgentId[agentId]?.metadata?.lastSeenMessageId;
    }

    it.each([
      [
        'A fails, then B fails',
        [
          ['A', 'fail'],
          ['B', 'fail'],
        ],
        'm0',
      ],
      [
        'B fails, then A fails',
        [
          ['B', 'fail'],
          ['A', 'fail'],
        ],
        'm0',
      ],
      [
        'A succeeds, then B fails',
        [
          ['A', 'ok'],
          ['B', 'fail'],
        ],
        'm1',
      ],
      [
        'B fails, then A succeeds',
        [
          ['B', 'fail'],
          ['A', 'ok'],
        ],
        'm1',
      ],
      [
        'A fails, then B succeeds',
        [
          ['A', 'fail'],
          ['B', 'ok'],
        ],
        'm2',
      ],
      [
        'B succeeds, then A fails',
        [
          ['B', 'ok'],
          ['A', 'fail'],
        ],
        'm2',
      ],
      [
        'B succeeds, then A succeeds',
        [
          ['B', 'ok'],
          ['A', 'ok'],
        ],
        'm2',
      ],
    ] as const)('%s leaves the newest confirmed marker', async (_label, order, expected) => {
      expect(await runOverlap(order.map(([k, o]) => [k, o]))).toBe(expected);
    });
  });
});
