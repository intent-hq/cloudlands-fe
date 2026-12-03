import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

vi.mock('svelte', async (importOriginal) => ({
  ...(await importOriginal<typeof import('svelte')>()),
  getContext: () => undefined,
}));

const { pendingGets } = vi.hoisted(() => ({
  pendingGets: [] as Array<(result: unknown) => void>,
}));
vi.mock('$lib/client/live/backend-transport', async () =>
  (await import('../../test/mocks/backend-transport-fake')).createBackendTransportFake({
    onBackendNotification: () => () => {},
    onBackendReconnected: () => () => {},
    backendRequest: (method: string) =>
      new Promise((resolve) => {
        if (method === 'agent.get') pendingGets.push(resolve);
      }),
  }),
);

import { store as appStore } from '$store/renderer/store';
import { routeDaemonEventsNotification } from './daemon-events-bridge.client';
import { bulkUpsertSessions } from '$store/renderer/slices/agent-session/agent-session-slice';
import { ensureAgentSession } from '$features/agent/agent-read-service';
import { getAvatarStateForSession } from '$features/agent/components/agent-avatar/avatar-state';
import { selectAgentIsRunning } from '$store/renderer/slices/agent-session/agent-session-selectors';
import { getAgentPeekData } from '$lib/utils/agent-peek-utils';
import type { AgentSession } from '$shared/types';

beforeAll(() => appStore.init());
beforeEach(() => {
  pendingGets.length = 0;
});
afterAll(() => appStore.dispose());

it('converges unknown-agent lifecycle bursts with one bounded trailing recovery', async () => {
  const agentId = 'unknown-lifecycle-race';
  const workspaceId = 'ws-lifecycle-race';
  const emit = (type: string, data: Record<string, unknown>) =>
    routeDaemonEventsNotification('events.event', {
      event: {
        id: `${type}-${pendingGets.length}`,
        workspaceId,
        type,
        timestamp: '2026-10-12T00:00:00Z',
        actor: { type: 'system', id: 'daemon' },
        data: { agentId, ...data },
      },
    });
  const row = (status: string) => ({
    id: agentId,
    workspaceId,
    name: 'Racing agent',
    status,
    messageCount: 0,
    isResponding: status === 'active',
    isStreaming: status === 'active',
  });

  emit('agent:status-changed', { status: 'active', isActive: true });
  for (let i = 0; i < 8; i++) emit('agent:idle', {});
  expect(pendingGets).toHaveLength(1);
  pendingGets[0]!(row('active'));
  await vi.waitFor(() => expect(pendingGets).toHaveLength(2));
  pendingGets[1]!(row('idle'));
  await vi.waitFor(() => {
    expect(appStore.state.agentSessions.byAgentId[agentId]?.status).toBe('idle');
    expect(appStore.state.agentSessions.byAgentId[agentId]?.isResponding).toBe(false);
  });
  emit('agent:idle', {});
  expect(pendingGets).toHaveLength(2);
});

function knownAgent(id: string): AgentSession {
  return {
    id,
    workspaceId: 'ws-projection-order',
    name: 'Agent',
    status: 'active',
    isActive: true,
    isResponding: true,
    messages: [],
    createdAt: '2026-10-12T00:00:00Z',
    updatedAt: '2026-10-12T00:00:00Z',
    metadata: { specialist: 'before' },
  } as AgentSession;
}
let eventSequence = 0;
function push(agent: AgentSession, type: string, data: Record<string, unknown>) {
  routeDaemonEventsNotification('events.event', {
    event: {
      id: `projection-${++eventSequence}`,
      workspaceId: agent.workspaceId,
      type,
      timestamp: '2026-10-12T00:00:02Z',
      actor: { type: 'system', id: 'daemon' },
      data: { agentId: agent.id, ...data },
    },
  });
}

it.each([
  { turnInFlight: true },
  { isWaitingOnTool: true },
  { lastToolUse: { name: 'Run command', status: 'running' } },
])(
  'settles an unopened agent with cached activity %j on idle without a detail read',
  (activity) => {
    const agent = { ...knownAgent(`idle-activity-${eventSequence}`), ...activity };
    appStore.dispatch(bulkUpsertSessions([agent]));
    expect(selectAgentIsRunning.select(appStore.state, agent.id)).toBe(true);
    expect(getAvatarStateForSession(appStore.state.agentSessions.byAgentId[agent.id])).toBe(
      'running',
    );

    push(agent, 'agent:idle', {});

    const settled = appStore.state.agentSessions.byAgentId[agent.id];
    expect(selectAgentIsRunning.select(appStore.state, agent.id)).toBe(false);
    expect(getAvatarStateForSession(settled)).toBe('idle');
    expect(settled.turnInFlight).toBe(false);
    expect(settled.isWaitingOnTool).toBe(false);
    expect(settled.lastToolUse).toBeUndefined();
    expect(pendingGets).toHaveLength(0);

    push(agent, 'agent:status-changed', { status: 'active', isActive: true });
    expect(selectAgentIsRunning.select(appStore.state, agent.id)).toBe(true);
  },
);

