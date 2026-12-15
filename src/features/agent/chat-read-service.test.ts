import { ensureAgentSession } from './agent-read-service';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentStatus } from '$shared/types/agent.types';
import type { AgentId, AgentSession, AgentMessage, Workspace } from '$shared/types';
import type { SubmissionScope } from '$store/renderer/slices/pending-submissions/pending-submissions-types';
import { createAdmittedLegacyPrincipal } from '../../test/fixtures/admitted-legacy-principal';
import { setWorkspaceEntity } from '$store/renderer/slices/workspace/workspace-slice';
import { selectWorkspaceParticipationContext } from '$store/renderer/slices/workspace/workspace-selectors';

const reconnectCallbacks = vi.hoisted(() => new Set<() => void>());
vi.mock('$lib/client/live/backend-transport', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/client/live/backend-transport')>()),
  onBackendReconnected: vi.fn((callback: () => void) => {
    reconnectCallbacks.add(callback);
    return () => reconnectCallbacks.delete(callback);
  }),
}));

// FAKE seam: appClient.agents.get + agents.getConversation are stubbed so no
// daemon call (and never a mutation) happens. The service runs against the
// REAL configured store so dedup and upsert hydration are exercised end to
// end. READ-ONLY: only `get`/`getConversation`.
vi.mock('$lib/client', () => ({
  appClient: {
    agents: {
      get: vi.fn(() => Promise.resolve(null as AgentSession | null)),
      getConversation: vi.fn(() =>
        Promise.resolve({
          messages: [] as AgentMessage[],
          truncated: false,
          totalMessages: 0,
          nextToken: null as string | null,
        }),
      ),
      getCondensedTimeline: vi.fn(),
    },
    chat: {},
  },
}));

import { appClient } from '$lib/client';
import { store as appStore } from '$store/renderer/store';

const testStore = appStore as typeof appStore & {
  storeContext?: unknown;
  getExistingStoreContext(): unknown;
};
testStore.getExistingStoreContext = function () {
  return this.storeContext;
};
import {
  selectAgentMessages,
  selectAgentSession,
  selectAgentIsResponding,
  selectAgentIsThinking,
} from '$store/renderer/slices/agent-session/agent-session-selectors';
import { selectTranscriptHydration } from '$store/renderer/slices/chat-state/chat-state-selectors';
import {
  addMessage,
  bulkUpsertSessions,
  prependHistoryMessages,
  updateSession,
} from '$store/renderer/slices/agent-session/agent-session-slice';
import { selectHasHistorySegment } from '$store/renderer/slices/agent-session/agent-session-selectors';
import { loadChatTranscript } from './chat-read-service';
import { chatInitialHistoryProgressed } from '$store/renderer/slices/chat-state/chat-state-slice';
import {
  condensedTimelineCleared,
  condensedTimelineSeekSettled,
  condensedTimelineStreamEventApplied,
} from '$store/renderer/slices/condensed-timeline/condensed-timeline-slice';
import { selectCondensedTimelineAgentState } from '$store/renderer/slices/condensed-timeline/condensed-timeline-selectors';
import {
  pendingScopeActivated,
  pendingSubmissionAccepted,
  pendingSubmissionSettled,
} from '$store/renderer/slices/pending-submissions/pending-submissions-slice';
import { selectAgentSubmissionDisplay } from '$store/renderer/slices/pending-submissions/pending-submissions-selectors';
import { getItems } from '@themislib/themis/utils/collections/collection-utils';
import type { CondensedTimelinePage } from '$shared/types/condensed-timeline';
import {
  clearPendingAgentDeletions,
  removePendingAgentDeletion,
  setPendingAgentDeletion,
} from './utils/pending-agent-deletions';
import { shouldShowStoppedIndicator } from '$lib/components/chat/message-display-utils';

const agentsApi = appClient.agents as unknown as Record<string, ReturnType<typeof vi.fn>>;
const WS = 'ws-chat-read-1';
const AGENT = 'agent-chat-read-1';
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function makeSession(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id: AGENT,
    backendSessionId: null,
    workspaceId: WS,
    name: 'Agent One',
    status: AgentStatus.Active,
    messages: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  } as AgentSession;
}

function makeMessage(id: string, text: string): AgentMessage {
  return {
    id,
    role: 'assistant',
    timestamp: '2026-01-01T00:00:00.000Z',
    contentBlocks: [{ type: 'text', text }],
  };
}

const conversation = (messages: AgentMessage[], nextToken: string | null = null) => ({
  messages,
  truncated: nextToken !== null,
  totalMessages: messages.length,
  nextToken,
});

