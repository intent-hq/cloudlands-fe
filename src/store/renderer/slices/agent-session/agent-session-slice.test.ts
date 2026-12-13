import { principalContextChanged, principalIdentityChanged } from '../principal/principal-slice';
import { connectionStatusChanged } from '../daemon-health/daemon-health-slice';
import { createCollection } from '@themislib/themis/utils/collections/collection-utils';
import { describe, expect, it } from 'vitest';
import {
  AgentStatus,
  type AgentSession,
  type AgentMessage,
  type QueuedMessage,
} from '$shared/types';
import { AgentActivationState } from '$shared/types/agent-session';
import type { AgentSessionState, StoredAgentSession } from './agent-session-types';
import type { StoreState } from '../../types';
import {
  agentQueueReducer,
  initialState as initialAgentQueueState,
  replaceAgentQueue,
} from '../agent-queue/agent-queue-slice';
import {
  agentSessionReducer,
  setAgentBackgroundPending,
  initialState,
  upsertSession as upsertSessionAction,
  removeSession,
  restoreStoredSessions,
  addMessage,
  removeMessage,
  updateMessage,
  replaceMessages,
  updateSession,
  setAgentStreaming,
  updateAgentDigest,
  renameSession,
  renameAgent,
  setProcessQueueHint,
  clearProcessQueueHint,
  processEvicted,
  bulkUpsertSessions,
  markAgentDetailHydrated,
  removeWorkspaceSessions,
  clearAllSessions,
  computeMessageContentHash,
  hasCanonicalId,
  isTimestampClose,
  replaceMessageById,
  HISTORY_SEGMENT_MAX,
  prependHistoryMessages,
  appendHistoryMessages,
  seedHistoryAround,
  setHistoryOldestReached,
  clearHistorySegment,
  MAX_MESSAGES_PER_AGENT,
  FE_OWNED_FIELD_POLICY,
} from './agent-session-slice';
import type { FeOwnedSessionState } from './agent-session-types';
import {
  chatSendFailed,
  chatSendStarted,
  chatInitialized,
  chatReset,
  chatStreamingReconciled,
  chatTranscriptSnapshotApplied,
  streamCompleted,
  streamStatusReceived,
} from '../chat-state/chat-state-slice';
import { agentStreamUpdateReceived } from '../workspace-agents/workspace-agents-stream-slice';
import {
  isConversationStartLoaded,
  shouldRequestOlderHistory,
  splitUnloadedRows,
} from '$lib/components/chat/chat-scrollback-composition';
import { eventReceived } from '../workspace-events/workspace-events-slice';
import { workspaceDeleted } from '../workspace-lifecycle/workspace-lifecycle-slice';
import {
  selectAgentDetailHydrated,
  selectAgentSession,
  selectAgentSessionsByIds,
  selectAgentMessages,
  selectAgentHistoryMessages,
  selectHistorySegmentMeta,
  selectAgentMessageById,
  selectAgentSessionExists,
  selectAgentSessionIsProcessing,
  selectAgentSessionIsStreaming,
  selectAgentSessionStreamingContent,
  selectAgentSessionWorkspaceId,
  selectAgentActivationWaitComplete,
  selectAgentQueuedMessages,
  selectAgentIsResponding,
  selectAgentIsThinking,
  selectAgentIsWaiting,
  selectAgentIsBlockedWaiting,
  selectAgentIsWaitingForOtherAgents,
  selectAgentIsRunning,
  selectAllRetainedAgentSessions,
  selectAgentAttentionRequest,
} from './agent-session-selectors';

// ============================================================================
// Helpers
// ============================================================================

function makeMessage(id: string, role: 'user' | 'assistant' = 'user'): AgentMessage {
  return { id, role, timestamp: '2024-01-01T00:00:00.000Z' };
}

/** Like makeMessage but with unique content so content-hash dedup doesn't collapse them. */
function makeUniqueMessage(
  id: string,
  role: 'user' | 'assistant' = 'user',
  timestamp = '2024-01-01T00:00:00.000Z',
): AgentMessage {
  return { id, role, timestamp, contentBlocks: [{ type: 'text' as const, text: `content-${id}` }] };
}

function makeAcpAccumulatedAssistantMessage(
  id: string,
  appMessageId: string,
  timestamp = '2024-01-01T00:00:02.000Z',
  metadata: Record<string, unknown> = {},
): AgentMessage {
  return {
    id,
    appMessageId,
    role: 'assistant',
    timestamp,
    contentBlocks: [
      { type: 'text' as const, text: 'I will inspect the file.' },
      {
        type: 'tool_use' as const,
        id: 'toolu_1',
        name: 'read_file',
        input: { path: 'src/foo.ts' },
      },
      {
        type: 'tool_result' as const,
        tool_use_id: 'toolu_1',
        output: { content: 'file contents' },
      },
    ],
    metadata: {
      originalSessionId: 'agent-c1e02497-d633-466f-8426-eb53cb0b957e',
      accumulatorSessionId: 'agent-c1e02497-d633-466f-8426-eb53cb0b957e',
      auggieSessionId: '1b5b4d76-43a7-4092-a73e-d4bb96bb2d7e',
      ...metadata,
    },
  };
}

const streamEnded = (agentId: string) =>
  streamCompleted(agentId, { lastAttemptedMessage: null, modelUnavailable: null });

