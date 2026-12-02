import { withLegacyPrincipal } from '../../../../test/fixtures/principal-state';
// Shared boundary mocks and real Redux/saga runtime for encoder effort suites.
import { afterEach, beforeEach, vi } from 'vitest';
import { cleanup } from '@testing-library/svelte';
import { tick } from 'svelte';
import { runSaga, stdChannel, type Task } from 'redux-saga';
import { createCollection } from '@themislib/themis/utils/collections/collection-utils';
import type { HardwareConsoleManager, HardwareConsoleStatus } from '../../device/device-manager';
import type { HardwareDeviceModel, PhysicalKnobDirection } from '../../input/types';
import { PHYSICAL_KNOB_TURN } from '../../input/input-decoder';
import type { StoredAgentSession } from '$store/renderer/slices/agent-session/agent-session-types';
import { CURRENT_PROTOCOL_VERSION } from '../../../../test/current-protocol-version';

const mocks = vi.hoisted(() => ({
  state: { current: {} as unknown },
  emit: () => {},
  dispatch: vi.fn(),
  notify: vi.fn(),
}));
export { mocks };
vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');
  const module = createAppStoreMockModule({
    state: () => mocks.state.current,
    dispatch: mocks.dispatch,
  });
  mocks.emit = module.store.emitState;
  const { select } = await import('redux-saga/effects');
  const createSelector = module.store.createSelector;
  module.store.createSelector = (fn) => {
    const selector = createSelector(fn);
    selector.effect = function* (...args) {
      return yield select(fn, ...args);
    };
    return selector;
  };
  return module;
});
vi.mock('$lib/utils/navigation.client', () => ({
  navigateToRoute: vi.fn(),
  isHudWindowRenderer: () => false,
}));
vi.mock('$lib/components/patterns/notify', () => ({ notify: { error: mocks.notify } }));
vi.mock('$lib/client/live/backend-transport', async () =>
  (await import('../../../../test/mocks/backend-transport-fake')).createBackendTransportFake({
    backendRequest: vi.fn(),
    onBackendNotification: vi.fn(() => () => {}),
    onBackendReconnected: vi.fn(() => () => {}),
  }),
);
vi.mock('$lib/client', async () => {
  const { LiveAgentsClient } = await import('$lib/client/live/live-agents-client');
  const { LiveSettingsClient } = await import('$lib/client/live/live-settings-client');
  return { appClient: { agents: new LiveAgentsClient(), settings: new LiveSettingsClient() } };
});

import { backendRequest } from '$lib/client/live/backend-transport';
import { __resetSettingsReadCacheForTests } from '$lib/client/live/live-settings-client';
import { unregisterMockIpcHandler } from '$shared/ipc-mock-router';
import { AGENT_CHANNELS } from '$shared/ipc/channels';
import { AgentId, WorkspaceId } from '$shared/types/branded-ids';
import { AgentStatus } from '$shared/types/agent.types';
import {
  hardwareConsoleReducer,
  initialState as hardwareInitial,
  hydrateHardwareConsoleEncoderBehavior,
} from '$store/renderer/slices/hardware-console/hardware-console-slice';
import { agentSessionReducer } from '$store/renderer/slices/agent-session/agent-session-slice';
import {
  homeWorkspacesReducer,
  updateHomeWorkspaceView,
} from '$features/home/home-workspaces-slice';
import { sidebarNavReducer } from '$store/renderer/slices/sidebar-nav/sidebar-nav-slice';
import {
  initializeLayout,
  panelLayoutReducer,
} from '$store/renderer/slices/panel-layout/panel-layout-slice';
import { encoderEffortSaga } from '$store/renderer/slices/hardware-console/sagas/encoder-effort-saga';
import { agentModelSaga } from '$store/renderer/slices/agent-model/sagas/agent-model-saga';
import { agentModelReducer } from '$store/renderer/slices/agent-model/agent-model-slice';
import { watchHardwareConsoleEncoderHud } from '$store/renderer/slices/hardware-console/sagas/hardware-console-device-saga';
import { installHardwareConsoleEncoder } from '../encoder-service';

export const request = vi.mocked(backendRequest);
export const tasks: Task[] = [];
let mutationOwner: Task;
const disposers: (() => void)[] = [];
const heldReplies = new Set<() => void>();
export const listeners = new Set<() => void>();
export let state: ReturnType<typeof makeState>;
let channel: ReturnType<typeof stdChannel>;
export let bag: Record<string, unknown>;

