/**
 * Start On under the `leastBusy` machine strategy (PROTOCOL `methods/nodes.md`
 * → "Machine strategy"): a create with no placement walks runners ranked by
 * load, while an explicit runner skips the ranking. So the pickers lead with an
 * "Auto" row that is the default and is sent as no placement; a
 * remembered explicit choice still wins. Under `order` nothing changes.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ConnectionRecord, DaemonMode } from '$shared/types/connections';
import type {
  MachineOrderRow,
  MachineStrategy,
  RemoteMachine,
} from '$shared/types/remote-machines';
import { store } from '$store/renderer/store';
import { connectionsListReceived } from '$store/renderer/slices/connections/connections-slice';
import { admitLegacyPrincipal } from '../../test/fixtures/principal-state';
import { proposalStartOnChoices } from '$lib/components/chat/proposals/proposal-start-on';
import { remoteMachinesLoaded } from './remote-machines-slice';
import {
  selectEffectiveStartOn,
  selectStartOnOptions,
  selectStartOnRows,
} from './remote-machines-selectors';
import {
  initialAgentPlacement,
  START_ON_BACKEND,
  START_ON_HOST,
  startOnDefault,
  startOnModelMachineId,
  startOnSubmitted,
} from './start-on';

const backend: ConnectionRecord = {
  id: 'hub',
  label: 'Hub server',
  host: '192.0.2.1',
  port: 5179,
  fingerprint: 'AA:01',
  isLocal: false,
  status: 'connected',
  hostOs: 'linux',
  hostArch: 'x86_64',
};

function machine(id: string, name: string, state: RemoteMachine['state'] = 'connected') {
  return {
    id,
    name,
    platform: { os: 'macos', arch: 'aarch64' },
    hosts: [],
    port: 5179,
    fingerprint: `FP:${id}`,
    state,
    runningAgents: 0,
    addedAt: '2026-11-01T00:00:00Z',
  } satisfies RemoteMachine;
}

const FULL_ORDER: MachineOrderRow[] = [
  { kind: 'machine', nodeId: 'd-pc', name: 'Gaming PC' },
  { kind: 'local', name: 'Hub server' },
  { kind: 'machine', nodeId: 'd-mac', name: 'Mac Studio' },
];
const ORCHESTRATOR_ORDER = FULL_ORDER.filter((row) => row.kind !== 'local');

function seed({
  daemonMode,
  strategy,
  machineStrategy = true,
  order = daemonMode === 'orchestrator' ? ORCHESTRATOR_ORDER : FULL_ORDER,
  machines = [machine('d-mac', 'Mac Studio'), machine('d-pc', 'Gaming PC')],
}: {
  daemonMode?: DaemonMode;
  strategy: MachineStrategy;
  machineStrategy?: boolean;
  order?: MachineOrderRow[];
  machines?: RemoteMachine[];
}) {
  store.dispatch(
    connectionsListReceived({
      connections: [backend],
      activeId: backend.id,
      windowBackendId: backend.id,
    }),
  );
  admitLegacyPrincipal('owner', {}, daemonMode);
  store.dispatch(
    remoteMachinesLoaded({
      supported: true,
      initialAgentPlacement: true,
      machineOrder: true,
      machineStrategy,
      strategy,
      order,
      localFingerprint: null,
      executorBackends: null,
      machines,
    }),
  );
}

/** The placement the New Workspace dialog submits for a remembered choice. */
function submittedPlacement(remembered: string | undefined) {
  const effective = selectEffectiveStartOn.select(store.state, remembered);
  return initialAgentPlacement(startOnSubmitted(remembered, effective));
}

beforeEach(() => store.init());
afterEach(() => store.dispose());