function makeSession(
  id: string,
  wsId: string = 'ws-1',
  overrides: Partial<AgentSession> = {},
): AgentSession {
  return {
    id: id as any,
    backendSessionId: null,
    workspaceId: wsId as any,
    name: `Agent ${id}`,
    status: 'idle' as any,
    messages: [],
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function upsertSession(session: AgentSession) {
  return bulkUpsertSessions([session], { preserveExplicitRuntimeFlags: false });
}

/**
 * Accepts a raw agent-session state shape whose sessions carry the same ordered
 * `messages: AgentMessage[]` storage used by the slice at runtime.
 */
function storeWith(
  agentSessions: {
    byAgentId: Record<string, AgentSession>;
    agentIdsByWorkspace?: Record<string, string[]>;
    detailHydrated?: Record<string, true>;
  },
  workspaceAgentIds: Record<string, string[]> = {},
): StoreState {
  const converted: AgentSessionState = {
    byAgentId: agentSessions.byAgentId,
    agentIdsByWorkspace: agentSessions.agentIdsByWorkspace ?? workspaceAgentIds,
    ...(agentSessions.detailHydrated ? { detailHydrated: agentSessions.detailHydrated } : {}),
  };
  return {
    agentSessions: converted,
    workspaceAgents: {
      byWorkspaceId: Object.fromEntries(
        Object.entries(workspaceAgentIds).map(([wsId, agentIds]) => [wsId, { agentIds }]),
      ),
    },
  } as unknown as StoreState;
}

/**
 * Test helper: returns the stored ordered `AgentMessage[]` for a session, or an
 * empty array when the session isn't present.
 */
function getMsgs(state: AgentSessionState, agentId: string): AgentMessage[] {
  const stored = state.byAgentId[agentId];
  return stored ? stored.messages : [];
}

// ============================================================================
// Reducer Tests
// ============================================================================

describe('agent-session-slice reducer', () => {
  it.each([removeSession('a1'), removeWorkspaceSessions('ws-1'), clearAllSessions()])(
    'removes projection versions with evicted sessions: $type',
    (action) => {
      let state = agentSessionReducer(
        initialState,
        bulkUpsertSessions([makeSession('a1', 'ws-1')]),
      );
      state = agentSessionReducer(state, updateSession('a1', { status: AgentStatus.Active }));
      expect(state.projectionVersions?.a1.fields.status).toBe(1);
      state = agentSessionReducer(state, action);
      expect(state.projectionVersions?.a1).toBeUndefined();
    },
  );

  it('returns initial state', () => {
    const state = agentSessionReducer(undefined, { type: '@@INIT', payload: undefined });
    expect(state).toEqual(initialState);
  });

  describe('upsertSession fan-out action', () => {
    it('does not mutate reducer storage directly', () => {
      const state = agentSessionReducer(
        initialState,
        upsertSessionAction(makeSession('a1', 'ws-1')),
      );
      expect(state).toBe(initialState);
    });
  });

  describe('bulkUpsertSessions batched upsert storage semantics', () => {
    it('adds a new session by agent ID', () => {
      const session = makeSession('a1', 'ws-1');
      const state = agentSessionReducer(initialState, upsertSession(session));
      expect(state.byAgentId['a1']).toBeDefined();
      expect(state.byAgentId['a1'].name).toBe('Agent a1');
    });

    it('normalizes Date objects to ISO strings', () => {
      const session = makeSession('a1', 'ws-1', {
        createdAt: new Date('2024-06-01T12:00:00Z'),
        updatedAt: new Date('2024-06-01T12:00:00Z'),
      });
      const state = agentSessionReducer(initialState, upsertSession(session));
      expect(state.byAgentId['a1'].createdAt).toBe('2024-06-01T12:00:00.000Z');
      expect(state.byAgentId['a1'].updatedAt).toBe('2024-06-01T12:00:00.000Z');
    });

    it('deduplicates messages on upsert', () => {
      const msg = makeMessage('m1');
      const session = makeSession('a1', 'ws-1', { messages: [msg, msg, msg] });
      const state = agentSessionReducer(initialState, upsertSession(session));
      expect(getMsgs(state, 'a1')).toHaveLength(1);
    });

    it('overwrites existing session', () => {
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));
      state = agentSessionReducer(
        state,
        upsertSession(makeSession('a1', 'ws-1', { name: 'Updated' })),
      );
      expect(state.byAgentId['a1'].name).toBe('Updated');
    });

    it('returns same state reference when upserting an equivalent stored session', () => {
      const messages = [makeUniqueMessage('m1'), makeUniqueMessage('m2')];
      const session = makeSession('a1', 'ws-1', { messages });
      const state = agentSessionReducer(initialState, upsertSession(session));

      const next = agentSessionReducer(
        state,
        upsertSession(makeSession('a1', 'ws-1', { messages: [...messages] })),
      );

      expect(next).toBe(state);
    });

    it.each([
      ['wire upsert', upsertSession],
      ['stored restore', (session: StoredAgentSession) => restoreStoredSessions([session])],
    ] as const)(
      'tracks retirement-only changes through %s without losing no-op identity',
      (_, action) => {
        let state = agentSessionReducer(initialState, upsertSession(makeSession('a1', 'ws-1')));
        expect(state.agentIdsByWorkspace['ws-1']).toContain('a1');
        for (const retiredAt of ['2026-09-28T09:00:00Z', '2026-09-28T10:00:00Z', undefined]) {
          const before = state;
          state = agentSessionReducer(state, action({ ...state.byAgentId['a1'], retiredAt }));
          expect(state).not.toBe(before);
          expect(state.byAgentId['a1'].retiredAt).toBe(retiredAt);
          expect(state.agentIdsByWorkspace['ws-1']).toEqual(['a1']);
          expect(agentSessionReducer(state, action({ ...state.byAgentId['a1'] }))).toBe(state);
        }
      },
    );

    it('keeps the no-op guard bounded to message count and last message ID', () => {
      const messages = [makeUniqueMessage('m1'), makeUniqueMessage('m2')];
      const state = agentSessionReducer(
        initialState,
        upsertSession(makeSession('a1', 'ws-1', { messages })),
      );

      const next = agentSessionReducer(
        state,
        upsertSession(
          makeSession('a1', 'ws-1', {
            messages: [
              { ...messages[0], contentBlocks: [{ type: 'text', text: 'changed' }] },
              messages[1],
            ],
          }),
        ),
      );

      expect(next).toBe(state);
    });

    // Regression (§7.1 lifted proposal-resource block): re-hydration after a
    // finished turn delivers the SAME message id/count but with the daemon's
    // appended trailing block (e.g. the standalone proposal resource the live
    // accumulator missed). The no-op guard must not swallow that upsert.
    it('applies an upsert when the last message gained a trailing content block', () => {
      const finished = {
        ...makeUniqueMessage('m-asst', 'assistant'),
        contentBlocks: [
          { type: 'text' as const, text: 'Review the proposal below.' },
          { type: 'tool_use' as const, id: 'm-asst:1', name: 'ws-app-proposal-show', input: {} },
        ],
      };
      const state = agentSessionReducer(
        initialState,
        upsertSession(makeSession('a1', 'ws-1', { messages: [finished] })),
      );

      const withProposal = {
        ...finished,
        contentBlocks: [
          ...finished.contentBlocks,
          {
            type: 'resource' as const,
            id: 'm-asst:2',
            resource: {
              uri: 'intent-proposal://workspace-create/Create%20workspace',
              name: 'Create workspace',
              mimeType: 'application/vnd.intent.proposal+json',
              text: '{}',
            },
          },
        ],
      } as unknown as AgentMessage;
      const next = agentSessionReducer(
        state,
        upsertSession(makeSession('a1', 'ws-1', { messages: [withProposal] })),
      );

      expect(next).not.toBe(state);
      expect(getMsgs(next, 'a1')[0].contentBlocks).toHaveLength(3);
      expect(getMsgs(next, 'a1')[0].contentBlocks?.[2]).toMatchObject({ type: 'resource' });
    });

    // Attention-request lifecycle: a re-hydration that only raises or clears
    // the attention-request fields must not be swallowed by the no-op guard.
    it('applies an upsert when an attention request is raised on an otherwise-equivalent session', () => {
      const state = agentSessionReducer(initialState, upsertSession(makeSession('a1', 'ws-1')));

      const next = agentSessionReducer(
        state,
        upsertSession(
          makeSession('a1', 'ws-1', {
            attentionRequestKind: 'discussion',
            attentionRequestReason: 'Need input on API shape',
            attentionRequestTimestamp: '2026-07-30T10:00:00Z',
          }),
        ),
      );

      expect(next).not.toBe(state);
      expect(next.byAgentId['a1'].attentionRequestKind).toBe('discussion');
      expect(next.byAgentId['a1'].attentionRequestReason).toBe('Need input on API shape');
      expect(next.byAgentId['a1'].attentionRequestTimestamp).toBe('2026-07-30T10:00:00Z');
    });

    // Preview fields (AgentLite, PROTOCOL §5.5): an upsert whose only change
    // is lastMessageRole/lastUserMessage/lastAgentResponse must not be
    // swallowed by the no-op guard — the AgentCard preview renders directly
    // off them.
    it('applies an upsert when only lastMessageRole/lastUserMessage change on an otherwise-equivalent session', () => {
      const state = agentSessionReducer(initialState, upsertSession(makeSession('a1', 'ws-1')));

      const next = agentSessionReducer(
        state,
        upsertSession(
          makeSession('a1', 'ws-1', {
            lastMessageRole: 'user',
            lastUserMessage: 'Please also handle the empty-list case',
          }),
        ),
      );

      expect(next).not.toBe(state);
      expect(next.byAgentId['a1'].lastMessageRole).toBe('user');
      expect(next.byAgentId['a1'].lastUserMessage).toBe('Please also handle the empty-list case');
    });

    // Permission policy (AgentLite §5.5): a daemon-wide default change or a
    // failed per-chat write re-reads the agent with an unchanged `updatedAt`;
    // the no-op guard must still apply the new policy fields.
    it.each([
      ['wire upsert', upsertSession],
      ['bulk upsert', (session: AgentSession) => bulkUpsertSessions([session])],
    ] as const)('applies a permission-policy-only change through %s', (_, action) => {
      const state = agentSessionReducer(
        initialState,
        upsertSession(
          makeSession('a1', 'ws-1', {
            permissionPolicy: 'interactive',
            effectivePermissionPolicy: 'interactive',
          }),
        ),
      );

      const next = agentSessionReducer(
        state,
        action(
          makeSession('a1', 'ws-1', { permissionPolicy: null, effectivePermissionPolicy: 'allow' }),
        ),
      );

      expect(next).not.toBe(state);
      expect(next.byAgentId['a1'].permissionPolicy).toBeNull();
      expect(next.byAgentId['a1'].effectivePermissionPolicy).toBe('allow');
      const same = makeSession('a1', 'ws-1', {
        permissionPolicy: null,
        effectivePermissionPolicy: 'allow',
      });
      expect(agentSessionReducer(next, action(same))).toBe(next);
    });

    // Wire lastMessageId + derived hasUnread (monorepo#1597): an upsert whose
    // only change is the newest-message id (new-message push) or the derived
    // unread flag flipping (agent:updated seen-marker convergence re-derives
    // hasUnread at ingest) must not be swallowed by the no-op guard.
    it('applies an upsert when only the wire lastMessageId changes on an otherwise-equivalent session', () => {
      const state = agentSessionReducer(
        initialState,
        upsertSession(makeSession('a1', 'ws-1', { lastMessageId: 'm-1' })),
      );

      const next = agentSessionReducer(
        state,
        upsertSession(makeSession('a1', 'ws-1', { lastMessageId: 'm-2' })),
      );

      expect(next).not.toBe(state);
      expect(next.byAgentId['a1'].lastMessageId).toBe('m-2');
    });

    it('applies an AgentLite hydration when only the wire messageCount changes', () => {
      const state = agentSessionReducer(
        initialState,
        upsertSession(makeSession('a1', 'ws-1', { messageCount: 0 })),
      );

      const next = agentSessionReducer(
        state,
        upsertSession(makeSession('a1', 'ws-1', { messageCount: 3 })),
      );

      expect(next).not.toBe(state);
      expect(next.byAgentId['a1'].messages).toEqual([]);
      expect(next.byAgentId['a1'].messageCount).toBe(3);
    });

    it('applies an upsert when only hasUnread flips on an otherwise-equivalent session (marker convergence)', () => {
      const state = agentSessionReducer(
        initialState,
        upsertSession(makeSession('a1', 'ws-1', { hasUnread: true })),
      );

      const next = agentSessionReducer(
        state,
        upsertSession(makeSession('a1', 'ws-1', { hasUnread: false })),
      );

      expect(next).not.toBe(state);
      expect(next.byAgentId['a1'].hasUnread).toBe(false);
    });

    // Harness stamp (§5.5): a daemon upgrade backfills harnessVersion on
    // legacy rows, and first activation materializes harnessFeatures — an
    // upsert whose only change is one of these must not be swallowed, or the
    // AgentCard "Harness vX.Y" menu item would never appear for already-loaded
    // sessions.
    it('applies an upsert when only harnessVersion appears on an otherwise-equivalent session (backfill)', () => {
      const state = agentSessionReducer(initialState, upsertSession(makeSession('a1', 'ws-1')));

      const next = agentSessionReducer(
        state,
        upsertSession(makeSession('a1', 'ws-1', { harnessVersion: '1.0' })),
      );

      expect(next).not.toBe(state);
      expect(next.byAgentId['a1'].harnessVersion).toBe('1.0');
    });

    it('applies an upsert when only harnessFeatures materializes on an otherwise-equivalent session', () => {
      const state = agentSessionReducer(
        initialState,
        upsertSession(makeSession('a1', 'ws-1', { harnessVersion: '1.0' })),
      );

      const next = agentSessionReducer(
        state,
        upsertSession(
          makeSession('a1', 'ws-1', {
            harnessVersion: '1.0',
            harnessFeatures: { structuredQuestions: true },
          }),
        ),
      );

      expect(next).not.toBe(state);
      expect(next.byAgentId['a1'].harnessFeatures).toEqual({ structuredQuestions: true });
    });

    it('returns same state reference when harness fields are unchanged', () => {
      const seed = () =>
        makeSession('a1', 'ws-1', {
          harnessVersion: '1.0',
          harnessFeatures: { structuredQuestions: true, agentActions: false },
        });
      const state = agentSessionReducer(initialState, upsertSession(seed()));

      const next = agentSessionReducer(state, upsertSession(seed()));

      expect(next).toBe(state);
    });

    // §5.5 list projection (intent-hq/intent#5383): `agent.list` rows omit the
    // detail-only fields regardless of the session's state, so a
    // `listProjection` upsert keeps what an earlier `agent.get` stored; a
    // detail-read upsert stays authoritative and its omissions clear.
    describe('listProjection detail-field carry-forward', () => {
      const detailed = () =>
        makeSession('a1', 'ws-1', {
          harnessVersion: '1.0',
          messageCount: 4,
          harnessFeatures: { peerAgents: true },
          effortLevels: ['low', 'high'],
          stats: { messageCount: 4, toolCallCount: 1 } as any,
          contextReferences: [{ id: 'ctx-1' }] as any,
          fileBlocks: [{ path: 'a.ts' }] as any,
          metadata: {
            pendingProposals: [{ proposalId: 'p1', messageId: 'm1' }],
            proposalResolutions: { p0: 'applied' },
            secretRequestResolutions: { 'sec-1': 'declined' },
            lastSeenMessageId: 'm0',
          },
        });
      const slimRow = () =>
        makeSession('a1', 'ws-1', {
          harnessVersion: '1.0',
          messageCount: 4,
          metadata: { lastSeenMessageId: 'm0' },
        });

      it('keeps every detail-only field when a list-projection upsert omits it', () => {
        const state = agentSessionReducer(initialState, upsertSession(detailed()));

        const next = agentSessionReducer(
          state,
          bulkUpsertSessions([slimRow()], { listProjection: true }),
        );

        const stored = next.byAgentId['a1'];
        expect(stored.harnessFeatures).toEqual({ peerAgents: true });
        expect(stored.effortLevels).toEqual(['low', 'high']);
        expect(stored.stats).toEqual({ messageCount: 4, toolCallCount: 1 });
        expect((stored as any).contextReferences).toEqual([{ id: 'ctx-1' }]);
        expect((stored as any).fileBlocks).toEqual([{ path: 'a.ts' }]);
        expect(stored.metadata?.pendingProposals).toEqual([{ proposalId: 'p1', messageId: 'm1' }]);
        expect(stored.metadata?.proposalResolutions).toEqual({ p0: 'applied' });
        expect(stored.metadata?.secretRequestResolutions).toEqual({ 'sec-1': 'declined' });
        expect(stored.metadata?.lastSeenMessageId).toBe('m0');
        expect(stored.messageCount).toBe(4);
      });

      it('returns the same state reference when a list-projection row changes nothing else', () => {
        const state = agentSessionReducer(initialState, upsertSession(detailed()));

        const next = agentSessionReducer(
          state,
          bulkUpsertSessions([slimRow()], { listProjection: true }),
        );

        expect(next).toBe(state);
      });

      it('lets a value present on a list-projection row win over the stored one', () => {
        const state = agentSessionReducer(initialState, upsertSession(detailed()));

        const next = agentSessionReducer(
          state,
          bulkUpsertSessions(
            [
              makeSession('a1', 'ws-1', {
                harnessVersion: '1.0',
                harnessFeatures: { peerAgents: false },
                metadata: { proposalResolutions: { p0: 'dismissed' } },
              }),
            ],
            { listProjection: true },
          ),
        );

        expect(next.byAgentId['a1'].harnessFeatures).toEqual({ peerAgents: false });
        expect(next.byAgentId['a1'].metadata?.proposalResolutions).toEqual({ p0: 'dismissed' });
        expect(next.byAgentId['a1'].metadata?.pendingProposals).toEqual([
          { proposalId: 'p1', messageId: 'm1' },
        ]);
      });

      it('clears omitted detail fields on a non-projection (detail read) upsert', () => {
        const state = agentSessionReducer(initialState, upsertSession(detailed()));

        const next = agentSessionReducer(state, upsertSession(slimRow()));

        const stored = next.byAgentId['a1'];
        expect(stored.harnessFeatures).toBeUndefined();
        expect(stored.effortLevels).toBeUndefined();
        expect(stored.stats).toBeUndefined();
        expect(stored.metadata?.pendingProposals).toBeUndefined();
        expect(stored.metadata?.proposalResolutions).toBeUndefined();
        expect(stored.metadata?.secretRequestResolutions).toBeUndefined();
        expect(stored.metadata?.lastSeenMessageId).toBe('m0');
      });

      it('applies a detail read that only fills detail fields over a slim row (same updatedAt)', () => {
        const state = agentSessionReducer(
          initialState,
          bulkUpsertSessions([slimRow()], { listProjection: true }),
        );

        const next = agentSessionReducer(state, upsertSession(detailed()));

        expect(next).not.toBe(state);
        expect(next.byAgentId['a1'].effortLevels).toEqual(['low', 'high']);
        expect(next.byAgentId['a1'].metadata?.pendingProposals).toEqual([
          { proposalId: 'p1', messageId: 'm1' },
        ]);
      });

      it('carries detail fields forward for stale-runtime-flag-clear rows too', () => {
        const state = agentSessionReducer(initialState, upsertSession(detailed()));

        const next = agentSessionReducer(
          state,
          bulkUpsertSessions([slimRow()], {
            listProjection: true,
            staleRuntimeFlagClearAgentIds: ['a1'],
          }),
        );

        expect(next.byAgentId['a1'].harnessFeatures).toEqual({ peerAgents: true });
        expect(next.byAgentId['a1'].effortLevels).toEqual(['low', 'high']);
      });
    });

    it('applies an upsert when only lastAgentResponse changes on an otherwise-equivalent session', () => {
      const state = agentSessionReducer(
        initialState,
        upsertSession(makeSession('a1', 'ws-1', { lastAgentResponse: 'Working on it…' })),
      );

      const next = agentSessionReducer(
        state,
        upsertSession(makeSession('a1', 'ws-1', { lastAgentResponse: 'Done — tests pass.' })),
      );

      expect(next).not.toBe(state);
      expect(next.byAgentId['a1'].lastAgentResponse).toBe('Done — tests pass.');
    });

    it('retires the attention request when the daemon clears the fields', () => {
      const state = agentSessionReducer(
        initialState,
        upsertSession(
          makeSession('a1', 'ws-1', {
            attentionRequestKind: 'blocker',
            attentionRequestReason: 'CI credentials expired',
            attentionRequestTimestamp: '2026-07-30T11:00:00Z',
          }),
        ),
      );
      expect(state.byAgentId['a1'].attentionRequestKind).toBe('blocker');

      // The daemon clears the fields on the next user-origin delivery; the
      // re-fetched projection simply omits them.
      const next = agentSessionReducer(state, upsertSession(makeSession('a1', 'ws-1')));

      expect(next).not.toBe(state);
      expect(next.byAgentId['a1'].attentionRequestKind).toBeUndefined();
      expect(next.byAgentId['a1'].attentionRequestReason).toBeUndefined();
      expect(next.byAgentId['a1'].attentionRequestTimestamp).toBeUndefined();
    });

    it('registers metadata-carried (AgentLite) attention fields as changes too', () => {
      const state = agentSessionReducer(initialState, upsertSession(makeSession('a1', 'ws-1')));

      const next = agentSessionReducer(
        state,
        upsertSession(
          makeSession('a1', 'ws-1', {
            metadata: {
              attentionRequestKind: 'discussion',
              attentionRequestReason: 'From AgentLite metadata',
            } as any,
          }),
        ),
      );

      expect(next).not.toBe(state);
      expect(next.byAgentId['a1'].metadata?.attentionRequestKind).toBe('discussion');
    });

    // Regression (monorepo#1231): an upsert whose only change is
    // metadata.completionReport must not be swallowed by the no-op guard —
    // AgentCard's effectiveCompletionReport preview renders directly off it.
    it('applies an upsert when only metadata.completionReport changes on an otherwise-equivalent session', () => {
      const state = agentSessionReducer(initialState, upsertSession(makeSession('a1', 'ws-1')));

      const next = agentSessionReducer(
        state,
        upsertSession(
          makeSession('a1', 'ws-1', {
            metadata: { completionReport: 'Done — tests pass, PR ready.' },
          }),
        ),
      );

      expect(next).not.toBe(state);
      expect(next.byAgentId['a1'].metadata?.completionReport).toBe('Done — tests pass, PR ready.');
    });

    it.each([false, true])(
      'refreshes chief prompt identity with listProjection=%s without losing no-op reuse',
      (listProjection) => {
        const snapshot = (chiefPromptVersion?: number) =>
          makeSession('a1', '__chief__', {
            metadata: {
              specialist: 'chief-of-staff',
              ...(chiefPromptVersion !== undefined ? { chiefPromptVersion } : {}),
            },
          });
        let state = agentSessionReducer(
          initialState,
          bulkUpsertSessions([snapshot()], { listProjection }),
        );
        for (const version of [3, 2, 3, undefined]) {
          const refreshed = agentSessionReducer(
            state,
            bulkUpsertSessions([snapshot(version)], { listProjection }),
          );
          expect(refreshed).not.toBe(state);
          expect(refreshed.byAgentId.a1.metadata?.chiefPromptVersion).toBe(version);
          expect(
            agentSessionReducer(
              refreshed,
              bulkUpsertSessions([snapshot(version)], { listProjection }),
            ),
          ).toBe(refreshed);
          state = refreshed;
        }
      },
    );

    it('applies an upsert when only metadata.dismissedQuestionsMessageId changes (cross-window reconcile)', () => {
      const state = agentSessionReducer(initialState, upsertSession(makeSession('a1', 'ws-1')));

      const next = agentSessionReducer(
        state,
        upsertSession(
          makeSession('a1', 'ws-1', {
            metadata: { dismissedQuestionsMessageId: 'msg-q1' } as any,
          }),
        ),
      );

      expect(next).not.toBe(state);
      expect(next.byAgentId['a1'].metadata?.dismissedQuestionsMessageId).toBe('msg-q1');
    });

    it('applies marker-only pending-question updates, including an authoritative empty clear', () => {
      const state = agentSessionReducer(initialState, upsertSession(makeSession('a1', 'ws-1')));

      const cleared = agentSessionReducer(
        state,
        upsertSession(makeSession('a1', 'ws-1', { metadata: { pendingQuestionsMessageId: '' } })),
      );

      const pendingAgain = agentSessionReducer(
        cleared,
        upsertSession(
          makeSession('a1', 'ws-1', {
            metadata: { pendingQuestionsMessageId: 'msg-q2' },
          }),
        ),
      );

      expect(cleared).not.toBe(state);
      expect(cleared.byAgentId['a1'].metadata?.pendingQuestionsMessageId).toBe('');
      expect(pendingAgain).not.toBe(cleared);
      expect(pendingAgain.byAgentId['a1'].metadata?.pendingQuestionsMessageId).toBe('msg-q2');
    });

    it('applies an upsert when only metadata.lastSeenMessageId changes (agent:updated convergence)', () => {
      const state = agentSessionReducer(initialState, upsertSession(makeSession('a1', 'ws-1')));

      const next = agentSessionReducer(
        state,
        upsertSession(
          makeSession('a1', 'ws-1', {
            metadata: { lastSeenMessageId: 'msg-seen-1' } as any,
          }),
        ),
      );

      expect(next).not.toBe(state);
      expect(next.byAgentId['a1'].metadata?.lastSeenMessageId).toBe('msg-seen-1');
    });

    it('applies an upsert when only metadata.taskNoteId changes (post-creation task assignment)', () => {
      const state = agentSessionReducer(initialState, upsertSession(makeSession('a1', 'ws-1')));

      const next = agentSessionReducer(
        state,
        upsertSession(
          makeSession('a1', 'ws-1', {
            metadata: { taskNoteId: 'note-42' } as any,
          }),
        ),
      );

      expect(next).not.toBe(state);
      expect(next.byAgentId['a1'].metadata?.taskNoteId).toBe('note-42');
    });
  });

  describe('removeSession', () => {
    it('removes session by agent ID', () => {
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1', 'ws-1')));
      state = agentSessionReducer(state, removeSession('a1'));
      expect(state.byAgentId['a1']).toBeUndefined();
    });

    it('is a no-op for unknown agentId', () => {
      const state = agentSessionReducer(initialState, removeSession('unknown'));
      expect(state).toBe(initialState);
    });
  });

  describe('addMessage', () => {
    it('adds a message to an existing session', () => {
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));
      state = agentSessionReducer(state, addMessage('a1', makeMessage('m1')));
      expect(getMsgs(state, 'a1')).toHaveLength(1);
    });

    it('skips duplicate messages', () => {
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));
      state = agentSessionReducer(state, addMessage('a1', makeMessage('m1')));
      state = agentSessionReducer(state, addMessage('a1', makeMessage('m1')));
      expect(getMsgs(state, 'a1')).toHaveLength(1);
    });

    it('merges messages with the same appMessageId on the normal add path', () => {
      const appMessageId = 'app_msg_same';
      const localMsg = { ...makeUniqueMessage('local-id', 'assistant'), appMessageId };
      const backendMsg = {
        ...makeUniqueMessage('msg_backend', 'assistant'),
        appMessageId,
        metadata: { model: 'test-model' },
      };
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));
      state = agentSessionReducer(state, addMessage('a1', localMsg));
      state = agentSessionReducer(state, addMessage('a1', backendMsg));

      expect(getMsgs(state, 'a1')).toMatchObject([
        { id: 'msg_backend', appMessageId, metadata: { model: 'test-model' } },
      ]);
    });

    it('is no-op for unknown agentId', () => {
      const state = agentSessionReducer(initialState, addMessage('unknown', makeMessage('m1')));
      expect(state).toBe(initialState);
    });

    it('prunes messages beyond the cap', () => {
      const msgs = Array.from({ length: MAX_MESSAGES_PER_AGENT + 1 }, (_, i) =>
        makeMessage(`m${i}`),
      );
      let state = agentSessionReducer(
        initialState,
        upsertSession(makeSession('a1', 'ws-1', { messages: [] })),
      );
      for (const msg of msgs) {
        state = agentSessionReducer(state, addMessage('a1', msg));
      }
      expect(getMsgs(state, 'a1')).toHaveLength(MAX_MESSAGES_PER_AGENT);
      // Should keep the latest messages (m1 ..), first message m0 should be pruned
      expect(getMsgs(state, 'a1')[0].id).toBe('m1');
    });
  });

  describe('updateMessage', () => {
    it('updates a message by id', () => {
      const msg = makeMessage('m1', 'user');
      let state = agentSessionReducer(
        initialState,
        upsertSession(makeSession('a1', 'ws-1', { messages: [msg] })),
      );
      state = agentSessionReducer(state, updateMessage('a1', 'm1', { role: 'assistant' }));
      expect(getMsgs(state, 'a1')[0].role).toBe('assistant');
    });

    it('is no-op for unknown message', () => {
      const state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));
      const next = agentSessionReducer(
        state,
        updateMessage('a1', 'unknown', { role: 'assistant' }),
      );
      expect(next).toBe(state);
    });
  });

  describe('replaceMessages', () => {
    it('replaces all messages with dedup/prune', () => {
      const msg = makeMessage('m1');
      let state = agentSessionReducer(
        initialState,
        upsertSession(makeSession('a1', 'ws-1', { messages: [makeMessage('old')] })),
      );
      state = agentSessionReducer(state, replaceMessages('a1', [msg, msg]));
      expect(getMsgs(state, 'a1')).toHaveLength(1);
      expect(getMsgs(state, 'a1')[0].id).toBe('m1');
    });

    it('deduplicates same-appMessageId replacement snapshots', () => {
      const appMessageId = 'app_msg_snapshot';
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));
      state = agentSessionReducer(
        state,
        replaceMessages('a1', [
          { ...makeUniqueMessage('local-id', 'assistant'), appMessageId },
          { ...makeUniqueMessage('msg_backend', 'assistant'), appMessageId },
        ]),
      );

      expect(getMsgs(state, 'a1').map((m) => m.id)).toEqual(['msg_backend']);
    });

    it('keeps canonical identity after same-appMessageId replacement snapshot dedup', () => {
      const appMessageId = 'app_msg_reversed';
      const backendMsg: AgentMessage = {
        id: 'msg_backend',
        appMessageId,
        role: 'assistant',
        timestamp: '2024-01-01T00:00:02.000Z',
        contentBlocks: [{ type: 'text', text: 'Final backend content' }],
        metadata: { source: 'backend' },
      };
      const localMsg: AgentMessage = {
        id: 'local-id',
        appMessageId,
        role: 'assistant',
        timestamp: '2024-01-01T00:00:03.000Z',
        contentBlocks: [{ type: 'text', text: 'Stale local content' }],
        metadata: { source: 'local' },
      };
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));
      state = agentSessionReducer(state, replaceMessages('a1', [backendMsg, localMsg]));

      expect(getMsgs(state, 'a1')).toMatchObject([
        { id: 'msg_backend', appMessageId, metadata: { source: 'backend' } },
      ]);
    });

    it('preserves object identity of already-present rows on an older-history prepend', () => {
      const m1 = makeUniqueMessage('m1', 'assistant', '2024-01-01T00:00:02.000Z');
      const m2 = makeUniqueMessage('m2', 'assistant', '2024-01-01T00:00:03.000Z');
      let state = agentSessionReducer(
        initialState,
        upsertSession(makeSession('a1', 'ws-1', { messages: [m1, m2] })),
      );
      const before = getMsgs(state, 'a1');
      const older = makeUniqueMessage('m-old', 'assistant', '2024-01-01T00:00:01.000Z');
      state = agentSessionReducer(
        state,
        replaceMessages('a1', [
          older,
          { ...m1 },
          { ...m2, contentBlocks: [...(m2.contentBlocks ?? [])] },
        ]),
      );
      const after = getMsgs(state, 'a1');
      expect(after.map((m) => m.id)).toEqual(['m-old', 'm1', 'm2']);
      expect(after[1]).toBe(before[0]);
      expect(after[2]).toBe(before[1]);
    });

    it('no-ops entirely when the replacement is structurally equivalent', () => {
      const m1 = makeUniqueMessage('m1', 'assistant', '2024-01-01T00:00:01.000Z');
      const m2 = makeUniqueMessage('m2', 'assistant', '2024-01-01T00:00:02.000Z');
      const state = agentSessionReducer(
        initialState,
        upsertSession(makeSession('a1', 'ws-1', { messages: [m1, m2] })),
      );
      const next = agentSessionReducer(state, replaceMessages('a1', [{ ...m1 }, { ...m2 }]));
      expect(next).toBe(state);
    });

    it('no-ops when a store already at the cap fully prunes a prepend-shaped replacement', () => {
      const messages: AgentMessage[] = [];
      for (let i = 0; i < MAX_MESSAGES_PER_AGENT; i++) {
        const ts = `2024-06-01T${String(Math.floor(i / 3600)).padStart(2, '0')}:${String(Math.floor((i % 3600) / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z`;
        messages.push(makeUniqueMessage(`m-${i}`, 'user', ts));
      }
      const state = agentSessionReducer(
        initialState,
        upsertSession(makeSession('a1', 'ws-1', { messages })),
      );
      expect(getMsgs(state, 'a1')).toHaveLength(MAX_MESSAGES_PER_AGENT);
      const olderPrepend = [
        makeUniqueMessage('m-older-1', 'user', '2024-01-01T00:00:01.000Z'),
        makeUniqueMessage('m-older-2', 'user', '2024-01-01T00:00:02.000Z'),
      ];
      const next = agentSessionReducer(
        state,
        replaceMessages('a1', [...olderPrepend, ...messages.map((m) => ({ ...m }))]),
      );
      expect(next).toBe(state);
    });

    it('gives a changed row a new identity while unchanged rows keep theirs', () => {
      const m1 = makeUniqueMessage('m1', 'assistant', '2024-01-01T00:00:01.000Z');
      const m2 = makeUniqueMessage('m2', 'assistant', '2024-01-01T00:00:02.000Z');
      let state = agentSessionReducer(
        initialState,
        upsertSession(makeSession('a1', 'ws-1', { messages: [m1, m2] })),
      );
      const before = getMsgs(state, 'a1');
      state = agentSessionReducer(
        state,
        replaceMessages('a1', [
          { ...m1 },
          { ...m2, contentBlocks: [{ type: 'text' as const, text: 'edited' }] },
        ]),
      );
      const after = getMsgs(state, 'a1');
      expect(after[0]).toBe(before[0]);
      expect(after[1]).not.toBe(before[1]);
      expect(after[1].contentBlocks).toEqual([{ type: 'text', text: 'edited' }]);
    });
  });

  describe('updateSession', () => {
    describe.each(['__proto__', 'constructor', 'toString'])('metadata extension key %s', (key) => {
      it.each(['written', null, { resolution: 'applied' as const }])(
        'stores %j as an own serializable value and counts repeated operations',
        (value) => {
          let state = agentSessionReducer(
            initialState,
            upsertSession({
              ...makeSession('a1'),
              metadata: { untouched: 'kept' },
            }),
          );
          for (const revision of [1, 2]) {
            state = agentSessionReducer(
              state,
              updateSession('a1', {
                metadataPatch: { [key]: { op: 'set', value } },
              }),
            );
            const metadata = state.byAgentId.a1.metadata!;
            const versions = state.projectionVersions!.a1.metadata;
            expect(Object.getPrototypeOf(metadata)).toBe(Object.prototype);
            expect(Object.hasOwn(metadata, key)).toBe(true);
            expect(metadata[key]).toEqual(value);
            expect(JSON.parse(JSON.stringify(metadata))).toEqual({
              untouched: 'kept',
              [key]: value,
            });
            expect(Object.getPrototypeOf(versions)).toBe(Object.prototype);
            expect(Object.hasOwn(versions, key)).toBe(true);
            expect(versions[key]).toBe(revision);
            expect(Object.hasOwn(versions, 'untouched')).toBe(false);
          }
          const versions = state.projectionVersions!.a1.metadata;
          state = agentSessionReducer(state, updateSession('a1', { metadataPatch: {} }));
          expect(state.projectionVersions!.a1.metadata).toBe(versions);
          for (const revision of [3, 4]) {
            state = agentSessionReducer(
              state,
              updateSession('a1', { metadataPatch: { [key]: { op: 'clear' } } }),
            );
            expect(Object.getPrototypeOf(state.byAgentId.a1.metadata)).toBe(Object.prototype);
            expect(Object.hasOwn(state.byAgentId.a1.metadata!, key)).toBe(false);
            expect(state.byAgentId.a1.metadata).toEqual({ untouched: 'kept' });
            expect(state.projectionVersions!.a1.metadata[key]).toBe(revision);
            expect(JSON.parse(JSON.stringify(state.projectionVersions!.a1.metadata))).toEqual({
              [key]: revision,
            });
          }
        },
      );
    });

    it('applies explicit metadata operations without claiming untouched keys', () => {
      let state = agentSessionReducer(
        initialState,
        upsertSession({
          ...makeSession('a1'),
          metadata: { provider: 'codex', specialist: 'before', extensionTask: 'task' },
        }),
      );
      state = agentSessionReducer(
        state,
        updateSession('a1', { metadataPatch: { provider: { op: 'set', value: 'codex' } } }),
      );
      const priorVersions = state.projectionVersions?.a1;
      state = agentSessionReducer(
        state,
        updateSession('a1', {
          metadataPatch: { specialist: { op: 'clear' }, extension: { op: 'set', value: null } },
        }),
      );
      expect(state.byAgentId.a1.metadata).toEqual({
        provider: 'codex',
        extensionTask: 'task',
        extension: null,
      });
      expect(state.projectionVersions?.a1).toEqual({
        fields: {},
        metadata: { provider: 1, specialist: 1, extension: 1 },
      });
      expect(priorVersions).toEqual({ fields: {}, metadata: { provider: 1 } });
      state = agentSessionReducer(
        state,
        updateSession('a1', {
          metadataPatch: { provider: { op: 'set', value: 'codex' }, specialist: { op: 'clear' } },
        }),
      );
      expect(state.projectionVersions?.a1?.metadata).toEqual({
        provider: 2,
        specialist: 2,
        extension: 1,
      });
      expect(state.byAgentId.a1).not.toHaveProperty('metadataPatch');
    });

    it('leaves metadata and revisions untouched for non-metadata and empty patches', () => {
      let state = agentSessionReducer(
        initialState,
        upsertSession({ ...makeSession('a1'), metadata: { provider: 'codex' } }),
      );
      const metadata = state.byAgentId.a1.metadata;
      state = agentSessionReducer(
        state,
        updateSession('a1', { name: 'Renamed', metadataPatch: {} }),
      );
      expect(state.byAgentId.a1.metadata).toBe(metadata);
      expect(state.projectionVersions?.a1).toEqual({ fields: { name: 1 }, metadata: {} });
      expect(
        agentSessionReducer(
          initialState,
          updateSession('missing', { metadataPatch: { provider: { op: 'set', value: 'codex' } } }),
        ),
      ).toBe(initialState);
    });

    it('updates non-message fields', () => {
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));
      state = agentSessionReducer(state, updateSession('a1', { name: 'New Name' }));
      expect(state.byAgentId['a1'].name).toBe('New Name');
    });

    it('is a no-op for an absent row instead of creating one', () => {
      const state = agentSessionReducer(
        initialState,
        updateSession('missing', { activationState: AgentActivationState.ERROR }),
      );
      expect(state).toBe(initialState);
    });

    it('patches the current row and keeps FE-owned fields it does not name', () => {
      // Activation bookkeeping patches the row as it stands now, so fields
      // written by a live update meanwhile (FE-owned or wire) must survive.
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));
      state = agentSessionReducer(
        state,
        restoreStoredSessions([
          {
            ...state.byAgentId['a1'],
            liveTurnOpen: true,
            liveTurnOpenedAt: '2026-01-02T00:00:00.000Z',
            tailCapPruned: true,
            processQueueHint: { waiting: true, used: 1, cap: 1, reason: 'slots' },
            isStreaming: true,
            isProcessing: true,
          },
        ]),
      );
      state = agentSessionReducer(
        state,
        updateSession('a1', { activationState: AgentActivationState.ACTIVE }),
      );
      expect(state.byAgentId['a1']).toEqual(
        expect.objectContaining({
          activationState: 'active',
          liveTurnOpen: true,
          liveTurnOpenedAt: '2026-01-02T00:00:00.000Z',
          tailCapPruned: true,
          processQueueHint: { waiting: true, used: 1, cap: 1, reason: 'slots' },
          isStreaming: true,
          isProcessing: true,
        }),
      );
    });

    it('handles messages in updates with normalization and logical dedup', () => {
      const msg = makeMessage('m1');
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));
      state = agentSessionReducer(state, updateSession('a1', { messages: [msg, msg] }));
      expect(getMsgs(state, 'a1')).toHaveLength(1);
    });

    it('applies the sticky liveTurnOpen/liveTurnOpenedAt fields without touching updatedAt', () => {
      // The daemon-events bridge marks a session live off an
      // agent:stream:activity ping through updateSession; updatedAt is
      // daemon-owned (STAB-19) and must stay whatever the session already had.
      let state = agentSessionReducer(
        initialState,
        upsertSession(makeSession('a1', 'ws-1', { updatedAt: '2026-01-01T00:00:00.000Z' })),
      );
      state = agentSessionReducer(
        state,
        updateSession('a1', { liveTurnOpen: true, liveTurnOpenedAt: '2026-01-02T00:00:00.000Z' }),
      );
      expect(state.byAgentId['a1'].liveTurnOpen).toBe(true);
      expect(state.byAgentId['a1'].liveTurnOpenedAt).toBe('2026-01-02T00:00:00.000Z');
      expect(state.byAgentId['a1'].updatedAt).toBe('2026-01-01T00:00:00.000Z');
    });

    it('deduplicates same-appMessageId messages in updateSession message arrays', () => {
      const appMessageId = 'app_msg_update';
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));
      state = agentSessionReducer(
        state,
        updateSession('a1', {
          messages: [
            { ...makeUniqueMessage('local-id', 'assistant'), appMessageId },
            { ...makeUniqueMessage('msg_backend', 'assistant'), appMessageId },
          ],
        }),
      );
      expect(getMsgs(state, 'a1').map((m) => m.id)).toEqual(['msg_backend']);
    });
  });

  describe('canonical status reconciliation', () => {
    it('merges canonical fields from workspace status events', () => {
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));

      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          type: 'agent:status-changed',
          data: {
            agentId: 'a1',
            status: 'responding',
            activationState: 'active',
            isActive: true,
            isStreaming: true,
            isProcessing: true,
            isResponding: true,
            stopReason: null,
          },
        } as any),
      );

      expect(state.byAgentId['a1']).toMatchObject({
        status: 'responding',
        activationState: 'active',
        isActive: true,
        isStreaming: true,
        isProcessing: true,
        isResponding: true,
      });
    });

    it('a running agent:status-changed clears the parked completion-watch state', () => {
      // Live HUD bug: the coordinator's previous turn ended waiting on
      // children (`agent:idle` froze isWaitingForOtherAgents: true), then the
      // user messaged it. The daemon's turn-start `agent:status-changed`
      // carries ONLY { agentId, status: "active", isActive: true } (§6.5/§6.7
      // persist_status — no liveness flags, no waiting fields), so the stale
      // waiting flag kept the card square grey for the whole turn while the
      // feed showed AGENT RUNNING off the same event. Running-after-waiting
      // must end the wait.
      let state = agentSessionReducer(
        initialState,
        upsertSession(
          makeSession('a1', 'ws-1', {
            isWaitingForOtherAgents: true,
            waitingForAgentIds: ['child-1'],
          } as any),
        ),
      );

      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-running',
          type: 'agent:status-changed',
          timestamp: '2024-01-01T00:00:00.000Z',
          workspaceId: 'ws-1',
          data: { agentId: 'a1', status: 'active', isActive: true },
        } as any),
      );

      expect(state.byAgentId['a1'].status).toBe('active');
      expect(state.byAgentId['a1'].isWaitingForOtherAgents).toBe(false);
      expect(state.byAgentId['a1'].waitingForAgentIds).toEqual([]);
    });

    it('a status-changed snapshot carrying explicit waiting fields stays verbatim', () => {
      // The clear only fires when the waiting keys are ABSENT — a payload
      // that carries them (e.g. an enriched snapshot) folds verbatim.
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));

      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-snapshot',
          type: 'agent:status-changed',
          timestamp: '2024-01-01T00:00:00.000Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            status: 'active',
            isActive: true,
            isWaitingForOtherAgents: true,
            waitingForAgentIds: ['child-1'],
          },
        } as any),
      );

      expect(state.byAgentId['a1'].isWaitingForOtherAgents).toBe(true);
      expect(state.byAgentId['a1'].waitingForAgentIds).toEqual(['child-1']);
    });

    it('a between-turns active overshoot (isActive false) does not clear the wait', () => {
      // Parked coordinators can carry a lagging `status: "active"` with
      // `isActive: false` — that is not a turn start and must not end the wait.
      let state = agentSessionReducer(
        initialState,
        upsertSession(
          makeSession('a1', 'ws-1', {
            isWaitingForOtherAgents: true,
            waitingForAgentIds: ['child-1'],
          } as any),
        ),
      );

      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-overshoot',
          type: 'agent:status-changed',
          timestamp: '2024-01-01T00:00:00.000Z',
          workspaceId: 'ws-1',
          data: { agentId: 'a1', status: 'active', isActive: false },
        } as any),
      );

      expect(state.byAgentId['a1'].isWaitingForOtherAgents).toBe(true);
      expect(state.byAgentId['a1'].waitingForAgentIds).toEqual(['child-1']);
    });

    describe('agent:updated pending-question marker projection (§6.5)', () => {
      const updated = (data: Record<string, unknown>) =>
        eventReceived('ws-1', {
          id: 'evt-updated',
          type: 'agent:updated',
          timestamp: '2024-01-01T00:00:00.000Z',
          workspaceId: 'ws-1',
          data: { agentId: 'a1', ...data },
        } as any);
      const seeded = () =>
        agentSessionReducer(
          initialState,
          upsertSession(
            makeSession('a1', 'ws-1', {
              metadata: { pendingQuestionsMessageId: 'msg-q1', specialist: 'implementor' },
            }),
          ),
        );

      it('applies a written empty-string clear synchronously and keeps unrelated metadata', () => {
        const next = agentSessionReducer(seeded(), updated({ pendingQuestionsMessageId: '' }));

        expect(next.byAgentId['a1'].metadata).toEqual({
          pendingQuestionsMessageId: '',
          specialist: 'implementor',
        });
      });

      it('applies a marker set and the dismissal marker riding alongside it', () => {
        const cleared = agentSessionReducer(seeded(), updated({ pendingQuestionsMessageId: '' }));
        const set = agentSessionReducer(cleared, updated({ pendingQuestionsMessageId: 'msg-q2' }));
        expect(set.byAgentId['a1'].metadata?.pendingQuestionsMessageId).toBe('msg-q2');

        const dismissed = agentSessionReducer(
          set,
          updated({ dismissedQuestionsMessageId: 'msg-q2', pendingQuestionsMessageId: 'msg-q2' }),
        );
        expect(dismissed.byAgentId['a1'].metadata).toMatchObject({
          dismissedQuestionsMessageId: 'msg-q2',
          pendingQuestionsMessageId: 'msg-q2',
        });
      });

      it('leaves the marker untouched when agent:updated omits it or carries a non-string', () => {
        const state = seeded();

        expect(agentSessionReducer(state, updated({ modelId: 'other' }))).toBe(state);
        expect(agentSessionReducer(state, updated({ pendingQuestionsMessageId: null }))).toBe(
          state,
        );
      });

      it('records repeated marker authority without claiming unrelated metadata', () => {
        const state = seeded();
        const next = agentSessionReducer(state, updated({ pendingQuestionsMessageId: 'msg-q1' }));
        expect(next.byAgentId.a1.metadata).toEqual(state.byAgentId.a1.metadata);
        expect(next.projectionVersions?.a1).toEqual({
          fields: {},
          metadata: { pendingQuestionsMessageId: 1 },
        });
      });

      it('does not create a session for an unknown agent', () => {
        expect(agentSessionReducer(initialState, updated({ pendingQuestionsMessageId: '' }))).toBe(
          initialState,
        );
      });
    });

    it('folds the agent:idle isWaitingForOtherAgents flag onto the session', () => {
      // §6.5: agent:idle freezes the completion-watch waiting flag into the
      // payload at emit time — a coordinator that ended its turn to wait on
      // children must land waiting (so HUD cards keep its row visible).
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));

      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-idle-waiting',
          type: 'agent:idle',
          timestamp: '2024-01-01T00:00:00.000Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            status: 'idle',
            isWaitingForOtherAgents: true,
          },
        } as any),
      );

      expect(state.byAgentId['a1'].isWaitingForOtherAgents).toBe(true);
    });

    it('folds the agent:idle waitingOnHooks/waitingOnPrMonitors lists onto the session', () => {
      // §3.1/§5.42: stamped on every idle emit site, so HUD idle-bucketing
      // (hud-selectors.ts) can read them straight off the live event instead
      // of waiting on the async agent.list re-hydration.
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));

      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-idle-hooks',
          type: 'agent:idle',
          timestamp: '2024-01-01T00:00:00.000Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            status: 'idle',
            waitingOnHooks: [{ hookId: 'h1', name: 'watch-ci' }],
            waitingOnPrMonitors: [{ monitorId: 'm1', repo: 'o/r', prNumber: 1 }],
            waitingOnScriptMonitors: [
              {
                monitorId: 's1',
                scriptId: 'checks',
                runId: 'run-1',
                scriptName: 'Checks',
                expiresAt: '2026-10-02T10:10:00Z',
              },
            ],
          },
        } as any),
      );

      expect(state.byAgentId['a1'].waitingOnScriptMonitors).toEqual([
        {
          monitorId: 's1',
          scriptId: 'checks',
          runId: 'run-1',
          scriptName: 'Checks',
          expiresAt: '2026-10-02T10:10:00Z',
        },
      ]);
      expect(state.byAgentId['a1'].waitingOnHooks).toEqual([{ hookId: 'h1', name: 'watch-ci' }]);
      expect(state.byAgentId['a1'].waitingOnPrMonitors).toEqual([
        { monitorId: 'm1', repo: 'o/r', prNumber: 1 },
      ]);

      // A later idle with no active hooks/monitors clears the stale lists
      // (the field is stamped on every idle emit site, omitted-when-empty on
      // the wire but defaulted to [] by canonicalFieldsFromWorkspaceEvent).
      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-idle-clear',
          type: 'agent:idle',
          timestamp: '2024-01-01T00:00:01.000Z',
          workspaceId: 'ws-1',
          data: { agentId: 'a1', status: 'idle' },
        } as any),
      );
      expect(state.byAgentId['a1'].waitingOnHooks).toEqual([]);
      expect(state.byAgentId['a1'].waitingOnPrMonitors).toEqual([]);
      expect(state.byAgentId['a1'].waitingOnScriptMonitors).toEqual([]);
    });

    it('folds the agent:subscriptions-changed waiting snapshot onto the session', () => {
      // §6.5: { agentId, isWaitingForOtherAgents, waitingForAgentIds } — the
      // refreshed completion-watch snapshot after a watch is added/consumed.
      let state = agentSessionReducer(
        initialState,
        upsertSession(makeSession('a1', 'ws-1', { isWaitingForOtherAgents: true } as any)),
      );

      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-subs-1',
          type: 'agent:subscriptions-changed',
          timestamp: '2024-01-01T00:00:00.000Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            isWaitingForOtherAgents: true,
            waitingForAgentIds: ['child-1', 'child-2'],
          },
        } as any),
      );
      expect(state.byAgentId['a1'].waitingForAgentIds).toEqual(['child-1', 'child-2']);

      // Watch consumed: the cleared snapshot must fold too (the wait ended).
      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-subs-2',
          type: 'agent:subscriptions-changed',
          timestamp: '2024-01-01T00:00:01.000Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            isWaitingForOtherAgents: false,
            waitingForAgentIds: [],
          },
        } as any),
      );
      expect(state.byAgentId['a1'].isWaitingForOtherAgents).toBe(false);
      expect(state.byAgentId['a1'].waitingForAgentIds).toEqual([]);
    });

    it('a hint-only subscriptions-changed (no snapshot fields) does not clobber waiting state', () => {
      // Some emitters send only { agentId, subscriptionVersion, reason } —
      // absent waiting fields must not overwrite the tracked values.
      let state = agentSessionReducer(
        initialState,
        upsertSession(
          makeSession('a1', 'ws-1', {
            isWaitingForOtherAgents: true,
            waitingForAgentIds: ['child-1'],
          } as any),
        ),
      );

      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-subs-hint',
          type: 'agent:subscriptions-changed',
          timestamp: '2024-01-01T00:00:00.000Z',
          workspaceId: 'ws-1',
          data: { agentId: 'a1', subscriptionVersion: 3 },
        } as any),
      );

      expect(state.byAgentId['a1'].isWaitingForOtherAgents).toBe(true);
      expect(state.byAgentId['a1'].waitingForAgentIds).toEqual(['child-1']);
    });

    it('a hydration whose only change is waitingForAgentIds is not swallowed as a no-op', () => {
      // agent.list re-hydration (AgentLite §5.5) after the awaited set changed
      // must produce new state — the comparison snapshot includes the list.
      let state = agentSessionReducer(
        initialState,
        upsertSession(
          makeSession('a1', 'ws-1', {
            isWaitingForOtherAgents: true,
            waitingForAgentIds: ['child-1', 'child-2'],
          } as any),
        ),
      );

      const next = agentSessionReducer(
        state,
        upsertSession(
          makeSession('a1', 'ws-1', {
            isWaitingForOtherAgents: true,
            waitingForAgentIds: ['child-2'],
          } as any),
        ),
      );

      expect(next).not.toBe(state);
      expect(next.byAgentId['a1'].waitingForAgentIds).toEqual(['child-2']);
    });

    it('a hydration whose only change is turnInFlight is not swallowed as a no-op', () => {
      // STAB-125 turn-liveness (§5.5): the STAB-9 mid-turn per-agent
      // agent.get re-hydration can differ from the stored session ONLY by
      // turnInFlight flipping — the HUD bucket gate reads it, so the upsert
      // must produce new state in both directions.
      let state = agentSessionReducer(
        initialState,
        upsertSession(
          makeSession('a1', 'ws-1', {
            isWaitingForOtherAgents: true,
            waitingForAgentIds: ['child-1'],
          } as any),
        ),
      );

      const midTurn = agentSessionReducer(
        state,
        upsertSession(
          makeSession('a1', 'ws-1', {
            isWaitingForOtherAgents: true,
            waitingForAgentIds: ['child-1'],
            turnInFlight: true,
          } as any),
        ),
      );
      expect(midTurn).not.toBe(state);
      expect((midTurn.byAgentId['a1'] as any).turnInFlight).toBe(true);

      const postTurn = agentSessionReducer(
        midTurn,
        upsertSession(
          makeSession('a1', 'ws-1', {
            isWaitingForOtherAgents: true,
            waitingForAgentIds: ['child-1'],
            turnInFlight: false,
          } as any),
        ),
      );
      expect(postTurn).not.toBe(midTurn);
      expect((postTurn.byAgentId['a1'] as any).turnInFlight).toBe(false);
    });

    it('a running status-changed opens the sticky liveTurnOpen slot; a racy turnInFlight:false hydration cannot close it', () => {
      // 3rd live repro: the daemon emits the turn-start event BEFORE opening
      // the STAB-125 live-turn slot (try_begin → persist_status(Active) →
      // begin_live_turn), so the STAB-9 refetch fired off that event can
      // resolve with turnInFlight: false mid-turn. The FE-owned sticky slot
      // must survive such a snapshot — only isActive: false or a terminal
      // status closes it.
      let state = agentSessionReducer(
        initialState,
        upsertSession(
          makeSession('a1', 'ws-1', {
            isWaitingForOtherAgents: true,
            waitingForAgentIds: ['child-1'],
          } as any),
        ),
      );

      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-running',
          type: 'agent:status-changed',
          timestamp: '2024-01-01T00:00:00.000Z',
          workspaceId: 'ws-1',
          data: { agentId: 'a1', status: 'active', isActive: true },
        } as any),
      );
      expect(state.byAgentId['a1'].liveTurnOpen).toBe(true);

      // The racy snapshot: watches pending, slot not yet visible to agent.list.
      state = agentSessionReducer(
        state,
        bulkUpsertSessions([
          makeSession('a1', 'ws-1', {
            status: 'active',
            isActive: true,
            isWaitingForOtherAgents: true,
            waitingForAgentIds: ['child-1'],
            turnInFlight: false,
          } as any),
        ]),
      );
      expect(state.byAgentId['a1'].liveTurnOpen).toBe(true);

      // agent:idle closes the slot.
      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-idle',
          type: 'agent:idle',
          timestamp: '2024-01-01T00:05:00.000Z',
          workspaceId: 'ws-1',
          data: { agentId: 'a1', status: 'idle', isWaitingForOtherAgents: true },
        } as any),
      );
      expect(state.byAgentId['a1'].liveTurnOpen).toBe(false);
    });

    it('a fresh running edge clears the previous turn lastToolUse; a mid-turn tick does not', () => {
      // The persisted lastToolUse (AgentLite §5.5) survives idle, and the
      // running status-changed edge makes the session live BEFORE the first
      // activity ping of the new turn wipes it — without the reducer clear,
      // a tool-only prior turn's tool renders as live during that window.
      let state = agentSessionReducer(
        initialState,
        upsertSession(
          makeSession('a1', 'ws-1', {
            lastToolUse: { name: 'view' },
          } as any),
        ),
      );
      expect((state.byAgentId['a1'] as any).lastToolUse).toEqual({ name: 'view' });

      // Fresh running edge (liveTurnOpen closed → open) clears the stale tool.
      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-running',
          type: 'agent:status-changed',
          timestamp: '2024-01-01T00:00:00.000Z',
          workspaceId: 'ws-1',
          data: { agentId: 'a1', status: 'active', isActive: true },
        } as any),
      );
      expect(state.byAgentId['a1'].liveTurnOpen).toBe(true);
      expect((state.byAgentId['a1'] as any).lastToolUse).toBeUndefined();

      // The new turn's activity ping repopulates the field...
      state = agentSessionReducer(
        state,
        updateSession('a1', { lastToolUse: { name: 'str-replace-editor', status: 'running' } }),
      );
      expect((state.byAgentId['a1'] as any).lastToolUse).toEqual({
        name: 'str-replace-editor',
        status: 'running',
      });

      // ...and a mid-turn status tick (slot already open) must NOT wipe it.
      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-midturn',
          type: 'agent:status-changed',
          timestamp: '2024-01-01T00:01:00.000Z',
          workspaceId: 'ws-1',
          data: { agentId: 'a1', status: 'active', isActive: true, isStreaming: true },
        } as any),
      );
      expect(state.byAgentId['a1'].liveTurnOpen).toBe(true);
      expect((state.byAgentId['a1'] as any).lastToolUse).toEqual({
        name: 'str-replace-editor',
        status: 'running',
      });
    });

    it('a hydration with isActive:false or a terminal status closes the sticky liveTurnOpen slot', () => {
      // Snapshot-only close path: if the idle event is missed, the
      // authoritative isActive: false hydration must still end the turn.
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1', 'ws-1')));
      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-running',
          type: 'agent:status-changed',
          timestamp: '2024-01-01T00:00:00.000Z',
          workspaceId: 'ws-1',
          data: { agentId: 'a1', status: 'active', isActive: true },
        } as any),
      );
      expect(state.byAgentId['a1'].liveTurnOpen).toBe(true);

      state = agentSessionReducer(
        state,
        bulkUpsertSessions([
          makeSession('a1', 'ws-1', {
            status: 'idle',
            isActive: false,
            turnInFlight: false,
          } as any),
        ]),
      );
      expect(state.byAgentId['a1'].liveTurnOpen).toBeUndefined();
    });

    it('adds cross-client user messages from canonical workspace events', () => {
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));

      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-user-message',
          type: 'agent:user-message:sent',
          timestamp: '2024-01-01T00:00:01.000Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            messageId: 'msg-user-1',
            content: 'Hello from iOS',
          },
        } as any),
      );

      expect(getMsgs(state, 'a1')).toMatchObject([
        {
          id: 'msg-user-1',
          role: 'user',
          timestamp: '2024-01-01T00:00:01.000Z',
          contentBlocks: [{ type: 'text', text: 'Hello from iOS' }],
        },
      ]);
    });

    it('preserves image blocks from canonical cross-client user message events', () => {
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));
      const imageBlocks = [{ type: 'image' as const, data: 'base64data', mimeType: 'image/png' }];

      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-user-message-image',
          type: 'agent:user-message:sent',
          timestamp: '2024-01-01T00:00:02.000Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            messageId: 'msg-user-image',
            content: 'Screenshot',
            imageBlocks,
          },
        } as any),
      );

      expect(getMsgs(state, 'a1')[0].contentBlocks).toEqual([
        { type: 'text', text: 'Screenshot' },
        { type: 'image', data: 'base64data', mimeType: 'image/png' },
      ]);
    });

    it('preserves attachment-reference file blocks from canonical cross-client user message events', () => {
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));
      const fileBlocks = [
        {
          type: 'file' as const,
          attachmentId: 'att-uuid-1',
          fileName: 'dump.har',
          mimeType: 'application/json',
          size: 12_582_912,
        },
      ];

      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-user-message-file',
          type: 'agent:user-message:sent',
          timestamp: '2024-01-01T00:00:02.500Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            messageId: 'msg-user-file',
            content: 'See attached',
            fileBlocks,
          },
        } as any),
      );

      expect(getMsgs(state, 'a1')[0].contentBlocks).toEqual([
        { type: 'text', text: 'See attached' },
        {
          type: 'file',
          attachmentId: 'att-uuid-1',
          fileName: 'dump.har',
          mimeType: 'application/json',
          size: 12_582_912,
        },
      ]);
    });

    it('does not duplicate a user message already persisted before workspace event delivery', () => {
      const existingMessage = makeUniqueMessage('msg-existing', 'user');
      let state = agentSessionReducer(
        initialState,
        upsertSession(makeSession('a1', 'ws-1', { messages: [existingMessage] })),
      );

      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-duplicate-user-message',
          type: 'agent:user-message:sent',
          timestamp: '2024-01-01T00:00:03.000Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            messageId: 'msg-existing',
            content: 'content-msg-existing',
          },
        } as any),
      );

      expect(getMsgs(state, 'a1')).toHaveLength(1);
      expect(getMsgs(state, 'a1')[0].id).toBe('msg-existing');
    });

    it('merges a local optimistic user message with the canonical workspace event by appMessageId', () => {
      const appMessageId = 'app_msg_user_send';
      const optimisticMessage: AgentMessage = {
        id: 'optimistic_app_msg_user_send',
        appMessageId,
        role: 'user',
        timestamp: '2024-01-01T00:00:02.000Z',
        contentBlocks: [{ type: 'text', text: 'Approve both tasks.' }],
      };
      let state = agentSessionReducer(
        initialState,
        upsertSession(makeSession('a1', 'ws-1', { messages: [optimisticMessage] })),
      );

      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-canonical-user-message',
          type: 'agent:user-message:sent',
          timestamp: '2024-01-01T00:00:03.000Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            messageId: 'msg-canonical-user',
            appMessageId,
            content: 'Approve both tasks.',
          },
        } as any),
      );

      expect(getMsgs(state, 'a1')).toMatchObject([
        { id: 'msg-canonical-user', appMessageId, role: 'user' },
      ]);
    });

    it('merges a local optimistic user message with an echo lacking appMessageId (older-daemon fallback)', () => {
      const optimisticMessage: AgentMessage = {
        id: 'optimistic_app_msg_fallback',
        appMessageId: 'app_msg_fallback',
        role: 'user',
        timestamp: '2024-01-01T00:00:02.000Z',
        contentBlocks: [{ type: 'text', text: 'Approve both tasks.' }],
      };
      let state = agentSessionReducer(
        initialState,
        upsertSession(makeSession('a1', 'ws-1', { messages: [optimisticMessage] })),
      );

      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-fallback-user-message',
          type: 'agent:user-message:sent',
          timestamp: '2024-01-01T00:00:03.000Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            messageId: 'msg_canonical_user_fallback',
            content: 'Approve both tasks.',
          },
        } as any),
      );

      expect(getMsgs(state, 'a1')).toMatchObject([
        { id: 'msg_canonical_user_fallback', appMessageId: 'app_msg_fallback', role: 'user' },
      ]);
    });

    it('keeps same-content user messages with different appMessageIds distinct', () => {
      const firstSend: AgentMessage = {
        id: 'optimistic_app_msg_first',
        appMessageId: 'app_msg_first',
        role: 'user',
        timestamp: '2024-01-01T00:00:02.000Z',
        contentBlocks: [{ type: 'text', text: 'Yes' }],
      };
      let state = agentSessionReducer(
        initialState,
        upsertSession(makeSession('a1', 'ws-1', { messages: [firstSend] })),
      );

      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-second-send-user-message',
          type: 'agent:user-message:sent',
          timestamp: '2024-01-01T00:00:03.000Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            messageId: 'msg_canonical_second_send',
            appMessageId: 'app_msg_second',
            content: 'Yes',
          },
        } as any),
      );

      expect(getMsgs(state, 'a1')).toHaveLength(2);
      expect(getMsgs(state, 'a1').map((m) => m.appMessageId)).toEqual([
        'app_msg_first',
        'app_msg_second',
      ]);
    });

    it('ignores malformed cross-client user message workspace events', () => {
      const state = agentSessionReducer(
        agentSessionReducer(initialState, upsertSession(makeSession('a1'))),
        eventReceived('ws-1', {
          id: 'evt-malformed-user-message',
          type: 'agent:user-message:sent',
          timestamp: '2024-01-01T00:00:04.000Z',
          workspaceId: 'ws-1',
          data: { agentId: 'a1', content: 'Missing messageId' },
        } as any),
      );

      expect(getMsgs(state, 'a1')).toHaveLength(0);
    });

    it('clears runtime flags from terminal session-completed events', () => {
      let state = agentSessionReducer(
        initialState,
        upsertSession(
          makeSession('a1', 'ws-1', {
            isStreaming: true,
            isProcessing: true,
            isResponding: true,
          }),
        ),
      );

      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          type: 'agent:session-completed',
          data: {
            workspaceId: 'ws-1',
            sessionId: 'a1',
            status: 'completed',
            activationState: null,
            isActive: false,
            isStreaming: false,
            isProcessing: false,
            isResponding: false,
            stopReason: 'complete',
          },
        } as any),
      );

      expect(state.byAgentId['a1']).toMatchObject({
        status: 'completed',
        isActive: false,
        isStreaming: false,
        isProcessing: false,
        isResponding: false,
        stopReason: 'complete',
      });
    });

    it('preserves agent:idle lastResponseSummary as the last agent response', () => {
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));

      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-1',
          type: 'agent:idle',
          timestamp: '2024-01-01T00:00:00.000Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            status: 'idle',
            isStreaming: false,
            isProcessing: false,
            isResponding: false,
            lastResponseSummary: '<<<COMMIT_MESSAGE>>>fix: generated<<<\/COMMIT_MESSAGE>>>',
          },
        } as any),
      );

      expect(state.byAgentId['a1'].lastAgentResponse).toBe(
        '<<<COMMIT_MESSAGE>>>fix: generated<<<\/COMMIT_MESSAGE>>>',
      );
    });

    it('folds an AgentLite hydration lastAgentResponse in and never lets a snapshot without the field clobber it', () => {
      // Hydration upsert (agent.list AgentLite, §5.5) carries the persisted
      // summary — a refetch whose ONLY change is a fresh lastAgentResponse
      // must not be swallowed by the equivalence no-op guard.
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));
      state = agentSessionReducer(
        state,
        upsertSession(makeSession('a1', 'ws-1', { lastAgentResponse: 'Wired the release fetch' })),
      );
      expect(state.byAgentId['a1'].lastAgentResponse).toBe('Wired the release fetch');

      // A later snapshot that omits the field keeps the known value.
      state = agentSessionReducer(state, upsertSession(makeSession('a1')));
      expect(state.byAgentId['a1'].lastAgentResponse).toBe('Wired the release fetch');

      // But a snapshot that carries the key replaces it.
      state = agentSessionReducer(
        state,
        upsertSession(makeSession('a1', 'ws-1', { lastAgentResponse: 'All gates green' })),
      );
      expect(state.byAgentId['a1'].lastAgentResponse).toBe('All gates green');
    });

    it('maps agent:session-stats-changed into session.stats without touching lifecycle fields', () => {
      let state = agentSessionReducer(
        initialState,
        upsertSession(
          makeSession('a1', 'ws-1', { status: 'responding' as any, isStreaming: true }),
        ),
      );

      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-stats-1',
          type: 'agent:session-stats-changed',
          timestamp: '2024-01-01T00:00:00.000Z',
          workspaceId: 'ws-1',
          data: {
            sessionId: 'a1',
            agentId: 'a1',
            stats: { creditsUsed: 1.54, messageCount: 18, toolCount: 42 },
          },
        } as any),
      );

      expect(state.byAgentId['a1'].stats).toEqual({
        creditsUsed: 1.54,
        messageCount: 18,
        toolCount: 42,
      });
      expect(state.byAgentId['a1'].status).toBe('responding');
      expect(state.byAgentId['a1'].isStreaming).toBe(true);
    });

    it('accepts null creditsUsed on agent:session-stats-changed', () => {
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));

      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-stats-2',
          type: 'agent:session-stats-changed',
          timestamp: '2024-01-01T00:00:00.000Z',
          workspaceId: 'ws-1',
          data: {
            sessionId: 'a1',
            stats: { creditsUsed: null, messageCount: 3, toolCount: 5 },
          },
        } as any),
      );

      expect(state.byAgentId['a1'].stats).toEqual({
        creditsUsed: null,
        messageCount: 3,
        toolCount: 5,
      });
    });

    it('falls back to sessionId when agentId is absent on stats event', () => {
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));

      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-stats-3',
          type: 'agent:session-stats-changed',
          timestamp: '2024-01-01T00:00:00.000Z',
          workspaceId: 'ws-1',
          data: {
            sessionId: 'a1',
            stats: { creditsUsed: 0.1, messageCount: 1, toolCount: 0 },
          },
        } as any),
      );

      expect(state.byAgentId['a1'].stats).toEqual({
        creditsUsed: 0.1,
        messageCount: 1,
        toolCount: 0,
      });
    });

    it('ignores agent:session-stats-changed when the session is not loaded', () => {
      const state = agentSessionReducer(
        initialState,
        eventReceived('ws-1', {
          id: 'evt-stats-4',
          type: 'agent:session-stats-changed',
          timestamp: '2024-01-01T00:00:00.000Z',
          workspaceId: 'ws-1',
          data: {
            sessionId: 'unknown',
            stats: { creditsUsed: 1, messageCount: 1, toolCount: 1 },
          },
        } as any),
      );
      expect(state).toBe(initialState);
    });

    it('ignores agent:session-stats-changed with a malformed stats payload', () => {
      const seeded = agentSessionReducer(initialState, upsertSession(makeSession('a1')));
      const state = agentSessionReducer(
        seeded,
        eventReceived('ws-1', {
          id: 'evt-stats-5',
          type: 'agent:session-stats-changed',
          timestamp: '2024-01-01T00:00:00.000Z',
          workspaceId: 'ws-1',
          data: {
            sessionId: 'a1',
            stats: { creditsUsed: 1, messageCount: 'not-a-number', toolCount: 1 },
          },
        } as any),
      );
      expect(state).toBe(seeded);
      expect(state.byAgentId['a1'].stats).toBeUndefined();
    });

    it('returns the same state reference when stats are unchanged', () => {
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));
      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-stats-6a',
          type: 'agent:session-stats-changed',
          timestamp: '2024-01-01T00:00:00.000Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            stats: { creditsUsed: 2, messageCount: 4, toolCount: 6 },
          },
        } as any),
      );
      const afterFirst = state;
      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-stats-6b',
          type: 'agent:session-stats-changed',
          timestamp: '2024-01-01T00:00:01.000Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            stats: { creditsUsed: 2, messageCount: 4, toolCount: 6 },
          },
        } as any),
      );
      expect(state).toBe(afterFirst);
    });

    it('sets status to error on agent:failed event', () => {
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));

      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-failed-1',
          type: 'agent:failed',
          timestamp: '2024-01-01T00:00:01.000Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            status: 'error',
            error: 'Agent spawn failed after 3 retries',
          },
        } as any),
      );

      expect(state.byAgentId['a1']).toMatchObject({
        status: 'error',
        activationState: 'error',
        isActive: false,
        isStreaming: false,
        isProcessing: false,
        isResponding: false,
        stopReason: 'Agent spawn failed after 3 retries',
      });
    });

    it('defaults status to error on agent:failed when data.status is missing', () => {
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));

      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-failed-2',
          type: 'agent:failed',
          timestamp: '2024-01-01T00:00:01.000Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            error: 'Spawn timeout',
          },
        } as any),
      );

      expect(state.byAgentId['a1'].status).toBe('error');
      expect(state.byAgentId['a1'].stopReason).toBe('Spawn timeout');
    });

    it('preserves stopReason from agent:failed when agent:status-changed arrives without stopReason', () => {
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));

      // First, agent:failed sets the error text in stopReason
      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-failed-3',
          type: 'agent:failed',
          timestamp: '2024-01-01T00:00:01.000Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            error: 'Agent spawn failed after 3 retries',
          },
        } as any),
      );

      expect(state.byAgentId['a1'].stopReason).toBe('Agent spawn failed after 3 retries');

      // Then agent:status-changed arrives without stopReason field
      // (reflects non-canonical daemon payload observed in the wild; see incident
      // analysis in PR #147 — this coverage prevents future "fixes" that
      // re-canonicalize the fixture and remove the regression check)
      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-status-1',
          type: 'agent:status-changed',
          timestamp: '2024-01-01T00:00:02.000Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            status: 'error',
            isActive: false,
          },
        } as any),
      );

      // The stopReason and activationState should still be the error values
      expect(state.byAgentId['a1'].stopReason).toBe('Agent spawn failed after 3 retries');
      expect(state.byAgentId['a1'].activationState).toBe('error');
      expect(state.byAgentId['a1'].status).toBe('error');
      expect(state.byAgentId['a1'].isActive).toBe(false);
    });

    it('applies stopReasonTimestamp from agent:failed and preserves it when agent:status-changed arrives without the key', () => {
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));

      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-failed-ts-1',
          type: 'agent:failed',
          timestamp: '2024-01-01T00:00:01.000Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            error: 'Provider stream aborted',
            stopReasonTimestamp: '2024-01-01T00:00:01.000Z',
          },
        } as any),
      );

      expect(state.byAgentId['a1'].stopReasonTimestamp).toBe('2024-01-01T00:00:01.000Z');

      // status-changed without the key must not clobber the timestamp
      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-status-ts-1',
          type: 'agent:status-changed',
          timestamp: '2024-01-01T00:00:02.000Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            status: 'error',
            isActive: false,
          },
        } as any),
      );

      expect(state.byAgentId['a1'].stopReasonTimestamp).toBe('2024-01-01T00:00:01.000Z');
    });

    it('applies stopReasonTimestamp via the real wire sequence: agent:failed (no timestamp key) followed by the terminal-failure agent:status-changed carrying it', () => {
      // Per PROTOCOL §7, `agent:failed` data is `{ agentId, error, turnId?,
      // parentAgentId? }` — it never carries stopReasonTimestamp on the wire.
      // The timestamp actually arrives on the terminal-failure
      // `agent:status-changed` that follows it (intentd emission order:
      // publish_terminal_failure_events -> persist_error_and_requeue).
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));

      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-failed-1',
          type: 'agent:failed',
          timestamp: '2024-01-01T00:00:01.000Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            error: 'Provider stream aborted',
          },
        } as any),
      );

      // agent:failed's own null-defaulting must not persist past the
      // following status-changed apply.
      expect(state.byAgentId['a1'].stopReasonTimestamp).toBeNull();

      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-status-1',
          type: 'agent:status-changed',
          timestamp: '2024-01-01T00:00:02.000Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            status: 'error',
            isActive: false,
            stopReason: 'Provider stream aborted',
            stopReasonTimestamp: '2024-01-01T00:00:02.000Z',
          },
        } as any),
      );

      expect(state.byAgentId['a1'].stopReasonTimestamp).toBe('2024-01-01T00:00:02.000Z');
      expect(state.byAgentId['a1'].stopReason).toBe('Provider stream aborted');
    });

    it('applies sessionCorrupted from a terminal-failure agent:status-changed (monorepo#940)', () => {
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));

      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-status-corrupted-1',
          type: 'agent:status-changed',
          timestamp: '2024-01-01T00:00:01.000Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            status: 'error',
            isActive: false,
            stopReason: 'JSON-RPC error -32603: invalid argument',
            sessionCorrupted: true,
          },
        } as any),
      );

      expect(state.byAgentId['a1'].status).toBe('error');
      expect(state.byAgentId['a1'].stopReason).toBe('JSON-RPC error -32603: invalid argument');
      expect(state.byAgentId['a1'].sessionCorrupted).toBe(true);
    });

    it('keeps sessionCorrupted falsy on an error status-changed without the key (older daemons / ordinary errors)', () => {
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));

      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-status-plain-error',
          type: 'agent:status-changed',
          timestamp: '2024-01-01T00:00:01.000Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            status: 'error',
            isActive: false,
            stopReason: 'Spawn timeout',
          },
        } as any),
      );

      expect(state.byAgentId['a1'].status).toBe('error');
      expect(state.byAgentId['a1'].sessionCorrupted).toBeFalsy();
    });

    it('clears a stale sessionCorrupted flag on a status transition without the key (omitted-when-false wire semantics)', () => {
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));

      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-status-corrupted-2',
          type: 'agent:status-changed',
          timestamp: '2024-01-01T00:00:01.000Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            status: 'error',
            isActive: false,
            stopReason: 'JSON-RPC error -32603: invalid argument',
            sessionCorrupted: true,
          },
        } as any),
      );

      expect(state.byAgentId['a1'].sessionCorrupted).toBe(true);

      // agent.retry recreated the provider session — the daemon emits the
      // follow-up status-changed WITHOUT the flag (absent = not corrupted).
      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-status-recovered',
          type: 'agent:status-changed',
          timestamp: '2024-01-01T00:00:02.000Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            status: 'pending',
            isActive: true,
          },
        } as any),
      );

      expect(state.byAgentId['a1'].status).toBe('pending');
      expect(state.byAgentId['a1'].sessionCorrupted).toBe(false);
    });

    it('applies, preserves, overwrites, and clears stopReasonErrorCode and stopReasonProviderId across events', () => {
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));

      // 1. Live agent:failed stamps errorCode + providerId immediately.
      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-failed-quota',
          type: 'agent:failed',
          timestamp: '2024-01-01T00:00:01.000Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            error: 'Usage limit reached',
            errorCode: 'quota-exceeded',
            providerId: 'codex',
          },
        } as any),
      );
      expect(state.byAgentId['a1'].stopReasonErrorCode).toBe('quota-exceeded');
      expect(state.byAgentId['a1'].stopReasonProviderId).toBe('codex');

      // 2. Follow-up agent:status-changed carries canonical persisted fields.
      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-status-quota',
          type: 'agent:status-changed',
          timestamp: '2024-01-01T00:00:02.000Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            status: 'error',
            isActive: false,
            stopReason: 'Usage limit reached',
            stopReasonTimestamp: '2024-01-01T00:00:02.000Z',
            stopReasonErrorCode: 'quota-exceeded',
            stopReasonProviderId: 'codex',
          },
        } as any),
      );
      expect(state.byAgentId['a1'].stopReasonErrorCode).toBe('quota-exceeded');
      expect(state.byAgentId['a1'].stopReasonProviderId).toBe('codex');

      // 3. Unrelated agent:status-changed without stopReason preserves classification.
      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-status-refresh',
          type: 'agent:status-changed',
          timestamp: '2024-01-01T00:00:03.000Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            status: 'error',
            isActive: false,
          },
        } as any),
      );
      expect(state.byAgentId['a1'].stopReasonErrorCode).toBe('quota-exceeded');
      expect(state.byAgentId['a1'].stopReasonProviderId).toBe('codex');

      // 4. Unclassified error overwriting stopReason clears stale classification.
      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-status-ordinary-error',
          type: 'agent:status-changed',
          timestamp: '2024-01-01T00:00:04.000Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            status: 'error',
            isActive: false,
            stopReason: 'Spawn timeout',
            stopReasonTimestamp: '2024-01-01T00:00:04.000Z',
          },
        } as any),
      );
      expect(state.byAgentId['a1'].stopReasonErrorCode).toBeNull();
      expect(state.byAgentId['a1'].stopReasonProviderId).toBeNull();

      // 5. Re-apply quota error then clear explicitly on turn begin / retry.
      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-status-quota-2',
          type: 'agent:status-changed',
          timestamp: '2024-01-01T00:00:05.000Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            status: 'error',
            isActive: false,
            stopReason: 'Usage limit reached',
            stopReasonTimestamp: '2024-01-01T00:00:05.000Z',
            stopReasonErrorCode: 'quota-exceeded',
            stopReasonProviderId: 'codex',
          },
        } as any),
      );
      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-status-retry',
          type: 'agent:status-changed',
          timestamp: '2024-01-01T00:00:06.000Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            status: 'active',
            isActive: true,
            stopReason: null,
            stopReasonTimestamp: null,
            stopReasonErrorCode: null,
            stopReasonProviderId: null,
          },
        } as any),
      );
      expect(state.byAgentId['a1'].stopReasonErrorCode).toBeNull();
      expect(state.byAgentId['a1'].stopReasonProviderId).toBeNull();

      // 6. agent:idle clears any prior classification.
      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-status-quota-3',
          type: 'agent:status-changed',
          timestamp: '2024-01-01T00:00:07.000Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            status: 'error',
            isActive: false,
            stopReason: 'Usage limit reached',
            stopReasonErrorCode: 'quota-exceeded',
            stopReasonProviderId: 'codex',
          },
        } as any),
      );
      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-idle',
          type: 'agent:idle',
          timestamp: '2024-01-01T00:00:08.000Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            finishReason: 'end_turn',
          },
        } as any),
      );
      expect(state.byAgentId['a1'].stopReasonErrorCode).toBeNull();
      expect(state.byAgentId['a1'].stopReasonProviderId).toBeNull();
    });
  });

  describe('updateAgentDigest', () => {
    it('handles workspace-scoped updateAgentDigest compatibility action', () => {
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));
      state = agentSessionReducer(state, updateAgentDigest('ws-1', 'a1', 'summary'));
      expect(state.byAgentId['a1'].digest).toBe('summary');
      expect(updateAgentDigest.type).toBe('workspaceAgents/updateAgentDigest');
    });

    it('clears the digest with null (stored as undefined)', () => {
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));
      state = agentSessionReducer(state, updateAgentDigest('ws-1', 'a1', 'summary'));
      state = agentSessionReducer(state, updateAgentDigest('ws-1', 'a1', null));
      expect(state.byAgentId['a1'].digest).toBeUndefined();
    });

    it('is a no-op when clearing an already-absent digest (undefined vs null)', () => {
      // The bridge's turn-boundary clear fires once per turn even for
      // sessions with no digest; that must not produce a new state object.
      const state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));
      const next = agentSessionReducer(state, updateAgentDigest('ws-1', 'a1', null));
      expect(next).toBe(state);
    });
  });

  describe('setProcessQueueHint / clearProcessQueueHint', () => {
    it('stores the hint with the reason from the event (slots)', () => {
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));
      state = agentSessionReducer(state, setProcessQueueHint('a1', 3, 3, 'slots'));
      expect(state.byAgentId['a1'].processQueueHint).toEqual({
        waiting: true,
        used: 3,
        cap: 3,
        reason: 'slots',
      });
    });

    it('stores the memory-budget reason distinctly', () => {
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));
      state = agentSessionReducer(state, setProcessQueueHint('a1', 2, 8, 'memory-budget'));
      expect(state.byAgentId['a1'].processQueueHint).toEqual({
        waiting: true,
        used: 2,
        cap: 8,
        reason: 'memory-budget',
      });
    });

    it('clearProcessQueueHint removes the hint', () => {
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));
      state = agentSessionReducer(state, setProcessQueueHint('a1', 3, 3, 'slots'));
      state = agentSessionReducer(state, clearProcessQueueHint('a1'));
      expect(state.byAgentId['a1'].processQueueHint).toBeUndefined();
    });

    describe('canonical status events while queued', () => {
      const queuedState = () => {
        let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));
        return agentSessionReducer(state, setProcessQueueHint('a1', 3, 3, 'slots'));
      };
      const statusEvent = (type: string, data: Record<string, unknown>) =>
        eventReceived('ws-1', {
          id: 'evt-1',
          type,
          timestamp: '2024-01-01T00:00:00.000Z',
          workspaceId: 'ws-1',
          data: { agentId: 'a1', ...data },
        } as any);

      it('survives a running status tick carrying isResponding/isActive true', () => {
        // A queued agent IS responding (its turn is open, §6.5), so an
        // ordinary running-status event must not wipe the hint.
        let state = queuedState();
        state = agentSessionReducer(
          state,
          statusEvent('agent:status-changed', {
            status: 'responding',
            isActive: true,
            isResponding: true,
          }),
        );
        expect(state.byAgentId['a1'].processQueueHint).toEqual({
          waiting: true,
          used: 3,
          cap: 3,
          reason: 'slots',
        });
      });

      it('clears when streaming starts (the process is genuinely running)', () => {
        let state = queuedState();
        state = agentSessionReducer(
          state,
          statusEvent('agent:status-changed', {
            status: 'responding',
            isActive: true,
            isResponding: true,
            isStreaming: true,
          }),
        );
        expect(state.byAgentId['a1'].processQueueHint).toBeUndefined();
      });

      it('clears on the idle transition (reconnect safety net for a missed resumed event)', () => {
        let state = queuedState();
        state = agentSessionReducer(
          state,
          statusEvent('agent:status-changed', { status: 'active', isResponding: false }),
        );
        expect(state.byAgentId['a1'].processQueueHint).toBeUndefined();
      });

      it('clears on a terminal status', () => {
        let state = queuedState();
        state = agentSessionReducer(state, statusEvent('agent:failed', { error: 'boom' }));
        expect(state.byAgentId['a1'].processQueueHint).toBeUndefined();
      });
    });

    describe('session upserts while queued (FE-owned hint, never on the wire)', () => {
      const HINT = { waiting: true, used: 3, cap: 3, reason: 'slots' as const };
      const queuedResponding = () => {
        const state = agentSessionReducer(
          initialState,
          upsertSession(
            makeSession('a1', 'ws-1', {
              status: 'responding' as any,
              isActive: true,
              isResponding: true,
            }),
          ),
        );
        return agentSessionReducer(state, setProcessQueueHint('a1', 3, 3, 'slots'));
      };
      // Wire snapshots never carry processQueueHint.
      const snapshot = (overrides: Partial<AgentSession>) =>
        makeSession('a1', 'ws-1', {
          status: 'responding' as any,
          isActive: true,
          isResponding: true,
          ...overrides,
        });

      it('survives a bulkUpsertSessions refresh that changes an unrelated field while still responding', () => {
        let state = queuedResponding();
        state = agentSessionReducer(state, bulkUpsertSessions([snapshot({ name: 'Renamed' })]));
        expect(state.byAgentId['a1'].name).toBe('Renamed');
        expect(state.byAgentId['a1'].processQueueHint).toEqual(HINT);
      });

      it('survives the reviewer sequence: hint → responding tick → refresh with name changed', () => {
        let state = queuedResponding();
        state = agentSessionReducer(
          state,
          eventReceived('ws-1', {
            id: 'evt-1',
            type: 'agent:status-changed',
            timestamp: '2024-01-01T00:00:01.000Z',
            workspaceId: 'ws-1',
            data: { agentId: 'a1', status: 'responding', isActive: true, isResponding: true },
          } as any),
        );
        expect(state.byAgentId['a1'].processQueueHint).toEqual(HINT);
        state = agentSessionReducer(state, bulkUpsertSessions([snapshot({ name: 'Renamed' })]));
        expect(state.byAgentId['a1'].name).toBe('Renamed');
        expect(state.byAgentId['a1'].processQueueHint).toEqual(HINT);
      });

      it('is dropped when the snapshot shows streaming started', () => {
        let state = queuedResponding();
        state = agentSessionReducer(state, bulkUpsertSessions([snapshot({ isStreaming: true })]));
        expect(state.byAgentId['a1'].processQueueHint).toBeUndefined();
      });

      it('is dropped when the snapshot shows the session went idle (isResponding false)', () => {
        let state = queuedResponding();
        state = agentSessionReducer(
          state,
          bulkUpsertSessions([snapshot({ status: 'active' as any, isResponding: false })]),
        );
        expect(state.byAgentId['a1'].processQueueHint).toBeUndefined();
      });

      it('is dropped when the snapshot shows isActive false', () => {
        let state = queuedResponding();
        state = agentSessionReducer(state, bulkUpsertSessions([snapshot({ isActive: false })]));
        expect(state.byAgentId['a1'].processQueueHint).toBeUndefined();
      });

      it('is dropped when the snapshot carries a terminal status', () => {
        let state = queuedResponding();
        state = agentSessionReducer(
          state,
          bulkUpsertSessions([snapshot({ status: 'error' as any, stopReason: 'boom' })]),
        );
        expect(state.byAgentId['a1'].processQueueHint).toBeUndefined();
      });
    });

    // Streaming means the process was admitted. These reducer paths set
    // isStreaming=true without going through canonicalSessionUpdates, so if
    // agent:process:resumed is missed they must still drop the hint or the
    // slot-wait warning stays up while the agent streams.
    describe('streaming reducer paths clear the hint (missed agent:process:resumed)', () => {
      const queued = () =>
        agentSessionReducer(
          agentSessionReducer(
            initialState,
            upsertSession(
              makeSession('a1', 'ws-1', {
                status: 'responding' as any,
                isActive: true,
                isResponding: true,
                isStreaming: false,
              }),
            ),
          ),
          setProcessQueueHint('a1', 3, 3, 'slots'),
        );

      it('chatSendStarted (agent:stream:start) clears the hint on an existing session', () => {
        let state = queued();
        expect(state.byAgentId['a1'].processQueueHint?.waiting).toBe(true);
        state = agentSessionReducer(state, chatSendStarted('a1', 'ws-1'));
        expect(state.byAgentId['a1'].isStreaming).toBe(true);
        expect(state.byAgentId['a1'].processQueueHint).toBeUndefined();
      });

      it('setAgentStreaming(true) clears the hint', () => {
        let state = queued();
        state = agentSessionReducer(state, setAgentStreaming('a1', true));
        expect(state.byAgentId['a1'].isStreaming).toBe(true);
        expect(state.byAgentId['a1'].processQueueHint).toBeUndefined();
      });

      it('setAgentStreaming(true) clears the hint even when isStreaming was already true', () => {
        let state = agentSessionReducer(queued(), setAgentStreaming('a1', true));
        state = agentSessionReducer(state, setProcessQueueHint('a1', 3, 3, 'slots'));
        expect(state.byAgentId['a1'].isStreaming).toBe(true);
        state = agentSessionReducer(state, setAgentStreaming('a1', true));
        expect(state.byAgentId['a1'].processQueueHint).toBeUndefined();
      });

      it('setAgentStreaming(false) leaves the hint alone', () => {
        let state = queued();
        state = agentSessionReducer(state, setAgentStreaming('a1', false));
        expect(state.byAgentId['a1'].processQueueHint?.waiting).toBe(true);
      });

      it('chatStreamingReconciled clears the hint', () => {
        let state = queued();
        state = agentSessionReducer(state, chatStreamingReconciled('a1'));
        expect(state.byAgentId['a1'].isStreaming).toBe(true);
        expect(state.byAgentId['a1'].processQueueHint).toBeUndefined();
      });

      it('setAgentStreaming(true) with no hint and isStreaming already true stays a no-op', () => {
        const state = agentSessionReducer(queued(), setAgentStreaming('a1', true));
        expect(state.byAgentId['a1'].processQueueHint).toBeUndefined();
        expect(agentSessionReducer(state, setAgentStreaming('a1', true))).toBe(state);
      });

      // Prompt turns: the hint lands AFTER chatSendStarted (turn-start budget
      // re-check) and no agent:stream:start ever follows, so only stream
      // evidence can clear it.
      const streamingThenQueued = () => {
        let state = agentSessionReducer(queued(), chatSendStarted('a1', 'ws-1'));
        expect(state.byAgentId['a1'].isStreaming).toBe(true);
        expect(state.byAgentId['a1'].processQueueHint).toBeUndefined();
        state = agentSessionReducer(state, setProcessQueueHint('a1', 2, 8, 'memory-budget'));
        expect(state.byAgentId['a1'].processQueueHint?.waiting).toBe(true);
        return state;
      };
      const streamUpdate = (eventType: 'started' | 'chunk' | 'content-blocks' | 'complete') =>
        agentStreamUpdateReceived({
          workspaceId: 'ws-1',
          agentId: 'a1',
          handlerSessionId: 'a1',
          source: 'sendMessage',
          eventType,
          assistantMessageId: 'msg-1',
        });

      it('a tool call (content-blocks stream update) clears a hint set while isStreaming was already true', () => {
        const state = agentSessionReducer(streamingThenQueued(), streamUpdate('content-blocks'));
        expect(state.byAgentId['a1'].isStreaming).toBe(true);
        expect(state.byAgentId['a1'].processQueueHint).toBeUndefined();
      });

      it('a text chunk stream update clears a hint set while isStreaming was already true', () => {
        const state = agentSessionReducer(streamingThenQueued(), streamUpdate('chunk'));
        expect(state.byAgentId['a1'].processQueueHint).toBeUndefined();
      });

      it('an agent:stream:status hint clears a hint set while isStreaming was already true', () => {
        const state = agentSessionReducer(
          streamingThenQueued(),
          streamStatusReceived(
            'a1',
            { phase: 'prompt', message: 'Sent prompt…', level: 'info', timestamp: 1 },
            false,
          ),
        );
        expect(state.byAgentId['a1'].processQueueHint).toBeUndefined();
      });

      it('stream updates that are not turn evidence (started / complete) leave the hint alone', () => {
        const base = streamingThenQueued();
        for (const eventType of ['started', 'complete'] as const) {
          const state = agentSessionReducer(base, streamUpdate(eventType));
          expect(state.byAgentId['a1'].processQueueHint?.waiting).toBe(true);
        }
      });

      it('a canonical agent:status-changed tick with isResponding alone leaves the hint alone', () => {
        const state = agentSessionReducer(
          streamingThenQueued(),
          eventReceived('ws-1', {
            id: 'evt-1',
            workspaceId: 'ws-1',
            timestamp: '2026-01-01T00:00:00.000Z',
            type: 'agent:status-changed',
            actor: { type: 'agent', id: 'a1' },
            data: { agentId: 'a1', status: 'responding', isActive: true, isResponding: true },
          } as any),
        );
        expect(state.byAgentId['a1'].processQueueHint?.waiting).toBe(true);
      });

      it('stream evidence for an agent without a hint is a no-op', () => {
        const state = agentSessionReducer(queued(), chatSendStarted('a1', 'ws-1'));
        expect(state.byAgentId['a1'].processQueueHint).toBeUndefined();
        expect(agentSessionReducer(state, streamUpdate('content-blocks'))).toBe(state);
        expect(
          agentSessionReducer(
            state,
            streamStatusReceived(
              'a1',
              { phase: 'prompt', message: 'Sent prompt…', level: 'info', timestamp: 1 },
              false,
            ),
          ),
        ).toBe(state);
      });
    });
  });

  describe('processEvicted', () => {
    it('clears the queue hint and stale busy flags and demotes a stale running status (monorepo#3040)', () => {
      let state = agentSessionReducer(
        initialState,
        upsertSession(
          makeSession('a1', 'ws-1', {
            status: 'active' as any,
            isStreaming: true,
            isProcessing: true,
            isResponding: true,
          }),
        ),
      );
      state = agentSessionReducer(state, setProcessQueueHint('a1', 3, 3, 'slots'));
      state = agentSessionReducer(state, processEvicted('a1'));
      const session = state.byAgentId['a1'];
      expect(session.processQueueHint).toBeUndefined();
      expect(session.isStreaming).toBe(false);
      expect(session.isProcessing).toBe(false);
      expect(session.isResponding).toBe(false);
      expect(session.liveTurnOpen).toBe(false);
      expect(session.liveTurnOpenedAt).toBeUndefined();
      // §6.5 guarantees an evicted process is idle, so a stale RUNNING status
      // ('active' here — e.g. a missed agent:idle) would keep
      // isAgentRunningState/Thinking true on its own; demote it to 'idle'.
      expect(session.status).toBe('idle');
    });

    it('leaves a non-running status untouched (eviction is not an agent-ended transition)', () => {
      let state = agentSessionReducer(
        initialState,
        upsertSession(
          makeSession('a1', 'ws-1', {
            status: 'Waiting' as any,
            isStreaming: true,
          }),
        ),
      );
      state = agentSessionReducer(state, processEvicted('a1'));
      const session = state.byAgentId['a1'];
      expect(session.isStreaming).toBe(false);
      // Waiting/error/terminal are BE-owned signals the eviction says nothing
      // about — only stale RUNNING statuses are demoted.
      expect(session.status).toBe('Waiting');
    });

    it('is a no-op for an unknown agent', () => {
      const state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));
      const next = agentSessionReducer(state, processEvicted('missing'));
      expect(next).toBe(state);
    });
  });

  describe('renameSession', () => {
    it('renames session', () => {
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));
      state = agentSessionReducer(state, renameSession('a1', 'New Name'));
      expect(state.byAgentId['a1'].name).toBe('New Name');
    });

    it('marks the name explicitly set, as every daemon agent:renamed implies', () => {
      let state = agentSessionReducer(
        initialState,
        upsertSession(makeSession('a1', 'ws-1', { nameExplicitlySet: false })),
      );
      state = agentSessionReducer(state, renameSession('a1', 'New Name'));
      expect(state.byAgentId['a1'].nameExplicitlySet).toBe(true);
    });

    it('keeps the name implicit when the daemon reports nameExplicitlySet: false', () => {
      let state = agentSessionReducer(
        initialState,
        upsertSession(makeSession('a1', 'ws-1', { nameExplicitlySet: false })),
      );
      state = agentSessionReducer(state, renameSession('a1', 'Auto title', false));
      expect(state.byAgentId['a1']).toMatchObject({ name: 'Auto title', nameExplicitlySet: false });
    });

    it('clears an explicit flag when the daemon reports nameExplicitlySet: false', () => {
      let state = agentSessionReducer(
        initialState,
        upsertSession(makeSession('a1', 'ws-1', { name: 'Same', nameExplicitlySet: true })),
      );
      state = agentSessionReducer(state, renameSession('a1', 'Same', false));
      expect(state.byAgentId['a1']).toMatchObject({ name: 'Same', nameExplicitlySet: false });
    });

    it('is no-op if name and implicit flag are unchanged', () => {
      const state = agentSessionReducer(
        initialState,
        upsertSession(makeSession('a1', 'ws-1', { name: 'Same', nameExplicitlySet: false })),
      );
      expect(agentSessionReducer(state, renameSession('a1', 'Same', false))).toBe(state);
    });

    it('marks an unchanged placeholder name explicitly set', () => {
      let state = agentSessionReducer(
        initialState,
        upsertSession(makeSession('a1', 'ws-1', { name: 'Same', nameExplicitlySet: false })),
      );
      state = agentSessionReducer(state, renameSession('a1', 'Same'));
      expect(state.byAgentId['a1']).toMatchObject({ name: 'Same', nameExplicitlySet: true });
    });

    it('is no-op if name unchanged and already explicit', () => {
      const state = agentSessionReducer(
        initialState,
        upsertSession(makeSession('a1', 'ws-1', { name: 'Same', nameExplicitlySet: true })),
      );
      const next = agentSessionReducer(state, renameSession('a1', 'Same'));
      expect(next).toBe(state);
    });

    it('handles workspace-scoped renameAgent compatibility action', () => {
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));
      state = agentSessionReducer(state, renameAgent('ws-1', 'a1', 'New Name'));
      expect(state.byAgentId['a1'].name).toBe('New Name');
      expect(renameAgent.type).toBe('workspaceAgents/renameAgent');
    });
  });

  describe('bulkUpsertSessions', () => {
    it('upserts multiple sessions', () => {
      const s1 = makeSession('a1', 'ws-1');
      const s2 = makeSession('a2', 'ws-2');
      const state = agentSessionReducer(initialState, bulkUpsertSessions([s1, s2]));
      expect(Object.keys(state.byAgentId)).toHaveLength(2);
      expect(state.byAgentId['a1']).toBeDefined();
      expect(state.byAgentId['a2']).toBeDefined();
    });

    it('preserves isStreaming/isProcessing flags from placeholder when incoming omits them', () => {
      // Simulate: chatSendStarted creates placeholder with flags=true
      let state = agentSessionReducer(initialState, chatSendStarted('a1', 'ws-1'));
      expect(state.byAgentId['a1'].isStreaming).toBe(true);
      expect(state.byAgentId['a1'].isProcessing).toBe(true);

      // bulkUpsertSessions arrives with disk data that omits the flags (undefined)
      const diskSession = makeSession('a1', 'ws-1', {
        name: 'Loaded Agent',
      });
      // Remove the flags so they are undefined (not explicitly false)
      delete (diskSession as any).isStreaming;
      delete (diskSession as any).isProcessing;
      state = agentSessionReducer(state, bulkUpsertSessions([diskSession]));

      // Flags should be preserved from the placeholder
      expect(state.byAgentId['a1'].isStreaming).toBe(true);
      expect(state.byAgentId['a1'].isProcessing).toBe(true);
      // But real session data should be applied
      expect(state.byAgentId['a1'].name).toBe('Loaded Agent');
    });

    it('preserves in-flight streaming flags even when incoming has explicit false', () => {
      // Simulate: factory sets streaming=true, then bulkUpsertSessions arrives
      // with disk data that has isStreaming: false. Disk data is stale for
      // ephemeral flags, so the in-flight true must be preserved.
      let state = agentSessionReducer(initialState, chatSendStarted('a1', 'ws-1'));
      expect(state.byAgentId['a1'].isStreaming).toBe(true);
      expect(state.byAgentId['a1'].isProcessing).toBe(true);

      const diskSession = makeSession('a1', 'ws-1', {
        isStreaming: false,
        isProcessing: false,
        name: 'Loaded Agent',
      });
      state = agentSessionReducer(state, bulkUpsertSessions([diskSession]));

      // In-flight true is preserved — disk false is stale
      expect(state.byAgentId['a1'].isStreaming).toBe(true);
      expect(state.byAgentId['a1'].isProcessing).toBe(true);
      expect(state.byAgentId['a1'].name).toBe('Loaded Agent');
    });

    it('preserves a missing optimistic user message when an active upsert snapshot is stale', () => {
      const persistedUser = makeUniqueMessage('msg-user-1', 'user', '2024-01-01T00:00:00.000Z');
      const optimisticUser: AgentMessage = {
        id: 'optimistic_app_msg_retry',
        appMessageId: 'app_msg_retry',
        role: 'user',
        timestamp: '2024-01-01T00:00:02.000Z',
        contentBlocks: [{ type: 'text', text: 'Retry while refresh is stale' }],
      };
      let state = agentSessionReducer(
        initialState,
        bulkUpsertSessions(
          [
            makeSession('a1', 'ws-1', {
              messages: [persistedUser, optimisticUser],
              isStreaming: true,
              isProcessing: true,
            }),
          ],
          { preserveExplicitRuntimeFlags: false },
        ),
      );

      state = agentSessionReducer(
        state,
        bulkUpsertSessions(
          [
            makeSession('a1', 'ws-1', {
              name: 'Stale Refresh Snapshot',
              messages: [persistedUser],
              isStreaming: false,
              isProcessing: false,
            }),
          ],
          { preserveExplicitRuntimeFlags: false },
        ),
      );

      expect(state.byAgentId['a1'].name).toBe('Stale Refresh Snapshot');
      expect(state.byAgentId['a1'].isStreaming).toBe(true);
      expect(state.byAgentId['a1'].isProcessing).toBe(true);
      expect(getMsgs(state, 'a1').map((message) => message.id)).toEqual([
        'msg-user-1',
        'optimistic_app_msg_retry',
      ]);
    });

    it('does not preserve non-optimistic messages from active state when an upsert snapshot truncates them', () => {
      const persistedUser = makeUniqueMessage('msg-user-1', 'user', '2024-01-01T00:00:00.000Z');
      const removedAssistant = makeUniqueMessage(
        'msg-assistant-removed',
        'assistant',
        '2024-01-01T00:00:01.000Z',
      );
      let state = agentSessionReducer(
        initialState,
        bulkUpsertSessions(
          [
            makeSession('a1', 'ws-1', {
              messages: [persistedUser, removedAssistant],
              isStreaming: true,
              isProcessing: true,
            }),
          ],
          { preserveExplicitRuntimeFlags: false },
        ),
      );

      state = agentSessionReducer(
        state,
        bulkUpsertSessions(
          [
            makeSession('a1', 'ws-1', {
              messages: [persistedUser],
              isStreaming: false,
              isProcessing: false,
            }),
          ],
          { preserveExplicitRuntimeFlags: false },
        ),
      );

      expect(getMsgs(state, 'a1').map((message) => message.id)).toEqual(['msg-user-1']);
    });

    it('lets batched upsert storage clear a non-active runtime flag with explicit false', () => {
      // Not an in-flight turn (only one flag set), so a batched explicit-false
      // upsert is allowed to clear it. Active turns (both flags set) are guarded
      // separately — see the Wave 10 preservation test above.
      let state = agentSessionReducer(
        initialState,
        bulkUpsertSessions([makeSession('a1', 'ws-1', { isStreaming: true, isProcessing: false })]),
      );
      expect(state.byAgentId['a1'].isStreaming).toBe(true);

      state = agentSessionReducer(
        state,
        bulkUpsertSessions(
          [
            makeSession('a1', 'ws-1', {
              isStreaming: false,
              isProcessing: false,
            }),
          ],
          { preserveExplicitRuntimeFlags: false },
        ),
      );

      expect(state.byAgentId['a1'].isStreaming).toBe(false);
      expect(state.byAgentId['a1'].isProcessing).toBe(false);
    });

    // Wave 10 — Test C (Cause 2): a stale backend session snapshot arriving
    // mid-turn must NOT clobber the in-flight streaming flags. After
    // chatSendStarted marks the turn active (both flags true), a batched
    // upsert carrying explicit `false` (the batcher passes
    // preserveExplicitRuntimeFlags:false) is stale for these ephemeral flags.
    it('Wave 10: preserves in-flight flags when a batched explicit-false upsert is stale', () => {
      let state = agentSessionReducer(initialState, chatSendStarted('a1', 'ws-1'));
      expect(state.byAgentId['a1'].isStreaming).toBe(true);
      expect(state.byAgentId['a1'].isProcessing).toBe(true);

      state = agentSessionReducer(
        state,
        bulkUpsertSessions(
          [
            makeSession('a1', 'ws-1', {
              isStreaming: false,
              isProcessing: false,
              name: 'Snapshot',
            }),
          ],
          { preserveExplicitRuntimeFlags: false },
        ),
      );

      // In-flight turn flags survive — only an explicit clear action may end them.
      expect(state.byAgentId['a1'].isStreaming).toBe(true);
      expect(state.byAgentId['a1'].isProcessing).toBe(true);
      expect(state.byAgentId['a1'].name).toBe('Snapshot');
    });

    it('lets normalized restore snapshots clear stale both-true runtime flags', () => {
      let state = agentSessionReducer(initialState, chatSendStarted('a1', 'ws-1'));
      expect(state.byAgentId['a1'].isStreaming).toBe(true);
      expect(state.byAgentId['a1'].isProcessing).toBe(true);

      state = agentSessionReducer(
        state,
        bulkUpsertSessions(
          [
            makeSession('a1', 'ws-1', {
              status: 'Idle' as any,
              isStreaming: false,
              isProcessing: false,
              isResponding: false,
              name: 'Restored Idle Snapshot',
            }),
          ],
          {
            preserveExplicitRuntimeFlags: false,
            allowActiveTurnRuntimeFlagClear: true,
          },
        ),
      );

      expect(state.byAgentId['a1']).toMatchObject({
        status: 'Idle',
        isStreaming: false,
        isProcessing: false,
        isResponding: false,
        name: 'Restored Idle Snapshot',
      });
    });

    it('applies stale runtime-flag clears to selected rows in one mixed batch', () => {
      let state = agentSessionReducer(
        initialState,
        bulkUpsertSessions([
          makeSession('stale', 'ws-1', { isStreaming: true, isProcessing: true }),
          makeSession('live', 'ws-1', { isStreaming: true, isProcessing: true }),
          makeSession('new', 'ws-1'),
        ]),
      );

      state = agentSessionReducer(
        state,
        bulkUpsertSessions(
          [
            makeSession('stale', 'ws-1', { isStreaming: false, isProcessing: false }),
            makeSession('live', 'ws-1', { isStreaming: false, isProcessing: false }),
            makeSession('new', 'ws-1', { name: 'Hydrated new' }),
          ],
          { staleRuntimeFlagClearAgentIds: ['stale'] },
        ),
      );

      expect(state.byAgentId['stale']).toMatchObject({
        isStreaming: false,
        isProcessing: false,
      });
      expect(state.byAgentId['live']).toMatchObject({
        isStreaming: true,
        isProcessing: true,
      });
      expect(state.byAgentId['new'].name).toBe('Hydrated new');
      expect(state.agentIdsByWorkspace['ws-1']).toEqual(['stale', 'live', 'new']);
    });

    it('still clears isProcessing via upsert once isStreaming was cleared first (safety timeout)', () => {
      // Mirrors agent-stream-saga's safety-timeout path: setAgentStreaming(false)
      // flips isStreaming off first, then an upsert clears the remaining
      // isProcessing flag. Because the pair is no longer both-true, the upsert
      // is allowed to clear.
      let state = agentSessionReducer(initialState, chatSendStarted('a1', 'ws-1'));
      state = agentSessionReducer(state, setAgentStreaming('a1', false));
      expect(state.byAgentId['a1'].isStreaming).toBe(false);
      expect(state.byAgentId['a1'].isProcessing).toBe(true);

      state = agentSessionReducer(
        state,
        bulkUpsertSessions(
          [makeSession('a1', 'ws-1', { isStreaming: false, isProcessing: false })],
          { preserveExplicitRuntimeFlags: false },
        ),
      );

      expect(state.byAgentId['a1'].isStreaming).toBe(false);
      expect(state.byAgentId['a1'].isProcessing).toBe(false);
    });

    it('applies same-agent batched upserts in original order', () => {
      const state = agentSessionReducer(
        initialState,
        bulkUpsertSessions(
          [
            makeSession('a1', 'ws-1', { name: 'First' }),
            makeSession('a1', 'ws-1', { name: 'Second' }),
          ],
          { preserveExplicitRuntimeFlags: false },
        ),
      );

      expect(state.byAgentId['a1'].name).toBe('Second');
      expect(state.agentIdsByWorkspace['ws-1']).toEqual(['a1']);
    });

    it('does NOT force flags true when existing session had them false', () => {
      const existing = makeSession('a1', 'ws-1', { isStreaming: false, isProcessing: false });
      let state = agentSessionReducer(initialState, upsertSession(existing));

      const incoming = makeSession('a1', 'ws-1', {
        isStreaming: false,
        isProcessing: false,
        name: 'Updated',
      });
      state = agentSessionReducer(state, bulkUpsertSessions([incoming]));

      expect(state.byAgentId['a1'].isStreaming).toBeFalsy();
      expect(state.byAgentId['a1'].isProcessing).toBeFalsy();
    });
  });

  // monorepo#1815 — an agents.list hydrate triggered by a terminal-failure
  // edge is fetched while the daemon still reports error; it can land AFTER
  // the live crash-recovery edges (error→pending→active, stopReason:null)
  // already converged the session onto the redriven turn. Applying that stale
  // snapshot wholesale regresses status/stopReason and re-renders the
  // "Response failed" banner (ChatPanel's effectiveError persisted-session
  // fallback: status === Error → stopReason) over the live turn.
  describe('stale failure snapshot after crash-recovery edges (monorepo#1815)', () => {
    const CRASH_ERROR =
      'internal error: session/prompt transport closed before output: JSON-RPC error 0: agent stdout closed';

    /**
     * Replays the confirmed wire sequence from monorepo#1815: agent:failed,
     * the terminal-failure agent:status-changed persisting error, then the
     * daemon redrive's recovery edges (pending → active, stopReason:null).
     */
    function replayCrashRecovery(): AgentSessionState {
      let state = agentSessionReducer(
        initialState,
        upsertSession(makeSession('a1', 'ws-1', { status: 'active' as any, isActive: true })),
      );
      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-1815-failed',
          type: 'agent:failed',
          timestamp: '2026-08-09T13:33:09.762Z',
          workspaceId: 'ws-1',
          data: { agentId: 'a1', error: CRASH_ERROR },
        } as any),
      );
      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-1815-status-error',
          type: 'agent:status-changed',
          timestamp: '2026-08-09T13:33:09.763Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            status: 'error',
            isActive: false,
            stopReason: CRASH_ERROR,
            stopReasonTimestamp: '2026-08-09T13:33:09.763Z',
          },
        } as any),
      );
      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-1815-status-pending',
          type: 'agent:status-changed',
          timestamp: '2026-08-09T13:33:15.367Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            status: 'pending',
            isActive: false,
            stopReason: null,
            stopReasonTimestamp: null,
          },
        } as any),
      );
      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-1815-status-active',
          type: 'agent:status-changed',
          timestamp: '2026-08-09T13:33:15.377Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            status: 'active',
            isActive: true,
            stopReason: null,
            stopReasonTimestamp: null,
          },
        } as any),
      );
      return state;
    }

    function staleErrorSnapshot(): AgentSession {
      return makeSession('a1', 'ws-1', {
        status: 'error' as any,
        activationState: 'error' as any,
        isActive: false,
        stopReason: CRASH_ERROR,
        stopReasonTimestamp: '2026-08-09T13:33:09.763Z',
      });
    }

    it('does not regress a recovered session to error when a stale hydrate snapshot lands late', () => {
      let state = replayCrashRecovery();
      expect(state.byAgentId['a1'].status).toBe('active');
      expect(state.byAgentId['a1'].stopReason).toBeNull();
      expect(state.byAgentId['a1'].liveTurnOpen).toBe(true);
      // The live running edge stamps its daemon timestamp as the ordering
      // signal the guard compares the snapshot's failure against.
      expect(state.byAgentId['a1'].liveTurnOpenedAt).toBe('2026-08-09T13:33:15.377Z');

      // The stale agents.list snapshot lands after the recovery edges
      // (hydrateAgents dispatches bulkUpsertSessions with default options).
      state = agentSessionReducer(state, bulkUpsertSessions([staleErrorSnapshot()]));

      // Banner condition (status === Error → stopReason) must not re-arm.
      expect(state.byAgentId['a1'].status).toBe('active');
      expect(state.byAgentId['a1'].stopReason).toBeNull();
      expect(state.byAgentId['a1'].stopReasonTimestamp).toBeNull();
      expect(state.byAgentId['a1'].stopReasonErrorCode).toBeNull();
      expect(state.byAgentId['a1'].stopReasonProviderId).toBeNull();
      expect(state.byAgentId['a1'].isActive).toBe(true);
      expect(state.byAgentId['a1'].liveTurnOpen).toBe(true);
    });

    it('does not leak persisted quota classification from a stale error snapshot onto a recovered active turn', () => {
      let state = replayCrashRecovery();
      const staleQuotaSnapshot = makeSession('a1', 'ws-1', {
        status: 'error' as any,
        activationState: 'error' as any,
        isActive: false,
        stopReason: 'Usage limit reached',
        stopReasonTimestamp: '2026-08-09T13:33:09.763Z',
        stopReasonErrorCode: 'quota-exceeded',
        stopReasonProviderId: 'codex',
      });

      state = agentSessionReducer(state, bulkUpsertSessions([staleQuotaSnapshot]));

      expect(state.byAgentId['a1'].status).toBe('active');
      expect(state.byAgentId['a1'].stopReason).toBeNull();
      expect(state.byAgentId['a1'].stopReasonErrorCode).toBeNull();
      expect(state.byAgentId['a1'].stopReasonProviderId).toBeNull();
    });

    it('still applies a failure snapshot when no live turn is open (fresh error on load)', () => {
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1', 'ws-1')));

      state = agentSessionReducer(state, bulkUpsertSessions([staleErrorSnapshot()]));

      expect(state.byAgentId['a1'].status).toBe('error');
      expect(state.byAgentId['a1'].stopReason).toBe(CRASH_ERROR);
    });

    it('still applies a failure snapshot to a session parked in error', () => {
      let state = agentSessionReducer(
        initialState,
        upsertSession(makeSession('a1', 'ws-1', { status: 'active' as any, isActive: true })),
      );
      state = agentSessionReducer(
        state,
        eventReceived('ws-1', {
          id: 'evt-1815-parked-error',
          type: 'agent:status-changed',
          timestamp: '2026-08-09T13:33:09.763Z',
          workspaceId: 'ws-1',
          data: {
            agentId: 'a1',
            status: 'error',
            isActive: false,
            stopReason: CRASH_ERROR,
            stopReasonTimestamp: '2026-08-09T13:33:09.763Z',
          },
        } as any),
      );

      state = agentSessionReducer(state, bulkUpsertSessions([staleErrorSnapshot()]));

      expect(state.byAgentId['a1'].status).toBe('error');
      expect(state.byAgentId['a1'].stopReason).toBe(CRASH_ERROR);
    });

    // monorepo#1250 convergence path: a daemon crash mid-turn emits NO
    // terminal edge, so the parked error reaches the FE only via snapshot
    // (agents.list hydrate after restart). Its stopReasonTimestamp is
    // recorded AFTER the live running edge, so the ordering signal proves it
    // is not stale — the guard must let it through.
    it('applies a genuine post-edge failure snapshot when the terminal event was never emitted (daemon crash)', () => {
      let state = replayCrashRecovery();
      expect(state.byAgentId['a1'].status).toBe('active');
      expect(state.byAgentId['a1'].liveTurnOpenedAt).toBe('2026-08-09T13:33:15.377Z');

      state = agentSessionReducer(
        state,
        bulkUpsertSessions([
          makeSession('a1', 'ws-1', {
            status: 'error' as any,
            activationState: 'error' as any,
            isActive: false,
            stopReason: CRASH_ERROR,
            // Recorded after the live edge that opened the turn.
            stopReasonTimestamp: '2026-08-09T13:35:00.000Z',
          }),
        ]),
      );

      expect(state.byAgentId['a1'].status).toBe('error');
      expect(state.byAgentId['a1'].stopReason).toBe(CRASH_ERROR);
      expect(state.byAgentId['a1'].stopReasonTimestamp).toBe('2026-08-09T13:35:00.000Z');
    });

    it('applies a failure snapshot when the ordering signal is absent (cannot be proven stale)', () => {
      let state = replayCrashRecovery();

      state = agentSessionReducer(
        state,
        bulkUpsertSessions([
          makeSession('a1', 'ws-1', {
            status: 'error' as any,
            activationState: 'error' as any,
            isActive: false,
            stopReason: CRASH_ERROR,
            // No stopReasonTimestamp: staleness unprovable → snapshot wins.
          }),
        ]),
      );

      expect(state.byAgentId['a1'].status).toBe('error');
      expect(state.byAgentId['a1'].stopReason).toBe(CRASH_ERROR);
    });
  });

  describe('removeWorkspaceSessions', () => {
    it('removes all sessions for a workspace', () => {
      const s1 = makeSession('a1', 'ws-1');
      const s2 = makeSession('a2', 'ws-1');
      const s3 = makeSession('a3', 'ws-2');
      let state = agentSessionReducer(initialState, bulkUpsertSessions([s1, s2, s3]));
      state = agentSessionReducer(state, removeWorkspaceSessions('ws-1'));
      expect(state.byAgentId['a1']).toBeUndefined();
      expect(state.byAgentId['a2']).toBeUndefined();
      expect(state.byAgentId['a3']).toBeDefined();
    });
  });

  describe('workspaceDeleted', () => {
    it('purges sessions and workspace index for the deleted workspace', () => {
      const s1 = makeSession('a1', 'ws-1');
      const s2 = makeSession('a2', 'ws-1');
      const s3 = makeSession('a3', 'ws-2');
      let state = agentSessionReducer(initialState, bulkUpsertSessions([s1, s2, s3]));
      state = agentSessionReducer(state, workspaceDeleted('ws-1', ['a1', 'a2']));
      expect(state.byAgentId['a1']).toBeUndefined();
      expect(state.byAgentId['a2']).toBeUndefined();
      expect(state.byAgentId['a3']).toBeDefined();
      expect(state.agentIdsByWorkspace['ws-1']).toBeUndefined();
      expect(state.agentIdsByWorkspace['ws-2']).toEqual(['a3']);
    });

    it('falls back to the payload agentIds when the workspace index is missing', () => {
      // Regression: a session may still be in byAgentId even if the workspace
      // index entry has already been dropped (e.g. by a preceding removeSession).
      let state = agentSessionReducer(
        initialState,
        bulkUpsertSessions([makeSession('a1', 'ws-1')]),
      );
      state = { ...state, agentIdsByWorkspace: {} };
      state = agentSessionReducer(state, workspaceDeleted('ws-1', ['a1']));
      expect(state.byAgentId['a1']).toBeUndefined();
    });

    it('is a no-op when the workspace has no sessions and no index entry', () => {
      const state = agentSessionReducer(
        initialState,
        bulkUpsertSessions([makeSession('a1', 'ws-1')]),
      );
      const next = agentSessionReducer(state, workspaceDeleted('ws-missing', []));
      expect(next).toBe(state);
    });
  });

  describe('clearAllSessions', () => {
    it('resets to initial state', () => {
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));
      state = agentSessionReducer(state, clearAllSessions());
      expect(state).toEqual(initialState);
    });
  });

  // §5.5 list projection: the marker records that the detail read landed, so
  // an absent detail-only field is "none" rather than "not loaded yet".
  describe('markAgentDetailHydrated', () => {
    it.each([
      principalContextChanged('next'),
      principalIdentityChanged('other'),
      connectionStatusChanged('disconnected'),
    ])('invalidates accepted detail at boundary $type', (action) => {
      let state = agentSessionReducer(
        initialState,
        bulkUpsertSessions([makeSession('a1', 'ws-1')]),
      );
      state = agentSessionReducer(state, markAgentDetailHydrated('a1'));
      expect(state.detailHydrated?.a1).toBe(true);
      state = agentSessionReducer(state, action);
      expect(state.detailHydrated).toBeUndefined();
      expect(state.byAgentId.a1).toBeDefined();
    });

    it('is unset on initial state and set only for a stored session', () => {
      expect(initialState.detailHydrated).toBeUndefined();

      const missing = agentSessionReducer(initialState, markAgentDetailHydrated('a1'));
      expect(missing).toBe(initialState);

      let state = agentSessionReducer(
        initialState,
        bulkUpsertSessions([makeSession('a1', 'ws-1')], { listProjection: true }),
      );
      state = agentSessionReducer(state, markAgentDetailHydrated('a1'));
      expect(state.detailHydrated).toEqual({ a1: true });

      const again = agentSessionReducer(state, markAgentDetailHydrated('a1'));
      expect(again).toBe(state);
    });

    it('is never set by a list-projection upsert, even one carrying detail fields', () => {
      const state = agentSessionReducer(
        initialState,
        bulkUpsertSessions(
          [makeSession('a1', 'ws-1', { harnessFeatures: { structuredQuestions: true } })],
          { listProjection: true },
        ),
      );
      expect(state.byAgentId.a1).toBeDefined();
      expect(state.detailHydrated).toBeUndefined();
    });

    it('survives later list-projection upserts of the same agent', () => {
      let state = agentSessionReducer(initialState, upsertSession(makeSession('a1', 'ws-1')));
      state = agentSessionReducer(state, markAgentDetailHydrated('a1'));
      state = agentSessionReducer(
        state,
        bulkUpsertSessions([makeSession('a1', 'ws-1', { name: 'renamed' })], {
          listProjection: true,
        }),
      );
      expect(state.detailHydrated).toEqual({ a1: true });
    });

    it('is dropped with the session (removeSession / removeWorkspaceSessions / workspaceDeleted)', () => {
      const seeded = () => {
        let state = agentSessionReducer(
          initialState,
          bulkUpsertSessions([
            makeSession('a1', 'ws-1'),
            makeSession('a2', 'ws-1'),
            makeSession('a3', 'ws-2'),
          ]),
        );
        for (const id of ['a1', 'a2', 'a3']) {
          state = agentSessionReducer(state, markAgentDetailHydrated(id));
        }
        return state;
      };

      const afterRemove = agentSessionReducer(seeded(), removeSession('a1'));
      expect(afterRemove.detailHydrated).toEqual({ a2: true, a3: true });

      const afterWorkspace = agentSessionReducer(seeded(), removeWorkspaceSessions('ws-1'));
      expect(afterWorkspace.detailHydrated).toEqual({ a3: true });

      const afterDeleted = agentSessionReducer(seeded(), workspaceDeleted('ws-1', ['a1', 'a2']));
      expect(afterDeleted.detailHydrated).toEqual({ a3: true });

      const afterClear = agentSessionReducer(seeded(), clearAllSessions());
      expect(afterClear.detailHydrated).toBeUndefined();
    });
  });
});

