import { afterEach, describe, expect, it, vi } from 'vitest';
import { runSaga, stdChannel } from 'redux-saga';

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('$lib/electron-bridge', () => ({ invoke: mocks.invoke }));

import { IPC_CHANNELS } from '$shared/ipc-registry';
import type { DaemonMode } from '$shared/types/connections';
import {
  withBackendDaemonMode,
  withLegacyPrincipal,
} from '../../../../../test/fixtures/principal-state';
import type { StoreState } from '../../../types';
import { selectAllRequirementsMet } from '../host-requirements-selectors';
import {
  checkHostRequirementsComplete,
  checkHostRequirementsRequested,
  checkHostRequirementsStarted,
  ensureHostRequirementsChecked,
  ghRequirementResolved,
  gitRequirementResolved,
  hostRequirementsReducer,
  hostRequirementsReset,
  initialState,
  nodeRequirementResolved,
} from '../host-requirements-slice';
import { hostRequirementsSaga } from './host-requirements-saga';

const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

function connectionState(
  options: {
    daemonMode?: DaemonMode;
    backendId?: string;
    hostRequirements?: StoreState['hostRequirements'];
  } = {},
): StoreState {
  const base = withLegacyPrincipal({
    ...(options.backendId ? { connections: { windowBackendId: options.backendId } } : {}),
    hostRequirements: options.hostRequirements ?? initialState,
  });
  return options.daemonMode ? withBackendDaemonMode(base, options.daemonMode) : base;
}

function harness(hasCheckedOnce = false) {
  const channel = stdChannel();
  const dispatch = vi.fn((action) => channel.put(action));
  const task = runSaga(
    { channel, dispatch, getState: () => ({ hostRequirements: { hasCheckedOnce } }) },
    hostRequirementsSaga,
  );
  return { channel, dispatch, task };
}

function statefulHarness(initial: StoreState) {
  let state = initial;
  const channel = stdChannel();
  const dispatch = vi.fn((action) => {
    state = {
      ...state,
      hostRequirements: hostRequirementsReducer(state.hostRequirements, action),
    };
    channel.put(action);
  });
  const task = runSaga({ channel, dispatch, getState: () => state }, hostRequirementsSaga);
  return {
    channel,
    dispatch,
    task,
    getState: () => state,
    switchConnection: (options: { daemonMode?: DaemonMode; backendId?: string }) => {
      state = connectionState({
        ...options,
        hostRequirements: hostRequirementsReducer(state.hostRequirements, hostRequirementsReset()),
      });
    },
  };
}