function session(id: string, workspaceId = 'ws-1'): StoredAgentSession {
  return {
    id: AgentId(id),
    workspaceId: WorkspaceId(workspaceId),
    backendSessionId: null,
    name: id,
    model: 'model-a',
    provider: 'codex',
    reasoningEffort: null,
    status: AgentStatus.Active,
    createdAt: '2026-09-01T00:00:00Z',
    updatedAt: '2026-09-01T00:00:00Z',
    messages: [],
  };
}
function makeState() {
  return withLegacyPrincipal({
    agentModel: agentModelReducer(undefined, { type: 'init' }),
    hardwareConsole: { ...hardwareInitial },
    tabState: { currentTabId: 'ws-1' as string | null, workspaceStacks: [['ws-1', 'ws-2']] },
    agentSessions: {
      byAgentId: {
        'agent-1': session('agent-1'),
        'agent-2': session('agent-2'),
        'agent-3': session('agent-3', 'ws-2'),
      } as Record<string, StoredAgentSession>,
      agentIdsByWorkspace: {},
    },
    workspaceAgents: {
      byWorkspaceId: {
        'ws-1': { activeAgentId: 'agent-1' as string | null },
        'ws-2': { activeAgentId: 'agent-3' as string | null },
      },
    },
    panelLayout: panelLayoutReducer(undefined, { type: 'init' }),
    workspace: {
      workspaces: createCollection('id', [
        {
          id: 'ws-1',
          title: 'First',
          status: 'Active',
          myRole: 'owner',
          lastActivity: '2026-09-01T00:00:00Z',
        },
        {
          id: 'ws-2',
          title: 'Second',
          status: 'Active',
          myRole: 'owner',
          lastActivity: '2026-09-02T00:00:00Z',
        },
      ]),
    },
    providerCatalog: {
      providers: createCollection<{ id: string }, 'id'>('id'),
      loaded: false,
      byWorkspaceId: Object.fromEntries(
        ['ws-1', 'ws-2'].map((id) => [
          id,
          {
            catalog: { providers: [] },
            specialists: [],
            readiness: {},
            settings: [
              { path: 'model.defaultProvider', value: 'codex' },
              { path: 'model.providerDefaults', value: { codex: 'model-a' } },
            ],
          },
        ]),
      ),
    },
    providerModels: {
      byProviderId: {},
      clearEpoch: 0,
      byWorkspaceId: Object.fromEntries(
        ['ws-1', 'ws-2'].map((id) => [
          id,
          {
            codex: {
              models: [
                { value: 'model-a', label: 'Model A', effortLevels: ['low', 'medium', 'high'] },
                { value: 'model-b', label: 'Model B', effortLevels: ['minimal', 'ultra'] },
              ],
              fetchedAt: '2026-09-28T00:00:00Z',
            },
          },
        ]),
      ),
    },
    model: {
      availableModelsProviderId: 'codex',
      availableModels: createCollection('value', [
        { value: 'model-a', label: 'Model A', effortLevels: ['low', 'medium', 'high'] },
        { value: 'model-b', label: 'Model B', effortLevels: ['minimal', 'ultra'] },
      ]),
      defaultProviderId: 'codex',
      providerModels: { codex: 'model-a' },
    },
    guestSessions: { sessions: createCollection('id', []), hasReceivedList: true },
    connections: { windowBackendId: 'local', hasReceivedList: true },
    sidebarNav: sidebarNavReducer(undefined, { type: 'init' }),
    homeWorkspaces: homeWorkspacesReducer(undefined, updateHomeWorkspaceView({ groupBy: 'none' })),
    daemonHealth: { stats: { protocolVersion: CURRENT_PROTOCOL_VERSION } },
  });
}
function setting() {
  return {
    path: 'hardwareConsole.state',
    value: { ...bag },
    revision: 1,
    definition: {
      path: 'hardwareConsole.state',
      type: 'object',
      label: 'Hardware',
      description: 'Preferences',
      category: 'hardwareConsole',
      defaultValue: {},
    },
  };
}
export function publish() {
  // Redux publishes a fresh root for selector-channel caches, even for fixture transitions.
  state = { ...state };
  mocks.state.current = state;
  for (const listener of listeners) listener();
  mocks.emit();
}
export function start(saga: () => Generator) {
  const reduxStore = {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const task = runSaga(
    { channel, dispatch: mocks.dispatch, getState: reduxStore.getState, context: { reduxStore } },
    saga,
  );
  tasks.push(task);
  return task;
}
export function manager(model: HardwareDeviceModel = 'codex-micro') {
  const raw = new Set<(message: unknown) => void>();
  const statuses = new Set<(status: HardwareConsoleStatus) => void>();
  const fake = {
    status: 'connected' as HardwareConsoleStatus,
    connectedDevice: { model },
    onRawMessage: (listener: (message: unknown) => void) => {
      raw.add(listener);
      return () => raw.delete(listener);
    },
    onStatusChange: (listener: (status: HardwareConsoleStatus) => void) => {
      statuses.add(listener);
      return () => statuses.delete(listener);
    },
    emit(message: unknown) {
      for (const listener of raw) listener(message);
    },
    /** One physical detent; encoder-direction.test.ts pins the raw mapping. */
    turn(direction: PhysicalKnobDirection = 'clockwise') {
      const turns = Object.entries(PHYSICAL_KNOB_TURN[model]);
      const [k] = turns.find(([, physical]) => physical === direction)!;
      fake.emit({ m: 'v.oai.hid', p: { k, act: 2 } });
    },
    statusChanged(status: HardwareConsoleStatus) {
      fake.status = status;
      for (const listener of statuses) listener(status);
    },
    raw,
    statuses,
  };
  const navigate = vi.fn(async () => {});
  const showWorkspace = vi.fn(async (_workspaceId: string) => true);
  const dispose = installHardwareConsoleEncoder(fake as unknown as HardwareConsoleManager, {
    navigate,
    showWorkspace,
  });
  disposers.push(dispose);
  return { ...fake, navigate, showWorkspace, dispose };
}
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

/** Settle responses on teardown even when a scenario assertion fails early. */
export function heldReply() {
  const held = deferred<unknown>();
  const release = () => held.reject(new Error('scenario ended before reply settled'));
  heldReplies.add(release);
  // A queued reply may settle before the serialized client requests it.
  void held.promise.catch(() => {});
  return {
    promise: held.promise,
    resolve(value: unknown) {
      heldReplies.delete(release);
      held.resolve(value);
    },
    reject(error: Error) {
      heldReplies.delete(release);
      held.reject(error);
    },
  };
}
export async function flush() {
  await vi.advanceTimersByTimeAsync(0);
  await tick();
}
export function effort(agentId = 'agent-1') {
  return state.agentSessions.byAgentId[agentId]?.reasoningEffort ?? null;
}
export function mutations() {
  return request.mock.calls.filter(([method]) => method === 'agent.update');
}
export function reply(level: string | null = 'low') {
  return {
    success: true,
    agent: {
      id: 'agent-1',
      workspaceId: 'ws-1',
      name: 'First agent',
      status: 'idle',
      createdAt: '2026-09-01T00:00:00Z',
      updatedAt: '2026-09-01T00:00:00Z',
      model: 'model-a',
      provider: 'codex',
      reasoningEffort: level,
    },
  };
}

export function useEncoderEffortHarness() {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    __resetSettingsReadCacheForTests();
    // The current workspace tab is on screen unless a scenario opens Home.
    window.history.replaceState(null, '', '/workspace/ws-1');
    state = makeState();
    mocks.state.current = state;
    channel = stdChannel();
    bag = {};
    mocks.dispatch.mockImplementation((action) => {
      state = {
        ...state,
        hardwareConsole: hardwareConsoleReducer(state.hardwareConsole, action),
        agentModel: agentModelReducer(state.agentModel, action),
        agentSessions: agentSessionReducer(state.agentSessions, action),
        sidebarNav: sidebarNavReducer(state.sidebarNav, action),
        homeWorkspaces: homeWorkspacesReducer(state.homeWorkspaces, action),
        panelLayout: panelLayoutReducer(state.panelLayout, action),
      };
      publish();
      channel.put(action);
      return action;
    });
    for (const [workspaceId, agentIds] of [
      ['ws-1', ['agent-1', 'agent-2']],
      ['ws-2', ['agent-3']],
    ] as const) {
      mocks.dispatch(
        initializeLayout(workspaceId, {
          root: { type: 'panel', panelId: 'chat' },
          focusedPanelId: 'chat',
          panels: {
            chat: {
              id: 'chat',
              activeTabId: agentIds[0],
              tabs: agentIds.map((agentId) => ({
                id: agentId,
                type: 'agent',
                title: agentId,
                agentId,
                workspaceId,
                closable: true,
              })),
            },
          },
        }),
      );
    }
    request.mockReset().mockImplementation(async (method, params) => {
      if (method === 'settings.get') return setting();
      if (method === 'settings.update') {
        bag = (params as { changes: { value: Record<string, unknown> }[] }).changes[0].value;
        return { applied: (params as { changes: unknown[] }).changes, revision: 2 };
      }
      if (method === 'agent.update')
        return reply(
          (params as { changes: { reasoningEffort: string | null } }).changes.reasoningEffort,
        );
      throw new Error(`Unexpected method ${method}`);
    });
    start(encoderEffortSaga);
    start(watchHardwareConsoleEncoderHud);
    // The application mutation owner outlives a device-input cancellation.
    mutationOwner = runSaga(
      { channel, dispatch: mocks.dispatch, getState: () => state },
      agentModelSaga,
    );
  });
  afterEach(async () => {
    disposers.splice(0).forEach((dispose) => dispose());
    for (const task of tasks.splice(0)) {
      task.cancel();
      await task.toPromise();
    }
    // An assertion can fail before a scenario settles its held replies. Release
    // those promises through the real writer so one failed row cannot strand
    // the next row behind an unfinished same-agent queue.
    for (const release of heldReplies) release();
    heldReplies.clear();
    await flush();
    mutationOwner.cancel();
    await mutationOwner.toPromise();
    cleanup();
    unregisterMockIpcHandler(AGENT_CHANNELS.SET_MODEL);
    listeners.clear();
    vi.useRealTimers();
  });
}

export function ready() {
  mocks.dispatch(hydrateHardwareConsoleEncoderBehavior('agent-effort'));
}
