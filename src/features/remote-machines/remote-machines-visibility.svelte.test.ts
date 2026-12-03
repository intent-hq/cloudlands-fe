/**
 * @vitest-environment jsdom
 *
 * Remote machines show while the current backend advertises `remoteMachines: 1`,
 * with no Labs switch.
 */
import { render } from '@testing-library/svelte';
import { beforeEach, describe, expect, it } from 'vitest';
import { store } from '$store/renderer/store';
import { backendReconnected } from '$store/renderer/slices/workspace-lifecycle/workspace-lifecycle-slice';
import type { ExecutorBackend, RemoteMachine } from '$shared/types/remote-machines';
import RemoteMachinesSection from './RemoteMachinesSection.svelte';
import { remoteMachinesLoaded } from './remote-machines-slice';
import { connectionsListReceived } from '$store/renderer/slices/connections/connections-slice';
import { selectRemoteMachinesVisible } from './remote-machines-selectors';
import { admitLegacyPrincipal } from '../../test/fixtures/principal-state';
import { parsePrincipalSnapshot } from '$shared/types/principal';
import {
  principalContextChanged,
  principalReceived,
} from '$store/renderer/slices/principal/principal-slice';

const MACHINE: RemoteMachine = {
  id: 'd-mac',
  name: 'Studio Mac',
  hosts: ['192.0.2.4'],
  port: 5179,
  fingerprint: 'AA:BB',
  state: 'connected',
  runningAgents: 0,
  addedAt: '2026-11-01T00:00:00Z',
};
const BACKEND: ExecutorBackend = {
  credentialId: 'cred-1',
  backendId: 'head-1',
  backendName: 'Build box',
  createdAt: '2026-11-01T00:00:00Z',
  connected: false,
  runningAgents: 0,
};

function seed(supported: boolean) {
  store.dispatch(
    remoteMachinesLoaded({
      supported,
      machines: [MACHINE],
      localFingerprint: null,
      executorBackends: [BACKEND],
    }),
  );
}

beforeEach(() => {
  store.init();
  store.dispatch(backendReconnected());
  // A saved connection to the machine: without one it is listed under Nodes.
  store.dispatch(
    connectionsListReceived({
      connections: [
        {
          id: 'studio-mac',
          label: 'Studio Mac',
          host: '192.0.2.4',
          port: 5179,
          fingerprint: 'AA:BB',
          isLocal: false,
        },
      ],
      activeId: 'local',
      windowBackendId: 'local',
    }),
  );
});

describe.each([
  { supported: true, visible: true },
  { supported: false, visible: false },
])('remoteMachines $supported', ({ supported, visible }) => {
  it(`is ${visible ? 'visible' : 'hidden'}`, () => {
    seed(supported);
    expect(selectRemoteMachinesVisible.select(store.state)).toBe(visible);
    const machines = render(RemoteMachinesSection);
    expect(machines.queryByText('Studio Mac') !== null).toBe(visible);
  });
});

describe('machine too old for remote scripts', () => {
  function seedScripts(remoteScripts: boolean, nodeProtocol?: number) {
    store.dispatch(principalContextChanged('ctx'));
    const { invalidation, presentationVersion } = store.state.principal;
    const snapshot = parsePrincipalSnapshot(
      { server: { capabilities: remoteScripts ? { remoteScripts: 1 } : {} } },
      { id: 'me', login: null, displayName: null, avatarUrl: null, isAdministrator: true },
    )!;
    store.dispatch(
      principalReceived({ context: 'ctx', invalidation, presentationVersion }, snapshot),
    );
    store.dispatch(
      remoteMachinesLoaded({
        supported: true,
        machines: [{ ...MACHINE, ...(nodeProtocol !== undefined ? { nodeProtocol } : {}) }],
        localFingerprint: null,
        executorBackends: [],
      }),
    );
  }
  const notice = (container: HTMLElement) =>
    container.querySelector('[data-machine-scripts-update]');

  it('asks for an update when the machine bound below link version 8', () => {
    seedScripts(true, 7);
    expect(notice(render(RemoteMachinesSection).container)).not.toBeNull();
  });

  it.each([
    { remoteScripts: true, nodeProtocol: 8 },
    { remoteScripts: true, nodeProtocol: undefined },
    { remoteScripts: false, nodeProtocol: 7 },
  ])(
    'says nothing for $nodeProtocol on remoteScripts $remoteScripts',
    ({ remoteScripts, nodeProtocol }) => {
      seedScripts(remoteScripts, nodeProtocol);
      expect(notice(render(RemoteMachinesSection).container)).toBeNull();
    },
  );
});

describe('selectRemoteMachinesVisible on an orchestrator', () => {
  it('shows: agents run only on its machines', () => {
    seed(true);
    admitLegacyPrincipal('owner', {}, 'orchestrator');
    expect(selectRemoteMachinesVisible.select(store.state)).toBe(true);
  });
});