// ============================================================================
// Selector Tests
// ============================================================================

describe('agent-session selectors', () => {
  it('selectAgentSession returns session or undefined', () => {
    const session = makeSession('a1');
    const state = storeWith({ byAgentId: { a1: session } });
    expect(selectAgentSession.select(state, 'a1')).toEqual(session);
    expect(selectAgentSession.select(state, 'unknown')).toBeUndefined();
    expect(selectAgentSession.select(state, '')).toBeUndefined();
    expect(selectAgentSession.select(state)).toBeUndefined();
  });

  it('selectAgentDetailHydrated reports the detail-read marker', () => {
    const session = makeSession('a1');
    const bare = storeWith({ byAgentId: { a1: session } });
    expect(selectAgentDetailHydrated.select(bare, 'a1')).toBe(false);
    expect(selectAgentDetailHydrated.select(bare)).toBe(false);

    const marked = storeWith({ byAgentId: { a1: session }, detailHydrated: { a1: true } });
    expect(selectAgentDetailHydrated.select(marked, 'a1')).toBe(true);
    expect(selectAgentDetailHydrated.select(marked, 'a2')).toBe(false);
  });

  it('selectAgentSessionsByIds returns only requested sessions', () => {
    const s1 = makeSession('a1');
    const s2 = makeSession('a2');
    const s3 = makeSession('a3');
    const state = storeWith({ byAgentId: { a1: s1, a2: s2, a3: s3 } });
    expect(selectAgentSessionsByIds.select(state, ['a2', 'missing', 'a1'])).toEqual([s2, s1]);
  });

  it('selectAgentMessages returns messages or empty array', () => {
    const msg = makeMessage('m1');
    const session = makeSession('a1', 'ws-1', { messages: [msg] });
    const state = storeWith({ byAgentId: { a1: session } });
    expect(selectAgentMessages.select(state, 'a1')).toEqual([msg]);
    expect(selectAgentMessages.select(state, 'unknown')).toEqual([]);
  });

  describe('selectAgentSessionStreamingContent', () => {
    it('derives the active text segment from the streaming assistant message', () => {
      const session = makeSession('a1', 'ws-1', {
        isStreaming: true,
        messages: [makeMessage('u1', 'user'), makeUniqueMessage('a1', 'assistant')],
      });
      const state = storeWith({ byAgentId: { a1: session } });

      expect(selectAgentSessionStreamingContent.select(state, 'a1')).toBe('content-a1');
    });

    it('clears visible text at a tool_use boundary without dropping persisted blocks', () => {
      const session = makeSession('a1', 'ws-1', {
        isStreaming: true,
        messages: [
          {
            ...makeMessage('a1', 'assistant'),
            contentBlocks: [
              { type: 'text' as const, text: 'Before tool' },
              { type: 'tool_use' as const, id: 'tool-1', name: 'read_file', input: {} },
            ],
          },
        ],
      });
      const state = storeWith({ byAgentId: { a1: session } });

      expect(selectAgentSessionStreamingContent.select(state, 'a1')).toBe('');
      expect(selectAgentMessages.select(state, 'a1')[0].contentBlocks).toHaveLength(2);
    });

    it('returns only text streamed after the latest tool_use boundary', () => {
      const session = makeSession('a1', 'ws-1', {
        isStreaming: true,
        messages: [
          {
            ...makeMessage('a1', 'assistant'),
            contentBlocks: [
              { type: 'text' as const, text: 'Before tool' },
              { type: 'tool_use' as const, id: 'tool-1', name: 'read_file', input: {} },
              { type: 'tool_result' as const, tool_use_id: 'tool-1', output: { content: 'ok' } },
              { type: 'text' as const, content: 'After ' },
              { type: 'text' as const, text: 'tool' },
            ],
          },
        ],
      });
      const state = storeWith({ byAgentId: { a1: session } });

      expect(selectAgentSessionStreamingContent.select(state, 'a1')).toBe('After tool');
    });

    it('keeps concurrently streaming agent content isolated by agent ID', () => {
      const state = storeWith({
        byAgentId: {
          'agent-X': makeSession('agent-X', 'ws-1', {
            isStreaming: true,
            messages: [makeUniqueMessage('assistant-X', 'assistant')],
          }),
          'agent-Y': makeSession('agent-Y', 'ws-2', {
            isStreaming: true,
            messages: [makeUniqueMessage('assistant-Y', 'assistant')],
          }),
        },
      });

      expect(selectAgentSessionStreamingContent.select(state, 'agent-X')).toBe(
        'content-assistant-X',
      );
      expect(selectAgentSessionStreamingContent.select(state, 'agent-Y')).toBe(
        'content-assistant-Y',
      );
    });

    it('does not expose a previous completed assistant when the latest turn has no assistant yet', () => {
      const session = makeSession('a1', 'ws-1', {
        isStreaming: true,
        messages: [
          makeUniqueMessage('old-assistant', 'assistant'),
          makeMessage('new-user', 'user'),
        ],
      });
      const state = storeWith({ byAgentId: { a1: session } });

      expect(selectAgentSessionStreamingContent.select(state, 'a1')).toBe('');
      expect(selectAgentSessionStreamingContent.select(state, 'unknown')).toBe('');
    });

    it('treats metadata.finishReason as terminal — an abnormal-finish row is never the current streaming message', () => {
      // PROTOCOL §7.3: the daemon only stamps finishReason on finalized rows,
      // so even while the session-level isStreaming flag is momentarily stale
      // (between agent:stream:end and agent:idle) the marker row must not be
      // picked up as live streaming content.
      const session = makeSession('a1', 'ws-1', {
        isStreaming: true,
        messages: [
          {
            ...makeUniqueMessage('marker-row', 'assistant'),
            metadata: { finishReason: 'refusal' },
          },
        ],
      });
      const state = storeWith({ byAgentId: { a1: session } });

      expect(selectAgentSessionStreamingContent.select(state, 'a1')).toBe('');
    });
  });

  it('selectAgentSessionExists returns whether a session is present for the agent ID', () => {
    const session = makeSession('a1');
    const state = storeWith({ byAgentId: { a1: session } });
    expect(selectAgentSessionExists.select(state, 'a1')).toBe(true);
    expect(selectAgentSessionExists.select(state, 'unknown')).toBe(false);
  });

  describe('selectAgentActivationWaitComplete', () => {
    // Upstream #709 guard: an ACTIVE activation is terminal even when the
    // backendSessionId hasn't landed yet — re-waiting would strand the first
    // send of a never-messaged initial coordinator.
    it('treats ACTIVE activation as complete without backendSessionId', () => {
      const session = makeSession('a1', 'ws-1', {
        backendSessionId: null,
        activationState: AgentActivationState.ACTIVE,
        status: AgentStatus.Pending,
      });
      const state = storeWith({ byAgentId: { a1: session } });
      expect(selectAgentActivationWaitComplete.select(state, 'a1')).toBe(true);
    });

    it('keeps never-activated pending sessions incomplete until activation finishes', () => {
      const session = makeSession('a1', 'ws-1', {
        backendSessionId: null,
        activationState: undefined,
        status: AgentStatus.Pending,
      });
      const state = storeWith({ byAgentId: { a1: session } });
      expect(selectAgentActivationWaitComplete.select(state, 'a1')).toBe(false);
    });

    it('treats ERROR activation as terminal so callers can surface the error', () => {
      const session = makeSession('a1', 'ws-1', {
        backendSessionId: null,
        activationState: AgentActivationState.ERROR,
        status: AgentStatus.Pending,
      });
      const state = storeWith({ byAgentId: { a1: session } });
      expect(selectAgentActivationWaitComplete.select(state, 'a1')).toBe(true);
    });
  });

  it('selectAgentSessionIsStreaming returns the raw streaming flag', () => {
    const streaming = makeSession('streaming', 'ws-1', { isStreaming: true });
    const idle = makeSession('idle', 'ws-1', { isStreaming: false });
    const state = storeWith({ byAgentId: { streaming, idle } });
    expect(selectAgentSessionIsStreaming.select(state, 'streaming')).toBe(true);
    expect(selectAgentSessionIsStreaming.select(state, 'idle')).toBe(false);
    expect(selectAgentSessionIsStreaming.select(state, 'unknown')).toBe(false);
  });

  it('selectAgentSessionWorkspaceId returns the workspace id for an agent session', () => {
    const session = makeSession('a1', 'ws-1');
    const state = storeWith({ byAgentId: { a1: session } });
    expect(selectAgentSessionWorkspaceId.select(state, 'a1')).toBe('ws-1');
    expect(selectAgentSessionWorkspaceId.select(state, 'unknown')).toBeUndefined();
  });

  describe('selectAgentSessionIsProcessing', () => {
    it('returns the raw processing flag without conflating responding or waiting state', () => {
      const processing = makeSession('processing', 'ws-1', { isProcessing: true });
      const responding = makeSession('responding', 'ws-1', { isResponding: true });
      const waiting = makeSession('waiting', 'ws-1', { status: 'Waiting' as any });
      const state = storeWith({
        byAgentId: { processing, responding, waiting },
        agentIdsByWorkspace: {},
      });

      expect(selectAgentSessionIsProcessing.select(state, 'processing')).toBe(true);
      expect(selectAgentSessionIsProcessing.select(state, 'responding')).toBe(false);
      expect(selectAgentSessionIsProcessing.select(state, 'waiting')).toBe(false);
      expect(selectAgentSessionIsProcessing.select(state, 'unknown')).toBe(false);
    });
  });

  describe('selectAgentIsResponding', () => {
    it('returns true for active session lifecycle flags and statuses', () => {
      const activeSessions = [
        makeSession('streaming', 'ws-1', { isStreaming: true }),
        makeSession('processing-flag', 'ws-1', { isProcessing: true }),
        makeSession('responding-flag', 'ws-1', { isResponding: true }),
        makeSession('activating', 'ws-1', { activationState: 'activating' as any }),
        makeSession('active-status', 'ws-1', { status: 'active' as any }),
        makeSession('processing-status', 'ws-1', { status: 'Processing' as any }),
      ];
      const state = storeWith({
        byAgentId: Object.fromEntries(activeSessions.map((session) => [session.id, session])),
        agentIdsByWorkspace: {},
      });

      for (const session of activeSessions) {
        expect(selectAgentIsResponding.select(state, session.id)).toBe(true);
      }
    });

    it('returns false for an explicit wait after active turn evidence ends', () => {
      const session = makeSession('waiting-status', 'ws-1', { status: 'Waiting' as any });
      const state = storeWith({
        byAgentId: { 'waiting-status': session },
        agentIdsByWorkspace: {},
      });

      expect(selectAgentIsResponding.select(state, 'waiting-status')).toBe(false);
    });

    it('returns false for a blank idle-created agent session', () => {
      const session = makeSession('blank-created', 'ws-1', {
        status: 'Idle' as any,
        messages: [],
        isStreaming: false,
        isProcessing: false,
        isResponding: false,
      });
      const state = storeWith({
        byAgentId: { 'blank-created': session },
        agentIdsByWorkspace: {},
      });

      expect(selectAgentIsResponding.select(state, 'blank-created')).toBe(false);
    });

    it('returns true when the daemon reports the turn is waiting on a tool', () => {
      const session = makeSession('a1', 'ws-1', { isWaitingOnTool: true });
      const state = storeWith({ byAgentId: { a1: session }, agentIdsByWorkspace: {} });
      expect(selectAgentIsResponding.select(state, 'a1')).toBe(true);
    });

    it('does not infer responding from a streaming assistant message when BE flags are idle', () => {
      const session = makeSession('a1', 'ws-1', {
        status: 'idle' as any,
        isStreaming: false,
        isProcessing: false,
        isResponding: false,
        messages: [
          {
            ...makeMessage('m1', 'assistant'),
            isStreaming: true,
            contentBlocks: [{ type: 'text', text: 'Streaming response' }],
          },
        ],
      });
      const state = storeWith({ byAgentId: { a1: session }, agentIdsByWorkspace: {} });
      expect(selectAgentIsResponding.select(state, 'a1')).toBe(false);
    });

    it('ignores stale streaming fields on interrupted/cancelled assistant messages', () => {
      const session = makeSession('a1', 'ws-1', {
        status: 'Idle' as any,
        isStreaming: false,
        isProcessing: false,
        isResponding: false,
        messages: [
          {
            ...makeMessage('m1', 'assistant'),
            isStreaming: true,
            streamingComplete: false,
            metadata: { interrupted: true, stopReason: 'cancelled' },
            contentBlocks: [{ type: 'text', text: 'Stopped response' }],
          },
        ],
      });
      const state = storeWith({ byAgentId: { a1: session }, agentIdsByWorkspace: {} });
      expect(selectAgentIsResponding.select(state, 'a1')).toBe(false);
    });

    it('ignores stale streaming fields on terminal assistant messages', () => {
      const session = makeSession('a1', 'ws-1', {
        messages: [
          {
            ...makeMessage('m1', 'assistant'),
            isStreaming: true,
            streamingComplete: false,
            metadata: { stopReason: 'end_turn' },
            contentBlocks: [{ type: 'text', text: 'Finished response' }],
          },
        ],
      });
      const state = storeWith({ byAgentId: { a1: session }, agentIdsByWorkspace: {} });
      expect(selectAgentIsResponding.select(state, 'a1')).toBe(false);
    });

    it('returns true while the daemon flags the turn waiting on a tool', () => {
      const session = makeSession('a1', 'ws-1', { isWaitingOnTool: true });
      const state = storeWith({ byAgentId: { a1: session }, agentIdsByWorkspace: {} });
      expect(selectAgentIsResponding.select(state, 'a1')).toBe(true);
    });

    it('returns false for completed tool use without another active lifecycle signal', () => {
      const session = makeSession('a1', 'ws-1', {
        messages: [
          {
            ...makeMessage('m1', 'assistant'),
            contentBlocks: [
              { type: 'tool_use', id: 'tool-1', name: 'read_file', input: {} },
              { type: 'tool_result', tool_use_id: 'tool-1', output: 'done' },
            ],
          },
        ],
      });
      const state = storeWith({ byAgentId: { a1: session }, agentIdsByWorkspace: {} });
      expect(selectAgentIsResponding.select(state, 'a1')).toBe(false);
    });

    it('returns false for inactive agents', () => {
      const session = makeSession('a1', 'ws-1', {
        status: 'Completed' as any,
        isStreaming: true,
        isProcessing: true,
      });
      const state = storeWith({ byAgentId: { a1: session }, agentIdsByWorkspace: {} });
      expect(selectAgentIsResponding.select(state, 'a1')).toBe(false);
      expect(selectAgentIsResponding.select(state, 'unknown')).toBe(false);
    });

    it('ignores unresolved tool_use on terminal messages (interrupted)', () => {
      const session = makeSession('a1', 'ws-1', {
        status: 'Idle' as any,
        isStreaming: false,
        isProcessing: false,
        isResponding: false,
        messages: [
          {
            ...makeMessage('m1', 'assistant'),
            isStreaming: false,
            streamingComplete: true,
            metadata: { interrupted: true, stopReason: 'interrupted' },
            contentBlocks: [{ type: 'tool_use', id: 'tool-1', name: 'read_file', input: {} }],
          },
        ],
      });
      const state = storeWith({ byAgentId: { a1: session }, agentIdsByWorkspace: {} });
      expect(selectAgentIsResponding.select(state, 'a1')).toBe(false);
    });

    it('ignores unresolved tool_use on messages with streamingComplete=true', () => {
      const session = makeSession('a1', 'ws-1', {
        status: 'Idle' as any,
        isStreaming: false,
        isProcessing: false,
        isResponding: false,
        messages: [
          {
            ...makeMessage('m1', 'assistant'),
            isStreaming: false,
            streamingComplete: true,
            contentBlocks: [{ type: 'tool_use', id: 'tool-1', name: 'read_file', input: {} }],
          },
        ],
      });
      const state = storeWith({ byAgentId: { a1: session }, agentIdsByWorkspace: {} });
      expect(selectAgentIsResponding.select(state, 'a1')).toBe(false);
    });

    it('pairs tool_use.toolCallId with tool_result.tool_use_id per PROTOCOL.md wire shape', () => {
      // PROTOCOL.md §7 (Streaming): tool_use blocks carry both an addressable
      // block `id` (messageId:blockIndex) and a provider `toolCallId`, and
      // tool_result blocks reference the call via `tool_use_id` set to the
      // toolCallId. Selectors must pair on toolCallId, not just the block id,
      // otherwise an otherwise-finished assistant turn looks unresolved and
      // the UI sits forever in "Thinking".
      const session = makeSession('a1', 'ws-1', {
        status: 'Idle' as any,
        isStreaming: false,
        isProcessing: false,
        isResponding: false,
        messages: [
          {
            ...makeMessage('m1', 'assistant'),
            contentBlocks: [
              {
                type: 'tool_use',
                id: '019f092b-msg:0',
                toolCallId: 'toolu_01JC',
                name: 'sub-agent-validate',
                input: {},
              },
              {
                type: 'tool_result',
                id: '019f092b-msg:1',
                tool_use_id: 'toolu_01JC',
                output: 'ok',
              },
              { type: 'text', text: 'done' },
            ],
          },
        ],
      });
      const state = storeWith({ byAgentId: { a1: session }, agentIdsByWorkspace: {} });
      expect(selectAgentIsResponding.select(state, 'a1')).toBe(false);
      expect(selectAgentIsThinking.select(state, 'a1')).toBe(false);
    });

    it('does not infer responding from an unresolved tool_use when BE flags are idle', () => {
      // The FE no longer derives "working" from message internals: an unresolved
      // tool_use without the daemon's isWaitingOnTool/isResponding flag is idle.
      const session = makeSession('a1', 'ws-1', {
        status: 'Idle' as any,
        isStreaming: false,
        isProcessing: false,
        isResponding: false,
        isWaitingOnTool: false,
        messages: [
          {
            ...makeMessage('m1', 'assistant'),
            contentBlocks: [
              {
                type: 'tool_use',
                id: '019f092b-msg:0',
                toolCallId: 'toolu_01JC',
                name: 'sub-agent-validate',
                input: {},
              },
            ],
          },
        ],
      });
      const state = storeWith({ byAgentId: { a1: session }, agentIdsByWorkspace: {} });
      expect(selectAgentIsResponding.select(state, 'a1')).toBe(false);
      expect(selectAgentIsThinking.select(state, 'a1')).toBe(false);
    });
  });

  it('selectAgentQueuedMessages returns agentQueue messages or empty array', () => {
    const qm: QueuedMessage = { id: 'q1', content: 'hi', queuedAt: '2024-01-01', position: 0 };
    const session = makeSession('a1');
    const state = {
      ...storeWith({ byAgentId: { a1: session }, agentIdsByWorkspace: {} }),
      agentQueue: agentQueueReducer(initialAgentQueueState, replaceAgentQueue('a1', [qm])),
    } as StoreState;
    expect(selectAgentQueuedMessages.select(state, 'a1')).toEqual([qm]);
    expect(selectAgentQueuedMessages.select(state, 'unknown')).toEqual([]);
  });

  describe('BE activity-flag wire-contract regression (AUDIT-P1-4)', () => {
    it('hydrating a completed session with idle BE flags leaves it not responding (composer usable)', () => {
      // PROTOCOL §5.5: terminal agents report all activity flags false. Hydrate
      // through the canonical reducer intake and assert the FE renders idle
      // verbatim rather than re-deriving "working" from the persisted transcript.
      const completed = makeSession('done', 'ws-1', {
        status: 'completed' as any,
        isResponding: false,
        isWaitingOnTool: false,
        isWaitingForOtherAgents: false,
        messages: [
          {
            ...makeMessage('m1', 'assistant'),
            streamingComplete: true,
            metadata: { stopReason: 'end_turn' } as any,
            contentBlocks: [{ type: 'text', text: 'All done.' }],
          },
        ],
      });
      const reduced = agentSessionReducer(initialState, bulkUpsertSessions([completed]));
      const state = storeWith({
        byAgentId: reduced.byAgentId,
        agentIdsByWorkspace: reduced.agentIdsByWorkspace,
      });

      expect(selectAgentIsResponding.select(state, 'done')).toBe(false);
      expect(selectAgentIsThinking.select(state, 'done')).toBe(false);
      expect(selectAgentIsRunning.select(state, 'done')).toBe(false);
    });

    it('renders an in-flight daemon turn (isResponding) as responding verbatim', () => {
      const live = makeSession('live', 'ws-1', { status: 'active' as any, isResponding: true });
      const reduced = agentSessionReducer(initialState, bulkUpsertSessions([live]));
      const state = storeWith({
        byAgentId: reduced.byAgentId,
        agentIdsByWorkspace: reduced.agentIdsByWorkspace,
      });

      expect(selectAgentIsResponding.select(state, 'live')).toBe(true);
    });
  });

  describe('selectAgentIsThinking', () => {
    it('preserves the verified active-thread behavior via selector composition', () => {
      const session = makeSession('a1', 'ws-1', { isResponding: true });
      const state = storeWith({ byAgentId: { a1: session }, agentIdsByWorkspace: {} });

      expect(selectAgentIsThinking.select(state, 'a1')).toBe(true);
      expect(selectAgentIsThinking.select(state, 'unknown')).toBe(false);
    });
  });

  describe('selectAgentAttentionRequest', () => {
    it('derives a pending request from top-level session fields (both kinds)', () => {
      const discussion = makeSession('a-disc', 'ws-1', {
        attentionRequestKind: 'discussion',
        attentionRequestReason: 'Need input',
        attentionRequestTimestamp: '2026-07-30T10:00:00Z',
      });
      const blocker = makeSession('a-block', 'ws-1', {
        attentionRequestKind: 'blocker',
        attentionRequestReason: 'Credentials expired',
      });
      const state = storeWith({
        byAgentId: { 'a-disc': discussion, 'a-block': blocker },
        agentIdsByWorkspace: {},
      });

      expect(selectAgentAttentionRequest.select(state, 'a-disc')).toEqual({
        kind: 'discussion',
        reason: 'Need input',
        timestamp: '2026-07-30T10:00:00Z',
      });
      expect(selectAgentAttentionRequest.select(state, 'a-block')).toEqual({
        kind: 'blocker',
        reason: 'Credentials expired',
        timestamp: undefined,
      });
    });

    it('falls back to AgentLite metadata fields', () => {
      const session = makeSession('a1', 'ws-1', {
        metadata: {
          attentionRequestKind: 'discussion',
          attentionRequestReason: 'From metadata',
        } as any,
      });
      const state = storeWith({ byAgentId: { a1: session }, agentIdsByWorkspace: {} });

      expect(selectAgentAttentionRequest.select(state, 'a1')).toEqual({
        kind: 'discussion',
        reason: 'From metadata',
        timestamp: undefined,
      });
    });

    it('returns null when no request is pending (retired) or the agent is unknown', () => {
      const session = makeSession('a1', 'ws-1');
      const state = storeWith({ byAgentId: { a1: session }, agentIdsByWorkspace: {} });

      expect(selectAgentAttentionRequest.select(state, 'a1')).toBeNull();
      expect(selectAgentAttentionRequest.select(state, 'unknown')).toBeNull();
    });

    it('surfaces a pending request while the agent runs a live turn and once idle', () => {
      // Automatic deliveries restart the agent without clearing the request,
      // so it is still pending mid-turn — attention trumps running.
      const live = makeSession('a1', 'ws-1', {
        attentionRequestKind: 'blocker',
        attentionRequestReason: 'sandbox broken',
        isResponding: true,
      });
      const liveState = storeWith({ byAgentId: { a1: live }, agentIdsByWorkspace: {} });
      expect(selectAgentAttentionRequest.select(liveState, 'a1')).toEqual({
        kind: 'blocker',
        reason: 'sandbox broken',
        timestamp: undefined,
      });

      const settled = makeSession('a1', 'ws-1', {
        attentionRequestKind: 'blocker',
        attentionRequestReason: 'sandbox broken',
      });
      const settledState = storeWith({ byAgentId: { a1: settled }, agentIdsByWorkspace: {} });
      expect(selectAgentAttentionRequest.select(settledState, 'a1')).toEqual({
        kind: 'blocker',
        reason: 'sandbox broken',
        timestamp: undefined,
      });
    });
  });

  describe('selectAgentIsWaitingForOtherAgents', () => {
    it('renders the daemon isWaitingForOtherAgents flag verbatim', () => {
      const session = makeSession('a1', 'ws-1', { isWaitingForOtherAgents: true });
      const state = storeWith({ byAgentId: { a1: session }, agentIdsByWorkspace: {} });

      expect(selectAgentIsWaitingForOtherAgents.select(state, 'a1')).toBe(true);
    });

    it('returns false when the flag is unset/false, terminal, or unknown', () => {
      const unset = makeSession('unset', 'ws-1', {});
      const explicitFalse = makeSession('explicit-false', 'ws-1', {
        isWaitingForOtherAgents: false,
      });
      const terminal = makeSession('terminal', 'ws-1', {
        status: 'Completed' as any,
        isWaitingForOtherAgents: true,
      });
      const state = storeWith({
        byAgentId: { unset, 'explicit-false': explicitFalse, terminal },
        agentIdsByWorkspace: {},
      });

      expect(selectAgentIsWaitingForOtherAgents.select(state, 'unset')).toBe(false);
      expect(selectAgentIsWaitingForOtherAgents.select(state, 'explicit-false')).toBe(false);
      expect(selectAgentIsWaitingForOtherAgents.select(state, 'terminal')).toBe(false);
      expect(selectAgentIsWaitingForOtherAgents.select(state, 'unknown')).toBe(false);
    });
  });

  describe('selectAgentIsWaiting', () => {
    it('returns true for explicit Waiting status', () => {
      const session = makeSession('a1', 'ws-1', { status: 'Waiting' as any });
      const state = storeWith({ byAgentId: { a1: session }, agentIdsByWorkspace: {} });

      expect(selectAgentIsWaiting.select(state, 'a1')).toBe(true);
    });

    it('returns true for waiting-for-other-agents relationships', () => {
      const session = makeSession('a1', 'ws-1', { isWaitingForOtherAgents: true });
      const state = storeWith({ byAgentId: { a1: session }, agentIdsByWorkspace: {} });

      expect(selectAgentIsWaiting.select(state, 'a1')).toBe(true);
      expect(selectAgentIsWaitingForOtherAgents.select(state, 'a1')).toBe(true);
    });

    it('returns true while the daemon flags the turn waiting on a tool', () => {
      const session = makeSession('a1', 'ws-1', { isWaitingOnTool: true });
      const state = storeWith({ byAgentId: { a1: session }, agentIdsByWorkspace: {} });

      expect(selectAgentIsWaiting.select(state, 'a1')).toBe(true);
    });

    it('does not infer waiting from message tool calls when BE flags are idle', () => {
      const session = makeSession('a1', 'ws-1', {
        status: 'idle' as any,
        isWaitingOnTool: false,
        messages: [
          {
            ...makeMessage('m1', 'assistant'),
            toolCalls: [{ id: 'tool-1', name: 'read_file', arguments: {}, status: 'running' }],
          },
        ],
      });
      const state = storeWith({ byAgentId: { a1: session }, agentIdsByWorkspace: {} });

      expect(selectAgentIsWaiting.select(state, 'a1')).toBe(false);
    });

    it('returns false after a message tool result resolves the tool call', () => {
      const session = makeSession('a1', 'ws-1', {
        messages: [
          {
            ...makeMessage('m1', 'assistant'),
            toolCalls: [{ id: 'tool-1', name: 'read_file', arguments: {} }],
            toolResults: [{ toolCallId: 'tool-1', content: 'done' }],
          },
        ],
      });
      const state = storeWith({ byAgentId: { a1: session }, agentIdsByWorkspace: {} });

      expect(selectAgentIsWaiting.select(state, 'a1')).toBe(false);
    });

    it('returns false after a tool result resolves the tool use', () => {
      const session = makeSession('a1', 'ws-1', {
        messages: [
          {
            ...makeMessage('m1', 'assistant'),
            contentBlocks: [
              { type: 'tool_use', id: 'tool-1', name: 'read_file', input: {} },
              { type: 'tool_result', tool_use_id: 'tool-1', output: 'done' },
            ],
          },
        ],
      });
      const state = storeWith({ byAgentId: { a1: session }, agentIdsByWorkspace: {} });

      expect(selectAgentIsWaiting.select(state, 'a1')).toBe(false);
    });

    it('returns false for terminal or unknown agents', () => {
      const session = makeSession('a1', 'ws-1', {
        status: 'Completed' as any,
        messages: [
          {
            ...makeMessage('m1', 'assistant'),
            contentBlocks: [{ type: 'tool_use', id: 'tool-1', name: 'read_file', input: {} }],
          },
        ],
      });
      const state = storeWith({ byAgentId: { a1: session }, agentIdsByWorkspace: {} });

      expect(selectAgentIsWaiting.select(state, 'a1')).toBe(false);
      expect(selectAgentIsWaiting.select(state, 'unknown')).toBe(false);
    });
  });

  describe('selectAgentIsBlockedWaiting', () => {
    it.each([
      ['responding', { isResponding: true }, false],
      [
        'live AgentLite tool payload',
        {
          status: 'active',
          isResponding: true,
          isWaitingOnTool: true,
          turnInFlight: true,
          lastStreamActivityAt: '2026-08-17T12:04:59.000Z',
          lastToolUse: { name: 'view', status: 'running' },
        },
        false,
      ],
      [
        'tool with transient response flags dropped',
        { status: 'Waiting', isWaitingOnTool: true },
        false,
      ],
      ['blocked wait', { status: 'Waiting' }, true],
      [
        'active orchestration peer wait',
        { isResponding: true, isWaitingForOtherAgents: true },
        false,
      ],
      ['turn-in-flight peer wait', { turnInFlight: true, isWaitingForOtherAgents: true }, false],
      ['settled peer wait', { status: 'idle', isWaitingForOtherAgents: true }, true],
      ['stale Waiting status', { status: 'Waiting', isResponding: true }, false],
    ] as const)('classifies %s from canonical live flags', (_name, fields, expected) => {
      const session = makeSession('a1', 'ws-1', fields as any);
      const state = storeWith({ byAgentId: { a1: session }, agentIdsByWorkspace: {} });

      expect(selectAgentIsBlockedWaiting.select(state, 'a1')).toBe(expected);
    });
  });

  describe('selectAgentIsRunning', () => {
    it('returns true for active session lifecycle flags and statuses', () => {
      const activeSessions = [
        makeSession('streaming', 'ws-1', { isStreaming: true }),
        makeSession('processing-flag', 'ws-1', { isProcessing: true }),
        makeSession('responding', 'ws-1', { isResponding: true }),
        makeSession('tooling', 'ws-1', { isWaitingOnTool: true }),
        makeSession('turn-in-flight', 'ws-1', { turnInFlight: true }),
        makeSession('live-turn-open', 'ws-1', { liveTurnOpen: true } as any),
        makeSession('activating', 'ws-1', { activationState: 'activating' as any }),
        makeSession('status-active', 'ws-1', { status: 'active' as any }),
        makeSession('status-processing', 'ws-1', { status: 'Processing' as any }),
      ];
      const state = storeWith({
        byAgentId: Object.fromEntries(activeSessions.map((s) => [s.id, s])),
        agentIdsByWorkspace: {},
      });

      for (const session of activeSessions) {
        expect(selectAgentIsRunning.select(state, session.id)).toBe(true);
      }
    });

    it('returns true when processing only with no streaming text', () => {
      const session = makeSession('a1', 'ws-1', {
        isProcessing: true,
        isStreaming: false,
        messages: [makeMessage('m1', 'assistant')],
      });
      const state = storeWith({ byAgentId: { a1: session }, agentIdsByWorkspace: {} });
      expect(selectAgentIsRunning.select(state, 'a1')).toBe(true);
    });

    it('returns true while the daemon flags the turn waiting on a tool', () => {
      const session = makeSession('a1', 'ws-1', {
        isStreaming: false,
        isProcessing: false,
        isWaitingOnTool: true,
      });
      const state = storeWith({ byAgentId: { a1: session }, agentIdsByWorkspace: {} });
      expect(selectAgentIsRunning.select(state, 'a1')).toBe(true);
    });

    it('returns true while ACTIVATING', () => {
      const session = makeSession('a1', 'ws-1', {
        activationState: 'activating' as any,
        isStreaming: false,
        isProcessing: false,
      });
      const state = storeWith({ byAgentId: { a1: session }, agentIdsByWorkspace: {} });
      expect(selectAgentIsRunning.select(state, 'a1')).toBe(true);
    });

    it('returns true for status Active with no streaming text', () => {
      const session = makeSession('a1', 'ws-1', {
        status: 'active' as any,
        isStreaming: false,
        isProcessing: false,
        messages: [makeMessage('m1', 'assistant')],
      });
      const state = storeWith({ byAgentId: { a1: session }, agentIdsByWorkspace: {} });
      expect(selectAgentIsRunning.select(state, 'a1')).toBe(true);
    });

    it('returns false for a peer wait after the active turn ends', () => {
      const session = makeSession('a1', 'ws-1', {
        status: 'idle' as any,
        isStreaming: false,
        isProcessing: false,
        isWaitingForOtherAgents: true,
      });
      const state = storeWith({ byAgentId: { a1: session }, agentIdsByWorkspace: {} });
      expect(selectAgentIsRunning.select(state, 'a1')).toBe(false);
    });

    it('returns true for an actively responding orchestration turn with peer watches', () => {
      const session = makeSession('a1', 'ws-1', {
        isResponding: true,
        isWaitingForOtherAgents: true,
      });
      const state = storeWith({ byAgentId: { a1: session }, agentIdsByWorkspace: {} });
      expect(selectAgentIsRunning.select(state, 'a1')).toBe(true);
    });

    it('returns true for a BE-reported in-flight (responding) turn', () => {
      const session = makeSession('a1', 'ws-1', {
        isStreaming: false,
        isProcessing: false,
        isResponding: true,
      });
      const state = storeWith({ byAgentId: { a1: session }, agentIdsByWorkspace: {} });
      expect(selectAgentIsRunning.select(state, 'a1')).toBe(true);
    });

    it('returns false for terminal statuses', () => {
      const terminalSessions = [
        makeSession('completed', 'ws-1', {
          status: 'Completed' as any,
          isStreaming: true,
          isProcessing: true,
        }),
        makeSession('error', 'ws-1', { status: 'error' as any, isStreaming: true }),
        makeSession('deleted', 'ws-1', { status: 'deleted' as any, isProcessing: true }),
      ];
      const state = storeWith({
        byAgentId: Object.fromEntries(terminalSessions.map((s) => [s.id, s])),
        agentIdsByWorkspace: {},
      });

      for (const session of terminalSessions) {
        expect(selectAgentIsRunning.select(state, session.id)).toBe(false);
      }
    });

    it('returns false for a cleanly ended turn (end_turn, not streaming, idle)', () => {
      const session = makeSession('a1', 'ws-1', {
        status: 'idle' as any,
        isStreaming: false,
        isProcessing: false,
        isResponding: false,
        messages: [
          {
            ...makeMessage('m1', 'assistant'),
            streamingComplete: true,
            metadata: { stopReason: 'end_turn' } as any,
            contentBlocks: [{ type: 'text', text: 'Done.' }],
          },
        ],
      });
      const state = storeWith({ byAgentId: { a1: session }, agentIdsByWorkspace: {} });
      expect(selectAgentIsRunning.select(state, 'a1')).toBe(false);
    });

    it('returns false for unknown agents', () => {
      const state = storeWith({ byAgentId: {}, agentIdsByWorkspace: {} });
      expect(selectAgentIsRunning.select(state, 'unknown')).toBe(false);
    });
  });

  describe('selectAllRetainedAgentSessions', () => {
    it('retains agents with raw streaming/processing/responding flags', () => {
      const streaming = makeSession('streaming', 'ws-1', { isStreaming: true });
      const processing = makeSession('processing', 'ws-1', { isProcessing: true });
      const responding = makeSession('responding', 'ws-1', { isResponding: true });
      const state = storeWith({
        byAgentId: { streaming, processing, responding },
        agentIdsByWorkspace: {},
      });

      const ids = selectAllRetainedAgentSessions.select(state).map((s) => s.id);
      expect(ids.sort()).toEqual(['processing', 'responding', 'streaming']);
    });

    it('retains agents waiting for other agents', () => {
      const session = makeSession('coordinator', 'ws-1', {
        status: 'idle' as any,
        isStreaming: false,
        isProcessing: false,
        isResponding: false,
        isWaitingForOtherAgents: true,
      });
      const state = storeWith({ byAgentId: { coordinator: session }, agentIdsByWorkspace: {} });

      expect(selectAllRetainedAgentSessions.select(state).map((s) => s.id)).toEqual([
        'coordinator',
      ]);
    });

    it('retains agents in Waiting status', () => {
      const session = makeSession('waiting', 'ws-1', {
        status: 'Waiting' as any,
        isStreaming: false,
        isProcessing: false,
        isResponding: false,
      });
      const state = storeWith({ byAgentId: { waiting: session }, agentIdsByWorkspace: {} });

      expect(selectAllRetainedAgentSessions.select(state).map((s) => s.id)).toEqual(['waiting']);
    });

    it('retains agents the daemon flags as waiting on a tool', () => {
      const session = makeSession('tooling', 'ws-1', {
        status: 'idle' as any,
        isStreaming: false,
        isProcessing: false,
        isResponding: false,
        isWaitingOnTool: true,
      });
      const state = storeWith({ byAgentId: { tooling: session }, agentIdsByWorkspace: {} });

      expect(selectAllRetainedAgentSessions.select(state).map((s) => s.id)).toEqual(['tooling']);
    });

    it('does not retain terminal or idle agents', () => {
      const completed = makeSession('completed', 'ws-1', {
        status: 'Completed' as any,
        isStreaming: true,
      });
      const idle = makeSession('idle', 'ws-1', {
        status: 'idle' as any,
        isStreaming: false,
        isProcessing: false,
        isResponding: false,
      });
      const state = storeWith({
        byAgentId: { completed, idle },
        agentIdsByWorkspace: {},
      });

      expect(selectAllRetainedAgentSessions.select(state)).toEqual([]);
    });
  });

  describe('selectAgentMessageById', () => {
    it('returns the matching message when agent and message exist (hit)', () => {
      const m1 = makeMessage('m1');
      const m2 = makeMessage('m2', 'assistant');
      const session = makeSession('a1', 'ws-1', { messages: [m1, m2] });
      const state = storeWith({ byAgentId: { a1: session } });
      expect(selectAgentMessageById.select(state, 'a1', 'm2')).toEqual(m2);
    });

    it('returns undefined for an unknown messageId in an existing session (miss)', () => {
      const session = makeSession('a1', 'ws-1', { messages: [makeMessage('m1')] });
      const state = storeWith({ byAgentId: { a1: session } });
      expect(selectAgentMessageById.select(state, 'a1', 'unknown')).toBeUndefined();
    });

    it('returns undefined when the agent session does not exist (no session)', () => {
      const state = storeWith({ byAgentId: {} });
      expect(selectAgentMessageById.select(state, 'a1', 'm1')).toBeUndefined();
    });

    it('returns undefined when agentSessions state is undefined', () => {
      const state = { agentSessions: undefined } as unknown as StoreState;
      expect(selectAgentMessageById.select(state, 'a1', 'm1')).toBeUndefined();
    });

    it('returns undefined when agentId or messageId is empty', () => {
      const session = makeSession('a1', 'ws-1', { messages: [makeMessage('m1')] });
      const state = storeWith({ byAgentId: { a1: session } });
      expect(selectAgentMessageById.select(state, '', 'm1')).toBeUndefined();
      expect(selectAgentMessageById.select(state, 'a1', '')).toBeUndefined();
    });

    it('falls back to the scrollback history segment for paged-in history rows', () => {
      // Regression: history rows live in historySegmentsByAgentId, not the
      // tail — without the fallback ChatMessage rendered "Loading..." for
      // every history row.
      const tailRow = makeMessage('m-tail');
      const histRow = makeUniqueMessage('m-hist', 'user', '2024-01-01T00:00:00.000Z');
      const session = makeSession('a1', 'ws-1', { messages: [tailRow] });
      const base = storeWith({ byAgentId: { a1: session } });
      const state = {
        ...base,
        agentSessions: {
          ...base.agentSessions,
          historySegmentsByAgentId: {
            a1: { messages: [histRow], detachedFromTail: false, oldestReached: false },
          },
        },
      } as unknown as StoreState;
      expect(selectAgentMessageById.select(state, 'a1', 'm-hist')).toEqual(histRow);
      // Tail rows still win, and unknown ids still miss.
      expect(selectAgentMessageById.select(state, 'a1', 'm-tail')).toEqual(tailRow);
      expect(selectAgentMessageById.select(state, 'a1', 'nope')).toBeUndefined();
    });

    it('falls back to active daemon-condensed timeline items and hydrated range messages', () => {
      const tailRow = makeMessage('m-tail');
      const olderRequest = makeUniqueMessage('m-cond-req', 'user', '2024-01-01T00:00:00.000Z');
      const olderReply = makeUniqueMessage('m-cond-reply', 'assistant', '2024-01-01T00:00:01.000Z');
      const liveUpdate = makeUniqueMessage('m-cond-live', 'assistant', '2024-01-01T00:00:02.000Z');
      const noticeRow = makeUniqueMessage('m-cond-notice', 'system', '2024-01-01T00:00:03.000Z');
      const groupMsg = makeUniqueMessage('m-cond-group', 'assistant', '2024-01-01T00:00:04.000Z');
      const session = makeSession('a1', 'ws-1', { messages: [tailRow] });
      const base = storeWith({ byAgentId: { a1: session } });
      const activeState = {
        ...base,
        condensedTimeline: {
          byAgentId: {
            a1: {
              active: true,
              classifierVersion: 1,
              items: createCollection('id', [
                {
                  kind: 'request',
                  id: 'req-1',
                  startSeq: 0,
                  endSeq: 0,
                  message: olderRequest,
                },
                {
                  kind: 'reply',
                  id: 'rep-1',
                  startSeq: 1,
                  endSeq: 1,
                  messages: [olderReply],
                },
                {
                  kind: 'updates',
                  id: 'upd-1',
                  startSeq: 2,
                  endSeq: 3,
                  totalSectionCount: 1,
                  visibleUpdateCount: 1,
                  failureCount: 0,
                  recentSenders: [],
                  otherSenderCount: 0,
                  firstTimestamp: '2024-01-01T00:00:02.000Z',
                  lastTimestamp: '2024-01-01T00:00:02.000Z',
                  liveSection: {
                    id: 'sec-live',
                    startSeq: 2,
                    endSeq: 2,
                    kind: 'hook',
                    sender: { kind: 'hook', label: 'Watch' },
                    message: liveUpdate,
                  },
                },
                {
                  kind: 'notice',
                  id: 'not-1',
                  startSeq: 4,
                  endSeq: 4,
                  noticeKind: 'turn-failure',
                  message: noticeRow,
                },
              ]),
              totalMessages: 5,
              hasOlder: false,
              nextToken: null,
              prevToken: null,
              turnInFlight: false,
              fetchingOlder: false,
              fetchingNewer: false,
              fetchingSeek: false,
              olderBlocked: false,
              newerBlocked: false,
              discardEpoch: 0,
              seekTarget: null,
              groupsByKey: {},
              messagesByRangeKey: {
                '2:3': {
                  status: 'loaded',
                  messages: createCollection('id', [groupMsg]),
                  nextToken: null,
                  truncated: false,
                  seq: 1,
                },
              },
            },
          },
        },
      } as unknown as StoreState;

      expect(selectAgentMessageById.select(activeState, 'a1', 'm-cond-req')).toEqual(olderRequest);
      expect(selectAgentMessageById.select(activeState, 'a1', 'm-cond-reply')).toEqual(olderReply);
      expect(selectAgentMessageById.select(activeState, 'a1', 'm-cond-live')).toEqual(liveUpdate);
      expect(selectAgentMessageById.select(activeState, 'a1', 'm-cond-notice')).toEqual(noticeRow);
      expect(selectAgentMessageById.select(activeState, 'a1', 'm-cond-group')).toEqual(groupMsg);

      const inactiveState = {
        ...activeState,
        condensedTimeline: {
          byAgentId: {
            a1: {
              ...activeState.condensedTimeline.byAgentId.a1,
              active: false,
            },
          },
        },
      } as unknown as StoreState;
      expect(selectAgentMessageById.select(inactiveState, 'a1', 'm-cond-reply')).toBeUndefined();
    });
  });
});

