import { describe, expect, it } from 'vitest';
import { AgentStatus } from '$shared/types';
import type { StoreState } from '../../types';
import { selectWorkspaceFileChanges } from '../changes/changes-selectors';
import { selectGraphState } from './agent-overview-selectors';

function makeBaseState(): StoreState {
  const wsAChanges = [
    {
      relativePath: 'src/a.ts',
      status: 'modified',
      stats: { additions: 5, deletions: 2 },
    },
  ];
  return {
    workspaceEvents: {
      byWorkspaceId: {
        'ws-a': { events: [] },
        'ws-b': { events: [] },
      },
    },
    changes: {
      byWorkspaceId: {
        'ws-a': { changes: wsAChanges },
        'ws-b': { changes: [] },
      },
      agentStats: {
        'agent-a': { additions: 5, deletions: 2 },
        'agent-b': { additions: 0, deletions: 0 },
      },
    },
    workspaceAgents: {
      byWorkspaceId: {
        'ws-a': { agentIds: ['agent-a'], foregroundAgentIds: ['agent-a'] },
        'ws-b': { agentIds: ['agent-b'], foregroundAgentIds: ['agent-b'] },
      },
    },
    agentSessions: {
      byAgentId: {
        'agent-a': {
          id: 'agent-a',
          workspaceId: 'ws-a',
          name: 'Agent A',
          status: AgentStatus.RuntimeIdle,
          messages: [],
        },
        'agent-b': {
          id: 'agent-b',
          workspaceId: 'ws-b',
          name: 'Agent B',
          status: AgentStatus.Active,
          isStreaming: true,
          messages: [
            { id: 'm1', role: 'assistant', contentBlocks: [{ type: 'text', text: 'hi' }] },
          ],
        },
      },
    },
    workspaceNotes: {
      byWorkspaceId: {
        'ws-a': { notes: { ids: [], entities: {} } },
        'ws-b': { notes: { ids: [], entities: {} } },
      },
    },
  } as unknown as StoreState;
}

describe('selectWorkspaceFileChanges & selectGraphState memoization', () => {
  it('memoizes selectWorkspaceFileChanges by the TrackedChange[] array reference', () => {
    const state = makeBaseState();
    const first = selectWorkspaceFileChanges.select(state, 'ws-a');
    const second = selectWorkspaceFileChanges.select(state, 'ws-a');
    expect(second).toBe(first);
    expect(first).toEqual([{ path: 'src/a.ts', additions: 5, deletions: 2, action: 'modify' }]);
  });

  it('does not invalidate selectGraphState for ws-a when an agent in ws-b streams', () => {
    const state1 = makeBaseState();
    const graph1 = selectGraphState.select(state1, 'ws-a');

    // Simulate a streaming token dispatch in unrelated workspace ws-b:
    // replaces state.agentSessions.byAgentId and state.changes.agentStats,
    // leaving ws-a's agent-a reference untouched.
    const state2 = {
      ...state1,
      agentSessions: {
        ...state1.agentSessions,
        byAgentId: {
          ...state1.agentSessions.byAgentId,
          'agent-b': {
            ...state1.agentSessions.byAgentId['agent-b'],
            messages: [
              { id: 'm1', role: 'assistant', contentBlocks: [{ type: 'text', text: 'hi there' }] },
            ],
          },
        },
      },
      changes: {
        ...state1.changes,
        agentStats: {
          ...state1.changes.agentStats,
          'agent-b': { additions: 1, deletions: 0 },
        },
      },
    } as unknown as StoreState;

    const graph2 = selectGraphState.select(state2, 'ws-a');
    expect(graph2).toBe(graph1);
  });
});
