import { store } from '$store/renderer/store';
import { principalReceived } from '$store/renderer/slices/principal/principal-slice';
import { admitLegacyPrincipal, withHostPrincipal } from './fixtures/principal-state';
import {
  machineOrderSaveSettled,
  machineOrderSaveStarted,
  remoteMachinesLoaded,
} from '$features/remote-machines/remote-machines-slice';
import type { MachineOrderRow, RemoteMachine } from '$shared/types/remote-machines';
import { setupCloudMachinesFixture, TEAM_ENTRY } from './cloud-machines-preview';

export type MachineOrderPreviewState =
  | 'owner'
  | 'member'
  | 'saving'
  | 'unsupported'
  | 'exceptions'
  | 'disconnected'
  | 'orchestrator'
  // `machineStrategy: 1` saved as `leastBusy`: the owner's picker, a member's read-only value.
  | 'least-busy'
  | 'runner-order'
  | 'least-busy-member';

const STUDIO: RemoteMachine = {
  id: 'd-studio-mac',
  name: 'Studio Mac',
  platform: { os: 'macos', arch: 'aarch64' },
  hosts: ['192.0.2.4'],
  port: 5179,
  fingerprint: 'AA:BB',
  state: 'connected',
  runningAgents: 1,
  capabilities: {
    providers: [{ id: 'claude', status: 'signed-in', models: ['opus'] }],
    // Machine-wide: this host's one agent, another host's and two local ones.
    capacity: { runningAgents: 4, agentCap: 8 },
    resources: {
      cpuPercent: 35,
      memoryUsedBytes: 12 * 1024 ** 3,
      memoryTotalBytes: 32 * 1024 ** 3,
    },
  },
  addedAt: '2026-10-30T00:00:00Z',
};

/** Added from an intent://node link: this app has no saved connection to it. */
const GARAGE: RemoteMachine = {
  ...STUDIO,
  id: 'd-garage',
  name: 'Garage node',
  platform: { os: 'linux', arch: 'x86_64' },
  hosts: ['192.0.2.20'],
  fingerprint: '11:22',
  runningAgents: 0,
  capabilities: {
    providers: [{ id: 'claude', status: 'signed-in', models: ['opus'] }],
    capacity: { runningAgents: 0, agentCap: 4 },
  },
  addedAt: '2026-11-02T00:00:00Z',
};

/** Idle between launches (connected on demand), with its last report kept. */
const GARAGE_IDLE: RemoteMachine = {
  ...GARAGE,
  state: 'standby',
  capabilities: {
    intentdVersion: '0.11.197',
    providers: [
      { id: 'claude-code', status: 'signed-in', models: ['opus'] },
      { id: 'unsloth', status: 'unknown', models: [] },
      { id: 'grok', status: 'cli-missing', models: [] },
      { id: 'cortex', visible: false, status: 'signed-in', models: [] },
    ],
  },
};

/** Idle, and its last report has no provider it can run. */
const CACHE_IDLE: RemoteMachine = {
  ...GARAGE,
  id: 'd-cache',
  name: 'Cache box',
  hosts: ['192.0.2.30'],
  fingerprint: '33:44',
  state: 'standby',
  capabilities: {
    intentdVersion: '0.11.197',
    providers: [
      { id: 'claude-code', status: 'cli-missing', models: [] },
      { id: 'pi', status: 'prerequisite-missing', models: [] },
    ],
  },
  addedAt: '2026-11-03T00:00:00Z',
};

/** A saved machine, idle, whose last report has no provider it can run,
 * not even with Node.js. */
const STUDIO_IDLE: RemoteMachine = {
  ...STUDIO,
  state: 'standby',
  runningAgents: 0,
  capabilities: {
    intentdVersion: CACHE_IDLE.capabilities?.intentdVersion,
    providers: [{ id: 'claude-code', status: 'cli-missing', models: [] }],
  },
};

const ORDER: MachineOrderRow[] = [
  { kind: 'machine', nodeId: GARAGE.id, name: GARAGE.name, role: 'auto' },
  { kind: 'local', name: 'build-box', role: 'auto' },
  { kind: 'cloud', cloudMachineId: 'e2b', name: 'E2B', role: 'overflow' },
  { kind: 'machine', nodeId: STUDIO.id, name: STUDIO.name, role: 'onRequest' },
  { kind: 'cloud', cloudMachineId: TEAM_ENTRY.id, name: TEAM_ENTRY.name, role: 'overflow' },
];

/**
 * Settings → Machines on a backend with `machineOrder: 1`: one ordered list of
 * a node, the backend itself, cloud entries and an exposed full daemon.
 */
export function setupMachineOrderFixture(state: MachineOrderPreviewState) {
  const exceptions = state === 'exceptions';
  const disconnected = state === 'disconnected';
  const restoreCloud = setupCloudMachinesFixture(exceptions ? 'entries-key-rejected' : 'entries');
  const ordered = state !== 'unsupported';
  const leastBusy = state === 'least-busy' || state === 'least-busy-member';
  // An orchestrator's list has no "This computer" row: it never runs agents.
  const order = state === 'orchestrator' ? ORDER.filter((row) => row.kind !== 'local') : ORDER;
  store.dispatch(
    remoteMachinesLoaded({
      supported: true,
      machineOrder: ordered,
      order: !ordered
        ? null
        : disconnected
          ? [...order, { kind: 'machine', nodeId: CACHE_IDLE.id, name: CACHE_IDLE.name }]
          : order,
      machineStrategy: leastBusy || state === 'runner-order',
      machineRoles: leastBusy || state === 'runner-order',
      strategy: leastBusy ? 'leastBusy' : state === 'runner-order' ? 'order' : null,
      machines: exceptions
        ? [
            { ...STUDIO, state: 'update-required' },
            { ...GARAGE, state: 'unreachable' },
          ]
        : disconnected
          ? [STUDIO_IDLE, GARAGE_IDLE, CACHE_IDLE]
          : [STUDIO, GARAGE],
      localFingerprint: 'EE:FF',
      executorBackends: [],
    }),
  );
  if (state === 'saving') store.dispatch(machineOrderSaveStarted('preview-save', ORDER));
  // The owner reorders; a member reads the same list.
  admitLegacyPrincipal('owner', {}, state === 'orchestrator' ? 'orchestrator' : undefined);
  const { context, invalidation, presentationVersion } = store.state.principal;
  const member = withHostPrincipal(store.state, 'member').principal.snapshot;
  if ((state === 'member' || state === 'least-busy-member') && context && member)
    store.dispatch(principalReceived({ context, invalidation, presentationVersion }, member));
  return () => {
    store.dispatch(machineOrderSaveSettled('preview-save'));
    restoreCloud();
  };
}