describe('removeMessage (native action)', () => {
  it('removes a message by ID', () => {
    const session = makeSession('a1', 'ws-1', {
      messages: [makeUniqueMessage('m1'), makeUniqueMessage('m2'), makeUniqueMessage('m3')],
    });
    let state = agentSessionReducer(initialState, upsertSession(session));
    state = agentSessionReducer(state, removeMessage('a1', 'm2'));
    expect(getMsgs(state, 'a1')).toHaveLength(2);
    expect(getMsgs(state, 'a1').map((m) => m.id)).toEqual(['m1', 'm3']);
  });

  it('returns same state when message not found', () => {
    const session = makeSession('a1', 'ws-1', {
      messages: [makeMessage('m1')],
    });
    const state = agentSessionReducer(initialState, upsertSession(session));
    const next = agentSessionReducer(state, removeMessage('a1', 'nonexistent'));
    expect(next).toBe(state);
  });

  it('returns same state when agent not found', () => {
    const next = agentSessionReducer(initialState, removeMessage('unknown-agent', 'm1'));
    expect(next).toBe(initialState);
  });
});

describe('setAgentStreaming (agent-session action — single source of truth)', () => {
  it('updates isStreaming in agent-session state', () => {
    const session = makeSession('a1', 'ws-1', { isStreaming: false });
    let state = agentSessionReducer(initialState, upsertSession(session));
    expect(state.byAgentId['a1'].isStreaming).toBeFalsy();

    state = agentSessionReducer(state, setAgentStreaming('a1', true));
    expect(state.byAgentId['a1'].isStreaming).toBe(true);

    state = agentSessionReducer(state, setAgentStreaming('a1', false));
    expect(state.byAgentId['a1'].isStreaming).toBe(false);
  });

  it('is no-op when agent session does not exist', () => {
    const state = agentSessionReducer(initialState, setAgentStreaming('unknown', true));
    expect(state).toBe(initialState);
  });

  it('is no-op when streaming value is unchanged', () => {
    const session = makeSession('a1', 'ws-1', { isStreaming: true });
    const state = agentSessionReducer(initialState, upsertSession(session));
    const next = agentSessionReducer(state, setAgentStreaming('a1', true));
    expect(next).toBe(state);
  });
});