describe('Start On under Least busy', () => {
  it('leads with an Auto row, then the rows in the stored order', () => {
    seed({ strategy: 'leastBusy' });
    const options = selectStartOnOptions.select(store.state);

    expect(options.map((option) => option.id)).toEqual([
      START_ON_BACKEND,
      'd-pc',
      START_ON_HOST,
      'd-mac',
    ]);
    expect(options[0]).toMatchObject({
      label: 'Auto',
      disabled: false,
    });
  });

  it('defaults to Auto and submits no placement, so the backend ranks by load', () => {
    seed({ strategy: 'leastBusy' });
    expect(startOnDefault(selectStartOnRows.select(store.state))).toBe(START_ON_BACKEND);
    expect(selectEffectiveStartOn.select(store.state, undefined)).toBe(START_ON_BACKEND);
    expect(submittedPlacement(undefined)).toBeUndefined();
    // Picking Auto explicitly remembers '' and submits the same.
    expect(submittedPlacement(START_ON_BACKEND)).toBeUndefined();
  });

  it('keeps a remembered explicit runner or host over the Auto default', () => {
    seed({ strategy: 'leastBusy' });
    expect(selectEffectiveStartOn.select(store.state, 'd-mac')).toBe('d-mac');
    expect(submittedPlacement('d-mac')).toEqual({
      target: 'remote',
      checkout: 'isolated',
      nodeId: 'd-mac',
    });
    expect(submittedPlacement(START_ON_HOST)).toEqual({ target: 'local' });
  });

  it('falls back to Auto when the remembered runner is gone', () => {
    seed({ strategy: 'leastBusy' });
    expect(selectEffectiveStartOn.select(store.state, 'd-gone')).toBe(START_ON_BACKEND);
    expect(submittedPlacement('d-gone')).toBeUndefined();
  });

  it('offers Auto on an orchestrator and lists the first usable runner for its models', () => {
    seed({ daemonMode: 'orchestrator', strategy: 'leastBusy' });
    const options = selectStartOnOptions.select(store.state);

    expect(options.map((option) => option.id)).toEqual([START_ON_BACKEND, 'd-pc', 'd-mac']);
    expect(selectEffectiveStartOn.select(store.state, undefined)).toBe(START_ON_BACKEND);
    expect(submittedPlacement(undefined)).toBeUndefined();
    expect(startOnModelMachineId(START_ON_BACKEND, options, true)).toBe('d-pc');
  });

  it("keeps the host's own models for Auto on a Full backend", () => {
    seed({ strategy: 'leastBusy' });
    const options = selectStartOnOptions.select(store.state);
    expect(startOnModelMachineId(START_ON_BACKEND, options, false)).toBeUndefined();
  });

  it('offers Auto in a proposal card and keeps it as no placement', () => {
    seed({ strategy: 'leastBusy' });
    const rows = selectStartOnRows.select(store.state);
    const choices = proposalStartOnChoices(rows, startOnDefault(rows), 'Unknown');

    expect(choices.options[0].id).toBe(START_ON_BACKEND);
    expect(choices.unavailable).toBeNull();
    expect(initialAgentPlacement(startOnSubmitted(START_ON_BACKEND, START_ON_BACKEND))).toBe(
      undefined,
    );
  });
});