it.each(['agent:idle', 'agent:status-changed'])(
  'preserves a persisted tool-only preview when %s settles activity',
  (type) => {
    const lastToolUse = { name: 'view', input: { path: 'src/a.ts' } };
    const agent = {
      ...knownAgent(`idle-persisted-tool-${type}`),
      turnInFlight: true,
      isWaitingOnTool: true,
      lastToolUse,
    };
    appStore.dispatch(bulkUpsertSessions([agent]));

    push(agent, type, { status: 'idle', isActive: false });

    const settled = appStore.state.agentSessions.byAgentId[agent.id];
    expect(selectAgentIsRunning.select(appStore.state, agent.id)).toBe(false);
    expect(getAvatarStateForSession(settled)).toBe('idle');
    expect(getAgentPeekData(settled)?.lastToolUse).toMatchObject(lastToolUse);
    expect(pendingGets).toHaveLength(0);
  },
);

it('keeps an idle transition over a busy detail snapshot already in flight', async () => {
  const agent = {
    ...knownAgent('idle-during-detail-read'),
    turnInFlight: true,
    isWaitingOnTool: true,
    lastToolUse: { name: 'Run command', status: 'running' },
  };
  appStore.dispatch(bulkUpsertSessions([agent]));
  const read = ensureAgentSession(agent.id, agent.workspaceId);
  push(agent, 'agent:idle', {});
  pendingGets[0]!(agent);
  await read;

  const settled = appStore.state.agentSessions.byAgentId[agent.id];
  expect(selectAgentIsRunning.select(appStore.state, agent.id)).toBe(false);
  expect(getAvatarStateForSession(settled)).toBe('idle');
  expect(settled.turnInFlight).toBe(false);
  expect(settled.isWaitingOnTool).toBe(false);
  expect(settled.lastToolUse).toBeUndefined();
  expect(pendingGets).toHaveLength(1);
});

it.each(['ABA', 'same-value'])(
  'preserves %s lifecycle pushes over one held detail read',
  async (sequence) => {
    const agent = knownAgent(`lifecycle-${sequence}`);
    appStore.dispatch(bulkUpsertSessions([agent]));
    const read = ensureAgentSession(agent.id, agent.workspaceId);
    if (sequence === 'ABA') push(agent, 'agent:idle', {});
    push(agent, 'agent:status-changed', { status: 'active', isActive: true, isResponding: true });
    expect(pendingGets).toHaveLength(1);
    pendingGets[0]!({
      ...agent,
      status: 'idle',
      isActive: false,
      isResponding: false,
      updatedAt: '2026-10-12T00:00:01Z',
      metadata: { specialist: 'fetched', taskNoteId: 'new-detail' },
    });
    await read;
    expect(appStore.state.agentSessions.byAgentId[agent.id]).toMatchObject({
      status: 'active',
      isActive: true,
      isResponding: true,
      updatedAt: '2026-10-12T00:00:02Z',
      metadata: { specialist: 'fetched', taskNoteId: 'new-detail' },
    });
    expect(pendingGets).toHaveLength(1);
    // A later explicit read is still authoritative when no push supersedes it.
    const fresh = ensureAgentSession(agent.id, agent.workspaceId);
    pendingGets[1]!({ ...agent, status: 'idle', isActive: false, isResponding: false });
    await fresh;
    expect(appStore.state.agentSessions.byAgentId[agent.id].isResponding).toBe(false);
    expect(pendingGets).toHaveLength(2);
  },
);

it.each(['ABA', 'same-value'])(
  'preserves %s attention clears while accepting untouched fetched metadata',
  async (sequence) => {
    const agent = knownAgent(`attention-${sequence}`);
    appStore.dispatch(bulkUpsertSessions([agent]));
    const read = ensureAgentSession(agent.id, agent.workspaceId);
    if (sequence === 'ABA') {
      push(agent, 'agent:attention-requested', {
        kind: 'discussion',
        reason: 'new question',
        agentName: 'Agent',
        parentAgentId: 'parent',
      });
      expect(appStore.state.agentSessions.byAgentId[agent.id].attentionRequestReason).toBe(
        'new question',
      );
    }
    push(agent, 'agent:updated', { attentionRequestCleared: true });
    expect(pendingGets).toHaveLength(1);
    pendingGets[0]!({
      ...agent,
      status: 'idle',
      isActive: false,
      isResponding: false,
      attentionRequestKind: 'discussion',
      attentionRequestReason: 'old question',
      attentionRequestTimestamp: '2026-10-12T00:00:01Z',
      metadata: {
        specialist: 'fetched',
        taskNoteId: 'new-detail',
        attentionRequestKind: 'discussion',
        attentionRequestReason: 'old question',
        attentionRequestTimestamp: '2026-10-12T00:00:01Z',
      },
    });
    await read;
    const stored = appStore.state.agentSessions.byAgentId[agent.id];
    expect(stored.attentionRequestKind).toBeUndefined();
    expect(stored.attentionRequestReason).toBeUndefined();
    expect(stored.attentionRequestTimestamp).toBeUndefined();
    expect(stored.metadata).toMatchObject({ specialist: 'fetched', taskNoteId: 'new-detail' });
    expect(stored.metadata?.attentionRequestKind).toBeUndefined();
    expect(stored.metadata?.attentionRequestReason).toBeUndefined();
    expect(stored.metadata?.attentionRequestTimestamp).toBeUndefined();
    expect(stored.isResponding).toBe(false);
    expect(pendingGets).toHaveLength(1);
  },
);