describe('chatReadService (fake seam, real store)', () => {
  beforeAll(() => appStore.init());
  afterEach(() => {
    vi.clearAllMocks();
    clearPendingAgentDeletions();
    agentsApi.get.mockReset().mockResolvedValue(null as never);
    agentsApi.getConversation.mockReset().mockResolvedValue(conversation([]) as never);
    agentsApi.getCondensedTimeline.mockReset();
  });

  it('does not start a competing event-driven history read during progressive delivery', async () => {
    const agentId = 'progressive-event-read';
    appStore.dispatch(
      chatInitialHistoryProgressed(agentId, { target: 20, received: 1, complete: false }),
    );
    await loadChatTranscript(agentId, WS);
    expect(agentsApi.get).not.toHaveBeenCalled();
    expect(agentsApi.getConversation).not.toHaveBeenCalled();
  });

  it('loadChatTranscript fetches session + transcript and hydrates messages', async () => {
    agentsApi.get.mockResolvedValueOnce(makeSession() as never);
    agentsApi.getConversation.mockResolvedValueOnce(
      conversation([makeMessage('m1', 'hi')]) as never,
    );

    await loadChatTranscript(AGENT);

    expect(agentsApi.get).toHaveBeenCalledWith(AGENT, undefined);
    expect(agentsApi.getConversation).toHaveBeenCalledWith(
      AGENT,
      5,
      undefined,
      undefined,
      undefined,
      WS,
    );
    expect(selectAgentMessages.select(appStore.state, AGENT).map((m) => m.id)).toEqual(['m1']);
  });

  it('preserves the seq-0 user message when hydrating a real transcript', async () => {
    // Wire shape mirrors what `agent.getConversation` returns for an existing
    // agent whose initial user message was persisted by the daemon (PROTOCOL
    // §5.5). The FE must NOT drop it.
    const agentId = 'agent-seq0-user';
    agentsApi.get.mockResolvedValueOnce(makeSession({ id: agentId }) as never);
    const initialUser: AgentMessage = {
      id: '019f3d27-user-seq0',
      role: 'user',
      timestamp: '2026-07-07T15:17:03.908Z',
      contentBlocks: [{ type: 'text', text: 'describe the repo' }],
    };
    const firstAssistant: AgentMessage = {
      id: '019f3d27-asst-seq1',
      role: 'assistant',
      timestamp: '2026-07-07T15:17:04.100Z',
      contentBlocks: [{ type: 'text', text: 'here is the repo description' }],
    };
    agentsApi.getConversation.mockResolvedValueOnce(
      conversation([initialUser, firstAssistant]) as never,
    );

    await loadChatTranscript(agentId);

    const stored = selectAgentMessages.select(appStore.state, agentId);
    expect(stored.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(stored.map((m) => m.id)).toEqual(['019f3d27-user-seq0', '019f3d27-asst-seq1']);
  });

  it('hydrates a persisted plan snapshot without changing its entries', async () => {
    const agentId = 'agent-plan-hydration';
    const plan = {
      type: 'plan' as const,
      id: 'msg-plan:0',
      entries: [
        { content: 'Inspect the code', priority: 'high' as const, status: 'completed' as const },
        { content: 'Run tests', priority: 'medium' as const, status: 'in_progress' as const },
      ],
    };
    agentsApi.get.mockResolvedValueOnce(makeSession({ id: agentId }) as never);
    agentsApi.getConversation.mockResolvedValueOnce(
      conversation([
        {
          id: 'msg-plan',
          role: 'assistant',
          timestamp: '2026-01-01T00:00:00.000Z',
          contentBlocks: [plan],
        },
      ]) as never,
    );

    await loadChatTranscript(agentId);

    expect(selectAgentMessages.select(appStore.state, agentId)[0]?.contentBlocks).toEqual([plan]);
  });

  it('skips hydration when the session read returns null (no fabricated session)', async () => {
    const agentId = 'agent-chat-null';
    agentsApi.get.mockResolvedValueOnce(null as never);
    // No need to mock getConversation — loadChatTranscript returns early when
    // agents.get returns null (line 66 in chat-read-service.ts).

    await loadChatTranscript(agentId);

    expect(selectAgentMessages.select(appStore.state, agentId)).toEqual([]);
  });

  // Regression: with a soft-hidden deletion pending, the daemon still returns
  // the agent from `agent.get`, so a transcript load (e.g. via
  // initializeChatRequested from a lingering mount) used to re-upsert the
  // deleted session into the store.
  it('is a no-op while a soft-hidden deletion is pending for the agent', async () => {
    const agentId = 'agent-chat-pending-del';
    setPendingAgentDeletion({
      wsId: WS,
      agentId,
      snapshot: makeSession({ id: agentId }),
      timer: null,
    });
    try {
      await loadChatTranscript(agentId);
      expect(agentsApi.get).not.toHaveBeenCalled();
      expect(agentsApi.getConversation).not.toHaveBeenCalled();
      expect(selectAgentSession.select(appStore.state, agentId)).toBeUndefined();
    } finally {
      removePendingAgentDeletion(agentId);
    }

    // Once the pending entry is gone (undo or commit), loads work again.
    agentsApi.get.mockResolvedValueOnce(makeSession({ id: agentId }) as never);
    agentsApi.getConversation.mockResolvedValueOnce(
      conversation([makeMessage('after', 'a')]) as never,
    );
    await loadChatTranscript(agentId);
    expect(agentsApi.get).toHaveBeenCalledWith(agentId, undefined);
    expect(selectAgentMessages.select(appStore.state, agentId).map((m) => m.id)).toEqual(['after']);
  });

  // Regression (monorepo#1977): a deletion scheduled by ANOTHER window/client
  // (or before an FE restart) is not in this window's local pending-delete
  // registry — the fetched row's daemon-owned `pendingDeleteAt` deadline
  // (PROTOCOL §5.5 delete grace window) is the only signal, and the load must skip.
  it('skips hydration when the fetched session carries pendingDeleteAt', async () => {
    const agentId = 'agent-chat-wire-pending-del';
    agentsApi.get.mockResolvedValueOnce(
      makeSession({ id: agentId, pendingDeleteAt: '2026-01-01T00:00:15.000Z' }) as never,
    );

    await loadChatTranscript(agentId);

    expect(agentsApi.get).toHaveBeenCalledWith(agentId, undefined);
    expect(agentsApi.getConversation).not.toHaveBeenCalled();
    expect(selectAgentSession.select(appStore.state, agentId)).toBeUndefined();
    expect(selectAgentMessages.select(appStore.state, agentId)).toEqual([]);
  });

  // Regression (PR review): if the deletion becomes pending WHILE the load is
  // in flight (session already fetched, transcript paging underway), the
  // hydrated result must be discarded rather than upserted.
  it('discards an in-flight transcript load when a deletion becomes pending mid-request', async () => {
    const agentId = 'agent-chat-midflight-del';
    agentsApi.get.mockResolvedValueOnce(makeSession({ id: agentId }) as never);
    let resolveConversation!: (value: unknown) => void;
    agentsApi.getConversation.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveConversation = resolve;
      }) as never,
    );

    const load = loadChatTranscript(agentId);
    await flush(); // let agent.get resolve; paging now blocked on getConversation
    setPendingAgentDeletion({
      wsId: WS,
      agentId,
      snapshot: makeSession({ id: agentId }),
      timer: null,
    });
    try {
      resolveConversation(conversation([makeMessage('stale', 's')]));
      await load;
      expect(selectAgentSession.select(appStore.state, agentId)).toBeUndefined();
      expect(selectAgentMessages.select(appStore.state, agentId)).toEqual([]);
    } finally {
      removePendingAgentDeletion(agentId);
    }
  });

  it('leaves any prior transcript intact when the conversation read fails', async () => {
    const agentId = 'agent-chat-prior';
    agentsApi.get.mockResolvedValue(makeSession({ id: agentId }) as never);
    agentsApi.getConversation.mockResolvedValueOnce(
      conversation([makeMessage('prior', 'p')]) as never,
    );
    await loadChatTranscript(agentId);
    expect(selectAgentMessages.select(appStore.state, agentId).map((m) => m.id)).toEqual(['prior']);

    agentsApi.getConversation.mockRejectedValueOnce(new Error('boom') as never);
    await loadChatTranscript(agentId);

    expect(selectAgentMessages.select(appStore.state, agentId).map((m) => m.id)).toEqual(['prior']);
  });

  it('coalesces concurrent loads into one shared fetch plus a single rerun', async () => {
    agentsApi.get.mockResolvedValue(makeSession() as never);
    agentsApi.getConversation.mockResolvedValue(
      conversation([makeMessage('c', 'shared')]) as never,
    );

    // Requests arriving while a load is in flight collapse into ONE pending
    // rerun (monorepo#1019): 3 concurrent calls → the shared initial fetch
    // plus exactly one follow-up fetch, never one per caller.
    await Promise.all([
      loadChatTranscript(AGENT),
      loadChatTranscript(AGENT),
      loadChatTranscript(AGENT),
    ]);
    await flush();

    expect(agentsApi.getConversation).toHaveBeenCalledTimes(2);
  });

  it('hydrating a COMPLETED session renders BE state as-is (Idle => not Thinking, composer ungated)', async () => {
    // BE single-source-of-truth contract (post-heal): a completed turn comes
    // back from the daemon with status=Idle, isStreaming/isResponding=false,
    // and a finalized assistant message (no isStreaming flag, streamingComplete:true).
    // The FE must render that state verbatim — no client-side healing.
    const agentId = 'agent-hydration-completed';
    agentsApi.get.mockResolvedValueOnce(
      makeSession({
        id: agentId,
        status: AgentStatus.Idle,
        isResponding: false,
        isProcessing: false,
        isStreaming: false,
      }) as never,
    );
    const completedAssistant: AgentMessage = {
      id: 'm-done',
      role: 'assistant',
      timestamp: '2026-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'text', text: 'all done' }],
    };
    agentsApi.getConversation.mockResolvedValueOnce(conversation([completedAssistant]) as never);

    await loadChatTranscript(agentId);

    const stored = selectAgentSession.select(appStore.state, agentId);
    expect(stored?.status).toBe(AgentStatus.Idle);
    expect(stored?.isResponding).toBe(false);
    expect(stored?.isStreaming).toBe(false);
    expect(selectAgentIsResponding.select(appStore.state, agentId)).toBe(false);
    expect(selectAgentIsThinking.select(appStore.state, agentId)).toBe(false);
  });

  it('hydrating a GENUINELY in-flight session renders BE Active state as-is (Thinking shows)', async () => {
    // The BE post-heal returns isStreaming:true ONLY when a worker is genuinely
    // active. The FE must surface that state verbatim so the composer enters
    // the queue-on-send mode.
    const agentId = 'agent-hydration-active';
    agentsApi.get.mockResolvedValueOnce(
      makeSession({
        id: agentId,
        status: AgentStatus.Active,
        isResponding: true,
        isProcessing: true,
        isStreaming: true,
      }) as never,
    );
    agentsApi.getConversation.mockResolvedValueOnce(conversation([]) as never);

    await loadChatTranscript(agentId);

    const stored = selectAgentSession.select(appStore.state, agentId);
    expect(stored?.status).toBe(AgentStatus.Active);
    expect(stored?.isResponding).toBe(true);
    expect(stored?.isStreaming).toBe(true);
    expect(selectAgentIsResponding.select(appStore.state, agentId)).toBe(true);
  });

  it('hydrates the synthetic in-flight assistant message', async () => {
    // When a turn is streaming, the daemon may include a synthetic assistant
    // message (`isStreaming: true`) with the current partial blocks. The FE
    // must ingest that as-is.
    const agentId = 'agent-midturn-hydrate';
    agentsApi.get.mockResolvedValueOnce(
      makeSession({
        id: agentId,
        status: AgentStatus.Active,
        isResponding: true,
        isStreaming: true,
      }) as never,
    );
    const userTurn: AgentMessage = {
      id: '0190a1b2-user',
      role: 'user',
      timestamp: '2026-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'text', text: 'Run the tests' }],
    };
    const inFlight = {
      id: '0190a200-asst',
      role: 'assistant',
      timestamp: '2026-01-01T00:00:00.001Z',
      isStreaming: true,
      contentBlocks: [
        { type: 'text', id: '0190a200-asst:0', text: 'Let me check the logs' },
        {
          type: 'tool_use',
          id: '0190a200-asst:1',
          name: 'read_file',
          toolCallId: 'call-1',
          input: { path: 'log' },
        },
      ],
    } as unknown as AgentMessage;
    agentsApi.getConversation.mockResolvedValueOnce({
      messages: [userTurn, inFlight],
      truncated: false,
      totalMessages: 2,
      nextToken: null,
    } as never);

    await loadChatTranscript(agentId);

    const rendered = selectAgentMessages.select(appStore.state, agentId);
    expect(rendered.map((m) => m.id)).toEqual(['0190a1b2-user', '0190a200-asst']);
    const inFlightRendered = rendered[1] as AgentMessage & { isStreaming?: boolean };
    expect(inFlightRendered.isStreaming).toBe(true);
    expect(inFlightRendered.contentBlocks?.map((b) => b.type)).toEqual(['text', 'tool_use']);
  });

  it.each([125, 800])(
    'reads only the newest five messages of a %i-row transcript',
    async (total) => {
      const agentId = 'agent-pagination';
      agentsApi.get.mockResolvedValueOnce(makeSession({ id: agentId }) as never);
      const newest = Array.from({ length: 5 }, (_, i) =>
        makeMessage(`msg-${total - 4 + i}`, `message ${i}`),
      );
      agentsApi.getConversation.mockResolvedValueOnce({
        ...conversation(newest, 'older-page'),
        totalMessages: total,
      } as never);
      await loadChatTranscript(agentId);
      expect(agentsApi.getConversation).toHaveBeenCalledTimes(1);
      expect(agentsApi.getConversation).toHaveBeenCalledWith(
        agentId,
        5,
        undefined,
        undefined,
        undefined,
        WS,
      );
      expect(selectAgentMessages.select(appStore.state, agentId).map((m) => m.id)).toEqual(
        newest.map((m) => m.id),
      );
    },
  );

  it('tab-switch mid-turn keeps interim blocks via full transcript reload', async () => {
    // The in-flight assistant message may be included in the conversation
    // transcript when the daemon has it. A re-mount re-hydrates it.
    const agentId = 'agent-tabswitch-inflight';
    const session = makeSession({
      id: agentId,
      status: AgentStatus.Active,
      isResponding: true,
      isStreaming: true,
    });
    const userTurn: AgentMessage = {
      id: 'u1',
      role: 'user',
      timestamp: '2026-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'text', text: 'hi' }],
    };
    const partial = {
      id: 'a1',
      role: 'assistant',
      timestamp: '2026-01-01T00:00:00.500Z',
      isStreaming: true,
      contentBlocks: [{ type: 'text', id: 'a1:0', text: 'Working' }],
    } as unknown as AgentMessage;

    agentsApi.get.mockResolvedValue(session as never);
    agentsApi.getConversation.mockResolvedValue({
      messages: [userTurn, partial],
      truncated: false,
      totalMessages: 2,
      nextToken: null,
    } as never);

    // First mount hydrates the transcript.
    await loadChatTranscript(agentId);
    expect(selectAgentMessages.select(appStore.state, agentId).map((m) => m.id)).toEqual([
      'u1',
      'a1',
    ]);

    // Simulate switching away and back — a fresh mount dispatches
    // initializeChatRequested again, which re-runs loadChatTranscript.
    await loadChatTranscript(agentId);
    const after = selectAgentMessages.select(appStore.state, agentId);
    expect(after.map((m) => m.id)).toEqual(['u1', 'a1']);
    const streamed = after[1] as AgentMessage & { isStreaming?: boolean };
    expect(streamed.isStreaming).toBe(true);
    expect(streamed.contentBlocks?.[0]).toMatchObject({ type: 'text', text: 'Working' });
  });

  // Regression (intentd#336): after a user interrupts mid-stream, the daemon
  // persists the streamed-so-far partial as an interrupted assistant row
  // (`metadata.interrupted: true` + `metadata.stopReason: "interrupted"`, the
  // turn's minted message id). Hydration must render that row as-is — blocks
  // AND metadata intact — so the transcript keeps the partial output and the
  // Stopped indicator shows.
  it('hydrates a persisted interrupted partial row verbatim (blocks + interrupted metadata → Stopped indicator)', async () => {
    const agentId = 'agent-interrupted-partial';
    agentsApi.get.mockResolvedValueOnce(
      makeSession({
        id: agentId,
        status: AgentStatus.Idle,
        isResponding: false,
        isStreaming: false,
      }) as never,
    );
    const userTurn: AgentMessage = {
      id: '0190c1d2-user',
      role: 'user',
      timestamp: '2026-07-22T10:00:00.000Z',
      contentBlocks: [{ type: 'text', text: 'Summarize the repo' }],
    };
    // Wire shape per intentd#336 (flush_partial_turn_on_interruption): the
    // partial turn persisted under the turn's minted message id with the
    // interrupted metadata pair.
    const interruptedPartial = {
      id: '0190c1d2-asst',
      role: 'assistant',
      timestamp: '2026-07-22T10:00:01.000Z',
      contentBlocks: [
        { type: 'text', id: '0190c1d2-asst:0', text: 'The repo contains' },
        {
          type: 'tool_use',
          id: '0190c1d2-asst:1',
          name: 'Read',
          toolCallId: 'call-int',
          input: { path: 'README.md' },
        },
      ],
      metadata: { interrupted: true, stopReason: 'interrupted' },
    } as unknown as AgentMessage;
    agentsApi.getConversation.mockResolvedValueOnce(
      conversation([userTurn, interruptedPartial]) as never,
    );

    await loadChatTranscript(agentId);

    const rendered = selectAgentMessages.select(appStore.state, agentId);
    expect(rendered.map((m) => m.id)).toEqual(['0190c1d2-user', '0190c1d2-asst']);
    const stored = rendered[1] as AgentMessage & { isStreaming?: boolean };
    // The streamed-so-far deltas are NOT erased.
    expect(stored.contentBlocks?.map((b) => b.type)).toEqual(['text', 'tool_use']);
    expect(stored.contentBlocks?.[0]).toMatchObject({
      type: 'text',
      text: 'The repo contains',
    });
    // Metadata rendered verbatim → the Stopped indicator condition holds.
    expect(stored.metadata).toMatchObject({
      interrupted: true,
      stopReason: 'interrupted',
    });
    expect(stored.isStreaming).toBeUndefined();
    expect(shouldShowStoppedIndicator({ message: stored, isStreaming: false })).toBe(true);
    expect(selectAgentIsResponding.select(appStore.state, agentId)).toBe(false);
  });

  // Transcript hydration status tracking tests
  it('dispatches loading→settled on successful load', async () => {
    const agentId = 'agent-hydration-success';
    agentsApi.get.mockResolvedValueOnce(makeSession({ id: agentId }) as never);
    agentsApi.getConversation.mockResolvedValueOnce(
      conversation([makeMessage('m1', 'hello')]) as never,
    );

    // Before load starts, status is undefined
    expect(selectTranscriptHydration.select(appStore.state, agentId)).toBeUndefined();

    const loadPromise = loadChatTranscript(agentId);

    // After call (synchronously), status should be 'loading'
    expect(selectTranscriptHydration.select(appStore.state, agentId)).toBe('loading');

    await loadPromise;

    // After completion, status should be 'settled'
    expect(selectTranscriptHydration.select(appStore.state, agentId)).toBe('settled');
  });

  it('dispatches loading→settled even on error (errors are swallowed)', async () => {
    const agentId = 'agent-hydration-error';
    agentsApi.get.mockResolvedValueOnce(makeSession({ id: agentId }) as never);
    agentsApi.getConversation.mockRejectedValueOnce(new Error('network failure') as never);

    expect(selectTranscriptHydration.select(appStore.state, agentId)).toBeUndefined();

    const loadPromise = loadChatTranscript(agentId);
    expect(selectTranscriptHydration.select(appStore.state, agentId)).toBe('loading');

    await loadPromise;

    // Even on error, status should be 'settled' (errors are swallowed in finally)
    expect(selectTranscriptHydration.select(appStore.state, agentId)).toBe('settled');
  });

  it('coalesced loads share hydration status correctly', async () => {
    const agentId = 'agent-hydration-coalesced';
    agentsApi.get.mockResolvedValue(makeSession({ id: agentId }) as never);
    agentsApi.getConversation.mockResolvedValue(
      conversation([makeMessage('c1', 'shared')]) as never,
    );

    expect(selectTranscriptHydration.select(appStore.state, agentId)).toBeUndefined();

    const [p1, p2, p3] = [
      loadChatTranscript(agentId),
      loadChatTranscript(agentId),
      loadChatTranscript(agentId),
    ];

    // All see loading status immediately (synchronous)
    expect(selectTranscriptHydration.select(appStore.state, agentId)).toBe('loading');

    await Promise.all([p1, p2, p3]);

    // All complete with settled status
    expect(selectTranscriptHydration.select(appStore.state, agentId)).toBe('settled');
    // The shared initial fetch plus the single coalesced rerun (monorepo#1019)
    expect(agentsApi.getConversation).toHaveBeenCalledTimes(2);
  });

  it('failed hydration for existing conversation marks settled with empty messages', async () => {
    const agentId = 'agent-existing-failed-hydration';
    // Session exists (backend would have returned backendSessionId !== null)
    // but hydration fails leaving messages empty in the FE store
    const existingSession = makeSession({
      id: agentId,
      backendSessionId: 'sess_existing123', // Non-null indicates prior messages exist on backend
    });

    agentsApi.get.mockResolvedValueOnce(existingSession as never);
    agentsApi.getConversation.mockRejectedValueOnce(new Error('fetch failed') as never);

    expect(selectTranscriptHydration.select(appStore.state, agentId)).toBeUndefined();

    const loadPromise = loadChatTranscript(agentId);
    expect(selectTranscriptHydration.select(appStore.state, agentId)).toBe('loading');

    await loadPromise;

    // After failure, status is 'settled' (errors are swallowed)
    expect(selectTranscriptHydration.select(appStore.state, agentId)).toBe('settled');

    // Messages remain empty (no upsert happened due to error)
    const messages = selectAgentMessages.select(appStore.state, agentId);
    expect(messages).toHaveLength(0);

    // The returned session from agents.get had a non-null backendSessionId,
    // which is the signal ChatPanel uses to distinguish "new session (never
    // had messages)" from "existing session (hydration failed)". This test
    // exercises the service-level hydration lifecycle; the ChatPanel guard
    // logic is tested separately in component tests.
  });

  // Regression (monorepo#1019): a refetch requested while a load was already
  // in flight returned the in-flight (already stale) promise as-is and was
  // swallowed — a turn that finalized after paging began never appeared until
  // the workspace was re-entered. Fix: mid-flight requests mark exactly ONE
  // pending rerun; when the current load settles, one follow-up load runs and
  // its (fresher) messages win.
  it("reruns a load requested mid-flight exactly once (second fetch's messages win)", async () => {
    const agentId = 'agent-rerun-midflight';
    const userTurn: AgentMessage = {
      id: 'rerun-user',
      role: 'user',
      timestamp: '2026-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'text', text: 'run it' }],
    };
    const finalizedAssistant: AgentMessage = {
      id: 'rerun-asst',
      role: 'assistant',
      timestamp: '2026-01-01T00:00:01.000Z',
      contentBlocks: [{ type: 'text', text: 'done' }],
    };
    agentsApi.get.mockResolvedValue(makeSession({ id: agentId }) as never);
    let resolveFirstFetch!: (value: unknown) => void;
    agentsApi.getConversation
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveFirstFetch = resolve;
        }) as never,
      )
      .mockResolvedValueOnce(conversation([userTurn, finalizedAssistant]) as never);

    const first = loadChatTranscript(agentId);
    await flush(); // agent.get resolved; first paging call now pending

    // Multiple requests arrive mid-flight — they must collapse into ONE rerun.
    const second = loadChatTranscript(agentId);
    const third = loadChatTranscript(agentId);

    // First fetch resolves STALE: the turn finalized after the read began.
    resolveFirstFetch(conversation([userTurn]));
    await first;
    await Promise.all([second, third]);

    // Exactly one follow-up load ran (2 fetches total, not 1, not 3).
    expect(agentsApi.getConversation).toHaveBeenCalledTimes(2);
    // The second fetch's messages won: the assistant row is present.
    expect(selectAgentMessages.select(appStore.state, agentId).map((m) => m.id)).toEqual([
      'rerun-user',
      'rerun-asst',
    ]);
  });

  // Regression (monorepo#1019, secondary clobber path): a hydration dispatch
  // replaced the message list wholesale, so an assistant message the live
  // stream appended to the store AFTER the (slower, staler) hydration read
  // began was wiped. Fix: merge by message id with the store's CURRENT
  // messages before dispatching, retaining store-only messages.
  it('retains a live-appended assistant message that a stale hydration would clobber', async () => {
    const agentId = 'agent-stale-clobber';
    const userTurn: AgentMessage = {
      id: 'clobber-user',
      role: 'user',
      timestamp: '2026-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'text', text: 'run it' }],
    };
    agentsApi.get.mockResolvedValue(makeSession({ id: agentId }) as never);
    agentsApi.getConversation.mockResolvedValueOnce(conversation([userTurn]) as never);
    await loadChatTranscript(agentId);
    expect(selectAgentMessages.select(appStore.state, agentId).map((m) => m.id)).toEqual([
      'clobber-user',
    ]);

    // A second (stale) hydration starts; its fetch is persisted-only [user].
    let resolveStaleFetch!: (value: unknown) => void;
    agentsApi.getConversation.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveStaleFetch = resolve;
      }) as never,
    );
    const staleLoad = loadChatTranscript(agentId);
    await flush(); // agent.get resolved; paging now blocked

    // While the hydration read is in flight, the live stream appends the
    // assistant row to the store.
    const liveAssistant: AgentMessage = {
      id: 'clobber-asst',
      role: 'assistant',
      timestamp: '2026-01-01T00:00:02.000Z',
      contentBlocks: [{ type: 'text', text: 'the answer' }],
    };
    appStore.dispatch(addMessage(agentId, liveAssistant));
    expect(selectAgentMessages.select(appStore.state, agentId).map((m) => m.id)).toEqual([
      'clobber-user',
      'clobber-asst',
    ]);

    resolveStaleFetch(conversation([userTurn]));
    await staleLoad;

    // The live-appended assistant message survived the hydration dispatch.
    expect(selectAgentMessages.select(appStore.state, agentId).map((m) => m.id)).toEqual([
      'clobber-user',
      'clobber-asst',
    ]);
  });

  // Regression (PR #505 review): the merge guard must retain ONLY messages
  // appended DURING the read (absent from the pre-read baseline). Pre-read
  // rows the fetch dropped — a BE-side truncation (edit/regenerate refetch
  // convergence, iOS editAndRegenerate, daemon agent.replaceMessages) — must
  // be dropped so the refetch can SHRINK the transcript, not ghost forever.
  it('shrinks the transcript when a refetch returns a BE-truncated set (pre-baseline rows dropped)', async () => {
    const agentId = 'agent-truncation-converge';
    const userTurn: AgentMessage = {
      id: 'trunc-user',
      role: 'user',
      timestamp: '2026-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'text', text: 'keep me' }],
    };
    agentsApi.get.mockResolvedValue(makeSession({ id: agentId }) as never);
    agentsApi.getConversation.mockResolvedValueOnce(
      conversation([userTurn, makeMessage('trunc-asst-old', 'dropped by BE')]) as never,
    );
    await loadChatTranscript(agentId);
    expect(selectAgentMessages.select(appStore.state, agentId).map((m) => m.id)).toEqual([
      'trunc-user',
      'trunc-asst-old',
    ]);

    // BE truncated the transcript (e.g. edit/regenerate); the refetch returns
    // [user] only. trunc-asst-old is in the pre-read baseline and absent from
    // the fetch → it must be dropped, not retained as a ghost.
    agentsApi.getConversation.mockResolvedValueOnce(conversation([userTurn]) as never);
    await loadChatTranscript(agentId);

    expect(selectAgentMessages.select(appStore.state, agentId).map((m) => m.id)).toEqual([
      'trunc-user',
    ]);
  });

  // Regression: the post-send recovery read fetches only the newest page.
  // Older resident rows outside that page are not a BE truncation; dropping
  // them left the preview joining stale history to the new tail with the
  // middle turn silently missing.
  it('keeps older resident rows that connect to the newest page', async () => {
    const agentId = 'agent-keep-older';
    const seqRow = (seq: number): AgentMessage => ({ ...makeMessage(`row-${seq}`, `${seq}`), seq });
    agentsApi.get.mockResolvedValue(makeSession({ id: agentId }) as never);
    appStore.dispatch(
      bulkUpsertSessions([
        makeSession({ id: agentId, messages: [0, 1, 2, 3, 4, 5, 6, 7, 8].map(seqRow) }),
      ]),
    );
    agentsApi.getConversation.mockResolvedValueOnce(
      conversation([5, 6, 7, 8, 9].map(seqRow), 'older-page') as never,
    );

    await loadChatTranscript(agentId, WS);

    expect(selectAgentMessages.select(appStore.state, agentId).map((m) => m.seq)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9,
    ]);
  });

  it('drops older resident rows that do not connect to the newest page', async () => {
    const agentId = 'agent-drop-island';
    const seqRow = (seq: number): AgentMessage => ({ ...makeMessage(`row-${seq}`, `${seq}`), seq });
    agentsApi.get.mockResolvedValue(makeSession({ id: agentId }) as never);
    appStore.dispatch(
      bulkUpsertSessions([makeSession({ id: agentId, messages: [0, 1, 2].map(seqRow) })]),
    );
    agentsApi.getConversation.mockResolvedValueOnce(
      conversation([5, 6, 7, 8, 9].map(seqRow), 'older-page') as never,
    );

    appStore.dispatch(prependHistoryMessages(agentId, [{ ...makeMessage('old', 'old'), seq: 0 }]));
    expect(selectHasHistorySegment.select(appStore.state, agentId)).toBe(true);

    await loadChatTranscript(agentId, WS);

    expect(selectAgentMessages.select(appStore.state, agentId).map((m) => m.seq)).toEqual([
      5, 6, 7, 8, 9,
    ]);
    expect(selectHasHistorySegment.select(appStore.state, agentId)).toBe(false);
  });

  it('keeps no older rows when the page reuses their seqs with new ids (edit elsewhere)', async () => {
    const agentId = 'agent-reused-seq';
    const row = (seq: number, prefix: string): AgentMessage => ({
      ...makeMessage(`${prefix}-${seq}`, `${seq}`),
      seq,
    });
    agentsApi.get.mockResolvedValue(makeSession({ id: agentId }) as never);
    appStore.dispatch(
      bulkUpsertSessions([
        makeSession({
          id: agentId,
          messages: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((s) => row(s, 'old')),
        }),
      ]),
    );
    agentsApi.getConversation.mockResolvedValueOnce(
      conversation(
        [7, 8, 9, 10, 11].map((s) => row(s, 'new')),
        'older-page',
      ) as never,
    );

    await loadChatTranscript(agentId, WS);

    expect(selectAgentMessages.select(appStore.state, agentId).map((m) => m.id)).toEqual([
      'new-7',
      'new-8',
      'new-9',
      'new-10',
      'new-11',
    ]);
  });
});