describe('Start On under First available in order', () => {
  it('has no Auto row and still preselects the first usable row', () => {
    seed({ strategy: 'order' });
    const options = selectStartOnOptions.select(store.state);

    expect(options.map((option) => option.id)).toEqual(['d-pc', START_ON_HOST, 'd-mac']);
    expect(selectEffectiveStartOn.select(store.state, undefined)).toBe('d-pc');
    expect(submittedPlacement(undefined)).toEqual({
      target: 'remote',
      checkout: 'isolated',
      nodeId: 'd-pc',
    });
  });

  it('has no Auto row when the backend lacks the machineStrategy capability', () => {
    seed({ strategy: 'leastBusy', machineStrategy: false });
    expect(selectStartOnOptions.select(store.state).map((option) => option.id)).toEqual([
      'd-pc',
      START_ON_HOST,
      'd-mac',
    ]);
  });

  it('skips onRequest rows for the automatic Start On default while keeping them selectable', () => {
    seed({
      strategy: 'order',
      order: [
        { kind: 'machine', nodeId: 'd-mac', name: 'Mac Studio', role: 'onRequest' },
        { kind: 'machine', nodeId: 'd-pc', name: 'Gaming PC', role: 'auto' },
        { kind: 'local', name: 'Hub server', role: 'auto' },
      ],
    });
    const rows = selectStartOnRows.select(store.state);
    expect(rows.map((row) => row.id)).toEqual(['d-mac', 'd-pc', START_ON_HOST]);
    expect(startOnDefault(rows)).toBe('d-pc');
    expect(submittedPlacement('d-mac')).toEqual({
      target: 'remote',
      checkout: 'isolated',
      nodeId: 'd-mac',
    });
  });

  it('prefers non-onRequest machines for orchestrator Auto model lookup', () => {
    seed({
      daemonMode: 'orchestrator',
      strategy: 'leastBusy',
      order: [
        { kind: 'machine', nodeId: 'd-mac', name: 'Mac Studio', role: 'onRequest' },
        { kind: 'machine', nodeId: 'd-pc', name: 'Gaming PC', role: 'auto' },
      ],
    });
    const rows = selectStartOnRows.select(store.state);
    expect(startOnModelMachineId(START_ON_BACKEND, rows, true)).toBe('d-pc');
  });

  it('does not auto-preselect an onRequest runner when no automatic or overflow runner is usable', () => {
    seed({
      daemonMode: 'orchestrator',
      strategy: 'order',
      order: [{ kind: 'machine', nodeId: 'd-mac', name: 'Mac Studio', role: 'onRequest' }],
      machines: [machine('d-mac', 'Mac Studio')],
    });
    const rows = selectStartOnRows.select(store.state);
    expect(startOnDefault(rows)).toBe(START_ON_BACKEND);
    expect(selectEffectiveStartOn.select(store.state, undefined)).toBe(START_ON_BACKEND);
    expect(submittedPlacement(undefined)).toBeUndefined();
    // Explicit selection of the onRequest runner still submits that runner.
    expect(submittedPlacement('d-mac')).toEqual({
      target: 'remote',
      checkout: 'isolated',
      nodeId: 'd-mac',
    });
  });

  it('does not fall back to an onRequest runner when an automatic runner is unavailable', () => {
    seed({
      daemonMode: 'orchestrator',
      strategy: 'order',
      order: [
        { kind: 'machine', nodeId: 'd-pc', name: 'Gaming PC', role: 'auto' },
        { kind: 'machine', nodeId: 'd-mac', name: 'Mac Studio', role: 'onRequest' },
      ],
      machines: [
        machine('d-pc', 'Gaming PC', 'unreachable'),
        machine('d-mac', 'Mac Studio', 'connected'),
      ],
    });
    const rows = selectStartOnRows.select(store.state);
    expect(startOnDefault(rows)).toBe(START_ON_BACKEND);
    expect(submittedPlacement(undefined)).toBeUndefined();
  });

  it('does not auto-preselect the host row when all usable rows including host are onRequest', () => {
    seed({
      strategy: 'order',
      order: [
        { kind: 'local', name: 'Hub server', role: 'onRequest' },
        { kind: 'machine', nodeId: 'd-mac', name: 'Mac Studio', role: 'onRequest' },
      ],
      machines: [machine('d-mac', 'Mac Studio')],
    });
    const rows = selectStartOnRows.select(store.state);
    expect(startOnDefault(rows)).toBe(START_ON_BACKEND);
    expect(submittedPlacement(undefined)).toBeUndefined();
    expect(submittedPlacement(START_ON_HOST)).toEqual({ target: 'local' });
  });

  it('prefers an available automatic runner over an earlier overflow runner under order strategy', () => {
    seed({
      daemonMode: 'orchestrator',
      strategy: 'order',
      order: [
        { kind: 'machine', nodeId: 'd-mac', name: 'Mac Studio', role: 'overflow' },
        { kind: 'machine', nodeId: 'd-pc', name: 'Gaming PC', role: 'auto' },
      ],
    });
    const rows = selectStartOnRows.select(store.state);
    expect(startOnDefault(rows)).toBe('d-pc');
    expect(submittedPlacement(undefined)).toEqual({
      target: 'remote',
      checkout: 'isolated',
      nodeId: 'd-pc',
    });
    // Explicit pick of the overflow runner is still honored.
    expect(submittedPlacement('d-mac')).toEqual({
      target: 'remote',
      checkout: 'isolated',
      nodeId: 'd-mac',
    });
  });
});