// ===========================================================================
// Regression: chatSendStarted placeholder session for restored workspaces
// ===========================================================================

describe('chatSendStarted — placeholder session (restored workspace regression)', () => {
  it('creates a placeholder session with isProcessing=true when no session exists', () => {
    // Before the fix, chatSendStarted was a no-op when the session didn't exist.
    // In a restored workspace, the session hasn't loaded from disk yet when the
    // user sends a message, so the UI had no loading indicator.
    const sentAt = Date.parse('2024-01-02T03:04:05.000Z');
    const state = agentSessionReducer(initialState, chatSendStarted('agent-new', 'ws-1', sentAt));

    const session = state.byAgentId['agent-new'];
    expect(session).toBeDefined();
    expect(session.isProcessing).toBe(true);
    expect(session.isStreaming).toBe(true);
    expect(getMsgs(state, 'agent-new')).toEqual([]);
    expect(session.workspaceId).toBe('ws-1');
    expect(session.createdAt).toBe('2024-01-02T03:04:05.000Z');
    expect(session.updatedAt).toBe('2024-01-02T03:04:05.000Z');
  });

  it('sets isProcessing and isStreaming on an existing session', () => {
    const existing = makeSession('a1', 'ws-1', { isProcessing: false, isStreaming: false });
    let state = agentSessionReducer(initialState, upsertSession(existing));

    state = agentSessionReducer(state, chatSendStarted('a1', 'ws-1'));

    expect(state.byAgentId['a1'].isProcessing).toBe(true);
    expect(state.byAgentId['a1'].isStreaming).toBe(true);
  });

  it('does not create a placeholder session when wsId is unavailable', () => {
    const state = agentSessionReducer(initialState, chatSendStarted('agent-new'));

    expect(state).toBe(initialState);
    expect(state.byAgentId['agent-new']).toBeUndefined();
  });
});

describe('stream completion clears stale responding flags', () => {
  it('clears isResponding when a stream completes', () => {
    const existing = makeSession('a1', 'ws-1', {
      isStreaming: true,
      isProcessing: true,
      isResponding: true,
    });
    let state = agentSessionReducer(initialState, upsertSession(existing));

    state = agentSessionReducer(state, streamEnded('a1'));

    expect(state.byAgentId['a1'].isStreaming).toBe(false);
    expect(state.byAgentId['a1'].isProcessing).toBe(false);
    expect(state.byAgentId['a1'].isResponding).toBe(false);
  });

  it('clears isResponding when send fails before completion', () => {
    const existing = makeSession('a1', 'ws-1', {
      isStreaming: true,
      isProcessing: true,
      isResponding: true,
    });
    let state = agentSessionReducer(initialState, upsertSession(existing));

    state = agentSessionReducer(state, chatSendFailed('a1', ''));

    expect(state.byAgentId['a1'].isStreaming).toBe(false);
    expect(state.byAgentId['a1'].isProcessing).toBe(false);
    expect(state.byAgentId['a1'].isResponding).toBe(false);
  });
});

// ===========================================================================
// Regression: upsertSession preserves in-flight flags from placeholder
// ===========================================================================

describe('upsertSession — preserves isProcessing/isStreaming from placeholder (regression)', () => {
  it('uses the session workspaceId for storage and workspace indexing', () => {
    const session = makeSession('a1', 'ws-1');

    const state = agentSessionReducer(initialState, upsertSession(session));

    expect(state.byAgentId['a1'].workspaceId).toBe('ws-1');
    expect(state.agentIdsByWorkspace['ws-1']).toEqual(['a1']);
  });

  it('preserves isProcessing=true from placeholder when incoming session omits flags', () => {
    // Simulate the restored workspace flow:
    // 1. chatSendStarted creates a placeholder with isProcessing=true
    // 2. The full session loads from disk without flag fields (undefined)
    // The fix ensures the flags are preserved so the UI keeps showing the indicator.
    let state = agentSessionReducer(initialState, chatSendStarted('a1', 'ws-1'));
    expect(state.byAgentId['a1'].isProcessing).toBe(true);
    expect(state.byAgentId['a1'].isStreaming).toBe(true);

    // upsertSession arrives with the real session (flags omitted / undefined)
    const realSession = makeSession('a1', 'ws-1', {
      name: 'Real Agent',
    });
    delete (realSession as any).isProcessing;
    delete (realSession as any).isStreaming;
    state = agentSessionReducer(
      state,
      upsertSession({
        ...realSession,
        workspaceId: 'ws-1' as AgentSession['workspaceId'],
      }),
    );

    // Flags should be preserved from the placeholder
    expect(state.byAgentId['a1'].isProcessing).toBe(true);
    expect(state.byAgentId['a1'].isStreaming).toBe(true);
    // But the real session data should be applied
    expect(state.byAgentId['a1'].name).toBe('Real Agent');
  });

  it('respects explicit clear (safety timeout) when a flag is flipped off first', () => {
    // Wave 10: an explicit clear still wins, but only through the real
    // safety-timeout sequence — setAgentStreaming(false) flips isStreaming off
    // first, breaking the both-true active-turn guard, then the upsert clears
    // the remaining isProcessing flag. A snapshot alone may not clobber a
    // genuinely in-flight (both-true) turn — see Test C.
    let state = agentSessionReducer(initialState, chatSendStarted('a1', 'ws-1'));
    expect(state.byAgentId['a1'].isProcessing).toBe(true);
    expect(state.byAgentId['a1'].isStreaming).toBe(true);

    state = agentSessionReducer(state, setAgentStreaming('a1', false));

    const realSession = makeSession('a1', 'ws-1', {
      isProcessing: false,
      isStreaming: false,
      name: 'Real Agent',
    });
    state = agentSessionReducer(
      state,
      upsertSession({
        ...realSession,
        workspaceId: 'ws-1' as AgentSession['workspaceId'],
      }),
    );

    // Explicit clear wins
    expect(state.byAgentId['a1'].isProcessing).toBe(false);
    expect(state.byAgentId['a1'].isStreaming).toBe(false);
    expect(state.byAgentId['a1'].name).toBe('Real Agent');
  });

  it('does NOT force flags true when placeholder had them false', () => {
    // If the existing session doesn't have the flags set, don't force them
    const existing = makeSession('a1', 'ws-1', { isProcessing: false, isStreaming: false });
    let state = agentSessionReducer(initialState, upsertSession(existing));

    const incoming = makeSession('a1', 'ws-1', {
      isProcessing: false,
      isStreaming: false,
      name: 'Updated',
    });
    state = agentSessionReducer(
      state,
      upsertSession({
        ...incoming,
        workspaceId: 'ws-1' as AgentSession['workspaceId'],
      }),
    );

    expect(state.byAgentId['a1'].isProcessing).toBeFalsy();
    expect(state.byAgentId['a1'].isStreaming).toBeFalsy();
  });
});

// ===========================================================================
// Regression: chatInitialized must not re-set isStreaming after agent:idle
// ===========================================================================

describe('chatInitialized — does not override agent:idle cleanup', () => {
  it('does NOT re-set isStreaming=true when session is authoritatively idle', () => {
    // Simulate the late stale initialization condition:
    // 1. chatSendStarted sets isStreaming=true
    // 2. agent:idle event clears isStreaming and sets status='idle', stopReason='end_turn'
    // 3. chatInitialized arrives with stale isStreaming=true from saga

    // Step 1: Start streaming
    let state = agentSessionReducer(initialState, chatSendStarted('a1', 'ws-1'));
    expect(state.byAgentId['a1'].isStreaming).toBe(true);

    // Step 2: agent:idle event clears streaming
    state = agentSessionReducer(
      state,
      eventReceived('ws-1', {
        id: 'evt-1',
        type: 'agent:idle',
        timestamp: '2024-01-01T00:00:00.000Z',
        workspaceId: 'ws-1',
        data: {
          agentId: 'a1',
          status: 'idle',
          isStreaming: false,
          isProcessing: false,
          isResponding: false,
          stopReason: 'end_turn',
        },
      } as any),
    );
    expect(state.byAgentId['a1'].isStreaming).toBe(false);
    expect(state.byAgentId['a1'].status).toBe('idle');
    expect(state.byAgentId['a1'].stopReason).toBe('end_turn');

    // Step 3: chatInitialized arrives with stale isStreaming=true — no-op
    state = agentSessionReducer(
      state,
      chatInitialized('a1', {
        isStreaming: true,
        lastAttemptedMessage: null,
      }),
    );

    // isStreaming must remain false — chatInitialized never sets isStreaming=true
    expect(state.byAgentId['a1'].isStreaming).toBe(false);
    expect(state.byAgentId['a1'].isProcessing).toBe(false);
  });

  it('chatInitialized with isStreaming=true is a no-op (does not change existing flags)', () => {
    // chatInitialized only clears streaming, never sets it.
    // When saga says streaming=true, the existing value is preserved unchanged.
    const session = makeSession('a1', 'ws-1', {
      status: 'responding',
      isStreaming: true,
      isProcessing: true,
    });
    let state = agentSessionReducer(initialState, upsertSession(session));

    state = agentSessionReducer(
      state,
      chatInitialized('a1', {
        isStreaming: true,
        lastAttemptedMessage: null,
      }),
    );

    // isStreaming stays true — it was already true from chatSendStarted/upsertSession
    expect(state.byAgentId['a1'].isStreaming).toBe(true);
    expect(state.byAgentId['a1'].isProcessing).toBe(true);
  });

  it('chatInitialized with isStreaming=false clears streaming flags', () => {
    // When the saga determines the agent is NOT streaming,
    // chatInitialized propagates the clear.
    const session = makeSession('a1', 'ws-1', {
      status: 'idle',
      isStreaming: true,
      isProcessing: true,
    });
    let state = agentSessionReducer(initialState, upsertSession(session));

    state = agentSessionReducer(
      state,
      chatInitialized('a1', {
        isStreaming: false,
        lastAttemptedMessage: null,
      }),
    );

    expect(state.byAgentId['a1'].isStreaming).toBe(false);
    expect(state.byAgentId['a1'].isProcessing).toBe(false);
  });

  it('upsertSession does not re-introduce isStreaming=true on authoritatively idle session', () => {
    // Simulate: agent:idle clears flags, then saga dispatches upsertSession with stale data
    // Step 1: Start streaming
    let state = agentSessionReducer(initialState, chatSendStarted('a1', 'ws-1'));
    expect(state.byAgentId['a1'].isStreaming).toBe(true);

    // Step 2: agent:idle clears streaming
    state = agentSessionReducer(
      state,
      eventReceived('ws-1', {
        id: 'evt-1',
        type: 'agent:idle',
        timestamp: '2024-01-01T00:00:00.000Z',
        workspaceId: 'ws-1',
        data: {
          agentId: 'a1',
          status: 'idle',
          isStreaming: false,
          isProcessing: false,
          isResponding: false,
          stopReason: 'end_turn',
        },
      } as any),
    );
    expect(state.byAgentId['a1'].isStreaming).toBe(false);

    // Step 3: Saga dispatches upsertSession with stale isStreaming=true
    const staleSession = makeSession('a1', 'ws-1', {
      status: 'idle',
      isStreaming: true,
      isProcessing: true,
      stopReason: 'end_turn',
    });
    state = agentSessionReducer(state, upsertSession(staleSession));

    // isStreaming must remain false — upsertSession guard preserves idle cleanup
    expect(state.byAgentId['a1'].isStreaming).toBe(false);
    expect(state.byAgentId['a1'].isProcessing).toBe(false);
  });
});

// ============================================================================
// Content-hash helper tests
// ============================================================================