it('drops old connection transcript pages without replaying a trailing request', async () => {
  appStore.init();
  const agentId = 'transcript-connection-agent';
  agentsApi.get.mockClear();
  agentsApi.getConversation.mockClear();
  agentsApi.get.mockResolvedValue(makeSession({ id: agentId }));
  let finish!: (page: ReturnType<typeof conversation>) => void;
  agentsApi.getConversation.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const oldRead = loadChatTranscript(agentId, WS);
  await flush();
  const trailing = loadChatTranscript(agentId, WS);
  for (const callback of reconnectCallbacks) callback();
  agentsApi.getConversation.mockResolvedValueOnce(conversation([makeMessage('new', 'new')]));
  await loadChatTranscript(agentId, WS);
  finish(conversation([makeMessage('old', 'old')], 'more-old-pages'));
  await Promise.all([oldRead, trailing]);
  expect(selectAgentMessages.select(appStore.state, agentId).map((m) => m.id)).toEqual(['new']);
  expect(agentsApi.getConversation).toHaveBeenCalledTimes(2);
  expect(agentsApi.getConversation).toHaveBeenLastCalledWith(
    agentId,
    5,
    undefined,
    undefined,
    undefined,
    WS,
  );
});

describe('workspace transcript ownership', () => {
  beforeAll(() => appStore.init());
  it.each(['a-first', 'b-first'])(
    'keeps only the latest workspace transcript with %s completion',
    async (order) => {
      const id = `transcript-${order}`;
      const finishes: Array<(page: ReturnType<typeof conversation>) => void> = [];
      agentsApi.get.mockImplementation(async (agentId: string, workspaceId: string) =>
        makeSession({ id: agentId, workspaceId }),
      );
      agentsApi.getConversation.mockImplementation(
        () => new Promise((resolve) => finishes.push(resolve)),
      );
      const a = loadChatTranscript(id, 'workspace-a');
      await flush();
      const b = loadChatTranscript(id, 'workspace-b');
      await flush();
      const finishA = async () => {
        finishes[0](conversation([makeMessage('a-message', 'A')]));
        await a;
      };
      const finishB = async () => {
        finishes[1](conversation([makeMessage('b-message', 'B')]));
        await b;
      };
      if (order === 'a-first') {
        await finishA();
        await finishB();
      } else {
        await finishB();
        await finishA();
      }
      const stored = selectAgentSession.select(appStore.state, id);
      expect(stored?.workspaceId).toBe('workspace-b');
      expect(stored?.messages.map((m) => m.id)).toEqual(['b-message']);
    },
  );
});