it('preserves a repeated absent completion-report clear over a held detail read', async () => {
  const agent = knownAgent('completion-clear');
  appStore.dispatch(bulkUpsertSessions([agent]));
  const read = ensureAgentSession(agent.id, agent.workspaceId);
  push(agent, 'agent:updated', { completionReportCleared: true });
  pendingGets[0]!({
    ...agent,
    metadata: {
      specialist: 'fetched',
      completionReport: 'old report',
      completionReportTimestamp: '2026-10-12T00:00:01Z',
    },
  });
  await read;
  const metadata = appStore.state.agentSessions.byAgentId[agent.id].metadata;
  expect(metadata?.completionReport).toBeUndefined();
  expect(metadata?.completionReportTimestamp).toBeUndefined();
  expect(metadata?.specialist).toBe('fetched');
  expect(pendingGets).toHaveLength(1);
});

it('applies a conversation goal from agent:updated without a detail read (set, then removed)', () => {
  const agent = knownAgent('goal-live-update');
  appStore.dispatch(bulkUpsertSessions([agent]));

  push(agent, 'agent:updated', { goal: 'Ship the release' });
  expect(appStore.state.agentSessions.byAgentId[agent.id].goal).toBe('Ship the release');

  push(agent, 'agent:updated', { goal: null });
  expect(appStore.state.agentSessions.byAgentId[agent.id].goal).toBeUndefined();
  expect(pendingGets).toHaveLength(0);
});

it('applies steerable from agent:updated without a detail read', () => {
  const agent = knownAgent('steerable-live-update');
  appStore.dispatch(bulkUpsertSessions([agent]));

  push(agent, 'agent:updated', { steerable: true });
  expect(appStore.state.agentSessions.byAgentId[agent.id].steerable).toBe(true);

  push(agent, 'agent:updated', { steerable: false });
  expect(appStore.state.agentSessions.byAgentId[agent.id].steerable).toBe(false);
  expect(pendingGets).toHaveLength(0);
});

it('lands a session read whose only change is steerable (handshakes keep updatedAt)', () => {
  const agent = knownAgent('steerable-same-updated-at');
  appStore.dispatch(bulkUpsertSessions([agent]));

  appStore.dispatch(bulkUpsertSessions([{ ...agent, steerable: true }]));
  expect(appStore.state.agentSessions.byAgentId[agent.id].steerable).toBe(true);
});

it('lands a session read whose only change is the goal (goal writes keep updatedAt)', () => {
  const agent = knownAgent('goal-same-updated-at');
  appStore.dispatch(bulkUpsertSessions([agent]));

  appStore.dispatch(bulkUpsertSessions([{ ...agent, goal: 'Keep CI green' }]));
  expect(appStore.state.agentSessions.byAgentId[agent.id].goal).toBe('Keep CI green');

  appStore.dispatch(bulkUpsertSessions([agent]));
  expect(appStore.state.agentSessions.byAgentId[agent.id].goal).toBeUndefined();
});

it('carries goalSetBy with the goal on agent:updated and drops it with the goal', () => {
  const agent = knownAgent('goal-set-by-live-update');
  appStore.dispatch(bulkUpsertSessions([agent]));
  const alice = { principalId: 'p-alice', displayName: 'Alice', login: 'alice' };

  push(agent, 'agent:updated', { goal: 'Ship the release', goalSetBy: alice });
  expect(appStore.state.agentSessions.byAgentId[agent.id].goalSetBy).toEqual(alice);

  // A write by an unknown principal replaces the attribution with none.
  push(agent, 'agent:updated', { goal: 'Ship it later', goalSetBy: null });
  expect(appStore.state.agentSessions.byAgentId[agent.id].goal).toBe('Ship it later');
  expect(appStore.state.agentSessions.byAgentId[agent.id].goalSetBy).toBeUndefined();

  push(agent, 'agent:updated', { goal: 'Ship the release', goalSetBy: alice });
  push(agent, 'agent:updated', { goal: null, goalSetBy: null });
  expect(appStore.state.agentSessions.byAgentId[agent.id].goal).toBeUndefined();
  expect(appStore.state.agentSessions.byAgentId[agent.id].goalSetBy).toBeUndefined();
  expect(pendingGets).toHaveLength(0);
});

it('lands a session read whose only change is who set the goal', () => {
  const agent = { ...knownAgent('goal-set-by-same-updated-at'), goal: 'Keep CI green' };
  appStore.dispatch(bulkUpsertSessions([agent]));
  const bob = { principalId: 'p-bob', displayName: null, login: 'bob' };

  appStore.dispatch(bulkUpsertSessions([{ ...agent, goalSetBy: bob }]));
  expect(appStore.state.agentSessions.byAgentId[agent.id].goalSetBy).toEqual(bob);
});
