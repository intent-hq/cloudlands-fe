/**
 * Start On and the backend's own local runner (PROTOCOL `methods/nodes.md` →
 * "Local runners"): the runner is part of "This computer", so it is never a
 * choice, even though it stays a machine row for the agents that run on it.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ConnectionRecord } from '$shared/types/connections';
import { parseRemoteMachine, type RemoteMachine } from '$shared/types/remote-machines';
import { store } from '$store/renderer/store';
import { connectionsListReceived } from '$store/renderer/slices/connections/connections-slice';
import { admitLegacyPrincipal } from '../../test/fixtures/principal-state';
import { remoteMachinesLoaded } from './remote-machines-slice';
import {
  selectEffectiveStartOn,
  selectRemoteMachines,
  selectStartOnOptions,
  selectStartOnVisible,
  selectSubmittedStartOn,
} from './remote-machines-selectors';
import {
  initialAgentPlacement,
  START_ON_BACKEND,
  START_ON_HOST,
  startOnWithoutLocalRunner,
} from './start-on';

const backend: ConnectionRecord = {
  id: 'hub',
  label: 'Hub server',
  host: '192.0.2.1',
  port: 5179,
  fingerprint: 'AA:01',
  isLocal: false,
  status: 'connected',
};

const wire = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  hosts: ['127.0.0.1'],
  port: 5179,
  fingerprint: `FP:${id}`,
  state: 'connected',
  runningAgents: 0,
  addedAt: '2026-11-01T00:00:00Z',
  ...extra,
});

const RUNNER = parseRemoteMachine(
  wire('d-runner', 'This computer (isolated)', { localRunner: true }),
) as RemoteMachine;
const STUDIO = parseRemoteMachine(wire('d-mac', 'Mac Studio')) as RemoteMachine;

function seed(machines: RemoteMachine[], machinesFirst = false) {
  store.dispatch(
    connectionsListReceived({
      connections: [backend],
      activeId: backend.id,
      windowBackendId: backend.id,
    }),
  );
  admitLegacyPrincipal('owner', {});
  store.dispatch(
    remoteMachinesLoaded({
      supported: true,
      initialAgentPlacement: true,
      machineOrder: true,
      order: [
        ...(machinesFirst ? [] : [{ kind: 'local' as const, name: backend.label }]),
        ...machines
          .filter((machine) => !machine.localRunner)
          .map((machine) => ({ kind: 'machine' as const, nodeId: machine.id, name: machine.name })),
        ...(machinesFirst ? [{ kind: 'local' as const, name: backend.label }] : []),
      ],
      localFingerprint: null,
      executorBackends: null,
      machines,
    }),
  );
}

beforeEach(() => store.init());
afterEach(() => store.dispose());

describe('parseRemoteMachine localRunner', () => {
  it('keeps the mark only when it is exactly true', () => {
    expect(RUNNER.localRunner).toBe(true);
    for (const value of [false, 'true', 1, null])
      expect(parseRemoteMachine(wire('d-x', 'X', { localRunner: value }))).not.toHaveProperty(
        'localRunner',
      );
    expect(STUDIO).not.toHaveProperty('localRunner');
  });
});

describe('Start On with a local runner', () => {
  it('does not offer the runner, which stays a machine row', () => {
    seed([STUDIO, RUNNER]);

    expect(selectStartOnOptions.select(store.state).map((option) => option.id)).toEqual([
      START_ON_HOST,
      'd-mac',
    ]);
    expect(selectRemoteMachines.select(store.state).map((machine) => machine.id)).toContain(
      'd-runner',
    );
  });

  it('reads a remembered runner as this computer, whatever the order', () => {
    // A machine leads the order, so the default row is not this computer.
    seed([STUDIO, RUNNER], true);

    expect(selectEffectiveStartOn.select(store.state, undefined)).toBe('d-mac');
    expect(selectEffectiveStartOn.select(store.state, 'd-runner')).toBe(START_ON_HOST);
    expect(startOnWithoutLocalRunner('d-runner', [STUDIO, RUNNER])).toBe(START_ON_HOST);
    expect(startOnWithoutLocalRunner('d-mac', [STUDIO, RUNNER])).toBe('d-mac');
  });

  it('submits a remembered runner as this computer, not as no placement', () => {
    // With no placement the backend walks its order, which another machine leads.
    seed([STUDIO, RUNNER], true);

    expect(initialAgentPlacement(selectSubmittedStartOn.select(store.state, 'd-runner'))).toEqual({
      target: 'local',
    });
    expect(selectSubmittedStartOn.select(store.state, undefined)).toBe('d-mac');
  });

  it('still submits an unchosen host default as no placement', () => {
    seed([STUDIO, RUNNER]);

    expect(selectSubmittedStartOn.select(store.state, undefined)).toBe(START_ON_BACKEND);
    expect(selectSubmittedStartOn.select(store.state, START_ON_HOST)).toBe(START_ON_HOST);
  });

  it('stays hidden when the runner is the only machine', () => {
    seed([RUNNER]);

    expect(selectStartOnVisible.select(store.state)).toBe(false);
    expect(selectStartOnOptions.select(store.state)).toEqual([]);
  });
});