it('keeps a newer transcript owner when an older metadata hydrate finishes', async () => {
  appStore.init();
  const id = 'cross-service-owner';
  let finish!: (session: AgentSession) => void;
  agentsApi.get.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const old = ensureAgentSession(id, 'workspace-a');
  agentsApi.get.mockResolvedValueOnce(makeSession({ id, workspaceId: 'workspace-b' }));
  agentsApi.getConversation.mockResolvedValueOnce(conversation([makeMessage('b-only', 'B')]));
  await loadChatTranscript(id, 'workspace-b');
  finish(makeSession({ id, workspaceId: 'workspace-a' }));
  await old;
  expect(selectAgentSession.select(appStore.state, id)?.workspaceId).toBe('workspace-b');
  expect(selectAgentMessages.select(appStore.state, id).map((row) => row.id)).toEqual(['b-only']);
});

it('uses known metadata for transcript recovery and preserves pushes received during the page read', async () => {
  appStore.init();
  agentsApi.get.mockClear();
  agentsApi.getConversation.mockClear();
  const agentId = 'transcript-known-session';
  appStore.dispatch(bulkUpsertSessions([makeSession({ id: agentId })]));
  let finish!: (page: ReturnType<typeof conversation>) => void;
  agentsApi.getConversation.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const read = loadChatTranscript(agentId, WS);
  await flush();
  appStore.dispatch(
    updateSession(agentId, { name: 'Pushed name', status: AgentStatus.Idle, isResponding: false }),
  );
  finish(conversation([makeMessage('pushed-page', 'done')]));
  await read;
  expect(agentsApi.get).not.toHaveBeenCalled();
  expect(agentsApi.getConversation).toHaveBeenCalledTimes(1);
  expect(selectAgentSession.select(appStore.state, agentId)).toMatchObject({
    name: 'Pushed name',
    status: AgentStatus.Idle,
    isResponding: false,
  });
  expect(selectAgentMessages.select(appStore.state, agentId).map((message) => message.id)).toEqual([
    'pushed-page',
  ]);
});