describe('hostRequirementsSaga', () => {
  afterEach(() => vi.clearAllMocks());

  it('fans out exact IPC probes and maps only the terminal payload fields', async () => {
    mocks.invoke.mockImplementation(async (channel: string) => {
      if (channel === IPC_CHANNELS.SYSTEM.CHECK_GIT) {
        return { success: true, data: { available: true, version: 'git 2.45', wireOnly: 'drop' } };
      }
      if (channel === IPC_CHANNELS.SYSTEM.CHECK_GH) {
        return { success: true, data: { available: true, version: '2.62.0', wireOnly: 'drop' } };
      }
      return {
        success: true,
        data: { available: true, versionOk: false, version: '18.0', wireOnly: 'drop' },
      };
    });
    const { channel, dispatch, task } = harness();
    channel.put(checkHostRequirementsRequested());
    await settle();

    expect(mocks.invoke.mock.calls.map(([name]) => name).sort()).toEqual(
      [
        IPC_CHANNELS.SYSTEM.CHECK_GIT,
        IPC_CHANNELS.SYSTEM.CHECK_GH,
        IPC_CHANNELS.SYSTEM.CHECK_NODE,
      ].sort(),
    );
    expect(dispatch.mock.calls.map(([action]) => action)).toEqual([
      checkHostRequirementsStarted(),
      gitRequirementResolved(true, 'git 2.45'),
      nodeRequirementResolved(false, '18.0'),
      ghRequirementResolved(true, '2.62.0'),
      checkHostRequirementsComplete(),
    ]);
    task.cancel();
    await task.toPromise();
  });

  it('skips ensure after hydration and coalesces ensure with an explicit check', async () => {
    const skippedRun = harness(true);
    skippedRun.channel.put(ensureHostRequirementsChecked());
    await settle();
    expect(mocks.invoke).not.toHaveBeenCalled();
    skippedRun.task.cancel();
    await skippedRun.task.toPromise();

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mocks.invoke.mockImplementation(async () => {
      await gate;
      return { success: false };
    });
    const { channel, task } = harness();
    channel.put(checkHostRequirementsRequested());
    channel.put(ensureHostRequirementsChecked());
    await settle();
    expect(mocks.invoke).toHaveBeenCalledTimes(3);
    release();
    await settle();
    task.cancel();
    await task.toPromise();
  });

  it('dispatches group completion when an in-flight check is cancelled', async () => {
    mocks.invoke.mockReturnValue(new Promise(() => {}));
    const { channel, dispatch, task } = harness();
    channel.put(checkHostRequirementsRequested());
    await settle();
    task.cancel();
    await task.toPromise();
    expect(dispatch.mock.calls.map(([action]) => action)).toEqual([
      checkHostRequirementsStarted(),
      checkHostRequirementsComplete(),
    ]);
  });

  it.each([
    {
      label: 'orchestrator',
      options: { daemonMode: 'orchestrator' as const, backendId: 'orch-host' },
    },
    {
      label: 'cloud tenant',
      options: { daemonMode: 'regular' as const, backendId: 'cloud:tenant-1' },
    },
  ])(
    'skips head git, node, and gh probes on a $label and marks requirements settled',
    async ({ options }) => {
      mocks.invoke.mockRejectedValue(new Error('head execution refused'));
      const run = statefulHarness(connectionState(options));

      run.channel.put(ensureHostRequirementsChecked());
      await settle();

      expect(mocks.invoke).not.toHaveBeenCalled();
      expect(run.dispatch.mock.calls.map(([action]) => action)).toEqual([
        checkHostRequirementsRequested(),
        checkHostRequirementsComplete(),
      ]);
      expect(run.getState().hostRequirements).toEqual({
        git: { checked: false, available: false },
        node: { checked: false, ok: false },
        gh: { checked: false, available: false },
        checking: false,
        hasCheckedOnce: true,
      });
      expect(selectAllRequirementsMet.select(run.getState())).toBe(true);

      run.dispatch.mockClear();
      run.channel.put(checkHostRequirementsRequested());
      await settle();
      expect(mocks.invoke).not.toHaveBeenCalled();
      expect(run.dispatch.mock.calls.map(([action]) => action)).toEqual([
        checkHostRequirementsComplete(),
      ]);

      run.task.cancel();
      await run.task.toPromise();
    },
  );

  it.each([
    {
      label: 'orchestrator',
      skipOptions: { daemonMode: 'orchestrator' as const, backendId: 'orch-host' },
    },
    {
      label: 'cloud tenant',
      skipOptions: { daemonMode: 'regular' as const, backendId: 'cloud:tenant-1' },
    },
  ])(
    'resumes head probes when switching from a $label to a regular host, and skips again when switching back',
    async ({ skipOptions }) => {
      mocks.invoke.mockImplementation(async (channel: string) => {
        if (channel === IPC_CHANNELS.SYSTEM.CHECK_GIT) {
          return { success: true, data: { available: true, version: 'git 2.45' } };
        }
        if (channel === IPC_CHANNELS.SYSTEM.CHECK_GH) {
          return { success: true, data: { available: true, version: '2.62.0' } };
        }
        return { success: true, data: { available: true, versionOk: true, version: '22.4.0' } };
      });
      const run = statefulHarness(connectionState(skipOptions));

      run.channel.put(ensureHostRequirementsChecked());
      await settle();
      expect(mocks.invoke).not.toHaveBeenCalled();
      expect(run.getState().hostRequirements.hasCheckedOnce).toBe(true);
      expect(selectAllRequirementsMet.select(run.getState())).toBe(true);

      run.switchConnection({ daemonMode: 'regular', backendId: 'local' });
      expect(run.getState().hostRequirements.hasCheckedOnce).toBe(false);
      expect(selectAllRequirementsMet.select(run.getState())).toBe(false);

      run.channel.put(ensureHostRequirementsChecked());
      await settle();
      expect(mocks.invoke.mock.calls.map(([name]) => name).sort()).toEqual(
        [
          IPC_CHANNELS.SYSTEM.CHECK_GIT,
          IPC_CHANNELS.SYSTEM.CHECK_GH,
          IPC_CHANNELS.SYSTEM.CHECK_NODE,
        ].sort(),
      );
      expect(run.getState().hostRequirements.git).toEqual({
        checked: true,
        available: true,
        version: 'git 2.45',
      });
      expect(run.getState().hostRequirements.node).toEqual({
        checked: true,
        ok: true,
        version: '22.4.0',
      });
      expect(selectAllRequirementsMet.select(run.getState())).toBe(true);

      mocks.invoke.mockClear();
      run.switchConnection(skipOptions);
      run.channel.put(ensureHostRequirementsChecked());
      await settle();
      expect(mocks.invoke).not.toHaveBeenCalled();
      expect(run.getState().hostRequirements.hasCheckedOnce).toBe(true);
      expect(selectAllRequirementsMet.select(run.getState())).toBe(true);

      run.task.cancel();
      await run.task.toPromise();
    },
  );
});