describe('computeMessageContentHash', () => {
  it('produces the same hash for identical text-block messages regardless of ID', () => {
    const a: AgentMessage = {
      id: 'local-uuid-1',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'text', text: 'Hello world' }],
    };
    const b: AgentMessage = {
      id: 'msg_backend-uuid-1',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:05.000Z',
      contentBlocks: [{ type: 'text', text: 'Hello world' }],
    };
    expect(computeMessageContentHash(a)).toBe(computeMessageContentHash(b));
  });

  it('produces different hashes for different roles', () => {
    const a: AgentMessage = {
      id: 'a',
      role: 'user',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'text', text: 'Hello' }],
    };
    const b: AgentMessage = {
      id: 'b',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'text', text: 'Hello' }],
    };
    expect(computeMessageContentHash(a)).not.toBe(computeMessageContentHash(b));
  });

  it('produces different hashes for different content', () => {
    const a: AgentMessage = {
      id: 'a',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'text', text: 'Hello' }],
    };
    const b: AgentMessage = {
      id: 'b',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'text', text: 'Goodbye' }],
    };
    expect(computeMessageContentHash(a)).not.toBe(computeMessageContentHash(b));
  });

  it('handles tool_use blocks deterministically', () => {
    const msg: AgentMessage = {
      id: 'x',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'tool_use', name: 'read_file', input: { path: 'foo.ts' } }],
    };
    const hash1 = computeMessageContentHash(msg);
    const hash2 = computeMessageContentHash({ ...msg, id: 'y' });
    expect(hash1).toBe(hash2);
  });

  it('returns null for messages with no contentBlocks', () => {
    const msg: AgentMessage = { id: 'x', role: 'assistant', timestamp: '2024-01-01T00:00:00.000Z' };
    const hash = computeMessageContentHash(msg);
    expect(hash).toBeNull();
  });
});

describe('computeMessageContentHash — media blocks', () => {
  it('produces a non-null hash for image-only messages', () => {
    const msg: AgentMessage = {
      id: 'img1',
      role: 'user',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'image', data: 'base64data', mimeType: 'image/png' }],
    };
    expect(computeMessageContentHash(msg)).not.toBeNull();
  });

  it('produces a non-null hash for audio-only messages', () => {
    const msg: AgentMessage = {
      id: 'aud1',
      role: 'user',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [
        { type: 'audio', data: 'audiodata', mimeType: 'audio/mp3', transcript: 'hello' },
      ],
    };
    expect(computeMessageContentHash(msg)).not.toBeNull();
  });

  it('produces a non-null hash for file-only messages', () => {
    const msg: AgentMessage = {
      id: 'file1',
      role: 'user',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [
        { type: 'file', attachmentId: 'att-1', mimeType: 'text/plain', fileName: 'readme.txt' },
      ],
    };
    expect(computeMessageContentHash(msg)).not.toBeNull();
  });

  it('produces the same hash for two logically-equal image messages', () => {
    const a: AgentMessage = {
      id: 'local-uuid',
      role: 'user',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'image', data: 'base64data', mimeType: 'image/png' }],
    };
    const b: AgentMessage = {
      id: 'msg_backend',
      role: 'user',
      timestamp: '2024-01-01T00:00:01.000Z',
      contentBlocks: [{ type: 'image', data: 'base64data', mimeType: 'image/png' }],
    };
    expect(computeMessageContentHash(a)).toBe(computeMessageContentHash(b));
  });

  it('produces the same hash for two logically-equal audio messages', () => {
    const a: AgentMessage = {
      id: 'a1',
      role: 'user',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [
        { type: 'audio', data: 'audiodata', mimeType: 'audio/mp3', transcript: 'hi' },
      ],
    };
    const b: AgentMessage = {
      id: 'b1',
      role: 'user',
      timestamp: '2024-01-01T00:00:01.000Z',
      contentBlocks: [
        { type: 'audio', data: 'audiodata', mimeType: 'audio/mp3', transcript: 'hi' },
      ],
    };
    expect(computeMessageContentHash(a)).toBe(computeMessageContentHash(b));
  });

  it('produces the same hash for two logically-equal file messages', () => {
    const a: AgentMessage = {
      id: 'a1',
      role: 'user',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [
        { type: 'file', attachmentId: 'att-1', mimeType: 'text/plain', fileName: 'readme.txt' },
      ],
    };
    const b: AgentMessage = {
      id: 'b1',
      role: 'user',
      timestamp: '2024-01-01T00:00:01.000Z',
      contentBlocks: [
        { type: 'file', attachmentId: 'att-1', mimeType: 'text/plain', fileName: 'readme.txt' },
      ],
    };
    expect(computeMessageContentHash(a)).toBe(computeMessageContentHash(b));
  });

  it('produces different hashes for images whose data differs in length', () => {
    const a: AgentMessage = {
      id: 'a1',
      role: 'user',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'image', data: 'short', mimeType: 'image/png' }],
    };
    const b: AgentMessage = {
      id: 'b1',
      role: 'user',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'image', data: 'much-longer-payload', mimeType: 'image/png' }],
    };
    expect(computeMessageContentHash(a)).not.toBe(computeMessageContentHash(b));
  });

  it('produces different hashes for images whose data differs in bytes but has the same length', () => {
    // A compact payload fingerprint (djb2) is mixed into the hash alongside
    // mime + length so two distinct same-size images do not collide and cause
    // content-match dedup to replace the wrong message.
    const a: AgentMessage = {
      id: 'a1',
      role: 'user',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'image', data: 'AAAA', mimeType: 'image/png' }],
    };
    const b: AgentMessage = {
      id: 'b1',
      role: 'user',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'image', data: 'BBBB', mimeType: 'image/png' }],
    };
    expect(computeMessageContentHash(a)).not.toBe(computeMessageContentHash(b));
  });

  it('produces identical hashes for images whose data is byte-identical', () => {
    const a: AgentMessage = {
      id: 'a1',
      role: 'user',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'image', data: 'AAAA', mimeType: 'image/png' }],
    };
    const b: AgentMessage = {
      id: 'b1',
      role: 'user',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'image', data: 'AAAA', mimeType: 'image/png' }],
    };
    expect(computeMessageContentHash(a)).toBe(computeMessageContentHash(b));
  });

  it('produces different hashes for audio blocks whose data differs in bytes but has the same length', () => {
    const a: AgentMessage = {
      id: 'a1',
      role: 'user',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'audio', data: 'AAAA', mimeType: 'audio/wav' }],
    };
    const b: AgentMessage = {
      id: 'b1',
      role: 'user',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'audio', data: 'BBBB', mimeType: 'audio/wav' }],
    };
    expect(computeMessageContentHash(a)).not.toBe(computeMessageContentHash(b));
  });

  it('produces different hashes for file blocks referencing different attachments with the same name', () => {
    const a: AgentMessage = {
      id: 'a1',
      role: 'user',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [
        { type: 'file', attachmentId: 'att-a', mimeType: 'application/pdf', fileName: 'doc.pdf' },
      ],
    };
    const b: AgentMessage = {
      id: 'b1',
      role: 'user',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [
        { type: 'file', attachmentId: 'att-b', mimeType: 'application/pdf', fileName: 'doc.pdf' },
      ],
    };
    expect(computeMessageContentHash(a)).not.toBe(computeMessageContentHash(b));
  });

  // ---------------------------------------------------------------------
  // Bounded-cost hash for large media payloads
  // ---------------------------------------------------------------------

  // Helper: build a deterministic base64-ish payload of exact `len` with a
  // configurable `marker` at a specific offset so we can vary a single byte.
  function makePayload(len: number, marker: string, markerOffset: number): string {
    const base = 'A'.repeat(len);
    if (markerOffset >= len) return base;
    return base.slice(0, markerOffset) + marker + base.slice(markerOffset + marker.length);
  }

  it('distinguishes large same-length payloads that differ near the start', () => {
    const LEN = 2_000_000; // ~2 MB base64
    const a: AgentMessage = {
      id: 'a',
      role: 'user',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'image', data: makePayload(LEN, 'X', 10), mimeType: 'image/png' }],
    };
    const b: AgentMessage = {
      id: 'b',
      role: 'user',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'image', data: makePayload(LEN, 'Y', 10), mimeType: 'image/png' }],
    };
    expect(computeMessageContentHash(a)).not.toBe(computeMessageContentHash(b));
  });

  it('distinguishes large same-length payloads that differ near the end', () => {
    const LEN = 2_000_000;
    const a: AgentMessage = {
      id: 'a',
      role: 'user',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [
        { type: 'image', data: makePayload(LEN, 'X', LEN - 20), mimeType: 'image/png' },
      ],
    };
    const b: AgentMessage = {
      id: 'b',
      role: 'user',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [
        { type: 'image', data: makePayload(LEN, 'Y', LEN - 20), mimeType: 'image/png' },
      ],
    };
    expect(computeMessageContentHash(a)).not.toBe(computeMessageContentHash(b));
  });

  it('distinguishes large same-length payloads that differ across the interior region', () => {
    // Sampling is intentionally not byte-perfect: a single-byte change at an
    // arbitrary interior offset may or may not land on a sampled position.
    // What matters for real-world dedup is that distinct attachments — which
    // diverge across most of their body — are always distinguished.  Here
    // both payloads share identical head/tail but differ at *every* interior
    // character, guaranteeing divergence at every strided interior sample.
    const LEN = 1_000_000;
    const EDGE = 128;
    const head = 'A'.repeat(EDGE);
    const tail = 'A'.repeat(EDGE);
    const aInterior = 'X'.repeat(LEN - 2 * EDGE);
    const bInterior = 'Y'.repeat(LEN - 2 * EDGE);
    const a: AgentMessage = {
      id: 'a',
      role: 'user',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'audio', data: head + aInterior + tail, mimeType: 'audio/wav' }],
    };
    const b: AgentMessage = {
      id: 'b',
      role: 'user',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'audio', data: head + bInterior + tail, mimeType: 'audio/wav' }],
    };
    expect(computeMessageContentHash(a)).not.toBe(computeMessageContentHash(b));
  });

  it('produces a deterministic hash for multi-MB payloads (reducer-safe)', () => {
    // Sampling is O(1) in payload size by construction; a correctness check
    // (same input hashes to the same value, back-to-back) is deterministic
    // and CI-safe.  Timing assertions would be flaky across hardware.
    const LEN = 5_000_000;
    const data = 'A'.repeat(LEN);
    const msg: AgentMessage = {
      id: 'big',
      role: 'user',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [
        { type: 'file', data, mimeType: 'application/octet-stream', fileName: 'blob.bin' },
      ],
    };
    const h1 = computeMessageContentHash(msg);
    const h2 = computeMessageContentHash(msg);
    expect(h1).not.toBeNull();
    expect(h1).toBe(h2);
  });

  it('produces the same hash for tool_use blocks whose input has different key order', () => {
    const a: AgentMessage = {
      id: 'a1',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [
        {
          type: 'tool_use',
          name: 'search',
          input: { query: 'hi', limit: 10, nested: { a: 1, b: 2 } },
        },
      ],
    };
    const b: AgentMessage = {
      id: 'b1',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [
        {
          type: 'tool_use',
          name: 'search',
          input: { nested: { b: 2, a: 1 }, limit: 10, query: 'hi' },
        },
      ],
    };
    expect(computeMessageContentHash(a)).toBe(computeMessageContentHash(b));
  });

  it('produces the same hash for tool_result blocks whose output has different key order', () => {
    const a: AgentMessage = {
      id: 'a1',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [
        { type: 'tool_result', tool_use_id: 't1', output: { ok: true, items: [{ x: 1, y: 2 }] } },
      ],
    };
    const b: AgentMessage = {
      id: 'b1',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [
        { type: 'tool_result', tool_use_id: 't1', output: { items: [{ y: 2, x: 1 }], ok: true } },
      ],
    };
    expect(computeMessageContentHash(a)).toBe(computeMessageContentHash(b));
  });

  it('treats undefined object values as absent when hashing tool blocks', () => {
    // stableStringify must match JSON.stringify's treatment of undefined — keys
    // with undefined values should be dropped rather than emitted as `...:undefined`
    // which would produce non-canonical output and break dedup across producers
    // that omit vs. include optional fields.
    const a: AgentMessage = {
      id: 'a1',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [
        { type: 'tool_use', name: 'search', input: { query: 'hi', extra: undefined } },
      ],
    };
    const b: AgentMessage = {
      id: 'b1',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'tool_use', name: 'search', input: { query: 'hi' } }],
    };
    expect(computeMessageContentHash(a)).toBe(computeMessageContentHash(b));
  });
});

describe('MAX_MESSAGES_PER_AGENT shared transcript cap', () => {
  it('is 200 — the prune cap the transcript pagers (chat-read-service, chat-read-saga) import as their fetch bound', () => {
    expect(MAX_MESSAGES_PER_AGENT).toBe(200);
  });
});

describe('pruneMessages sorts before pruning (prune-after-sort)', () => {
  it('keeps newest messages by timestamp when input exceeds prune limit and is out-of-order', () => {
    // Create cap+2 messages. The first 2 (by array position) have the NEWEST timestamps,
    // and the remaining cap have older timestamps. With the old sort(prune(dedup(...)))
    // order, prune would run first on the unsorted list and drop the last 2 by array
    // position (which are actually old messages — correct by accident in-order, but
    // wrong when out-of-order). With the fix prune(sort(dedup(...))), sort runs first,
    // then prune drops the oldest by timestamp.
    const messages: AgentMessage[] = [];
    // Two newest messages placed first in the array (out of order)
    messages.push(makeUniqueMessage('newest-1', 'user', '2025-12-31T23:59:58.000Z'));
    messages.push(makeUniqueMessage('newest-2', 'user', '2025-12-31T23:59:59.000Z'));
    // MAX_MESSAGES_PER_AGENT older messages
    for (let i = 0; i < MAX_MESSAGES_PER_AGENT; i++) {
      const ts = `2024-01-01T${String(Math.floor(i / 3600)).padStart(2, '0')}:${String(Math.floor((i % 3600) / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z`;
      messages.push(makeUniqueMessage(`old-${i}`, 'user', ts));
    }
    // Total: cap+2 messages, exceeds MAX_MESSAGES_PER_AGENT

    const session = makeSession('a1', 'ws-1', { messages });
    const state = agentSessionReducer(initialState, upsertSession(session));
    const result = getMsgs(state, 'a1');

    expect(result).toHaveLength(MAX_MESSAGES_PER_AGENT);
    // The two newest messages MUST survive (they should be at the end after sort+prune)
    const ids = result.map((m) => m.id);
    expect(ids).toContain('newest-1');
    expect(ids).toContain('newest-2');
    // The two oldest messages (old-0 and old-1) should have been pruned
    expect(ids).not.toContain('old-0');
    expect(ids).not.toContain('old-1');
  });
});

describe('hasCanonicalId', () => {
  it('returns true for msg_-prefixed IDs', () => {
    expect(hasCanonicalId('msg_abc-123')).toBe(true);
  });
  it('returns true for server-minted user-msg- IDs (PROTOCOL §5.5)', () => {
    expect(hasCanonicalId('user-msg-abc-123')).toBe(true);
  });
  it('returns false for plain UUIDs', () => {
    expect(hasCanonicalId('abc-123-def')).toBe(false);
  });
});

describe('isTimestampClose', () => {
  it('returns true when timestamps are within tolerance', () => {
    expect(isTimestampClose('2024-01-01T00:00:00.000Z', '2024-01-01T00:00:05.000Z')).toBe(true);
  });
  it('returns false when timestamps are far apart', () => {
    expect(isTimestampClose('2024-01-01T00:00:00.000Z', '2024-01-01T01:00:00.000Z')).toBe(false);
  });
  it('returns false when first timestamp is undefined (fail-closed)', () => {
    expect(isTimestampClose(undefined, '2024-01-01T00:00:00.000Z', 30_000)).toBe(false);
  });
  it('returns false when second timestamp is undefined (fail-closed)', () => {
    expect(isTimestampClose('2024-01-01T00:00:00.000Z', undefined, 30_000)).toBe(false);
  });
  it('returns false when a timestamp is unparseable (fail-closed)', () => {
    expect(isTimestampClose('garbage-string', '2024-01-01T00:00:00.000Z', 30_000)).toBe(false);
  });
  it('returns true for close timestamps (sanity regression)', () => {
    expect(isTimestampClose('2026-04-15T10:00:00Z', '2026-04-15T10:00:05Z', 30_000)).toBe(true);
  });
  it('returns false for timestamps outside tolerance (out of range)', () => {
    expect(isTimestampClose('2026-04-15T10:00:00Z', '2026-04-15T11:00:00Z', 30_000)).toBe(false);
  });
});

// ============================================================================
// Shared logical dedup applies in reducer insert/replace paths
// ============================================================================

describe('addMessage with shared logical dedup', () => {
  function makeContentMessage(
    id: string,
    role: 'user' | 'assistant',
    text: string,
    ts: string = '2024-01-01T00:00:00.000Z',
  ): AgentMessage {
    return {
      id,
      role,
      timestamp: ts,
      contentBlocks: [{ type: 'text', text }],
    };
  }

  it('collapses local-UUID into incoming msg_* when content matches', () => {
    const localMsg = makeContentMessage('local-uuid', 'assistant', 'Hello world');
    let state = agentSessionReducer(
      initialState,
      upsertSession(makeSession('a1', 'ws-1', { messages: [localMsg] })),
    );
    const backendMsg = makeContentMessage(
      'msg_backend',
      'assistant',
      'Hello world',
      '2024-01-01T00:00:02.000Z',
    );
    state = agentSessionReducer(state, addMessage('a1', backendMsg));
    expect(getMsgs(state, 'a1').map((m) => m.id)).toEqual(['msg_backend']);
  });

  it('collapses local-UUID into incoming msg_* when explicit turnNumber matches', () => {
    const localMsg = {
      ...makeContentMessage('local-uuid', 'assistant', 'Hello world'),
      turnNumber: 2,
    };
    let state = agentSessionReducer(
      initialState,
      upsertSession(makeSession('a1', 'ws-1', { messages: [localMsg] })),
    );
    const backendMsg = {
      ...makeContentMessage('msg_backend', 'assistant', 'Hello world', '2024-01-01T00:00:02.000Z'),
      turnNumber: 2,
    };
    state = agentSessionReducer(state, addMessage('a1', backendMsg));
    expect(getMsgs(state, 'a1').map((m) => m.id)).toEqual(['msg_backend']);
  });

  it('keeps local-UUID and canonical assistant messages when explicit turnNumbers differ', () => {
    const localMsg = {
      ...makeContentMessage('local-uuid', 'assistant', 'Hello world'),
      turnNumber: 1,
    };
    let state = agentSessionReducer(
      initialState,
      upsertSession(makeSession('a1', 'ws-1', { messages: [localMsg] })),
    );
    const backendMsg = {
      ...makeContentMessage('msg_backend', 'assistant', 'Hello world', '2024-01-01T00:00:02.000Z'),
      turnNumber: 2,
    };
    state = agentSessionReducer(state, addMessage('a1', backendMsg));
    expect(getMsgs(state, 'a1').map((m) => m.id)).toEqual(['local-uuid', 'msg_backend']);
  });

  it('keeps incoming canonical assistant duplicate when turnNumber is missing', () => {
    const existing: AgentMessage = {
      id: 'msg_existing',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'tool_use', name: 'read_file', input: { path: 'foo.ts' } }],
    };
    const incoming: AgentMessage = {
      id: 'msg_incoming',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:02.000Z',
      contentBlocks: [{ type: 'tool_use', name: 'read_file', input: { path: 'foo.ts' } }],
    };
    let state = agentSessionReducer(
      initialState,
      upsertSession(makeSession('a1', 'ws-1', { messages: [existing] })),
    );
    state = agentSessionReducer(state, addMessage('a1', incoming));
    expect(getMsgs(state, 'a1').map((m) => m.id)).toEqual(['msg_existing', 'msg_incoming']);
  });

  it('collapses same-turn assistant duplicates when appMessageIds differ', () => {
    const existing: AgentMessage = {
      id: 'msg_existing',
      appMessageId: 'app_msg_existing',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:00.000Z',
      turnNumber: 2,
      contentBlocks: [{ type: 'text', text: 'Repeated answer' }],
    };
    const incoming: AgentMessage = {
      id: 'msg_incoming',
      appMessageId: 'app_msg_incoming',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:02.000Z',
      turnNumber: 2,
      contentBlocks: [{ type: 'text', text: 'Repeated answer' }],
    };
    let state = agentSessionReducer(
      initialState,
      upsertSession(makeSession('a1', 'ws-1', { messages: [existing] })),
    );
    state = agentSessionReducer(state, addMessage('a1', incoming));
    expect(getMsgs(state, 'a1').map((m) => m.id)).toEqual(['msg_incoming']);
  });

  it('keeps ACP accumulated assistant messages with distinct appMessageIds when turnNumber is missing', () => {
    const existing = makeAcpAccumulatedAssistantMessage(
      'msg_existing_acp',
      'app_msg_existing_acp',
      '2024-01-01T00:00:00.000Z',
      { source: 'streaming-snapshot' },
    );
    const finalMessage = makeAcpAccumulatedAssistantMessage(
      'msg_final_acp',
      'app_msg_final_acp',
      '2024-01-01T00:00:02.000Z',
      { stopReason: 'end_turn', model: 'gpt-test' },
    );
    let state = agentSessionReducer(
      initialState,
      upsertSession(makeSession('a1', 'ws-1', { messages: [existing] })),
    );
    state = agentSessionReducer(state, addMessage('a1', finalMessage));

    const messages = getMsgs(state, 'a1');
    expect(messages.map((m) => m.id)).toEqual(['msg_existing_acp', 'msg_final_acp']);
  });

  it('collapses stale streaming placeholder and finalized assistant message when appMessageIds differ', () => {
    const placeholder = {
      ...makeContentMessage('msg_streaming', 'assistant', 'Repeated answer'),
      appMessageId: 'app_msg_streaming',
      isStreaming: true,
    };
    let state = agentSessionReducer(
      initialState,
      upsertSession(makeSession('a1', 'ws-1', { messages: [placeholder], isStreaming: true })),
    );

    const finalMessage = {
      ...makeContentMessage(
        'msg_final',
        'assistant',
        'Repeated answer',
        '2024-01-01T00:00:02.000Z',
      ),
      appMessageId: 'app_msg_final',
      isStreaming: false,
    };
    state = agentSessionReducer(state, addMessage('a1', finalMessage));

    const messages = getMsgs(state, 'a1');
    expect(messages.map((m) => m.id)).toEqual(['msg_final']);
  });

  it('merges final-final assistant replies via content fallback when exactly one message has appMessageId', () => {
    const existing = makeContentMessage('local-uuid', 'assistant', 'Hello world');
    const incoming = {
      ...makeContentMessage('msg_backend', 'assistant', 'Hello world', '2024-01-01T00:00:02.000Z'),
      appMessageId: 'app_msg_incoming',
    };
    let state = agentSessionReducer(
      initialState,
      upsertSession(makeSession('a1', 'ws-1', { messages: [existing] })),
    );
    state = agentSessionReducer(state, addMessage('a1', incoming));
    expect(getMsgs(state, 'a1')).toMatchObject([
      { id: 'msg_backend', appMessageId: 'app_msg_incoming' },
    ]);
  });

  it('keeps close-timestamp canonical assistant messages from different turns', () => {
    const existing: AgentMessage = {
      id: 'msg_existing',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:00.000Z',
      turnNumber: 1,
      contentBlocks: [{ type: 'text', text: 'Repeated answer' }],
    };
    const incoming: AgentMessage = {
      id: 'msg_incoming',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:02.000Z',
      turnNumber: 2,
      contentBlocks: [{ type: 'text', text: 'Repeated answer' }],
    };
    let state = agentSessionReducer(
      initialState,
      upsertSession(makeSession('a1', 'ws-1', { messages: [existing] })),
    );
    state = agentSessionReducer(state, addMessage('a1', incoming));
    expect(getMsgs(state, 'a1')).toHaveLength(2);
  });

  it('collapses a same-turn canonical duplicate after preserving a different-turn repeat', () => {
    const turnOne: AgentMessage = {
      id: 'msg_turn_one',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:00.000Z',
      turnNumber: 1,
      contentBlocks: [{ type: 'text', text: 'Repeated answer' }],
    };
    const turnTwo: AgentMessage = {
      id: 'msg_turn_two',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:01.000Z',
      turnNumber: 2,
      contentBlocks: [{ type: 'text', text: 'Repeated answer' }],
    };
    const turnTwoDuplicate: AgentMessage = {
      id: 'msg_turn_two_duplicate',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:02.000Z',
      turnNumber: 2,
      contentBlocks: [{ type: 'text', text: 'Repeated answer' }],
    };
    let state = agentSessionReducer(
      initialState,
      upsertSession(makeSession('a1', 'ws-1', { messages: [turnOne, turnTwo] })),
    );
    state = agentSessionReducer(state, addMessage('a1', turnTwoDuplicate));
    expect(getMsgs(state, 'a1').map((m) => m.id)).toEqual(['msg_turn_one', 'msg_turn_two']);
  });

  it('does not replace when content differs', () => {
    const localMsg = makeContentMessage('local-uuid', 'assistant', 'Hello world');
    let state = agentSessionReducer(
      initialState,
      upsertSession(makeSession('a1', 'ws-1', { messages: [localMsg] })),
    );
    const backendMsg = makeContentMessage(
      'msg_backend',
      'assistant',
      'Goodbye world',
      '2024-01-01T00:00:02.000Z',
    );
    state = agentSessionReducer(state, addMessage('a1', backendMsg));
    // Should have 2 messages (no match)
    expect(getMsgs(state, 'a1')).toHaveLength(2);
  });

  it('does not replace when roles differ', () => {
    const localMsg = makeContentMessage('local-uuid', 'user', 'Hello world');
    let state = agentSessionReducer(
      initialState,
      upsertSession(makeSession('a1', 'ws-1', { messages: [localMsg] })),
    );
    const backendMsg = makeContentMessage(
      'msg_backend',
      'assistant',
      'Hello world',
      '2024-01-01T00:00:02.000Z',
    );
    state = agentSessionReducer(state, addMessage('a1', backendMsg));
    expect(getMsgs(state, 'a1')).toHaveLength(2);
  });

  it('does not replace when timestamps are far apart', () => {
    const localMsg = makeContentMessage(
      'local-uuid',
      'assistant',
      'Hello world',
      '2024-01-01T00:00:00.000Z',
    );
    let state = agentSessionReducer(
      initialState,
      upsertSession(makeSession('a1', 'ws-1', { messages: [localMsg] })),
    );
    const backendMsg = makeContentMessage(
      'msg_backend',
      'assistant',
      'Hello world',
      '2024-01-01T01:00:00.000Z',
    );
    state = agentSessionReducer(state, addMessage('a1', backendMsg));
    expect(getMsgs(state, 'a1')).toHaveLength(2);
  });

  it('does not replace when incoming ID is not canonical', () => {
    const localMsg = makeContentMessage('local-uuid-1', 'assistant', 'Hello world');
    let state = agentSessionReducer(
      initialState,
      upsertSession(makeSession('a1', 'ws-1', { messages: [localMsg] })),
    );
    const otherMsg = makeContentMessage(
      'local-uuid-2',
      'assistant',
      'Hello world',
      '2024-01-01T00:00:02.000Z',
    );
    state = agentSessionReducer(state, addMessage('a1', otherMsg));
    // Both should remain since the incoming ID isn't canonical
    expect(getMsgs(state, 'a1')).toHaveLength(2);
  });
});

describe('replaceMessageById', () => {
  it('replaces a message in-place preserving array position', () => {
    const msgA: AgentMessage = {
      id: 'msg_a',
      role: 'user',
      timestamp: '2024-01-01T00:00:10.000Z',
      contentBlocks: [{ type: 'text', text: 'First' }],
    };
    const localB: AgentMessage = {
      id: 'local-uuid-b',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:20.000Z',
      contentBlocks: [{ type: 'text', text: 'Middle' }],
    };
    const msgC: AgentMessage = {
      id: 'msg_c',
      role: 'user',
      timestamp: '2024-01-01T00:00:30.000Z',
      contentBlocks: [{ type: 'text', text: 'Third' }],
    };
    let state = agentSessionReducer(
      initialState,
      upsertSession(makeSession('a1', 'ws-1', { messages: [msgA, localB, msgC] })),
    );
    const canonicalB: AgentMessage = {
      id: 'msg_b_canonical',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:20.000Z',
      contentBlocks: [{ type: 'text', text: 'Middle' }],
    };
    state = agentSessionReducer(state, replaceMessageById('a1', 'local-uuid-b', canonicalB));
    const msgs = getMsgs(state, 'a1');
    expect(msgs).toHaveLength(3);
    expect(msgs[0].id).toBe('msg_a');
    expect(msgs[1].id).toBe('msg_b_canonical');
    expect(msgs[2].id).toBe('msg_c');
  });

  it('is a no-op when oldId is not found', () => {
    const msg: AgentMessage = {
      id: 'msg_a',
      role: 'user',
      timestamp: '2024-01-01T00:00:10.000Z',
      contentBlocks: [{ type: 'text', text: 'Hello' }],
    };
    let state = agentSessionReducer(
      initialState,
      upsertSession(makeSession('a1', 'ws-1', { messages: [msg] })),
    );
    const replacement: AgentMessage = {
      id: 'msg_new',
      role: 'user',
      timestamp: '2024-01-01T00:00:10.000Z',
      contentBlocks: [{ type: 'text', text: 'Hello' }],
    };
    const before = state;
    state = agentSessionReducer(state, replaceMessageById('a1', 'nonexistent-id', replacement));
    expect(state).toBe(before);
  });

  it('preserves position even when new timestamp would sort to end', () => {
    const m1: AgentMessage = {
      id: 'msg_m1',
      role: 'user',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'text', text: 'First' }],
    };
    const m2: AgentMessage = {
      id: 'msg_m2',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:10.000Z',
      contentBlocks: [{ type: 'text', text: 'Second' }],
    };
    const m3: AgentMessage = {
      id: 'msg_m3',
      role: 'user',
      timestamp: '2024-01-01T00:00:20.000Z',
      contentBlocks: [{ type: 'text', text: 'Third' }],
    };
    let state = agentSessionReducer(
      initialState,
      upsertSession(makeSession('a1', 'ws-1', { messages: [m1, m2, m3] })),
    );
    const newMsg: AgentMessage = {
      id: 'msg_new',
      role: 'assistant',
      timestamp: '2024-01-01T00:01:40.000Z',
      contentBlocks: [{ type: 'text', text: 'Second' }],
    };
    state = agentSessionReducer(state, replaceMessageById('a1', 'msg_m2', newMsg));
    const msgs = getMsgs(state, 'a1');
    expect(msgs).toHaveLength(3);
    expect(msgs[0].id).toBe('msg_m1');
    expect(msgs[1].id).toBe('msg_new');
    expect(msgs[2].id).toBe('msg_m3');
  });

  it('drops a stale duplicate when the replacement ID already exists elsewhere', () => {
    const local: AgentMessage = {
      id: 'local-uuid',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:10.000Z',
      contentBlocks: [{ type: 'text', text: 'Reply' }],
    };
    const canonicalAlreadyThere: AgentMessage = {
      id: 'msg_canonical',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:11.000Z',
      contentBlocks: [{ type: 'text', text: 'Reply' }],
    };
    let state = agentSessionReducer(
      initialState,
      upsertSession(makeSession('a1', 'ws-1', { messages: [local, canonicalAlreadyThere] })),
    );
    state = agentSessionReducer(
      state,
      replaceMessageById('a1', 'local-uuid', canonicalAlreadyThere),
    );
    const msgs = getMsgs(state, 'a1');
    expect(msgs).toHaveLength(1);
    expect(msgs[0].id).toBe('msg_canonical');
  });

  it('keeps canonical assistant messages with different IDs when turnNumber is missing', () => {
    const local: AgentMessage = {
      id: 'local-uuid',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:10.000Z',
      contentBlocks: [{ type: 'text', text: 'Draft reply' }],
    };
    const existingCanonical: AgentMessage = {
      id: 'msg_existing',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:11.000Z',
      contentBlocks: [{ type: 'text', text: 'Final reply' }],
    };
    const replacement: AgentMessage = {
      id: 'msg_replacement',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:12.000Z',
      contentBlocks: [{ type: 'text', text: 'Final reply' }],
    };
    let state = agentSessionReducer(
      initialState,
      upsertSession(makeSession('a1', 'ws-1', { messages: [local, existingCanonical] })),
    );
    state = agentSessionReducer(state, replaceMessageById('a1', 'local-uuid', replacement));
    const msgs = getMsgs(state, 'a1');
    expect(msgs.map((m) => m.id)).toEqual(['msg_replacement', 'msg_existing']);
  });
});

describe('upsertSession with shared logical dedup', () => {
  it('deduplicates content-duplicate messages on upsert', () => {
    const localMsg: AgentMessage = {
      id: 'local-uuid',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'text', text: 'Duplicate content' }],
    };
    const canonicalMsg: AgentMessage = {
      id: 'msg_canonical',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:02.000Z',
      contentBlocks: [{ type: 'text', text: 'Duplicate content' }],
    };
    const session = makeSession('a1', 'ws-1', { messages: [localMsg, canonicalMsg] });
    const state = agentSessionReducer(initialState, upsertSession(session));
    expect(getMsgs(state, 'a1').map((m) => m.id)).toEqual(['msg_canonical']);
  });

  it('uses legacy content fallback when both appMessageIds are missing', () => {
    const localMsg: AgentMessage = {
      id: 'local-uuid',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'text', text: 'Legacy duplicate content' }],
    };
    const canonicalMsg: AgentMessage = {
      id: 'msg_canonical',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:02.000Z',
      contentBlocks: [{ type: 'text', text: 'Legacy duplicate content' }],
    };
    const state = agentSessionReducer(
      initialState,
      upsertSession(makeSession('a1', 'ws-1', { messages: [localMsg, canonicalMsg] })),
    );
    expect(getMsgs(state, 'a1').map((m) => m.id)).toEqual(['msg_canonical']);
  });

  it('merges final-final assistant replies with exactly one appMessageId on upsert via content fallback', () => {
    const localMsg: AgentMessage = {
      id: 'local-uuid',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'text', text: 'Duplicate content' }],
    };
    const canonicalMsg: AgentMessage = {
      id: 'msg_canonical',
      appMessageId: 'app_msg_canonical',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:02.000Z',
      contentBlocks: [{ type: 'text', text: 'Duplicate content' }],
    };
    const session = makeSession('a1', 'ws-1', { messages: [localMsg, canonicalMsg] });
    const state = agentSessionReducer(initialState, upsertSession(session));
    expect(getMsgs(state, 'a1')).toMatchObject([
      { id: 'msg_canonical', appMessageId: 'app_msg_canonical' },
    ]);
  });

  it('deduplicates stale streaming placeholder with finalized message on upsert when appMessageIds differ', () => {
    const placeholder: AgentMessage = {
      id: 'msg_streaming',
      appMessageId: 'app_msg_streaming',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:00.000Z',
      isStreaming: true,
      contentBlocks: [{ type: 'text', text: 'Finalized content' }],
    };
    const finalMessage: AgentMessage = {
      id: 'msg_final',
      appMessageId: 'app_msg_final',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:02.000Z',
      isStreaming: false,
      contentBlocks: [{ type: 'text', text: 'Finalized content' }],
    };
    const state = agentSessionReducer(
      initialState,
      upsertSession(makeSession('a1', 'ws-1', { messages: [placeholder, finalMessage] })),
    );

    const messages = getMsgs(state, 'a1');
    expect(messages.map((m) => m.id)).toEqual(['msg_final']);
  });

  it('keeps ACP accumulated assistant messages with distinct appMessageIds on upsert when turnNumber is missing', () => {
    const firstCanonical = makeAcpAccumulatedAssistantMessage(
      'msg_first_acp',
      'app_msg_first_acp',
      '2024-01-01T00:00:00.000Z',
      { source: 'streaming-snapshot' },
    );
    const secondCanonical = makeAcpAccumulatedAssistantMessage(
      'msg_second_acp',
      'app_msg_second_acp',
      '2024-01-01T00:00:02.000Z',
      { stopReason: 'end_turn' },
    );
    const session = makeSession('a1', 'ws-1', { messages: [firstCanonical, secondCanonical] });
    const state = agentSessionReducer(initialState, upsertSession(session));
    expect(getMsgs(state, 'a1').map((m) => m.id)).toEqual(['msg_first_acp', 'msg_second_acp']);
  });

  it('keeps local-UUID and canonical messages on upsert when explicit turnNumbers differ', () => {
    const localMsg: AgentMessage = {
      id: 'local-uuid',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:00.000Z',
      turnNumber: 1,
      contentBlocks: [{ type: 'text', text: 'Duplicate content' }],
    };
    const canonicalMsg: AgentMessage = {
      id: 'msg_canonical',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:02.000Z',
      turnNumber: 2,
      contentBlocks: [{ type: 'text', text: 'Duplicate content' }],
    };
    const session = makeSession('a1', 'ws-1', { messages: [localMsg, canonicalMsg] });
    const state = agentSessionReducer(initialState, upsertSession(session));
    expect(getMsgs(state, 'a1').map((m) => m.id)).toEqual(['local-uuid', 'msg_canonical']);
  });

  it('keeps canonical assistant messages with equivalent tool-use blocks on upsert when turnNumber is missing', () => {
    const firstCanonical: AgentMessage = {
      id: 'msg_first',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'tool_use', name: 'search', input: { query: 'hi', limit: 10 } }],
    };
    const duplicateCanonical: AgentMessage = {
      id: 'msg_duplicate',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:02.000Z',
      contentBlocks: [{ type: 'tool_use', name: 'search', input: { limit: 10, query: 'hi' } }],
    };
    const session = makeSession('a1', 'ws-1', { messages: [firstCanonical, duplicateCanonical] });
    const state = agentSessionReducer(initialState, upsertSession(session));
    expect(getMsgs(state, 'a1').map((m) => m.id)).toEqual(['msg_first', 'msg_duplicate']);
  });

  it('keeps repeated canonical assistant messages when timestamps are far apart', () => {
    const firstCanonical: AgentMessage = {
      id: 'msg_first',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'text', text: 'Repeated answer' }],
    };
    const laterCanonical: AgentMessage = {
      id: 'msg_later',
      role: 'assistant',
      timestamp: '2024-01-01T00:01:00.000Z',
      contentBlocks: [{ type: 'text', text: 'Repeated answer' }],
    };
    const session = makeSession('a1', 'ws-1', { messages: [firstCanonical, laterCanonical] });
    const state = agentSessionReducer(initialState, upsertSession(session));
    expect(getMsgs(state, 'a1')).toHaveLength(2);
  });

  it('keeps close-timestamp repeated canonical assistant messages from different turns', () => {
    const firstCanonical: AgentMessage = {
      id: 'msg_first',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:00.000Z',
      turnNumber: 1,
      contentBlocks: [{ type: 'text', text: 'Repeated answer' }],
    };
    const laterCanonical: AgentMessage = {
      id: 'msg_later',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:02.000Z',
      turnNumber: 2,
      contentBlocks: [{ type: 'text', text: 'Repeated answer' }],
    };
    const session = makeSession('a1', 'ws-1', { messages: [firstCanonical, laterCanonical] });
    const state = agentSessionReducer(initialState, upsertSession(session));
    expect(getMsgs(state, 'a1')).toHaveLength(2);
  });

  it('deduplicates same-turn canonical duplicates while preserving a different-turn repeat', () => {
    const turnOne: AgentMessage = {
      id: 'msg_turn_one',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:00.000Z',
      turnNumber: 1,
      contentBlocks: [{ type: 'text', text: 'Repeated answer' }],
    };
    const turnTwo: AgentMessage = {
      id: 'msg_turn_two',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:01.000Z',
      turnNumber: 2,
      contentBlocks: [{ type: 'text', text: 'Repeated answer' }],
    };
    const turnTwoDuplicate: AgentMessage = {
      id: 'msg_turn_two_duplicate',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:02.000Z',
      turnNumber: 2,
      contentBlocks: [{ type: 'text', text: 'Repeated answer' }],
    };
    const session = makeSession('a1', 'ws-1', {
      messages: [turnOne, turnTwo, turnTwoDuplicate],
    });
    const state = agentSessionReducer(initialState, upsertSession(session));
    expect(getMsgs(state, 'a1').map((m) => m.id)).toEqual(['msg_turn_one', 'msg_turn_two']);
  });

  it('keeps both messages when content differs', () => {
    const msg1: AgentMessage = {
      id: 'local-uuid',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'text', text: 'First reply' }],
    };
    const msg2: AgentMessage = {
      id: 'msg_canonical',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:02.000Z',
      contentBlocks: [{ type: 'text', text: 'Second reply' }],
    };
    const session = makeSession('a1', 'ws-1', { messages: [msg1, msg2] });
    const state = agentSessionReducer(initialState, upsertSession(session));
    expect(getMsgs(state, 'a1')).toHaveLength(2);
  });

  it('deduplicates multiple non-canonical duplicates when canonical arrives (localA, localB, canonical)', () => {
    const localA: AgentMessage = {
      id: 'local-uuid-a',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'text', text: 'Duplicate content' }],
    };
    const localB: AgentMessage = {
      id: 'local-uuid-b',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:01.000Z',
      contentBlocks: [{ type: 'text', text: 'Duplicate content' }],
    };
    const canonical: AgentMessage = {
      id: 'msg_canonical',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:02.000Z',
      contentBlocks: [{ type: 'text', text: 'Duplicate content' }],
    };
    const session = makeSession('a1', 'ws-1', { messages: [localA, localB, canonical] });
    const state = agentSessionReducer(initialState, upsertSession(session));
    expect(getMsgs(state, 'a1').map((m) => m.id)).toEqual(['msg_canonical']);
  });

  it('does NOT collapse same-text messages when one has a missing timestamp (fail-closed)', () => {
    const msgA: AgentMessage = {
      id: 'local-uuid-a',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'text', text: 'thanks' }],
    };
    const msgB: AgentMessage = {
      id: 'msg_canonical',
      role: 'assistant',
      timestamp: undefined as unknown as string,
      contentBlocks: [{ type: 'text', text: 'thanks' }],
    };
    const session = makeSession('a1', 'ws-1', { messages: [msgA, msgB] });
    const state = agentSessionReducer(initialState, upsertSession(session));
    // Both must survive — missing timestamp prevents content-hash collapse
    expect(getMsgs(state, 'a1')).toHaveLength(2);
  });

  it('deduplicates multiple non-canonical duplicates when canonical is first (canonical, localA, localB)', () => {
    const canonical: AgentMessage = {
      id: 'msg_canonical',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'text', text: 'Duplicate content' }],
    };
    const localA: AgentMessage = {
      id: 'local-uuid-a',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:01.000Z',
      contentBlocks: [{ type: 'text', text: 'Duplicate content' }],
    };
    const localB: AgentMessage = {
      id: 'local-uuid-b',
      role: 'assistant',
      timestamp: '2024-01-01T00:00:02.000Z',
      contentBlocks: [{ type: 'text', text: 'Duplicate content' }],
    };
    const session = makeSession('a1', 'ws-1', { messages: [canonical, localA, localB] });
    const state = agentSessionReducer(initialState, upsertSession(session));
    expect(getMsgs(state, 'a1').map((m) => m.id)).toEqual(['msg_canonical']);
  });
});