describe('daemon-condensed transcript recovery in loadChatTranscript', () => {
  beforeEach(() => {
    appStore.init(createAdmittedLegacyPrincipal());
    appStore.dispatch(
      setWorkspaceEntity({ id: WS, title: 'Chat Read WS', myRole: 'owner' } as Workspace),
    );
    agentsApi.get.mockReset().mockResolvedValue(null as never);
    agentsApi.getConversation.mockReset().mockResolvedValue(conversation([]) as never);
    agentsApi.getCondensedTimeline.mockReset();
  });

  function makeScope(agentId: string): SubmissionScope {
    return {
      workspaceId: WS,
      agentId,
      authority: 'authority-1',
      principalId: 'principal',
      participation: selectWorkspaceParticipationContext.select(appStore.state, WS) ?? '',
      owner: 'owner-1',
    };
  }

  it('reconciles condensedTimeline via getCondensedTimeline, preserves older pages, and retires pending submissions from condensed evidence', async () => {
    const agentId = 'condensed-read-reconcile' as AgentId;
    const scope = makeScope(agentId);
    const u0: AgentMessage = {
      id: 'u0',
      seq: 0,
      role: 'user',
      timestamp: '2026-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'text', text: 'older prompt' }],
    };
    const u1: AgentMessage = {
      id: 'u1',
      seq: 1,
      role: 'user',
      timestamp: '2026-01-01T00:00:01.000Z',
      contentBlocks: [{ type: 'text', text: 'previous prompt' }],
    };
    const u2: AgentMessage = {
      id: 'u2',
      seq: 2,
      appMessageId: 'app-u2',
      role: 'user',
      timestamp: '2026-01-01T00:00:02.000Z',
      contentBlocks: [{ type: 'text', text: 'suggested prompt click' }],
      metadata: { submissionIds: ['sub-u2'] },
      author: { principalId: 'principal', displayName: 'User', login: null, avatarUrl: null },
    };

    appStore.dispatch(bulkUpsertSessions([makeSession({ id: agentId, messages: [u0, u1] })]));
    appStore.dispatch(
      condensedTimelineStreamEventApplied(agentId, {
        kind: 'snapshot',
        classifierVersion: 1,
        items: [
          { kind: 'request', id: 'req-0', startSeq: 0, endSeq: 0, message: u0 },
          { kind: 'request', id: 'req-1', startSeq: 1, endSeq: 1, message: u1 },
        ],
        hasOlder: true,
        nextToken: 'tok-older',
        totalMessages: 2,
        turnInFlight: false,
      }),
    );
    appStore.dispatch(pendingScopeActivated(scope, 1, { myRole: 'owner' }));
    appStore.dispatch(
      pendingSubmissionAccepted(scope, {
        id: 'sub-u2',
        destination: 'conversation',
        content: 'suggested prompt click',
        appMessageId: 'app-u2',
        createdAt: 2,
      }),
    );
    appStore.dispatch(pendingSubmissionSettled(scope, 'sub-u2', 'accepted', Date.now()));
    expect(
      selectAgentSubmissionDisplay
        .select(appStore.state, agentId, WS)
        .conversation.map((r) => r.id),
    ).toEqual(['sub-u2']);

    const condensedPage: CondensedTimelinePage = {
      agentId,
      classifierVersion: 1,
      items: [
        { kind: 'request', id: 'req-1', startSeq: 1, endSeq: 1, message: u1 },
        { kind: 'request', id: 'req-2', startSeq: 2, endSeq: 2, message: u2 },
      ],
      totalMessages: 3,
      hasOlder: true,
      nextToken: 'tok-from-1',
      prevToken: null,
      turnInFlight: true,
      lastStreamActivityAt: null,
    };
    agentsApi.getCondensedTimeline.mockResolvedValueOnce(condensedPage as never);

    await loadChatTranscript(agentId, WS);

    expect(agentsApi.getCondensedTimeline).toHaveBeenCalledWith(agentId, {
      workspaceId: WS,
      limit: 20,
      includeInProgress: true,
    });
    expect(agentsApi.getConversation).not.toHaveBeenCalled();

    const condensed = selectCondensedTimelineAgentState.select(appStore.state, agentId);
    expect(getItems(condensed.items).map((item) => item.id)).toEqual(['req-0', 'req-1', 'req-2']);
    expect(condensed.nextToken).toBe('tok-older');
    expect(condensed.hasOlder).toBe(true);
    expect(selectAgentSubmissionDisplay.select(appStore.state, agentId, WS).conversation).toEqual(
      [],
    );

    appStore.dispatch(condensedTimelineCleared(agentId));
  });

  it('preserves a fresher live streaming reply received while getCondensedTimeline is in flight', async () => {
    const agentId = 'condensed-read-preserves-live' as AgentId;
    const u1: AgentMessage = {
      id: 'u1',
      seq: 1,
      role: 'user',
      timestamp: '2026-01-01T00:00:01.000Z',
      contentBlocks: [{ type: 'text', text: 'prompt' }],
    };
    const u2: AgentMessage = {
      id: 'u2',
      seq: 2,
      role: 'user',
      timestamp: '2026-01-01T00:00:02.000Z',
      contentBlocks: [{ type: 'text', text: 'next prompt' }],
    };
    const liveReply: AgentMessage = {
      id: 'a-live',
      seq: 3,
      role: 'assistant',
      isStreaming: true,
      timestamp: '2026-01-01T00:00:03.000Z',
      contentBlocks: [{ type: 'text', text: 'Streaming answer...' }],
    };

    appStore.dispatch(bulkUpsertSessions([makeSession({ id: agentId, messages: [u1] })]));
    appStore.dispatch(
      condensedTimelineStreamEventApplied(agentId, {
        kind: 'snapshot',
        classifierVersion: 1,
        items: [{ kind: 'request', id: 'req-1', startSeq: 1, endSeq: 1, message: u1 }],
        hasOlder: false,
        nextToken: null,
        totalMessages: 1,
        turnInFlight: false,
      }),
    );

    let resolvePage!: (page: CondensedTimelinePage) => void;
    agentsApi.getCondensedTimeline.mockImplementationOnce(
      () => new Promise((resolve) => (resolvePage = resolve)),
    );

    const read = loadChatTranscript(agentId, WS);
    await flush();

    // Live stream delivers both the request and an in-flight assistant reply before the read returns.
    appStore.dispatch(
      condensedTimelineStreamEventApplied(agentId, {
        kind: 'timeline_delta',
        classifierVersion: 1,
        replaceFromSeq: 2,
        items: [{ kind: 'request', id: 'req-2', startSeq: 2, endSeq: 2, message: u2 }],
        hasOlder: false,
        nextToken: null,
        totalMessages: 2,
        turnInFlight: true,
      }),
    );
    appStore.dispatch(
      condensedTimelineStreamEventApplied(agentId, {
        kind: 'live_delta',
        classifierVersion: 1,
        items: [],
        updatedMessages: [liveReply],
        totalMessages: 3,
        turnInFlight: true,
      }),
    );

    // The in-flight getCondensedTimeline resolves with a pre-streaming page containing only u1, u2.
    resolvePage({
      agentId,
      classifierVersion: 1,
      items: [
        { kind: 'request', id: 'req-1', startSeq: 1, endSeq: 1, message: u1 },
        { kind: 'request', id: 'req-2', startSeq: 2, endSeq: 2, message: u2 },
      ],
      totalMessages: 2,
      hasOlder: false,
      nextToken: null,
      prevToken: null,
      turnInFlight: true,
      lastStreamActivityAt: null,
    });
    await read;

    const items = getItems(selectCondensedTimelineAgentState.select(appStore.state, agentId).items);
    expect(items.map((item) => item.kind)).toEqual(['request', 'request', 'reply']);
    const tail = items.at(-1);
    expect(tail?.kind === 'reply' && tail.messages[0]?.id).toBe('a-live');

    appStore.dispatch(condensedTimelineCleared(agentId));
  });

  it('does not overwrite a detached historical condensed slice during loadChatTranscript', async () => {
    const agentId = 'condensed-read-detached' as AgentId;
    const oldReq: AgentMessage = {
      id: 'u-old',
      seq: 1,
      role: 'user',
      timestamp: '2026-01-01T00:00:01.000Z',
      contentBlocks: [{ type: 'text', text: 'old' }],
    };
    const newReq: AgentMessage = {
      id: 'u-new',
      seq: 50,
      role: 'user',
      timestamp: '2026-01-01T00:00:50.000Z',
      contentBlocks: [{ type: 'text', text: 'new' }],
    };

    appStore.dispatch(bulkUpsertSessions([makeSession({ id: agentId, messages: [oldReq] })]));
    appStore.dispatch(
      condensedTimelineSeekSettled(
        agentId,
        {
          agentId,
          classifierVersion: 1,
          items: [{ kind: 'request', id: 'req-1', startSeq: 1, endSeq: 1, message: oldReq }],
          totalMessages: 50,
          hasOlder: false,
          nextToken: null,
          prevToken: 'tok-forward',
          turnInFlight: false,
          lastStreamActivityAt: null,
        },
        0,
      ),
    );

    agentsApi.getCondensedTimeline.mockResolvedValueOnce({
      agentId,
      classifierVersion: 1,
      items: [{ kind: 'request', id: 'req-50', startSeq: 50, endSeq: 50, message: newReq }],
      totalMessages: 51,
      hasOlder: true,
      nextToken: 'tok-back',
      prevToken: null,
      turnInFlight: true,
      lastStreamActivityAt: null,
    } as never);

    await loadChatTranscript(agentId, WS);

    const condensed = selectCondensedTimelineAgentState.select(appStore.state, agentId);
    expect(condensed.prevToken).toBe('tok-forward');
    expect(getItems(condensed.items).map((item) => item.id)).toEqual(['req-1']);

    appStore.dispatch(condensedTimelineCleared(agentId));
  });

  it('does not retire a pending submission from a raw fallback read when condensedTimeline lacks the row', async () => {
    const agentId = 'condensed-read-raw-fallback' as AgentId;
    const scope = makeScope(agentId);
    const u1: AgentMessage = {
      id: 'u1',
      seq: 1,
      role: 'user',
      timestamp: '2026-01-01T00:00:01.000Z',
      contentBlocks: [{ type: 'text', text: 'first' }],
    };
    const u2: AgentMessage = {
      id: 'u2',
      seq: 2,
      appMessageId: 'app-u2',
      role: 'user',
      timestamp: '2026-01-01T00:00:02.000Z',
      contentBlocks: [{ type: 'text', text: 'sent via suggested prompt' }],
      metadata: { submissionIds: ['sub-u2'] },
      author: { principalId: 'principal', displayName: 'User', login: null, avatarUrl: null },
    };

    appStore.dispatch(bulkUpsertSessions([makeSession({ id: agentId, messages: [u1] })]));
    appStore.dispatch(
      condensedTimelineStreamEventApplied(agentId, {
        kind: 'snapshot',
        classifierVersion: 1,
        items: [{ kind: 'request', id: 'req-1', startSeq: 1, endSeq: 1, message: u1 }],
        hasOlder: false,
        nextToken: null,
        totalMessages: 1,
        turnInFlight: false,
      }),
    );
    appStore.dispatch(pendingScopeActivated(scope, 1, { myRole: 'owner' }));
    appStore.dispatch(
      pendingSubmissionAccepted(scope, {
        id: 'sub-u2',
        destination: 'conversation',
        content: 'sent via suggested prompt',
        appMessageId: 'app-u2',
        createdAt: 2,
      }),
    );
    appStore.dispatch(pendingSubmissionSettled(scope, 'sub-u2', 'accepted', Date.now()));
    expect(
      selectAgentSubmissionDisplay
        .select(appStore.state, agentId, WS)
        .conversation.map((r) => r.id),
    ).toEqual(['sub-u2']);

    agentsApi.getCondensedTimeline.mockRejectedValueOnce(new Error('unsupported'));
    agentsApi.getConversation.mockResolvedValueOnce(conversation([u1, u2]) as never);

    await loadChatTranscript(agentId, WS);

    // Raw fallback populated agentSessions, but condensedTimeline still does not have u2,
    // so the pending submission must remain visible until condensedTimeline receives it.
    const pendingRows = selectAgentSubmissionDisplay.select(
      appStore.state,
      agentId,
      WS,
    ).conversation;
    expect(pendingRows.map((row) => row.id)).toEqual(['sub-u2']);

    appStore.dispatch(condensedTimelineCleared(agentId));
  });

  it('reconciles updated reply content and turnInFlight when IDs and seq bounds already match', async () => {
    const agentId = 'condensed-read-same-id-content' as AgentId;
    const u1: AgentMessage = {
      id: 'u1',
      seq: 1,
      role: 'user',
      timestamp: '2026-01-01T00:00:01.000Z',
      contentBlocks: [{ type: 'text', text: 'prompt' }],
    };
    const partialReply: AgentMessage = {
      id: 'a1',
      seq: 2,
      role: 'assistant',
      isStreaming: true,
      timestamp: '2026-01-01T00:00:02.000Z',
      contentBlocks: [{ type: 'text', text: 'Partial answer' }],
    };
    const finalReply: AgentMessage = {
      id: 'a1',
      seq: 2,
      role: 'assistant',
      isStreaming: false,
      timestamp: '2026-01-01T00:00:02.000Z',
      contentBlocks: [{ type: 'text', text: 'Partial answer completed.' }],
    };

    appStore.dispatch(
      bulkUpsertSessions([makeSession({ id: agentId, messages: [u1, partialReply] })]),
    );
    appStore.dispatch(
      condensedTimelineStreamEventApplied(agentId, {
        kind: 'snapshot',
        classifierVersion: 1,
        items: [
          { kind: 'request', id: 'req-1', startSeq: 1, endSeq: 1, message: u1 },
          {
            kind: 'reply',
            id: 'reply-1',
            startSeq: 2,
            endSeq: 2,
            inputMessageId: 'u1',
            inputSeq: 1,
            messages: [partialReply],
            isStreaming: true,
          },
        ],
        hasOlder: false,
        nextToken: null,
        totalMessages: 2,
        turnInFlight: true,
      }),
    );

    agentsApi.getCondensedTimeline.mockResolvedValueOnce({
      agentId,
      classifierVersion: 1,
      items: [
        { kind: 'request', id: 'req-1', startSeq: 1, endSeq: 1, message: u1 },
        {
          kind: 'reply',
          id: 'reply-1',
          startSeq: 2,
          endSeq: 2,
          inputMessageId: 'u1',
          inputSeq: 1,
          messages: [finalReply],
          isStreaming: false,
        },
      ],
      totalMessages: 2,
      hasOlder: false,
      nextToken: null,
      prevToken: null,
      turnInFlight: false,
      lastStreamActivityAt: null,
    } as never);

    await loadChatTranscript(agentId, WS);

    const condensed = selectCondensedTimelineAgentState.select(appStore.state, agentId);
    expect(condensed.turnInFlight).toBe(false);
    const tail = getItems(condensed.items).at(-1);
    expect(tail?.kind).toBe('reply');
    if (tail?.kind === 'reply') {
      expect(tail.isStreaming).toBe(false);
      expect(tail.messages[0]?.contentBlocks).toEqual([
        { type: 'text', text: 'Partial answer completed.' },
      ]);
    }

    appStore.dispatch(condensedTimelineCleared(agentId));
  });

  it('rejects a stale empty recovery page when newer stream items arrived during the read', async () => {
    const agentId = 'condensed-read-stale-empty' as AgentId;
    const u1: AgentMessage = {
      id: 'u1',
      seq: 0,
      role: 'user',
      timestamp: '2026-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'text', text: 'hello' }],
    };

    appStore.dispatch(bulkUpsertSessions([makeSession({ id: agentId, messages: [] })]));
    appStore.dispatch(
      condensedTimelineStreamEventApplied(agentId, {
        kind: 'snapshot',
        classifierVersion: 1,
        items: [],
        hasOlder: false,
        nextToken: null,
        totalMessages: 0,
        turnInFlight: false,
      }),
    );

    let resolvePage!: (page: CondensedTimelinePage) => void;
    agentsApi.getCondensedTimeline.mockImplementationOnce(
      () => new Promise((resolve) => (resolvePage = resolve)),
    );

    const read = loadChatTranscript(agentId, WS);
    await flush();

    // A turn lands on the live stream before the empty recovery read resolves.
    appStore.dispatch(
      condensedTimelineStreamEventApplied(agentId, {
        kind: 'timeline_delta',
        classifierVersion: 1,
        replaceFromSeq: 0,
        items: [{ kind: 'request', id: 'req-0', startSeq: 0, endSeq: 0, message: u1 }],
        hasOlder: false,
        nextToken: null,
        totalMessages: 1,
        turnInFlight: true,
      }),
    );

    resolvePage({
      agentId,
      classifierVersion: 1,
      items: [],
      totalMessages: 0,
      hasOlder: false,
      nextToken: null,
      prevToken: null,
      turnInFlight: false,
      lastStreamActivityAt: null,
    });
    await read;

    const condensed = selectCondensedTimelineAgentState.select(appStore.state, agentId);
    expect(getItems(condensed.items).map((item) => item.id)).toEqual(['req-0']);
    expect(condensed.totalMessages).toBe(1);
    expect(condensed.turnInFlight).toBe(true);

    appStore.dispatch(condensedTimelineCleared(agentId));
  });

  it('applies an authoritative empty recovery page when the timeline did not advance during the read', async () => {
    const agentId = 'condensed-read-authoritative-empty' as AgentId;
    const u1: AgentMessage = {
      id: 'u1',
      seq: 0,
      role: 'user',
      timestamp: '2026-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'text', text: 'cleared' }],
    };

    appStore.dispatch(bulkUpsertSessions([makeSession({ id: agentId, messages: [u1] })]));
    appStore.dispatch(
      condensedTimelineStreamEventApplied(agentId, {
        kind: 'snapshot',
        classifierVersion: 1,
        items: [{ kind: 'request', id: 'req-0', startSeq: 0, endSeq: 0, message: u1 }],
        hasOlder: false,
        nextToken: null,
        totalMessages: 1,
        turnInFlight: false,
      }),
    );

    agentsApi.getCondensedTimeline.mockResolvedValueOnce({
      agentId,
      classifierVersion: 1,
      items: [],
      totalMessages: 0,
      hasOlder: false,
      nextToken: null,
      prevToken: null,
      turnInFlight: false,
      lastStreamActivityAt: null,
    } as never);

    await loadChatTranscript(agentId, WS);

    const condensed = selectCondensedTimelineAgentState.select(appStore.state, agentId);
    expect(getItems(condensed.items)).toEqual([]);
    expect(condensed.totalMessages).toBe(0);

    appStore.dispatch(condensedTimelineCleared(agentId));
  });

  it('does not roll back folded surfaced updates when a stale page resolves behind newer live deltas', async () => {
    const agentId = 'condensed-read-no-fold-rollback' as AgentId;
    const u1: AgentMessage = {
      id: 'u1',
      seq: 0,
      role: 'user',
      timestamp: '2026-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'text', text: 'start' }],
    };
    const surfaced1: AgentMessage = {
      id: 'a-surfaced-1',
      seq: 2,
      role: 'assistant',
      timestamp: '2026-01-01T00:00:02.000Z',
      contentBlocks: [{ type: 'text', text: 'Update 1' }],
    };
    const surfaced2: AgentMessage = {
      id: 'a-surfaced-2',
      seq: 4,
      role: 'assistant',
      timestamp: '2026-01-01T00:00:04.000Z',
      contentBlocks: [{ type: 'text', text: 'Update 2' }],
    };

    appStore.dispatch(
      bulkUpsertSessions([makeSession({ id: agentId, messages: [u1, surfaced1] })]),
    );
    appStore.dispatch(
      condensedTimelineStreamEventApplied(agentId, {
        kind: 'snapshot',
        classifierVersion: 1,
        items: [
          { kind: 'request', id: 'req-0', startSeq: 0, endSeq: 0, message: u1 },
          {
            kind: 'updates',
            id: 'updates-1',
            startSeq: 1,
            endSeq: 2,
            totalSectionCount: 1,
            visibleUpdateCount: 1,
            failureCount: 0,
            recentSenders: [{ kind: 'agent', label: 'Worker', count: 1 }],
            otherSenderCount: 0,
            firstTimestamp: '2026-01-01T00:00:01.000Z',
            lastTimestamp: '2026-01-01T00:00:02.000Z',
            surfacedSectionIds: ['sec-1'],
          },
          {
            kind: 'reply',
            id: 'surfaced-sec-1',
            startSeq: 2,
            endSeq: 2,
            messages: [surfaced1],
            surfacedFrom: 'sec-1',
          },
        ],
        hasOlder: false,
        nextToken: null,
        totalMessages: 3,
        turnInFlight: false,
      }),
    );

    let resolvePage!: (page: CondensedTimelinePage) => void;
    agentsApi.getCondensedTimeline.mockImplementationOnce(
      () => new Promise((resolve) => (resolvePage = resolve)),
    );

    const read = loadChatTranscript(agentId, WS);
    await flush();

    // Live stream folds surfaced-sec-1 back into updates-1 and surfaces sec-2.
    appStore.dispatch(
      condensedTimelineStreamEventApplied(agentId, {
        kind: 'timeline_delta',
        classifierVersion: 1,
        replaceFromSeq: 1,
        items: [
          {
            kind: 'updates',
            id: 'updates-1',
            startSeq: 1,
            endSeq: 4,
            totalSectionCount: 2,
            visibleUpdateCount: 2,
            failureCount: 0,
            recentSenders: [{ kind: 'agent', label: 'Worker', count: 2 }],
            otherSenderCount: 0,
            firstTimestamp: '2026-01-01T00:00:01.000Z',
            lastTimestamp: '2026-01-01T00:00:04.000Z',
            surfacedSectionIds: ['sec-2'],
          },
          {
            kind: 'reply',
            id: 'surfaced-sec-2',
            startSeq: 4,
            endSeq: 4,
            messages: [surfaced2],
            surfacedFrom: 'sec-2',
          },
        ],
        hasOlder: false,
        nextToken: null,
        totalMessages: 5,
        turnInFlight: false,
      }),
    );

    // Stale page resolves still containing surfaced-sec-1.
    resolvePage({
      agentId,
      classifierVersion: 1,
      items: [
        { kind: 'request', id: 'req-0', startSeq: 0, endSeq: 0, message: u1 },
        {
          kind: 'updates',
          id: 'updates-1',
          startSeq: 1,
          endSeq: 2,
          totalSectionCount: 1,
          visibleUpdateCount: 1,
          failureCount: 0,
          recentSenders: [{ kind: 'agent', label: 'Worker', count: 1 }],
          otherSenderCount: 0,
          firstTimestamp: '2026-01-01T00:00:01.000Z',
          lastTimestamp: '2026-01-01T00:00:02.000Z',
          surfacedSectionIds: ['sec-1'],
        },
        {
          kind: 'reply',
          id: 'surfaced-sec-1',
          startSeq: 2,
          endSeq: 2,
          messages: [surfaced1],
          surfacedFrom: 'sec-1',
        },
      ],
      totalMessages: 3,
      hasOlder: false,
      nextToken: null,
      prevToken: null,
      turnInFlight: false,
      lastStreamActivityAt: null,
    });
    await read;

    const items = getItems(selectCondensedTimelineAgentState.select(appStore.state, agentId).items);
    expect(items.map((item) => item.id)).toEqual(['req-0', 'updates-1', 'surfaced-sec-2']);

    appStore.dispatch(condensedTimelineCleared(agentId));
  });

  it('converges backend truncations when no live stream updates arrived during the read', async () => {
    const agentId = 'condensed-read-truncation' as AgentId;
    const u0: AgentMessage = {
      id: 'u0',
      seq: 0,
      role: 'user',
      timestamp: '2026-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'text', text: 'kept' }],
    };
    const u1: AgentMessage = {
      id: 'u1',
      seq: 1,
      role: 'user',
      timestamp: '2026-01-01T00:00:01.000Z',
      contentBlocks: [{ type: 'text', text: 'truncated' }],
    };

    appStore.dispatch(bulkUpsertSessions([makeSession({ id: agentId, messages: [u0, u1] })]));
    appStore.dispatch(
      condensedTimelineStreamEventApplied(agentId, {
        kind: 'snapshot',
        classifierVersion: 1,
        items: [
          { kind: 'request', id: 'req-0', startSeq: 0, endSeq: 0, message: u0 },
          { kind: 'request', id: 'req-1', startSeq: 1, endSeq: 1, message: u1 },
        ],
        hasOlder: false,
        nextToken: null,
        totalMessages: 2,
        turnInFlight: false,
      }),
    );

    agentsApi.getCondensedTimeline.mockResolvedValueOnce({
      agentId,
      classifierVersion: 1,
      items: [{ kind: 'request', id: 'req-0', startSeq: 0, endSeq: 0, message: u0 }],
      totalMessages: 1,
      hasOlder: false,
      nextToken: null,
      prevToken: null,
      turnInFlight: false,
      lastStreamActivityAt: null,
    } as never);

    await loadChatTranscript(agentId, WS);

    const condensed = selectCondensedTimelineAgentState.select(appStore.state, agentId);
    expect(getItems(condensed.items).map((item) => item.id)).toEqual(['req-0']);
    expect(condensed.totalMessages).toBe(1);

    appStore.dispatch(condensedTimelineCleared(agentId));
  });

  it('splices missing items while preserving fresher in-progress reply text over stale includeInProgress snapshots', async () => {
    const agentId = 'condensed-read-splice-fresher-live' as AgentId;
    const u1: AgentMessage = {
      id: 'u1',
      seq: 0,
      role: 'user',
      timestamp: '2026-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'text', text: 'first' }],
    };
    const u2: AgentMessage = {
      id: 'u2',
      seq: 1,
      role: 'user',
      timestamp: '2026-01-01T00:00:01.000Z',
      contentBlocks: [{ type: 'text', text: 'second' }],
    };
    const olderInProgress: AgentMessage = {
      id: 'a-live',
      seq: 2,
      role: 'assistant',
      isStreaming: true,
      timestamp: '2026-01-01T00:00:02.000Z',
      contentBlocks: [{ type: 'text', text: 'Chunk 1' }],
    };
    const fresherInProgress: AgentMessage = {
      id: 'a-live',
      seq: 2,
      role: 'assistant',
      isStreaming: true,
      timestamp: '2026-01-01T00:00:02.000Z',
      contentBlocks: [{ type: 'text', text: 'Chunk 1 + Chunk 2' }],
    };

    appStore.dispatch(bulkUpsertSessions([makeSession({ id: agentId, messages: [u1] })]));
    appStore.dispatch(
      condensedTimelineStreamEventApplied(agentId, {
        kind: 'snapshot',
        classifierVersion: 1,
        items: [{ kind: 'request', id: 'req-0', startSeq: 0, endSeq: 0, message: u1 }],
        hasOlder: false,
        nextToken: null,
        totalMessages: 1,
        turnInFlight: false,
      }),
    );

    let resolvePage!: (page: CondensedTimelinePage) => void;
    agentsApi.getCondensedTimeline.mockImplementationOnce(
      () => new Promise((resolve) => (resolvePage = resolve)),
    );

    const read = loadChatTranscript(agentId, WS);
    await flush();

    // Live stream delivers fresher in-progress text for a-live while the read is in flight
    // (still missing req-1, which the recovery page will splice in).
    appStore.dispatch(
      condensedTimelineStreamEventApplied(agentId, {
        kind: 'live_delta',
        classifierVersion: 1,
        items: [],
        updatedMessages: [fresherInProgress],
        totalMessages: 2,
        turnInFlight: true,
      }),
    );

    // Recovery page arrives with the missing req-1 plus an older includeInProgress snapshot of a-live.
    resolvePage({
      agentId,
      classifierVersion: 1,
      items: [
        { kind: 'request', id: 'req-0', startSeq: 0, endSeq: 0, message: u1 },
        { kind: 'request', id: 'req-1', startSeq: 1, endSeq: 1, message: u2 },
        {
          kind: 'reply',
          id: 'reply-live',
          startSeq: 2,
          endSeq: 2,
          inputMessageId: 'u2',
          inputSeq: 1,
          messages: [olderInProgress],
          isStreaming: true,
        },
      ],
      totalMessages: 3,
      hasOlder: false,
      nextToken: null,
      prevToken: null,
      turnInFlight: true,
      lastStreamActivityAt: null,
    });
    await read;

    const items = getItems(selectCondensedTimelineAgentState.select(appStore.state, agentId).items);
    expect(items.map((item) => item.id)).toEqual(['req-0', 'req-1', 'reply-live']);
    const reply = items[2];
    expect(reply?.kind).toBe('reply');
    if (reply?.kind === 'reply') {
      expect(reply.messages[0]?.contentBlocks).toEqual([
        { type: 'text', text: 'Chunk 1 + Chunk 2' },
      ]);
    }

    appStore.dispatch(condensedTimelineCleared(agentId));
  });

  it('restores updates.liveSection onto its updates item during splice instead of creating a top-level reply', async () => {
    const agentId = 'condensed-read-splice-live-section' as AgentId;
    const u0: AgentMessage = {
      id: 'u0',
      seq: 0,
      role: 'user',
      timestamp: '2026-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'text', text: 'start' }],
    };
    const uMissing: AgentMessage = {
      id: 'u-missing',
      seq: 3,
      role: 'user',
      timestamp: '2026-01-01T00:00:03.000Z',
      contentBlocks: [{ type: 'text', text: 'recovered prompt' }],
    };
    const liveUpdateMsg: AgentMessage = {
      id: 'a-live-update',
      seq: 2,
      role: 'assistant',
      isStreaming: true,
      timestamp: '2026-01-01T00:00:02.000Z',
      contentBlocks: [{ type: 'text', text: 'Working on background update...' }],
    };

    appStore.dispatch(bulkUpsertSessions([makeSession({ id: agentId, messages: [u0] })]));
    appStore.dispatch(
      condensedTimelineStreamEventApplied(agentId, {
        kind: 'snapshot',
        classifierVersion: 1,
        items: [
          { kind: 'request', id: 'req-0', startSeq: 0, endSeq: 0, message: u0 },
          {
            kind: 'updates',
            id: 'updates-1',
            startSeq: 1,
            endSeq: 1,
            totalSectionCount: 1,
            visibleUpdateCount: 1,
            failureCount: 0,
            recentSenders: [{ kind: 'agent', label: 'Worker', count: 1 }],
            otherSenderCount: 0,
            firstTimestamp: '2026-01-01T00:00:01.000Z',
            lastTimestamp: '2026-01-01T00:00:01.000Z',
            surfacedSectionIds: [],
          },
        ],
        hasOlder: false,
        nextToken: null,
        totalMessages: 2,
        turnInFlight: false,
      }),
    );

    let resolvePage!: (page: CondensedTimelinePage) => void;
    agentsApi.getCondensedTimeline.mockImplementationOnce(
      () => new Promise((resolve) => (resolvePage = resolve)),
    );

    const read = loadChatTranscript(agentId, WS);
    await flush();

    // Live stream attaches a liveSection onto updates-1 while the read is in flight.
    appStore.dispatch(
      condensedTimelineStreamEventApplied(agentId, {
        kind: 'timeline_delta',
        classifierVersion: 1,
        replaceFromSeq: 1,
        items: [
          {
            kind: 'updates',
            id: 'updates-1',
            startSeq: 1,
            endSeq: 2,
            totalSectionCount: 1,
            visibleUpdateCount: 1,
            failureCount: 0,
            recentSenders: [{ kind: 'agent', label: 'Worker', count: 1 }],
            otherSenderCount: 0,
            firstTimestamp: '2026-01-01T00:00:01.000Z',
            lastTimestamp: '2026-01-01T00:00:02.000Z',
            surfacedSectionIds: [],
            liveSection: {
              id: 'sec-live',
              inputMessageId: 'u-update-1',
              startSeq: 1,
              endSeq: 2,
              sender: { kind: 'agent', label: 'Worker' },
              message: liveUpdateMsg,
            },
          },
        ],
        hasOlder: false,
        nextToken: null,
        totalMessages: 3,
        turnInFlight: true,
      }),
    );

    // Recovery page arrives with updates-1 (without liveSection) plus a newly recovered req-3.
    resolvePage({
      agentId,
      classifierVersion: 1,
      items: [
        { kind: 'request', id: 'req-0', startSeq: 0, endSeq: 0, message: u0 },
        {
          kind: 'updates',
          id: 'updates-1',
          startSeq: 1,
          endSeq: 2,
          totalSectionCount: 1,
          visibleUpdateCount: 1,
          failureCount: 0,
          recentSenders: [{ kind: 'agent', label: 'Worker', count: 1 }],
          otherSenderCount: 0,
          firstTimestamp: '2026-01-01T00:00:01.000Z',
          lastTimestamp: '2026-01-01T00:00:02.000Z',
          surfacedSectionIds: [],
        },
        { kind: 'request', id: 'req-3', startSeq: 3, endSeq: 3, message: uMissing },
      ],
      totalMessages: 4,
      hasOlder: false,
      nextToken: null,
      prevToken: null,
      turnInFlight: true,
      lastStreamActivityAt: null,
    });
    await read;

    const items = getItems(selectCondensedTimelineAgentState.select(appStore.state, agentId).items);
    expect(items.map((item) => ({ id: item.id, kind: item.kind }))).toEqual([
      { id: 'req-0', kind: 'request' },
      { id: 'updates-1', kind: 'updates' },
      { id: 'req-3', kind: 'request' },
    ]);
    const updates = items[1];
    expect(updates?.kind).toBe('updates');
    if (updates?.kind === 'updates') {
      expect(updates.liveSection?.message.id).toBe('a-live-update');
    }

    appStore.dispatch(condensedTimelineCleared(agentId));
  });
});
