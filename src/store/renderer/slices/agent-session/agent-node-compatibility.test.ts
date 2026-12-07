import { describe, expect, it } from 'vitest';
import { AgentSessionSchema } from '$shared/schemas';
import { AgentStatus, type AgentSession } from '$shared/types';
import { AgentId, WorkspaceId } from '$shared/types/branded-ids';
import { isAgentRunningState } from '$shared/utils/agent-runtime-state';
import { eventReceived } from '../workspace-events/workspace-events-slice';
import { agentSessionReducer, initialState, bulkUpsertSessions } from './agent-session-slice';
import type { WorkspaceEvent } from '$features/events/types';

// Independent examples from protocol §5.50, including checkpoint ordering at
// equal journal watermarks (fixtures/nodes/contract.json, reverse completion).
const checkpoint = (revision: string, epoch = '1') => ({
  id: `checkpoint-${epoch}-${revision}`,
  assignmentEpoch: epoch,
  captureRevision: revision,
  capturedAt: '2026-09-28T09:00:00Z',
  committedAt: '2026-09-28T09:00:01Z',
});
const remote = {
  nodeId: 'node-build',
  leaseId: 'lease-build',
  nodeState: 'offline',
  placement: {
    target: 'remote',
    checkout: 'isolated',
    os: 'linux',
    nodeId: 'node-build',
    exclusive: true,
  },
  effectiveIsolation: 'isolated',
  nodePath: '/node/private/checkout',
  checkpoint: checkpoint('10'),
};
const session = (extra = {}): AgentSession => ({
  id: AgentId('agent-remote'),
  backendSessionId: null,
  workspaceId: WorkspaceId('ws-remote'),
  name: 'Remote',
  status: AgentStatus.Active,
  messages: [],
  createdAt: '2026-09-28T09:00:00Z',
  updatedAt: '2026-09-28T09:00:00Z',
  ...extra,
});
const event = (type: string, data: object) =>
  eventReceived('ws-remote', {
    id: 'event-remote',
    type,
    workspaceId: 'ws-remote',
    timestamp: '2026-09-28T09:00:02Z',
    data: { agentId: 'agent-remote', workspaceId: 'ws-remote', ...data },
  } as WorkspaceEvent);
const upsertSession = (value: AgentSession) =>
  bulkUpsertSessions([value], { preserveExplicitRuntimeFlags: true });
const row = (state: typeof initialState) => state.byAgentId['agent-remote'];