// ===========================================================================
// Part C: Timestamp sort and content dedup on session load
// ===========================================================================

describe('sortMessagesByTimestamp — messages are ordered after upsert', () => {
  it('sorts messages by timestamp ascending on upsertSession', () => {
    const session = makeSession('a1', 'ws-1', {
      messages: [
        makeUniqueMessage('m3', 'user', '2024-01-01T00:00:03.000Z'),
        makeUniqueMessage('m1', 'user', '2024-01-01T00:00:01.000Z'),
        makeUniqueMessage('m2', 'user', '2024-01-01T00:00:02.000Z'),
      ],
    });
    const state = agentSessionReducer(initialState, upsertSession(session));
    const msgs = getMsgs(state, 'a1');
    expect(msgs.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
  });

  it('sorts messages by timestamp ascending on upsertSession', () => {
    const session = makeSession('a1', 'ws-1', {
      messages: [
        makeUniqueMessage('m3', 'user', '2024-01-01T00:00:03.000Z'),
        makeUniqueMessage('m1', 'user', '2024-01-01T00:00:01.000Z'),
        makeUniqueMessage('m2', 'user', '2024-01-01T00:00:02.000Z'),
      ],
    });
    const state = agentSessionReducer(
      initialState,
      upsertSession({
        ...session,
        workspaceId: 'ws-1' as AgentSession['workspaceId'],
      }),
    );
    const msgs = getMsgs(state, 'a1');
    expect(msgs.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
  });

  it('sorts messages by timestamp ascending on replaceMessages', () => {
    let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));
    const messages = [
      makeUniqueMessage('m3', 'user', '2024-01-01T00:00:03.000Z'),
      makeUniqueMessage('m1', 'user', '2024-01-01T00:00:01.000Z'),
      makeUniqueMessage('m2', 'user', '2024-01-01T00:00:02.000Z'),
    ];
    state = agentSessionReducer(state, replaceMessages('a1', messages));
    const msgs = getMsgs(state, 'a1');
    expect(msgs.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
  });

  it('sorts messages by timestamp ascending on bulkUpsertSessions', () => {
    const session = makeSession('a1', 'ws-1', {
      messages: [
        makeUniqueMessage('m3', 'user', '2024-01-01T00:00:03.000Z'),
        makeUniqueMessage('m1', 'user', '2024-01-01T00:00:01.000Z'),
        makeUniqueMessage('m2', 'user', '2024-01-01T00:00:02.000Z'),
      ],
    });
    const state = agentSessionReducer(initialState, bulkUpsertSessions([session]));
    const msgs = getMsgs(state, 'a1');
    expect(msgs.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
  });

  it('preserves order for messages with equal timestamps (stable sort)', () => {
    const session = makeSession('a1', 'ws-1', {
      messages: [
        makeUniqueMessage('m1', 'user', '2024-01-01T00:00:01.000Z'),
        makeUniqueMessage('m2', 'user', '2024-01-01T00:00:01.000Z'),
        makeUniqueMessage('m3', 'user', '2024-01-01T00:00:01.000Z'),
      ],
    });
    const state = agentSessionReducer(initialState, upsertSession(session));
    const msgs = getMsgs(state, 'a1');
    expect(msgs.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
  });

  it('keeps a user reply before a near-simultaneous assistant reply on replaceMessages', () => {
    let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));
    const user = makeUniqueMessage('msg_user', 'user', '2024-01-01T00:00:01.010Z');
    const assistant = makeUniqueMessage('msg_assistant', 'assistant', '2024-01-01T00:00:01.000Z');

    state = agentSessionReducer(state, replaceMessages('a1', [user, assistant]));

    expect(getMsgs(state, 'a1').map((m) => m.id)).toEqual(['msg_user', 'msg_assistant']);
  });

  it('orders an out-of-order orphan assistant append after its user reply', () => {
    const assistant = {
      ...makeUniqueMessage('msg_assistant', 'assistant', '2024-01-01T00:00:01.000Z'),
      isStreaming: true,
      streamingComplete: false,
    };
    const user = makeUniqueMessage('msg_user', 'user', '2024-01-01T00:00:01.010Z');
    let state = agentSessionReducer(
      initialState,
      upsertSession(makeSession('a1', 'ws-1', { messages: [assistant] })),
    );

    state = agentSessionReducer(state, addMessage('a1', user));

    expect(getMsgs(state, 'a1').map((m) => m.id)).toEqual(['msg_user', 'msg_assistant']);
  });

  it('does not move a new user reply above the previous assistant turn', () => {
    const previousUser = makeUniqueMessage('msg_user_1', 'user', '2024-01-01T00:00:01.000Z');
    const previousAssistant = makeUniqueMessage(
      'msg_assistant_1',
      'assistant',
      '2024-01-01T00:00:01.500Z',
    );
    const nextUser = makeUniqueMessage('msg_user_2', 'user', '2024-01-01T00:00:01.510Z');

    const state = agentSessionReducer(
      initialState,
      upsertSession(
        makeSession('a1', 'ws-1', { messages: [previousUser, previousAssistant, nextUser] }),
      ),
    );

    expect(getMsgs(state, 'a1').map((m) => m.id)).toEqual([
      'msg_user_1',
      'msg_assistant_1',
      'msg_user_2',
    ]);
  });
});

describe('fixture regression: agent-b93c1222-corrupted.json', () => {
  // Load the corrupted fixture — it has 6 messages total where 2 are content
  // duplicates of earlier messages with plain-UUID IDs and later timestamps.
  // Reducer load paths now logically deduplicate those messages while sorting by timestamp.
  const fixture = require('../../../../test/fixtures/agent-b93c1222-corrupted.json');

  it('deduplicates content-duplicate messages and sorts by timestamp', () => {
    const session: AgentSession = {
      ...fixture,
      id: fixture.id as any,
      workspaceId: fixture.workspaceId as any,
    };
    const state = agentSessionReducer(initialState, upsertSession(session));
    const msgs = getMsgs(state, fixture.id);

    expect(msgs).toHaveLength(4);

    // Messages should be in timestamp order
    for (let i = 1; i < msgs.length; i++) {
      expect(msgs[i].timestamp >= msgs[i - 1].timestamp).toBe(true);
    }

    expect(msgs.map((m) => m.id)).toEqual([
      'msg_aaa00001',
      'msg_aaa00002',
      'msg_aaa00003',
      'msg_aaa00004',
    ]);
  });

  it('works through bulkUpsertSessions (session-load path)', () => {
    const session: AgentSession = {
      ...fixture,
      id: fixture.id as any,
      workspaceId: fixture.workspaceId as any,
    };
    const state = agentSessionReducer(initialState, bulkUpsertSessions([session]));
    const msgs = getMsgs(state, fixture.id);

    expect(msgs).toHaveLength(4);

    // Verify timestamp order
    for (let i = 1; i < msgs.length; i++) {
      expect(msgs[i].timestamp >= msgs[i - 1].timestamp).toBe(true);
    }
  });

  it('works through upsertSession (cross-slice load path)', () => {
    const session: AgentSession = {
      ...fixture,
      id: fixture.id as any,
      workspaceId: fixture.workspaceId as any,
    };
    const state = agentSessionReducer(
      initialState,
      upsertSession({
        ...session,
        workspaceId: fixture.workspaceId as AgentSession['workspaceId'],
      }),
    );
    const msgs = getMsgs(state, fixture.id);

    expect(msgs).toHaveLength(4);
    expect(msgs.map((m) => m.id)).toEqual([
      'msg_aaa00001',
      'msg_aaa00002',
      'msg_aaa00003',
      'msg_aaa00004',
    ]);
  });
});

// ============================================================================
// stopReason hydration tests (Phase 2)
// ============================================================================

describe('stopReason hydration', () => {
  it('hydrates stopReason from daemon agent.list/agent.get snapshot via bulkUpsertSessions', () => {
    // Simulate daemon sending a session with status=error and stopReason set
    const errorSession = makeSession('a1', 'ws-1', {
      status: 'error',
      activationState: 'error',
      isActive: false,
      isStreaming: false,
      isProcessing: false,
      stopReason: 'Agent spawn failed after 3 retries',
    });

    const state = agentSessionReducer(initialState, bulkUpsertSessions([errorSession]));

    expect(state.byAgentId['a1']).toBeDefined();
    expect(state.byAgentId['a1'].status).toBe('error');
    expect(state.byAgentId['a1'].stopReason).toBe('Agent spawn failed after 3 retries');
  });

  it('does not clobber live-event stopReason with older hydration snapshot lacking one', () => {
    // Step 1: Live event sets stopReason
    let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));
    state = agentSessionReducer(
      state,
      eventReceived('ws-1', {
        id: 'evt-failed',
        type: 'agent:failed',
        timestamp: '2024-01-01T00:00:01.000Z',
        workspaceId: 'ws-1',
        data: {
          agentId: 'a1',
          error: 'Live error message',
        },
      } as any),
    );

    expect(state.byAgentId['a1'].stopReason).toBe('Live error message');

    // Step 2: Older snapshot from daemon without stopReason arrives
    const olderSnapshot = makeSession('a1', 'ws-1', {
      status: 'error',
      activationState: 'error',
      isActive: false,
      // stopReason intentionally omitted — simulates older snapshot
    });

    state = agentSessionReducer(state, bulkUpsertSessions([olderSnapshot]));

    // The live-event stopReason should be preserved
    expect(state.byAgentId['a1'].stopReason).toBe('Live error message');
  });

  it('correctly applies explicit stopReason: null from clearing agent:status-changed', () => {
    // Step 1: Set a stopReason
    let state = agentSessionReducer(initialState, upsertSession(makeSession('a1')));
    state = agentSessionReducer(
      state,
      eventReceived('ws-1', {
        id: 'evt-failed',
        type: 'agent:failed',
        timestamp: '2024-01-01T00:00:01.000Z',
        workspaceId: 'ws-1',
        data: {
          agentId: 'a1',
          error: 'Initial error',
        },
      } as any),
    );

    expect(state.byAgentId['a1'].stopReason).toBe('Initial error');

    // Step 2: Explicit null clears it
    state = agentSessionReducer(
      state,
      eventReceived('ws-1', {
        id: 'evt-clear',
        type: 'agent:status-changed',
        timestamp: '2024-01-01T00:00:02.000Z',
        workspaceId: 'ws-1',
        data: {
          agentId: 'a1',
          status: 'idle',
          stopReason: null,
        },
      } as any),
    );

    expect(state.byAgentId['a1'].stopReason).toBe(null);
  });

  it('hydrates stopReason from completed agent snapshot', () => {
    const completedSession = makeSession('a1', 'ws-1', {
      status: 'completed',
      activationState: null,
      isActive: false,
      isStreaming: false,
      isProcessing: false,
      stopReason: 'end_turn',
    });

    const state = agentSessionReducer(initialState, bulkUpsertSessions([completedSession]));

    expect(state.byAgentId['a1'].status).toBe('completed');
    expect(state.byAgentId['a1'].stopReason).toBe('end_turn');
  });

  it('hydrates sessionCorrupted from a daemon agent.list/agent.get snapshot via bulkUpsertSessions (monorepo#940)', () => {
    const corruptedSession = makeSession('a1', 'ws-1', {
      status: 'error',
      activationState: 'error',
      isActive: false,
      isStreaming: false,
      isProcessing: false,
      stopReason: 'JSON-RPC error -32603: invalid argument',
      sessionCorrupted: true,
    });

    const state = agentSessionReducer(initialState, bulkUpsertSessions([corruptedSession]));

    expect(state.byAgentId['a1'].status).toBe('error');
    expect(state.byAgentId['a1'].stopReason).toBe('JSON-RPC error -32603: invalid argument');
    expect(state.byAgentId['a1'].sessionCorrupted).toBe(true);
  });

  it('hydrates and clears stopReasonErrorCode and stopReasonProviderId via bulkUpsertSessions', () => {
    const quotaSession = makeSession('a1', 'ws-1', {
      status: AgentStatus.Error,
      activationState: AgentActivationState.ERROR,
      isActive: false,
      isStreaming: false,
      isProcessing: false,
      stopReason: 'Usage limit reached',
      stopReasonTimestamp: '2026-08-17T12:00:00.000Z',
      stopReasonErrorCode: 'quota-exceeded',
      stopReasonProviderId: 'codex',
    });

    let state = agentSessionReducer(initialState, bulkUpsertSessions([quotaSession]));
    expect(state.byAgentId['a1'].stopReasonErrorCode).toBe('quota-exceeded');
    expect(state.byAgentId['a1'].stopReasonProviderId).toBe('codex');

    // A fresh unclassified error snapshot (omitting classification keys) clears them.
    const ordinaryError = makeSession('a1', 'ws-1', {
      status: AgentStatus.Error,
      activationState: AgentActivationState.ERROR,
      isActive: false,
      isStreaming: false,
      isProcessing: false,
      stopReason: 'Spawn timeout',
      stopReasonTimestamp: '2026-08-17T12:05:00.000Z',
    });
    state = agentSessionReducer(state, bulkUpsertSessions([ordinaryError]));
    expect(state.byAgentId['a1'].stopReasonErrorCode).toBeUndefined();
    expect(state.byAgentId['a1'].stopReasonProviderId).toBeUndefined();

    // Re-hydrate quota error, then a non-error snapshot without stopReason clears classification.
    state = agentSessionReducer(state, bulkUpsertSessions([quotaSession]));
    const recovered = makeSession('a1', 'ws-1', {
      status: AgentStatus.RuntimeIdle,
      isActive: false,
      isStreaming: false,
      isProcessing: false,
    });
    state = agentSessionReducer(state, bulkUpsertSessions([recovered]));
    expect(state.byAgentId['a1'].stopReasonErrorCode).toBeUndefined();
    expect(state.byAgentId['a1'].stopReasonProviderId).toBeUndefined();
  });
});

// ===========================================================================
// Scrollback history segment (bounded, on-demand)
// ===========================================================================

describe('history segment (scrollback)', () => {
  const BASE_MS = Date.parse('2024-01-01T00:00:00.000Z');
  /** ISO timestamp `i` seconds after the base — keeps ordering deterministic. */
  const ts = (i: number) => new Date(BASE_MS + i * 1000).toISOString();
  const histMsg = (i: number) => makeUniqueMessage(`hist-${i}`, 'user', ts(i));

  function getHistory(state: AgentSessionState, agentId: string) {
    return state.historySegmentsByAgentId?.[agentId];
  }

  function withSession(agentId = 'a1', tail: AgentMessage[] = []) {
    return agentSessionReducer(
      initialState,
      upsertSession(makeSession(agentId, 'ws-1', { messages: tail })),
    );
  }

  describe('prependHistoryMessages', () => {
    it('creates the segment with normalized, sorted, deduplicated rows', () => {
      let state = withSession();
      state = agentSessionReducer(
        state,
        prependHistoryMessages('a1', [histMsg(2), histMsg(0), histMsg(1), histMsg(1)]),
      );
      const segment = getHistory(state, 'a1');
      expect(segment).toBeDefined();
      expect(segment!.messages.map((m) => m.id)).toEqual(['hist-0', 'hist-1', 'hist-2']);
      expect(segment!.detachedFromTail).toBe(false);
      expect(segment!.oldestReached).toBe(false);
    });

    it('never duplicates rows already present in the tail (by id and appMessageId)', () => {
      const tailRow = makeUniqueMessage('tail-1', 'user', ts(100));
      const tailRowWithApp = {
        ...makeUniqueMessage('tail-2', 'assistant', ts(101)),
        appMessageId: 'app_tail_2',
      };
      let state = withSession('a1', [tailRow, tailRowWithApp]);
      state = agentSessionReducer(
        state,
        prependHistoryMessages('a1', [
          histMsg(0),
          makeUniqueMessage('tail-1', 'user', ts(100)),
          { ...makeUniqueMessage('other-id', 'assistant', ts(101)), appMessageId: 'app_tail_2' },
        ]),
      );
      expect(getHistory(state, 'a1')!.messages.map((m) => m.id)).toEqual(['hist-0']);
    });

    it('prunes from the NEWEST side past the cap and opens the gap', () => {
      let state = withSession();
      const firstPage = Array.from({ length: HISTORY_SEGMENT_MAX }, (_, i) => histMsg(i + 100));
      state = agentSessionReducer(state, prependHistoryMessages('a1', firstPage));
      expect(getHistory(state, 'a1')!.messages).toHaveLength(HISTORY_SEGMENT_MAX);
      expect(getHistory(state, 'a1')!.detachedFromTail).toBe(false);

      const olderPage = Array.from({ length: 100 }, (_, i) => histMsg(i));
      state = agentSessionReducer(state, prependHistoryMessages('a1', olderPage));
      const segment = getHistory(state, 'a1')!;
      expect(segment.messages).toHaveLength(HISTORY_SEGMENT_MAX);
      // Oldest rows retained; the 100 newest history rows were pruned.
      expect(segment.messages[0].id).toBe('hist-0');
      expect(segment.messages[segment.messages.length - 1].id).toBe(
        `hist-${HISTORY_SEGMENT_MAX - 1}`,
      );
      expect(segment.detachedFromTail).toBe(true);
      // Serial-walk segment: the pruned rows are counted into the hole so
      // the virtual extent attributes them below (extent 2x regression).
      expect(segment.holeRowsEstimate).toBe(100);
    });

    it('accumulates the hole estimate across successive cap prunes (serial walk)', () => {
      let state = withSession();
      const firstPage = Array.from({ length: HISTORY_SEGMENT_MAX }, (_, i) => histMsg(i + 500));
      state = agentSessionReducer(state, prependHistoryMessages('a1', firstPage));
      state = agentSessionReducer(
        state,
        prependHistoryMessages(
          'a1',
          Array.from({ length: 100 }, (_, i) => histMsg(i + 400)),
        ),
      );
      expect(getHistory(state, 'a1')!.holeRowsEstimate).toBe(100);
      state = agentSessionReducer(
        state,
        prependHistoryMessages(
          'a1',
          Array.from({ length: 150 }, (_, i) => histMsg(i + 250)),
        ),
      );
      expect(getHistory(state, 'a1')!.holeRowsEstimate).toBe(250);
    });

    it('capped serial walk: hole estimate grows by exactly the pruned count so the above split shrinks monotonically to 0', () => {
      // Regression (termination bookkeeping): with the segment pinned at
      // HISTORY_SEGMENT_MAX, every prepended page cap-prunes its row count
      // into the history→tail hole. If holeRowsEstimate under-counted, the
      // above split would stall and the settle-chained walk could not
      // terminate before exhaustion.
      const TOTAL_HISTORY = 2000;
      const PAGE = 200;
      const totalMessages = TOTAL_HISTORY + 1;
      let state = withSession('a1', [makeUniqueMessage('tail-1', 'user', ts(TOTAL_HISTORY))]);

      const aboveSplit = (s: AgentSessionState) => {
        const segment = getHistory(s, 'a1')!;
        return splitUnloadedRows({
          totalMessages,
          residentCount: segment.messages.length + 1,
          exhausted: false,
          startOrdinalEstimate: segment.startOrdinalEstimate ?? null,
          detachedFromTail: segment.detachedFromTail,
          holeRowsEstimate: segment.holeRowsEstimate ?? null,
        }).above;
      };

      let cursor = TOTAL_HISTORY;
      let prepended = 0;
      let previousAbove = Number.POSITIVE_INFINITY;
      while (cursor > 0) {
        const start = cursor - PAGE;
        state = agentSessionReducer(
          state,
          prependHistoryMessages(
            'a1',
            Array.from({ length: PAGE }, (_, i) => histMsg(start + i)),
          ),
        );
        cursor = start;
        prepended += PAGE;
        const segment = getHistory(state, 'a1')!;
        // Exact bookkeeping: every row pruned past the cap is in the hole.
        expect(segment.holeRowsEstimate ?? 0).toBe(Math.max(0, prepended - HISTORY_SEGMENT_MAX));
        // The above split must equal the unfetched-older row count exactly
        // and strictly decrease with every page (monotonic termination).
        const above = aboveSplit(state);
        expect(above).toBe(cursor);
        expect(above).toBeLessThan(previousAbove);
        previousAbove = above;
      }
      expect(aboveSplit(state)).toBe(0);
    });

    it('does not track a hole estimate on seek-seeded segments (start ordinal anchors the split)', () => {
      let state = withSession();
      const landing = Array.from({ length: HISTORY_SEGMENT_MAX }, (_, i) => histMsg(i + 500));
      state = agentSessionReducer(state, seedHistoryAround('a1', landing, 500));
      state = agentSessionReducer(
        state,
        prependHistoryMessages(
          'a1',
          Array.from({ length: 100 }, (_, i) => histMsg(i + 400)),
        ),
      );
      const segment = getHistory(state, 'a1')!;
      expect(segment.startOrdinalEstimate).toBe(400);
      expect(segment.holeRowsEstimate).toBeUndefined();
    });

    it('is a no-op for an unknown agent', () => {
      const state = agentSessionReducer(
        initialState,
        prependHistoryMessages('unknown', [histMsg(0)]),
      );
      expect(state).toBe(initialState);
    });

    it('does not touch the tail', () => {
      const tail = [makeUniqueMessage('tail-1', 'user', ts(100))];
      let state = withSession('a1', tail);
      const tailBefore = state.byAgentId['a1'].messages;
      state = agentSessionReducer(state, prependHistoryMessages('a1', [histMsg(0)]));
      expect(state.byAgentId['a1'].messages).toBe(tailBefore);
    });
  });

  describe('appendHistoryMessages', () => {
    it('appends newer rows into the hole and keeps the gap open without tail overlap', () => {
      let state = withSession('a1', [makeUniqueMessage('tail-1', 'user', ts(1000))]);
      state = agentSessionReducer(state, prependHistoryMessages('a1', [histMsg(0), histMsg(1)]));
      // The prepend-past-cap path that opens the gap is exercised above; here
      // we seed an open gap directly and assert refill semantics.
      state = {
        ...state,
        historySegmentsByAgentId: {
          ...state.historySegmentsByAgentId,
          a1: { ...state.historySegmentsByAgentId!.a1, detachedFromTail: true },
        },
      };
      state = agentSessionReducer(state, appendHistoryMessages('a1', [histMsg(2), histMsg(3)]));
      const segment = getHistory(state, 'a1')!;
      expect(segment.messages.map((m) => m.id)).toEqual(['hist-0', 'hist-1', 'hist-2', 'hist-3']);
      expect(segment.detachedFromTail).toBe(true);
    });

    it('closes the gap and drops the overlap when appended rows are present in the tail', () => {
      const tailRow = makeUniqueMessage('tail-1', 'user', ts(1000));
      let state = withSession('a1', [tailRow]);
      state = agentSessionReducer(state, prependHistoryMessages('a1', [histMsg(0), histMsg(1)]));
      state = {
        ...state,
        historySegmentsByAgentId: {
          ...state.historySegmentsByAgentId,
          a1: { ...state.historySegmentsByAgentId!.a1, detachedFromTail: true },
        },
      };
      state = agentSessionReducer(
        state,
        appendHistoryMessages('a1', [histMsg(2), makeUniqueMessage('tail-1', 'user', ts(1000))]),
      );
      const segment = getHistory(state, 'a1')!;
      expect(segment.messages.map((m) => m.id)).toEqual(['hist-0', 'hist-1', 'hist-2']);
      expect(segment.detachedFromTail).toBe(false);
    });

    it('a gap refill shrinks the serial-walk hole estimate by the rows moved into history', () => {
      let state = withSession('a1', [makeUniqueMessage('tail-1', 'user', ts(1000))]);
      state = agentSessionReducer(state, prependHistoryMessages('a1', [histMsg(0), histMsg(1)]));
      state = {
        ...state,
        historySegmentsByAgentId: {
          ...state.historySegmentsByAgentId,
          a1: {
            ...state.historySegmentsByAgentId!.a1,
            detachedFromTail: true,
            holeRowsEstimate: 5,
          },
        },
      };
      state = agentSessionReducer(state, appendHistoryMessages('a1', [histMsg(2), histMsg(3)]));
      const segment = getHistory(state, 'a1')!;
      expect(segment.holeRowsEstimate).toBe(3);
      expect(segment.detachedFromTail).toBe(true);
    });

    it('closing the hole drops the estimate (floor 0 on over-refill while open)', () => {
      let state = withSession('a1', [makeUniqueMessage('tail-1', 'user', ts(1000))]);
      state = agentSessionReducer(state, prependHistoryMessages('a1', [histMsg(0)]));
      state = {
        ...state,
        historySegmentsByAgentId: {
          ...state.historySegmentsByAgentId,
          a1: {
            ...state.historySegmentsByAgentId!.a1,
            detachedFromTail: true,
            holeRowsEstimate: 1,
          },
        },
      };
      // Over-refill: 3 rows land while the estimate said 1 — floor 0, gap open.
      state = agentSessionReducer(
        state,
        appendHistoryMessages('a1', [histMsg(1), histMsg(2), histMsg(3)]),
      );
      expect(getHistory(state, 'a1')!.holeRowsEstimate).toBe(0);
      // Tail-overlapping refill closes the gap and drops the estimate.
      state = agentSessionReducer(
        state,
        appendHistoryMessages('a1', [histMsg(4), makeUniqueMessage('tail-1', 'user', ts(1000))]),
      );
      const segment = getHistory(state, 'a1')!;
      expect(segment.detachedFromTail).toBe(false);
      expect(segment.holeRowsEstimate).toBeUndefined();
    });

    it('prunes from the OLDEST side past the cap and resets oldestReached', () => {
      let state = withSession();
      const page = Array.from({ length: HISTORY_SEGMENT_MAX }, (_, i) => histMsg(i));
      state = agentSessionReducer(state, prependHistoryMessages('a1', page));
      state = agentSessionReducer(state, setHistoryOldestReached('a1'));
      expect(getHistory(state, 'a1')!.oldestReached).toBe(true);

      const newerPage = Array.from({ length: 100 }, (_, i) => histMsg(HISTORY_SEGMENT_MAX + i));
      state = agentSessionReducer(state, appendHistoryMessages('a1', newerPage));
      const segment = getHistory(state, 'a1')!;
      expect(segment.messages).toHaveLength(HISTORY_SEGMENT_MAX);
      // Newest rows retained; the 100 oldest history rows were pruned.
      expect(segment.messages[0].id).toBe('hist-100');
      expect(segment.messages[segment.messages.length - 1].id).toBe(
        `hist-${HISTORY_SEGMENT_MAX + 99}`,
      );
      expect(segment.oldestReached).toBe(false);
    });

    it('is a no-op for an unknown agent', () => {
      const state = agentSessionReducer(
        initialState,
        appendHistoryMessages('unknown', [histMsg(0)]),
      );
      expect(state).toBe(initialState);
    });
  });

  describe('seedHistoryAround (far-flick seek landing)', () => {
    it('REPLACES an existing segment with the landing rows, gap open, start ordinal recorded', () => {
      let state = withSession('a1', [makeUniqueMessage('tail-1', 'user', ts(1000))]);
      state = agentSessionReducer(state, prependHistoryMessages('a1', [histMsg(0), histMsg(1)]));
      state = agentSessionReducer(
        state,
        seedHistoryAround('a1', [histMsg(500), histMsg(501)], 500),
      );
      const segment = getHistory(state, 'a1')!;
      expect(segment.messages.map((m) => m.id)).toEqual(['hist-500', 'hist-501']);
      expect(segment.detachedFromTail).toBe(true);
      expect(segment.oldestReached).toBe(false);
      expect(segment.startOrdinalEstimate).toBe(500);
    });

    it('message-ID landings retain both sides without inventing an ordinal', () => {
      let state = withSession('a1', [makeUniqueMessage('tail-1', 'user', ts(1000))]);
      state = agentSessionReducer(state, seedHistoryAround('a1', [histMsg(500), histMsg(501)]));
      const segment = getHistory(state, 'a1')!;
      expect(segment.messages.map((m) => m.id)).toEqual(['hist-500', 'hist-501']);
      expect(segment.detachedFromTail).toBe(true);
      expect(segment.startOrdinalEstimate).toBeUndefined();
    });

    it('landing rows overlapping the tail keep the segment contiguous (no gap)', () => {
      const tailRow = makeUniqueMessage('tail-1', 'user', ts(1000));
      let state = withSession('a1', [tailRow]);
      state = agentSessionReducer(
        state,
        seedHistoryAround('a1', [histMsg(998), makeUniqueMessage('tail-1', 'user', ts(1000))], 998),
      );
      const segment = getHistory(state, 'a1')!;
      expect(segment.messages.map((m) => m.id)).toEqual(['hist-998']);
      expect(segment.detachedFromTail).toBe(false);
    });

    it('a landing fully resident in the tail drops the segment', () => {
      const tailRow = makeUniqueMessage('tail-1', 'user', ts(1000));
      let state = withSession('a1', [tailRow]);
      state = agentSessionReducer(state, prependHistoryMessages('a1', [histMsg(0)]));
      state = agentSessionReducer(
        state,
        seedHistoryAround('a1', [makeUniqueMessage('tail-1', 'user', ts(1000))], 999),
      );
      expect(getHistory(state, 'a1')).toBeUndefined();
    });

    it('is a no-op for an unknown agent', () => {
      const state = agentSessionReducer(
        initialState,
        seedHistoryAround('unknown', [histMsg(0)], 0),
      );
      expect(state).toBe(initialState);
    });
  });

  describe('startOrdinalEstimate maintenance', () => {
    it('a prepend shifts the estimate down by the rows added before the first row (floor 0)', () => {
      let state = withSession('a1', [makeUniqueMessage('tail-1', 'user', ts(1000))]);
      state = agentSessionReducer(state, seedHistoryAround('a1', [histMsg(500)], 500));
      state = agentSessionReducer(
        state,
        prependHistoryMessages('a1', [histMsg(498), histMsg(499)]),
      );
      expect(getHistory(state, 'a1')!.startOrdinalEstimate).toBe(498);
      // Overshooting prepend floors at 0.
      const bigOlderPage = Array.from({ length: 499 }, (_, i) => histMsg(i));
      state = agentSessionReducer(state, prependHistoryMessages('a1', bigOlderPage));
      expect(getHistory(state, 'a1')!.startOrdinalEstimate).toBe(0);
    });

    it('an append pruning the oldest side shifts the estimate up by the pruned count', () => {
      let state = withSession('a1', [makeUniqueMessage('tail-1', 'user', ts(5000))]);
      const seed = Array.from({ length: HISTORY_SEGMENT_MAX }, (_, i) => histMsg(i + 100));
      state = agentSessionReducer(state, seedHistoryAround('a1', seed, 100));
      state = agentSessionReducer(state, appendHistoryMessages('a1', [histMsg(4000)]));
      expect(getHistory(state, 'a1')!.startOrdinalEstimate).toBe(101);
      expect(getHistory(state, 'a1')!.oldestReached).toBe(false);
    });

    it('serial-walk segments never grow an estimate', () => {
      let state = withSession();
      state = agentSessionReducer(state, prependHistoryMessages('a1', [histMsg(0)]));
      expect(getHistory(state, 'a1')!.startOrdinalEstimate).toBeUndefined();
      state = agentSessionReducer(state, prependHistoryMessages('a1', [histMsg(1)]));
      expect(getHistory(state, 'a1')!.startOrdinalEstimate).toBeUndefined();
    });

    it('oldestReached pins a tracked estimate to exactly 0', () => {
      let state = withSession('a1', [makeUniqueMessage('tail-1', 'user', ts(1000))]);
      state = agentSessionReducer(state, seedHistoryAround('a1', [histMsg(5)], 3));
      state = agentSessionReducer(state, setHistoryOldestReached('a1'));
      expect(getHistory(state, 'a1')!.startOrdinalEstimate).toBe(0);
    });
  });

  describe('setHistoryOldestReached / clearHistorySegment', () => {
    it('marks oldestReached (default true) and accepts an explicit flag', () => {
      let state = withSession();
      state = agentSessionReducer(state, prependHistoryMessages('a1', [histMsg(0)]));
      state = agentSessionReducer(state, setHistoryOldestReached('a1'));
      expect(getHistory(state, 'a1')!.oldestReached).toBe(true);
      state = agentSessionReducer(state, setHistoryOldestReached('a1', false));
      expect(getHistory(state, 'a1')!.oldestReached).toBe(false);
    });

    it('clearHistorySegment drops the segment', () => {
      let state = withSession();
      state = agentSessionReducer(state, prependHistoryMessages('a1', [histMsg(0)]));
      state = agentSessionReducer(state, clearHistorySegment('a1'));
      expect(getHistory(state, 'a1')).toBeUndefined();
    });

    it('clearHistorySegment is a no-op when no segment exists', () => {
      const state = withSession();
      expect(agentSessionReducer(state, clearHistorySegment('a1'))).toBe(state);
    });
  });

  describe('transcript discard (§7.1 resumed:false snapshot)', () => {
    it('drops the history segment in the same dispatch as the snapshot', () => {
      let state = withSession();
      state = agentSessionReducer(state, prependHistoryMessages('a1', [histMsg(0)]));
      state = agentSessionReducer(
        state,
        chatTranscriptSnapshotApplied('a1', {
          truncated: true,
          totalMessages: 20,
          resumed: false,
        }),
      );
      expect(getHistory(state, 'a1')).toBeUndefined();
    });

    it('local discard replay preserves loaded history before the next page', () => {
      let state = withSession();
      const loaded = [histMsg(10), histMsg(11), histMsg(12), histMsg(13), histMsg(14)];
      state = agentSessionReducer(state, prependHistoryMessages('a1', loaded));
      const before = state;
      state = agentSessionReducer(
        state,
        chatTranscriptSnapshotApplied(
          'a1',
          { truncated: true, totalMessages: 20, resumed: false },
          true,
        ),
      );
      expect.soft(getHistory(state, 'a1')?.messages).toEqual(loaded);
      const older = [histMsg(5), histMsg(6), histMsg(7), histMsg(8), histMsg(9)];
      const next = agentSessionReducer(state, prependHistoryMessages('a1', older));
      expect(getHistory(next, 'a1')?.messages).toEqual([...older, ...loaded]);
      expect(state).toBe(before);
    });

    it('a resumed:true or plain snapshot keeps the segment', () => {
      let state = withSession();
      state = agentSessionReducer(state, prependHistoryMessages('a1', [histMsg(0)]));
      state = agentSessionReducer(
        state,
        chatTranscriptSnapshotApplied('a1', {
          truncated: true,
          totalMessages: 20,
          resumed: true,
        }),
      );
      expect(getHistory(state, 'a1')).toBeDefined();
      state = agentSessionReducer(
        state,
        chatTranscriptSnapshotApplied('a1', { truncated: true, totalMessages: 20 }),
      );
      expect(getHistory(state, 'a1')).toBeDefined();
    });

    it('is a no-op when the discarded agent has no segment', () => {
      const state = withSession();
      expect(
        agentSessionReducer(
          state,
          chatTranscriptSnapshotApplied('a1', {
            truncated: false,
            totalMessages: 0,
            resumed: false,
          }),
        ),
      ).toBe(state);
    });
  });

  describe('cleanup paths', () => {
    function withHistory(agentId = 'a1') {
      return agentSessionReducer(
        withSession(agentId),
        prependHistoryMessages(agentId, [histMsg(0)]),
      );
    }

    it('removeSession drops the history segment', () => {
      const state = agentSessionReducer(withHistory(), removeSession('a1'));
      expect(getHistory(state, 'a1')).toBeUndefined();
    });

    it('removeWorkspaceSessions drops history segments for the workspace agents', () => {
      const state = agentSessionReducer(withHistory(), removeWorkspaceSessions('ws-1'));
      expect(getHistory(state, 'a1')).toBeUndefined();
    });

    it('workspaceDeleted drops history segments for the doomed agents', () => {
      const state = agentSessionReducer(withHistory(), workspaceDeleted('ws-1', ['a1']));
      expect(getHistory(state, 'a1')).toBeUndefined();
    });

    it('clearAllSessions drops all history segments', () => {
      const state = agentSessionReducer(withHistory(), clearAllSessions());
      expect(state.historySegmentsByAgentId).toBeUndefined();
      expect(state).toEqual(initialState);
    });

    it('chatReset drops the history segment', () => {
      const state = agentSessionReducer(withHistory(), chatReset('a1'));
      expect(getHistory(state, 'a1')).toBeUndefined();
    });
  });

  describe('selectors', () => {
    it('selectAgentHistoryMessages returns the segment rows, empty array otherwise', () => {
      let state = withSession();
      state = agentSessionReducer(state, prependHistoryMessages('a1', [histMsg(0), histMsg(1)]));
      const storeState = { agentSessions: state } as unknown as StoreState;
      expect(selectAgentHistoryMessages.select(storeState, 'a1').map((m) => m.id)).toEqual([
        'hist-0',
        'hist-1',
      ]);
      expect(selectAgentHistoryMessages.select(storeState, 'missing')).toEqual([]);
    });

    it('selectHistorySegmentMeta reports gap flag, oldestReached, and counts', () => {
      const tail = [makeUniqueMessage('tail-1', 'user', ts(1000))];
      let state = withSession('a1', tail);
      state = agentSessionReducer(state, prependHistoryMessages('a1', [histMsg(0)]));
      state = agentSessionReducer(state, setHistoryOldestReached('a1'));
      const storeState = { agentSessions: state } as unknown as StoreState;
      expect(selectHistorySegmentMeta.select(storeState, 'a1')).toEqual({
        detachedFromTail: false,
        oldestReached: true,
        historyCount: 1,
        tailCount: 1,
        startOrdinalEstimate: null,
        holeRowsEstimate: null,
      });
      expect(selectHistorySegmentMeta.select(storeState, 'missing')).toEqual({
        detachedFromTail: false,
        oldestReached: false,
        historyCount: 0,
        tailCount: 0,
        startOrdinalEstimate: null,
        holeRowsEstimate: null,
      });
    });

    it('selectHistorySegmentMeta surfaces the seek-seeded start ordinal', () => {
      let state = withSession('a1', [makeUniqueMessage('tail-1', 'user', ts(1000))]);
      state = agentSessionReducer(state, seedHistoryAround('a1', [histMsg(500)], 500));
      const storeState = { agentSessions: state } as unknown as StoreState;
      expect(selectHistorySegmentMeta.select(storeState, 'a1').startOrdinalEstimate).toBe(500);
    });

    it('selectHistorySegmentMeta surfaces the serial-walk hole estimate', () => {
      let state = withSession('a1', [makeUniqueMessage('tail-1', 'user', ts(1000))]);
      const firstPage = Array.from({ length: HISTORY_SEGMENT_MAX }, (_, i) => histMsg(i + 100));
      state = agentSessionReducer(state, prependHistoryMessages('a1', firstPage));
      state = agentSessionReducer(
        state,
        prependHistoryMessages(
          'a1',
          Array.from({ length: 50 }, (_, i) => histMsg(i)),
        ),
      );
      const storeState = { agentSessions: state } as unknown as StoreState;
      expect(selectHistorySegmentMeta.select(storeState, 'a1').holeRowsEstimate).toBe(50);
      expect(selectHistorySegmentMeta.select(storeState, 'a1').trailingBoundaryMessage?.id).toBe(
        `hist-${HISTORY_SEGMENT_MAX + 50}`,
      );

      // Moving forward clears the old boundary because the bottom edge advanced.
      state = agentSessionReducer(
        state,
        appendHistoryMessages('a1', [histMsg(HISTORY_SEGMENT_MAX + 50)], false),
      );
      expect(
        selectHistorySegmentMeta.select({ agentSessions: state } as unknown as StoreState, 'a1')
          .trailingBoundaryMessage,
      ).toBeUndefined();
    });
  });
});

