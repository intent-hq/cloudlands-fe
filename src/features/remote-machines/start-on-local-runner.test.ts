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
  selectStartOnMachines,
  selectStartOnOptions,
  selectStartOnVisible,
} from './remote-machines-selectors';
import { START_ON_HOST } from './start-on';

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

function seed(machines: RemoteMachine[]) {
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
        { kind: 'local', name: backend.label },
        ...machines
          .filter((machine) => !machine.localRunner)
          .map((machine) => ({ kind: 'machine' as const, nodeId: machine.id, name: machine.name })),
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
    expect(selectStartOnMachines.select(store.state).map((machine) => machine.id)).toEqual([
      'd-mac',
    ]);
    expect(selectRemoteMachines.select(store.state).map((machine) => machine.id)).toContain(
      'd-runner',
    );
  });

  it('falls back from a remembered runner to the default row', () => {
    seed([STUDIO, RUNNER]);

    expect(selectEffectiveStartOn.select(store.state, 'd-runner')).toBe(
      selectEffectiveStartOn.select(store.state, undefined),
    );
    expect(selectEffectiveStartOn.select(store.state, 'd-mac')).toBe('d-mac');
  });

  it('stays hidden when the runner is the only machine', () => {
    seed([RUNNER]);

    expect(selectStartOnVisible.select(store.state)).toBe(false);
    expect(selectStartOnOptions.select(store.state)).toEqual([]);
  });
});