describe('node agent compatibility', () => {
  it.each(['x86_64', 'aarch64'])(
    'preserves resolved %s placement and partial projection provenance',
    (arch) => {
      const resolved = { ...remote, placement: { ...remote.placement, arch } };
      expect(AgentSessionSchema.parse(session(resolved))).toMatchObject(resolved);
      let state = agentSessionReducer(initialState, upsertSession(session()));
      state = agentSessionReducer(state, event('agent:updated', resolved));
      expect(row(state)).toMatchObject(resolved);
      state = agentSessionReducer(state, bulkUpsertSessions([session()]));
      expect(row(state)).toMatchObject(resolved);
      state = agentSessionReducer(state, event('hub:checkpoint', { checkpoint: checkpoint('11') }));
      expect(row(state)).toMatchObject({ ...resolved, checkpoint: checkpoint('11') });
    },
  );
  it('round-trips remote and legacy sessions through validation', () => {
    expect(AgentSessionSchema.parse(session({ ...remote, status: 'halted' }))).toMatchObject(
      remote,
    );
    expect(AgentSessionSchema.parse(session())).not.toHaveProperty('placement');
    expect(AgentSessionSchema.parse(session({ ...remote, status: 'resuming' })).status).toBe(
      'resuming',
    );
  });
  it('rejects invalid placement and malformed checkpoint ordering fields', () => {
    for (const placement of [
      { target: 'remote', checkout: 'shared' },
      { target: 'local', checkout: 'isolated', exclusive: true },
      { target: 'remote', checkout: 'isolated', arch: 'invalid' },
      { target: 'remote', checkout: 'isolated', unknown: true },
      { arch: 'aarch64' },
      {},
    ]) {
      expect(AgentSessionSchema.safeParse(session({ placement })).success).toBe(false);
    }
    for (const revision of ['-1', '1e3', '18446744073709551616', 'invalid']) {
      expect(
        AgentSessionSchema.safeParse(session({ checkpoint: checkpoint(revision) })).success,
      ).toBe(false);
    }
  });
  it('does not swallow a placement-only subscription update', () => {
    const before = agentSessionReducer(initialState, upsertSession(session()));
    const after = agentSessionReducer(before, upsertSession(session(remote)));
    expect(row(after)).toMatchObject(remote);
  });
  it('keeps the newest numeric checkpoint on list reload and reordered events', () => {
    let state = agentSessionReducer(initialState, upsertSession(session(remote)));
    state = agentSessionReducer(
      state,
      bulkUpsertSessions([session({ ...remote, checkpoint: checkpoint('9') })]),
    );
    expect(row(state)).toHaveProperty('checkpoint.id', 'checkpoint-1-10');
    state = agentSessionReducer(
      state,
      event('hub:checkpoint', { checkpoint: checkpoint('9007199254740993') }),
    );
    state = agentSessionReducer(
      state,
      event('hub:checkpoint', { checkpoint: checkpoint('9007199254740992') }),
    );
    expect(row(state)).toHaveProperty('checkpoint.id', 'checkpoint-1-9007199254740993');
    state = agentSessionReducer(
      state,
      event('hub:checkpoint', { checkpoint: checkpoint('1', '2') }),
    );
    expect(row(state)).toHaveProperty('checkpoint.id', 'checkpoint-2-1');
    state = agentSessionReducer(
      state,
      event('agent:updated', { checkpoint: { ...checkpoint('1', '2'), id: 'conflicting-id' } }),
    );
    expect(row(state)).toHaveProperty('checkpoint.id', 'checkpoint-2-1');
    state = agentSessionReducer(
      state,
      event('hub:checkpoint', { checkpoint: checkpoint('not-a-number') }),
    );
    expect(row(state)).toHaveProperty('checkpoint.id', 'checkpoint-2-1');
  });
  it('applies placement/status events and stops stale running flags on halt', () => {
    let state = agentSessionReducer(initialState, upsertSession(session({ isStreaming: true })));
    state = agentSessionReducer(state, event('agent:updated', remote));
    expect(row(state)).toMatchObject(remote);
    state = agentSessionReducer(
      state,
      event('agent:status-changed', { status: 'halted', nodeState: 'offline' }),
    );
    expect(row(state)).toMatchObject({ status: 'halted', isStreaming: false });
    expect(isAgentRunningState(row(state))).toBe(false);
    state = agentSessionReducer(
      state,
      event('agent:status-changed', { status: 'resuming', nodeState: 'ready' }),
    );
    expect(row(state)).toMatchObject({ status: 'resuming', nodeState: 'ready' });
    expect(isAgentRunningState(row(state))).toBe(true);
  });
  it('keeps node path provenance when a legacy-shaped reload omits additive fields', () => {
    let state = agentSessionReducer(initialState, upsertSession(session(remote)));
    state = agentSessionReducer(state, bulkUpsertSessions([session()]));
    expect(row(state)).toMatchObject(remote);
  });
  it('keeps the machine name and placement error when an agent.list row omits them', () => {
    // Legacy pre-#2956 rows stripped all placed-agent fields; only detail reads carried them.
    const detail = {
      ...remote,
      nodeName: 'Build box',
      placementError: { code: 'remote-launch-failed', detail: 'node-capacity: full' },
    };
    let state = agentSessionReducer(initialState, upsertSession(session(detail)));
    state = agentSessionReducer(state, bulkUpsertSessions([session({ name: 'Renamed' })]));
    expect(row(state)).toMatchObject({
      name: 'Renamed',
      nodeName: 'Build box',
      placementError: detail.placementError,
    });
  });
  it('clears placementError when a placed-agent snapshot omits it', () => {
    const failed = {
      ...remote,
      nodeName: 'Build box',
      effectiveIsolation: 'pending',
      status: AgentStatus.Error,
      placementError: {
        code: 'node-agent-start-failed',
        detail: 'request `initialize` timed out',
      },
    };
    let state = agentSessionReducer(initialState, upsertSession(session(failed)));
    expect(row(state)?.placementError).toEqual(failed.placementError);

    // Retry starts: placed snapshot still pending, but placementError is cleared on the wire.
    state = agentSessionReducer(
      state,
      bulkUpsertSessions(
        [
          session({
            ...remote,
            nodeName: 'Build box',
            effectiveIsolation: 'pending',
            status: AgentStatus.Active,
          }),
        ],
        { listProjection: true },
      ),
    );
    expect(row(state)?.placementError).toBeUndefined();

    // Agent fails again, then succeeds and replies (effectiveIsolation: 'isolated', no placementError).
    state = agentSessionReducer(state, upsertSession(session(failed)));
    expect(row(state)?.placementError).toEqual(failed.placementError);
    state = agentSessionReducer(
      state,
      bulkUpsertSessions([
        session({
          ...remote,
          nodeName: 'Build box',
          effectiveIsolation: 'isolated',
          status: AgentStatus.Idle,
        }),
      ]),
    );
    expect(row(state)?.placementError).toBeUndefined();
    expect(row(state)?.effectiveIsolation).toBe('isolated');

    // Cloud agent retries after a start failure: cloudStart returns and placementError is omitted.
    const cloudFailed = session({
      placement: { target: 'e2b', checkout: 'isolated' },
      nodeName: 'E2B',
      effectiveIsolation: 'pending',
      status: AgentStatus.Error,
      placementError: { code: 'cloud-machine-unavailable', detail: 'sandbox failed' },
    });
    state = agentSessionReducer(initialState, upsertSession(cloudFailed));
    expect(row(state)?.placementError).toEqual(cloudFailed.placementError);
    state = agentSessionReducer(
      state,
      bulkUpsertSessions(
        [
          session({
            placement: { target: 'e2b', checkout: 'isolated' },
            nodeName: 'E2B',
            effectiveIsolation: 'pending',
            status: AgentStatus.Active,
            cloudStart: { step: 'creating-sandbox' },
          }),
        ],
        { listProjection: true },
      ),
    );
    expect(row(state)?.placementError).toBeUndefined();
    expect(row(state)?.cloudStart).toEqual({ step: 'creating-sandbox' });
  });
  it('clears placementError when an agent:updated event reports isolated or cloudStart', () => {
    const failed = {
      ...remote,
      effectiveIsolation: 'pending',
      placementError: {
        code: 'node-agent-start-failed',
        detail: 'request `initialize` timed out',
      },
    };
    let state = agentSessionReducer(initialState, upsertSession(session(failed)));
    state = agentSessionReducer(state, event('agent:updated', { effectiveIsolation: 'isolated' }));
    expect(row(state)?.effectiveIsolation).toBe('isolated');
    expect(row(state)?.placementError).toBeUndefined();

    state = agentSessionReducer(initialState, upsertSession(session(failed)));
    state = agentSessionReducer(
      state,
      event('agent:updated', { cloudStart: { step: 'creating-sandbox' } }),
    );
    expect(row(state)?.cloudStart).toEqual({ step: 'creating-sandbox' });
    expect(row(state)?.placementError).toBeUndefined();
  });
  it('keeps setup output from a detail read until the setup starts over', () => {
    // Rows and channel deltas omit setup output; only detail reads carry it.
    const startedAt = '2026-09-28T09:00:01Z';
    const output = 'Fetching packages/intentd\u2026\nnpm ci\n';
    const pending = { ...remote, effectiveIsolation: 'pending' };
    let state = agentSessionReducer(
      initialState,
      upsertSession(
        session({
          ...pending,
          setup: { state: 'running', startedAt, output, outputTruncated: true },
        }),
      ),
    );
    state = agentSessionReducer(
      state,
      bulkUpsertSessions([session({ ...pending, setup: { state: 'running', startedAt } })]),
    );
    expect(row(state)?.setup).toEqual({
      state: 'running',
      startedAt,
      output,
      outputTruncated: true,
    });
    state = agentSessionReducer(
      state,
      event('agent:updated', {
        effectiveIsolation: 'isolated',
        setup: { state: 'failed', exitCode: 2, startedAt, finishedAt: '2026-09-28T09:00:09Z' },
      }),
    );
    expect(row(state)?.setup).toMatchObject({ state: 'failed', exitCode: 2, output });
    state = agentSessionReducer(state, event('agent:updated', { setup: { state: 'pending' } }));
    expect(row(state)?.setup).toEqual({ state: 'pending' });
  });
  it('keeps checkout output through pending deltas and into the setup run', () => {
    const checkout = 'Fetching packages/intentd\u2026\n';
    const pending = { ...remote, effectiveIsolation: 'pending' };
    let state = agentSessionReducer(
      initialState,
      upsertSession(session({ ...pending, setup: { state: 'pending', output: checkout } })),
    );
    state = agentSessionReducer(state, event('agent:updated', { setup: { state: 'pending' } }));
    expect(row(state)?.setup).toEqual({ state: 'pending', output: checkout });
    const startedAt = '2026-09-28T09:00:01Z';
    state = agentSessionReducer(
      state,
      event('agent:updated', { setup: { state: 'running', startedAt } }),
    );
    expect(row(state)?.setup).toEqual({ state: 'running', startedAt, output: checkout });
    state = agentSessionReducer(
      state,
      event('agent:updated', { setup: { state: 'running', startedAt: '2026-09-28T10:00:00Z' } }),
    );
    expect(row(state)?.setup).not.toHaveProperty('output');
  });
  it('drops an unknown setup shape without losing the other placement fields', () => {
    let state = agentSessionReducer(initialState, upsertSession(session()));
    state = agentSessionReducer(
      state,
      event('agent:updated', { ...remote, setup: { state: 'warming-up' } }),
    );
    expect(row(state)).toMatchObject(remote);
    expect(row(state)?.setup).toBeUndefined();
  });
  it('starts a reused agent ID with only its new workspace node provenance', () => {
    let state = agentSessionReducer(initialState, upsertSession(session(remote)));
    state = agentSessionReducer(
      state,
      bulkUpsertSessions([
        session({
          workspaceId: WorkspaceId('ws-other'),
          checkpoint: checkpoint('1'),
        }),
      ]),
    );
    expect(row(state)).toMatchObject({ workspaceId: 'ws-other', checkpoint: checkpoint('1') });
    for (const key of [
      'nodeId',
      'leaseId',
      'placement',
      'effectiveIsolation',
      'nodeState',
      'nodePath',
    ]) {
      expect(row(state)).not.toHaveProperty(key);
    }
    expect(state.agentIdsByWorkspace['ws-remote']).toBeUndefined();
    expect(state.agentIdsByWorkspace['ws-other']).toEqual(['agent-remote']);
  });
  it.each(['agent:updated', 'agent:status-changed', 'hub:checkpoint'])(
    'ignores late %s from a previous workspace while accepting the current workspace',
    (type) => {
      const current = session({
        ...remote,
        workspaceId: WorkspaceId('ws-other'),
        nodeId: 'node-other',
        nodePath: '/other/checkout',
        checkpoint: checkpoint('1'),
      });
      const before = agentSessionReducer(initialState, upsertSession(current));
      const after = agentSessionReducer(before, event(type, { ...remote, status: 'halted' }));
      expect(row(after)).toEqual(row(before));
      const accepted = agentSessionReducer(
        after,
        eventReceived('ws-other', {
          id: 'event-current',
          type,
          workspaceId: 'ws-other',
          timestamp: '2026-09-28T09:00:03Z',
          data: { agentId: 'agent-remote', workspaceId: 'ws-other', checkpoint: checkpoint('2') },
        } as WorkspaceEvent),
      );
      expect(row(accepted)).toHaveProperty('checkpoint.id', 'checkpoint-1-2');
    },
  );
  it('treats halted as stopped even with stale tool activity', () => {
    expect(
      isAgentRunningState({
        status: 'halted',
        turnInFlight: true,
        lastToolUse: { status: 'running' },
      }),
    ).toBe(false);
  });
});