// ===========================================================================
// Tail cap-pruned latch (live growth past MAX_MESSAGES_PER_AGENT)
// ===========================================================================

describe('tailCapPruned latch (live tail growth past the client cap)', () => {
  const BASE_MS = Date.parse('2024-01-01T00:00:00.000Z');
  const ts = (i: number) => new Date(BASE_MS + i * 1000).toISOString();
  const liveMsg = (i: number) => makeUniqueMessage(`live-${i}`, 'user', ts(i));

  it('live appends past the cap latch tailCapPruned so shouldRequestOlderHistory fires despite stale non-truncated snapshot meta', () => {
    // Session under the cap + non-truncated snapshot: chat-init captured
    // totalMessages = tailCount, truncated = false — and that meta is never
    // refreshed by live growth.
    const initialCount = MAX_MESSAGES_PER_AGENT - 1;
    const tail = Array.from({ length: initialCount }, (_, i) => liveMsg(i));
    let state = agentSessionReducer(
      initialState,
      upsertSession(makeSession('a1', 'ws-1', { messages: tail })),
    );
    expect(state.byAgentId['a1'].tailCapPruned).toBeUndefined();

    // Live appends cross the cap: rows are silently dropped from the head.
    state = agentSessionReducer(state, addMessage('a1', liveMsg(initialCount)));
    expect(state.byAgentId['a1'].tailCapPruned).toBeUndefined();
    state = agentSessionReducer(state, addMessage('a1', liveMsg(initialCount + 1)));
    state = agentSessionReducer(state, addMessage('a1', liveMsg(initialCount + 2)));

    const messages = state.byAgentId['a1'].messages;
    expect(messages).toHaveLength(MAX_MESSAGES_PER_AGENT);
    expect(messages.map((m) => m.id)).not.toContain('live-0');
    expect(state.byAgentId['a1'].tailCapPruned).toBe(true);

    // Trigger inputs as ChatPanel builds them: the stale snapshot meta alone
    // (truncated=false, totalMessages=initialCount+3 never updated — use the
    // stale initialCount) would NOT fire; OR-ing the latch makes it fire.
    const staleMeta = { truncated: false, totalMessages: initialCount };
    const baseParams = {
      scrollTop: 0,
      threshold: 240,
      canScroll: true,
      fetching: false,
      exhausted: false,
      historyCount: 0,
      tailCount: messages.length,
      totalMessages: staleMeta.totalMessages,
    };
    expect(shouldRequestOlderHistory({ ...baseParams, tailTruncated: staleMeta.truncated })).toBe(
      false,
    );
    expect(
      shouldRequestOlderHistory({
        ...baseParams,
        tailTruncated: staleMeta.truncated || state.byAgentId['a1'].tailCapPruned === true,
      }),
    ).toBe(true);
    // And the intro-card gate stops claiming the start is loaded.
    expect(
      isConversationStartLoaded({
        exhausted: false,
        historyCount: 0,
        tailCount: messages.length,
        tailTruncated: staleMeta.truncated || state.byAgentId['a1'].tailCapPruned === true,
        totalMessages: staleMeta.totalMessages,
      }),
    ).toBe(false);
  });

  it('replaceMessages (streaming transcript apply) past the cap latches; a prepend-shaped replacement does not', () => {
    const tail = Array.from({ length: MAX_MESSAGES_PER_AGENT }, (_, i) => liveMsg(i + 1000));
    let state = agentSessionReducer(
      initialState,
      upsertSession(makeSession('a1', 'ws-1', { messages: tail })),
    );

    // Prepend-shaped replacement: older rows added below the resident window
    // get sliced right back off — they were never tail-resident, no latch.
    state = agentSessionReducer(
      state,
      replaceMessages('a1', [makeUniqueMessage('older-0', 'user', ts(0)), ...tail]),
    );
    expect(state.byAgentId['a1'].tailCapPruned).toBeUndefined();

    // Live-growth replacement: same resident rows + one newer row prunes a
    // tail-resident row — latch.
    state = agentSessionReducer(state, replaceMessages('a1', [...tail, liveMsg(3000)]));
    expect(state.byAgentId['a1'].tailCapPruned).toBe(true);
    expect(state.byAgentId['a1'].messages.map((m) => m.id)).not.toContain('live-1000');
  });

  it('the latch survives session upserts and clears on chatReset and a resumed:false snapshot', () => {
    const tail = Array.from({ length: MAX_MESSAGES_PER_AGENT }, (_, i) => liveMsg(i));
    let state = agentSessionReducer(
      initialState,
      upsertSession(makeSession('a1', 'ws-1', { messages: tail })),
    );
    state = agentSessionReducer(state, addMessage('a1', liveMsg(5000)));
    expect(state.byAgentId['a1'].tailCapPruned).toBe(true);

    // Wire sessions never carry the FE-owned latch — an upsert preserves it.
    state = agentSessionReducer(
      state,
      upsertSession(makeSession('a1', 'ws-1', { messages: state.byAgentId['a1'].messages })),
    );
    expect(state.byAgentId['a1'].tailCapPruned).toBe(true);

    // Local replay must retain the latch belonging to the current transcript.
    const afterReplay = agentSessionReducer(
      state,
      chatTranscriptSnapshotApplied(
        'a1',
        { resumed: false, truncated: false, totalMessages: 1 },
        true,
      ),
    );
    expect(afterReplay.byAgentId['a1'].tailCapPruned).toBe(true);
    expect(afterReplay).toBe(state);

    // chatReset clears it (full transcript reset).
    const afterReset = agentSessionReducer(state, chatReset('a1'));
    expect(afterReset.byAgentId['a1'].tailCapPruned).toBe(false);

    // A §7.1 resumed:false snapshot clears it too.
    const afterFresh = agentSessionReducer(
      state,
      chatTranscriptSnapshotApplied('a1', {
        resumed: false,
        truncated: false,
        totalMessages: 1,
      }),
    );
    expect(afterFresh.byAgentId['a1'].tailCapPruned).toBe(false);
  });
});

// ===========================================================================
// Tail writes that drop older resident rows (cloudlands-fe#4333 class)
// ===========================================================================

describe('tail writes that drop older resident rows never hide them', () => {
  const BASE_MS = Date.parse('2024-01-01T00:00:00.000Z');
  const ts = (i: number) => new Date(BASE_MS + i * 1000).toISOString();
  const row = (i: number) => makeUniqueMessage(`m-${i}`, 'user', ts(i));
  const rows = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, k) => row(from + k));
  const ids = (messages: AgentMessage[] | undefined) => (messages ?? []).map((m) => m.id);

  function withTail(tail: AgentMessage[]) {
    return agentSessionReducer(
      initialState,
      upsertSession(makeSession('a1', 'ws-1', { messages: tail })),
    );
  }

  /** Tail 10..20 with a serial-walk history segment 5..9 contiguous with it. */
  function withContiguousHistory() {
    const state = agentSessionReducer(
      withTail(rows(10, 20)),
      prependHistoryMessages('a1', rows(5, 9)),
    );
    expect(state.historySegmentsByAgentId?.['a1']?.detachedFromTail).toBe(false);
    return state;
  }

  const writers: Array<
    [string, (tail: AgentMessage[]) => Parameters<typeof agentSessionReducer>[1]]
  > = [
    ['session upsert', (tail) => upsertSession(makeSession('a1', 'ws-1', { messages: tail }))],
    ['message replacement', (tail) => replaceMessages('a1', tail)],
    ['session update', (tail) => updateSession('a1', { messages: tail })],
  ];

  describe.each(writers)('%s', (_name, write) => {
    it('moves the dropped rows into a loaded attached window', () => {
      // #4333 shape: a newest-page read replaced rows 10..20 with 15..20.
      const state = agentSessionReducer(withContiguousHistory(), write(rows(15, 20)));

      expect(ids(state.byAgentId['a1'].messages)).toEqual(ids(rows(15, 20)));
      const segment = state.historySegmentsByAgentId?.['a1'];
      expect(ids(segment?.messages)).toEqual(ids(rows(5, 14)));
      expect(segment?.detachedFromTail).toBe(false);
      expect(segment?.holeRowsEstimate).toBeUndefined();
      expect(state.byAgentId['a1'].tailCapPruned).toBe(true);
    });

    it('creates no window when no window rows were loaded', () => {
      const state = agentSessionReducer(withTail(rows(10, 20)), write(rows(15, 20)));

      expect(state.historySegmentsByAgentId?.['a1']).toBeUndefined();
      expect(state.byAgentId['a1'].tailCapPruned).toBe(true);
    });

    it('leaves history untouched when only newer rows change', () => {
      const before = withContiguousHistory();
      const state = agentSessionReducer(before, write([...rows(10, 19), row(21)]));

      expect(ids(state.byAgentId['a1'].messages)).toEqual(ids([...rows(10, 19), row(21)]));
      expect(state.historySegmentsByAgentId).toBe(before.historySegmentsByAgentId);
      expect(state.byAgentId['a1'].tailCapPruned).toBeUndefined();
    });

    it('leaves history untouched when older rows are added below the tail', () => {
      const before = withContiguousHistory();
      const state = agentSessionReducer(before, write(rows(8, 20)));

      expect(state.historySegmentsByAgentId?.['a1']?.detachedFromTail).toBe(false);
      expect(state.byAgentId['a1'].tailCapPruned).toBeUndefined();
    });
  });

  describe('message removal', () => {
    // Removal deletes the row itself (an unsent optimistic row); no other row is hidden.
    it('keeps the reached start when the oldest resident row of a full session is removed', () => {
      const before = agentSessionReducer(withTail(rows(10, 20)), setHistoryOldestReached('a1'));
      const state = agentSessionReducer(before, removeMessage('a1', 'm-10'));

      expect(ids(state.byAgentId['a1'].messages)).toEqual(ids(rows(11, 20)));
      expect(state.historySegmentsByAgentId).toBe(before.historySegmentsByAgentId);
      expect(state.historySegmentsByAgentId?.['a1']?.oldestReached).toBe(true);
      expect(state.byAgentId['a1'].tailCapPruned).toBeUndefined();
    });

    it('does not open a gap when the oldest resident row is removed under loaded history', () => {
      const before = withContiguousHistory();
      const state = agentSessionReducer(before, removeMessage('a1', 'm-10'));

      expect(state.historySegmentsByAgentId).toBe(before.historySegmentsByAgentId);
      expect(state.byAgentId['a1'].tailCapPruned).toBeUndefined();
    });
  });

  describe('stored session restore', () => {
    const restoreWith = (state: AgentSessionState, tail: AgentMessage[]) =>
      restoreStoredSessions([{ ...state.byAgentId['a1'], messages: tail }]);

    it('moves the rows the snapshot drops into a loaded attached window', () => {
      const before = withContiguousHistory();
      const state = agentSessionReducer(before, restoreWith(before, rows(15, 20)));

      expect(ids(state.byAgentId['a1'].messages)).toEqual(ids(rows(15, 20)));
      const segment = state.historySegmentsByAgentId?.['a1'];
      expect(ids(segment?.messages)).toEqual(ids(rows(5, 14)));
      expect(segment?.detachedFromTail).toBe(false);
      expect(state.byAgentId['a1'].tailCapPruned).toBe(true);
    });

    it('creates no window when no window rows were loaded', () => {
      const before = withTail(rows(10, 20));
      const state = agentSessionReducer(before, restoreWith(before, rows(15, 20)));

      expect(state.historySegmentsByAgentId?.['a1']).toBeUndefined();
    });

    it('leaves history untouched when the snapshot keeps the resident rows', () => {
      const before = withContiguousHistory();
      const state = agentSessionReducer(
        before,
        restoreStoredSessions([{ ...before.byAgentId['a1'], retiredAt: undefined, name: 'x' }]),
      );

      expect(state.byAgentId['a1'].name).toBe('x');
      expect(state.historySegmentsByAgentId).toBe(before.historySegmentsByAgentId);
    });

    it('leaves history untouched when the snapshot extends older than the resident rows', () => {
      const before = withContiguousHistory();
      const state = agentSessionReducer(before, restoreWith(before, rows(5, 20)));

      expect(state.historySegmentsByAgentId).toBe(before.historySegmentsByAgentId);
      expect(state.byAgentId['a1'].tailCapPruned).toBeUndefined();
    });

    it('leaves history untouched when the snapshot holds the optimistic twin of the oldest row', () => {
      const canonical = { ...row(10), appMessageId: 'app-10' };
      const optimistic = { ...canonical, id: 'opt-10' };
      const before = agentSessionReducer(
        withTail([canonical, ...rows(11, 20)]),
        prependHistoryMessages('a1', rows(5, 9)),
      );
      const state = agentSessionReducer(before, restoreWith(before, [optimistic, ...rows(11, 20)]));

      expect(state.historySegmentsByAgentId).toBe(before.historySegmentsByAgentId);
      expect(state.byAgentId['a1'].tailCapPruned).toBeUndefined();
    });
  });

  it('a session upsert with no rows does not claim older rows were lost', () => {
    const before = withContiguousHistory();
    const state = agentSessionReducer(
      before,
      upsertSession(makeSession('a1', 'ws-1', { messages: [] })),
    );
    expect(state.historySegmentsByAgentId).toBe(before.historySegmentsByAgentId);
  });

  it('a rebase onto a disjoint newer window drops the attached window', () => {
    const state = agentSessionReducer(withContiguousHistory(), replaceMessages('a1', rows(30, 35)));
    expect(state.historySegmentsByAgentId?.['a1']).toBeUndefined();
    expect(state.byAgentId['a1'].tailCapPruned).toBe(true);
  });

  it('a seek-seeded attached window takes the dropped rows and keeps its start ordinal', () => {
    let state = withTail(rows(10, 20));
    state = agentSessionReducer(state, seedHistoryAround('a1', [...rows(5, 9), row(10)], 5));
    expect(state.historySegmentsByAgentId?.['a1']?.detachedFromTail).toBe(false);

    state = agentSessionReducer(state, replaceMessages('a1', rows(15, 20)));
    const segment = state.historySegmentsByAgentId?.['a1'];
    expect(ids(segment?.messages)).toEqual(ids(rows(5, 14)));
    expect(segment?.detachedFromTail).toBe(false);
    expect(segment?.startOrdinalEstimate).toBe(5);
  });

  it('a detached window keeps its rows when the hidden tail drops rows', () => {
    let state = withTail(rows(100, 110));
    state = agentSessionReducer(state, seedHistoryAround('a1', rows(5, 9)));
    state = agentSessionReducer(state, replaceMessages('a1', rows(105, 110)));
    const segment = state.historySegmentsByAgentId?.['a1'];
    expect(ids(segment?.messages)).toEqual(ids(rows(5, 9)));
    expect(segment?.detachedFromTail).toBe(true);
    expect(segment?.holeRowsEstimate).toBe(5);
  });

  it('a fully hydrated conversation that loses its first rows is no longer exhausted', () => {
    let state = withTail(rows(0, 10));
    // A walk whose pages were all tail-resident left an empty, exhausted segment.
    state = agentSessionReducer(state, prependHistoryMessages('a1', rows(0, 4)));
    state = agentSessionReducer(state, setHistoryOldestReached('a1'));
    expect(state.historySegmentsByAgentId?.['a1']?.messages).toEqual([]);
    expect(state.historySegmentsByAgentId?.['a1']?.oldestReached).toBe(true);

    state = agentSessionReducer(state, replaceMessages('a1', rows(5, 10)));
    expect(state.historySegmentsByAgentId?.['a1']).toBeUndefined();
    expect(
      selectHistorySegmentMeta.select({ agentSessions: state } as unknown as StoreState, 'a1'),
    ).toMatchObject({
      oldestReached: false,
      detachedFromTail: false,
    });
  });
});

// ===========================================================================
// FE-owned field carry-forward across session upserts (FE_OWNED_FIELD_POLICY)
// ===========================================================================

describe('FE-owned session fields survive an agent.get refetch (FE_OWNED_FIELD_POLICY)', () => {
  const BASE_MS = Date.parse('2024-01-01T00:00:00.000Z');
  const ts = (i: number) => new Date(BASE_MS + i * 1000).toISOString();
  const liveMsg = (i: number) => makeUniqueMessage(`live-${i}`, 'user', ts(i));
  const OPENED_AT = '2026-01-02T00:00:00.000Z';
  const HINT = { waiting: true, used: 3, cap: 3, reason: 'slots' as const };

  type FeOwnedKey = keyof FeOwnedSessionState;
  type Expectation = {
    /** Value the production writers put in the store (non-default). */
    seeded: unknown;
    /** Value after a running AgentLite refetch (no FE-owned keys on the wire). */
    afterRunningRefetch: unknown;
    /** Value after a terminal-status snapshot, per the field's policy. */
    afterTerminalSnapshot: unknown;
  };
  // Typed over every FeOwnedSessionState key so a new field fails to compile
  // here too; the runtime check below guards the reverse direction (a policy
  // entry with no assertion).
  const EXPECTATIONS: Record<FeOwnedKey, Expectation> = {
    // Latch: only chatReset / a resumed:false snapshot clears it.
    tailCapPruned: { seeded: true, afterRunningRefetch: true, afterTerminalSnapshot: true },
    liveTurnOpen: { seeded: true, afterRunningRefetch: true, afterTerminalSnapshot: undefined },
    liveTurnOpenedAt: {
      seeded: OPENED_AT,
      afterRunningRefetch: OPENED_AT,
      afterTerminalSnapshot: undefined,
    },
    processQueueHint: { seeded: HINT, afterRunningRefetch: HINT, afterTerminalSnapshot: undefined },
  };

  const policyKeys = Object.keys(FE_OWNED_FIELD_POLICY) as FeOwnedKey[];

  /** Every FE-owned field set to a non-default value through its production writer. */
  const seededState = () => {
    const tail = Array.from({ length: MAX_MESSAGES_PER_AGENT }, (_, i) => liveMsg(i));
    let state = agentSessionReducer(
      initialState,
      upsertSession(
        makeSession('a1', 'ws-1', {
          status: 'active' as any,
          isActive: true,
          isResponding: true,
          messages: tail,
        }),
      ),
    );
    // Live append past the cap latches tailCapPruned.
    state = agentSessionReducer(state, addMessage('a1', liveMsg(MAX_MESSAGES_PER_AGENT + 1)));
    // The event fold's running edge opens the sticky live-turn slot.
    state = agentSessionReducer(
      state,
      updateSession('a1', { liveTurnOpen: true, liveTurnOpenedAt: OPENED_AT }),
    );
    // agent:process:queued parks the turn.
    state = agentSessionReducer(state, setProcessQueueHint('a1', 3, 3, 'slots'));
    return state;
  };

  /** `agent.get`-shaped AgentLite: wire fields only, transcript merged in by the caller. */
  const agentLite = (state: AgentSessionState, overrides: Partial<AgentSession>) =>
    makeSession('a1', 'ws-1', {
      status: 'active' as any,
      isActive: true,
      isResponding: true,
      messages: state.byAgentId['a1'].messages,
      ...overrides,
    });

  const readField = (state: AgentSessionState, key: FeOwnedKey) =>
    (state.byAgentId['a1'] as FeOwnedSessionState)[key];

  it('every policy key has an assertion (the test cannot go stale)', () => {
    expect(policyKeys.length).toBeGreaterThan(0);
    for (const key of policyKeys) {
      if (!(key in EXPECTATIONS))
        throw new Error(`no survival expectation for FE-owned field ${key}`);
    }
    expect(Object.keys(EXPECTATIONS).sort()).toEqual([...policyKeys].sort());
  });

  it('seeds every FE-owned field to a non-default value', () => {
    const state = seededState();
    for (const key of policyKeys) {
      expect(readField(state, key), key).toEqual(EXPECTATIONS[key].seeded);
    }
  });

  it('a running AgentLite refetch with no FE-owned keys keeps every field', () => {
    let state = seededState();
    // agent:updated → refreshAgentSessionAfterEvent → agent.get → bulkUpsertSessions:
    // an unrelated field changed, running status, isStreaming absent.
    state = agentSessionReducer(state, bulkUpsertSessions([agentLite(state, { name: 'Renamed' })]));
    expect(state.byAgentId['a1'].name).toBe('Renamed');
    for (const key of policyKeys) {
      expect(readField(state, key), key).toEqual(EXPECTATIONS[key].afterRunningRefetch);
    }
  });

  it('a terminal-status snapshot clears each field per its policy', () => {
    let state = seededState();
    state = agentSessionReducer(
      state,
      bulkUpsertSessions([
        agentLite(state, {
          status: 'error' as any,
          isActive: false,
          isResponding: false,
          stopReason: 'boom',
        }),
      ]),
    );
    for (const key of policyKeys) {
      expect(readField(state, key), key).toEqual(EXPECTATIONS[key].afterTerminalSnapshot);
    }
  });

  it('ignores FE-owned keys planted on an incoming snapshot (the policy is the only writer)', () => {
    const state = agentSessionReducer(
      initialState,
      upsertSession(
        makeSession('a1', 'ws-1', {
          liveTurnOpen: true,
          liveTurnOpenedAt: OPENED_AT,
          processQueueHint: HINT,
          tailCapPruned: true,
        } as any),
      ),
    );
    for (const key of policyKeys) {
      expect(readField(state, key), key).toBeUndefined();
    }
  });

  it('a refetch whose only effect is dropping an FE-owned field is not swallowed as a no-op', () => {
    // Hint set on an idle-shaped session, then a snapshot identical to the
    // stored wire fields: isResponding:false ends the wait, so the stored
    // object must change even though no wire field did.
    let state = agentSessionReducer(
      initialState,
      upsertSession(makeSession('a1', 'ws-1', { status: 'idle' as any, isResponding: false })),
    );
    state = agentSessionReducer(state, setProcessQueueHint('a1', 3, 3, 'slots'));
    const before = state;
    state = agentSessionReducer(
      state,
      bulkUpsertSessions([
        makeSession('a1', 'ws-1', { status: 'idle' as any, isResponding: false }),
      ]),
    );
    expect(state).not.toBe(before);
    expect(state.byAgentId['a1'].processQueueHint).toBeUndefined();
  });

  describe('stored-snapshot round trip (soft-hide undo / delete-cancelled restore)', () => {
    it('restoreStoredSessions reinstates every FE-owned field after removeSession', () => {
      let state = seededState();
      const snapshot = state.byAgentId['a1'];
      state = agentSessionReducer(state, removeSession('a1'));
      expect(state.byAgentId['a1']).toBeUndefined();
      state = agentSessionReducer(state, restoreStoredSessions([snapshot]));
      expect(state.agentIdsByWorkspace['ws-1']).toContain('a1');
      for (const key of policyKeys) {
        expect(readField(state, key), key).toEqual(EXPECTATIONS[key].seeded);
      }
      expect(state.byAgentId['a1'].messages).toEqual(snapshot.messages);
    });

    it('restoreStoredSessions is a no-op when the same snapshot is already stored', () => {
      const state = seededState();
      const snapshot = state.byAgentId['a1'];
      expect(agentSessionReducer(state, restoreStoredSessions([snapshot]))).toBe(state);
    });

    it('restoreStoredSessions round-trips FE-owned fields left unset (no policy re-derivation)', () => {
      const seeded = agentSessionReducer(
        initialState,
        upsertSession(makeSession('a1', 'ws-1', { status: 'idle' as any, isResponding: false })),
      );
      const snapshot = seeded.byAgentId['a1'];
      let state = agentSessionReducer(seeded, removeSession('a1'));
      state = agentSessionReducer(state, restoreStoredSessions([snapshot]));
      for (const key of policyKeys) {
        expect(readField(state, key), key).toBeUndefined();
      }
    });

    it('a wire upsert of the same snapshot is not a restore (policy seeds from a missing existing)', () => {
      // Documents why the restore paths must not route through bulkUpsertSessions:
      // with no existing row the policy has nothing to carry forward.
      let state = seededState();
      const snapshot = state.byAgentId['a1'];
      state = agentSessionReducer(state, removeSession('a1'));
      state = agentSessionReducer(state, bulkUpsertSessions([snapshot]));
      for (const key of policyKeys) {
        expect(readField(state, key), key).toBeUndefined();
      }
    });
  });
});

it('does not carry frontend fields or old workspace indexes across an opaque agent ID rebind', () => {
  let state = agentSessionReducer(
    initialState,
    bulkUpsertSessions([makeSession('shared-origin', 'workspace-a')]),
  );
  state = agentSessionReducer(
    state,
    updateSession('shared-origin', {
      liveTurnOpen: true,
      metadataPatch: { pendingQuestionsMessageId: { op: 'set', value: 'a-marker' } },
    }),
  );
  state = agentSessionReducer(
    state,
    bulkUpsertSessions([makeSession('shared-origin', 'workspace-b')]),
  );
  expect(state.byAgentId['shared-origin'].workspaceId).toBe('workspace-b');
  expect(state.byAgentId['shared-origin'].liveTurnOpen).not.toBe(true);
  expect(state.byAgentId['shared-origin'].metadata?.pendingQuestionsMessageId).toBeUndefined();
  expect(state.agentIdsByWorkspace['workspace-a'] ?? []).not.toContain('shared-origin');
});

describe('background mode request state', () => {
  it('tracks independent agents and clears only the settled request', () => {
    let state = agentSessionReducer(initialState, setAgentBackgroundPending('a', true));
    state = agentSessionReducer(state, setAgentBackgroundPending('b', true));
    expect(state.backgroundModePending).toEqual({ a: true, b: true });
    state = agentSessionReducer(state, setAgentBackgroundPending('a', false));
    expect(state.backgroundModePending).toEqual({ b: true });
    expect(state.byAgentId).toEqual({});
  });
});

// ===========================================================================
// One contiguous window: the transcript never holds a gap
// ===========================================================================

describe('history window stays contiguous (no gaps)', () => {
  const BASE_MS = Date.parse('2024-01-01T00:00:00.000Z');
  const ts = (i: number) => new Date(BASE_MS + i * 1000).toISOString();
  const row = (i: number) => makeUniqueMessage(`m-${i}`, 'user', ts(i));
  const rows = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, k) => row(from + k));
  const ids = (messages: AgentMessage[] | undefined) => (messages ?? []).map((m) => m.id);

  function withWindow(tail: AgentMessage[], history: AgentMessage[]) {
    return agentSessionReducer(
      agentSessionReducer(
        initialState,
        upsertSession(makeSession('a1', 'ws-1', { messages: tail })),
      ),
      prependHistoryMessages('a1', history),
    );
  }

  const writers: Array<
    [string, (tail: AgentMessage[]) => Parameters<typeof agentSessionReducer>[1]]
  > = [
    ['session upsert', (tail) => upsertSession(makeSession('a1', 'ws-1', { messages: tail }))],
    ['message replacement', (tail) => replaceMessages('a1', tail)],
    ['session update', (tail) => updateSession('a1', { messages: tail })],
  ];

  describe.each(writers)('%s', (_name, write) => {
    it('moves the older rows it drops into the attached window', () => {
      const state = agentSessionReducer(withWindow(rows(10, 20), rows(5, 9)), write(rows(15, 20)));
      const segment = state.historySegmentsByAgentId?.['a1'];
      expect(ids(segment?.messages)).toEqual(ids(rows(5, 14)));
      expect(segment?.detachedFromTail).toBe(false);
      expect(ids(state.byAgentId['a1'].messages)).toEqual(ids(rows(15, 20)));
    });

    it('drops the attached window when nothing joins it to the new tail', () => {
      const state = agentSessionReducer(withWindow(rows(10, 20), rows(5, 9)), write(rows(40, 45)));
      expect(state.historySegmentsByAgentId?.['a1']).toBeUndefined();
      expect(ids(state.byAgentId['a1'].messages)).toEqual(ids(rows(40, 45)));
    });

    it('forgets a reached start when the tail drops rows and no window rows hold them', () => {
      let state = agentSessionReducer(
        initialState,
        upsertSession(makeSession('a1', 'ws-1', { messages: rows(10, 20) })),
      );
      state = agentSessionReducer(state, prependHistoryMessages('a1', []));
      state = agentSessionReducer(state, setHistoryOldestReached('a1'));
      state = agentSessionReducer(state, write(rows(15, 20)));
      expect(state.historySegmentsByAgentId?.['a1']?.oldestReached ?? false).toBe(false);
      expect(state.historySegmentsByAgentId?.['a1']?.messages ?? []).toEqual([]);
    });
  });

  it('live appends past the tail cap move the pruned rows into the attached window', () => {
    const tail = Array.from({ length: MAX_MESSAGES_PER_AGENT }, (_, i) => row(i + 1000));
    let state = withWindow(tail, [row(1), row(2)]);
    state = agentSessionReducer(state, addMessage('a1', row(5000)));
    state = agentSessionReducer(state, addMessage('a1', row(5001)));
    const segment = state.historySegmentsByAgentId?.['a1'];
    expect(ids(segment?.messages)).toEqual(['m-1', 'm-2', 'm-1000', 'm-1001']);
    expect(segment?.detachedFromTail).toBe(false);
    expect(state.byAgentId['a1'].tailCapPruned).toBe(true);
  });

  it('caps an attached window that live growth keeps feeding, pruning its oldest side', () => {
    const tail = Array.from({ length: MAX_MESSAGES_PER_AGENT }, (_, i) => row(i + 10_000));
    let state = withWindow(tail, rows(1, 5));
    state = agentSessionReducer(state, setHistoryOldestReached('a1'));
    for (let i = 0; i < HISTORY_SEGMENT_MAX + 10; i++) {
      state = agentSessionReducer(state, addMessage('a1', row(20_000 + i)));
    }
    const segment = state.historySegmentsByAgentId?.['a1'];
    expect(segment?.messages).toHaveLength(HISTORY_SEGMENT_MAX);
    expect(segment?.detachedFromTail).toBe(false);
    expect(segment?.oldestReached).toBe(false);
    const newestWindowRow = segment!.messages[HISTORY_SEGMENT_MAX - 1];
    const oldestTailRow = state.byAgentId['a1'].messages[0];
    expect(Number(newestWindowRow.id.slice(2)) + 1).toBe(Number(oldestTailRow.id.slice(2)));
  });

  it('walking up past the window cap detaches the window instead of opening a hole', () => {
    let state = withWindow(rows(10_000, 10_010), rows(5_000, 9_999));
    state = agentSessionReducer(state, prependHistoryMessages('a1', rows(4_000, 4_999)));
    const segment = state.historySegmentsByAgentId?.['a1'];
    expect(segment?.messages).toHaveLength(HISTORY_SEGMENT_MAX);
    expect(segment?.messages[0]?.id).toBe('m-4000');
    expect(segment?.detachedFromTail).toBe(true);
  });

  it('a forward page that reaches the newest row attaches the window even without tail overlap', () => {
    let state = agentSessionReducer(
      initialState,
      upsertSession(
        makeSession('a1', 'ws-1', { messages: [makeUniqueMessage('live-x', 'user', ts(99))] }),
      ),
    );
    state = agentSessionReducer(state, seedHistoryAround('a1', rows(1, 2), 0));
    expect(state.historySegmentsByAgentId?.['a1']?.detachedFromTail).toBe(true);
    state = agentSessionReducer(state, appendHistoryMessages('a1', rows(3, 4), true));
    const segment = state.historySegmentsByAgentId?.['a1'];
    expect(ids(segment?.messages)).toEqual(ids(rows(1, 4)));
    expect(segment?.detachedFromTail).toBe(false);
  });
});
