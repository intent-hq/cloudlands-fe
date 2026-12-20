import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runSaga, stdChannel } from 'redux-saga';

const notifyError = vi.hoisted(() => vi.fn());
const notifyWarning = vi.hoisted(() => vi.fn());
const notifyDismiss = vi.hoisted(() => vi.fn());
vi.mock('$lib/components/patterns/notify', () => ({
  notify: { error: notifyError, warning: notifyWarning, dismiss: notifyDismiss },
}));

import { createCollection } from '@themislib/themis/utils/collections/collection-utils';
import type { ConnectionRecord } from '$shared/types/connections';
import type { MachineRailState } from '$shared/types/machine-rail';
import {
  addRailMachineRequested,
  benchRenameRequested,
  machineRailReducer,
  removeRailMachineRequested,
  reorderRailMachinesRequested,
  selectRailMachineRequested,
  setCustomViewsRequested,
  setMachineRailEnabledRequested,
} from '../machine-rail-slice';
import { MACHINE_HIDDEN_ATTRIBUTE, MACHINE_RAIL_MAX_SCRIMS } from '$shared/types/machine-rail';
import { registerWindowScrim } from '$lib/utils/window-scrim';
import { machineRailSaga } from './machine-rail-saga';

// The root attributes app.css keys the frame backdrop and the rail inset on.
const MACHINE_RAIL_ATTRIBUTE = 'data-machine-rail';
const MACHINE_RAIL_SHOWN_ATTRIBUTE = 'data-machine-rail-shown';

const initialState = machineRailReducer(undefined, { type: '@@INIT' } as never);

const settle = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

const railState = (overrides: Partial<MachineRailState> = {}): MachineRailState => ({
  enabled: true,
  machineIds: ['local'],
  selectedId: 'local',
  shownId: 'local',
  pendingId: '',
  degradedIds: [],
  ...overrides,
});

/** A stand-in for main: answers requests and can push `machine-rail:changed`. */
function installMain(initial: MachineRailState) {
  const listeners = new Map<string, (payload: any) => void>();
  const invoke = vi.fn(async (channel: string, _params?: unknown): Promise<MachineRailState> => {
    void channel;
    return initial;
  });
  const api = {
    invoke,
    on: vi.fn((channel: string, listener: (payload: any) => void) => {
      listeners.set(channel, listener);
      return 'listener-1';
    }),
    offById: vi.fn(),
  };
  (window as unknown as { electronAPI?: unknown }).electronAPI = api;
  return {
    invoke,
    push: (state: MachineRailState) => listeners.get('machine-rail:changed')?.(state),
    pushToast: (toast: unknown) => listeners.get('machine-rail:toast')?.(toast),
    pushBackendStatus: (status: unknown) => listeners.get('backend:status')?.(status),
  };
}

function createHarness(windowBackendId = 'local') {
  let state = {
    machineRail: initialState,
    connections: {
      windowBackendId,
      connections: createCollection<ConnectionRecord, 'id'>('id', [
        {
          id: 'b',
          label: 'Build box',
          host: '10.0.0.2',
          port: 5181,
          fingerprint: null,
          isLocal: false,
        },
      ]),
    },
    guestSessions: { sessions: createCollection<{ id: string }, 'id'>('id') },
    daemonHealth: { health: 'down' as string },
  };
  const channel = stdChannel();
  const listeners = new Set<() => void>();
  const dispatch = vi.fn((action: any) => {
    state = { ...state, machineRail: machineRailReducer(state.machineRail, action) };
    channel.put(action);
    for (const listener of listeners) listener();
    return action;
  });
  const reduxStore = {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const task = runSaga(
    { channel, dispatch, getState: reduxStore.getState, context: { reduxStore } },
    machineRailSaga,
  );
  const setHealth = (health: string) => {
    state = { ...state, daemonHealth: { health } };
    for (const listener of listeners) listener();
  };
  return { dispatch, task, getState: () => state, setHealth };
}

describe('machineRailSaga', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
    document.documentElement.removeAttribute(MACHINE_HIDDEN_ATTRIBUTE);
    document.documentElement.removeAttribute(MACHINE_RAIL_ATTRIBUTE);
    document.documentElement.removeAttribute(MACHINE_RAIL_SHOWN_ATTRIBUTE);
    document.getElementById('splash')?.remove();
  });

  it('renames on the chosen host and ignores stale renderer requests', async () => {
    const main = installMain(railState());
    const { dispatch, task } = createHarness();
    await settle();
    main.invoke.mockClear();
    dispatch(benchRenameRequested('b', 'ws', 'New title', 'local'));
    dispatch(benchRenameRequested('b', 'ws', 'Stale', 'previous'));
    await settle();
    expect(main.invoke).toHaveBeenCalledTimes(1);
    expect(main.invoke).toHaveBeenCalledWith('connections:bench-rename', {
      id: 'b',
      workspaceId: 'ws',
      title: 'New title',
    });
    task.cancel();
  });

  it('reads the rail from main on start', async () => {
    const main = installMain(railState({ machineIds: ['local', 'b'] }));
    const { task, getState } = createHarness();
    await settle();
    expect(main.invoke).toHaveBeenCalledWith('machine-rail:get-state', {});
    expect(getState().machineRail.machineIds).toEqual(['local', 'b']);
    task.cancel();
  });

  it.each([
    [
      'custom views',
      setCustomViewsRequested(true),
      'machine-rail:set-custom-views',
      { enabled: true },
    ],
    ['select', selectRailMachineRequested('b'), 'machine-rail:select', { id: 'b' }],
    ['add', addRailMachineRequested('b'), 'machine-rail:add', { id: 'b' }],
    ['remove', removeRailMachineRequested('b'), 'machine-rail:remove', { id: 'b' }],
    [
      'reorder',
      reorderRailMachinesRequested(['local', 'c', 'b']),
      'machine-rail:reorder',
      { machineIds: ['local', 'c', 'b'] },
    ],
    [
      'set enabled',
      setMachineRailEnabledRequested(false),
      'machine-rail:set-enabled',
      { enabled: false },
    ],
  ])('sends the %s request to main and applies its reply', async (_name, action, wire, params) => {
    const main = installMain(railState());
    const { dispatch, task, getState } = createHarness();
    await settle();
    const reply = railState({ machineIds: ['local', 'b'], selectedId: 'b' });
    main.invoke.mockResolvedValueOnce(reply);
    dispatch(action);
    await settle();
    expect(main.invoke).toHaveBeenLastCalledWith(wire, params);
    expect(getState().machineRail).toMatchObject(reply);
    task.cancel();
  });

  it('mirrors a pushed change from main', async () => {
    const main = installMain(railState());
    const { task, getState } = createHarness();
    await settle();
    main.push(railState({ machineIds: ['local', 'b'], selectedId: 'b' }));
    await settle();
    expect(getState().machineRail.selectedId).toBe('b');
    task.cancel();
  });

  it('keeps the state and reports an error when main refuses a request', async () => {
    const main = installMain(railState());
    const { dispatch, task, getState } = createHarness();
    await settle();
    main.invoke.mockRejectedValueOnce(new Error('Unknown machine'));
    dispatch(addRailMachineRequested('gone'));
    await settle();
    expect(getState().machineRail).toMatchObject(railState());
    expect(notifyError).toHaveBeenCalledTimes(1);
    task.cancel();
  });

  it('takes the rail strip only while the window holds more than one machine', async () => {
    const main = installMain(railState({ machineIds: ['local'] }));
    const { task } = createHarness();
    await settle();
    const root = document.documentElement;
    expect(root.hasAttribute(MACHINE_RAIL_ATTRIBUTE)).toBe(true);
    expect(root.hasAttribute(MACHINE_RAIL_SHOWN_ATTRIBUTE)).toBe(false);
    main.push(railState({ machineIds: ['local', 'b'] }));
    await settle();
    expect(root.hasAttribute(MACHINE_RAIL_SHOWN_ATTRIBUTE)).toBe(true);
    main.push(railState({ machineIds: ['local'] }));
    await settle();
    expect(root.hasAttribute(MACHINE_RAIL_SHOWN_ATTRIBUTE)).toBe(false);
    task.cancel();
  });

  it('hides the page of a renderer whose machine is not the one shown', async () => {
    const main = installMain(railState({ machineIds: ['local', 'b'], selectedId: 'b' }));
    const { task } = createHarness('local');
    await settle();
    expect(document.documentElement.hasAttribute(MACHINE_HIDDEN_ATTRIBUTE)).toBe(true);
    main.push(railState({ machineIds: ['local', 'b'], selectedId: 'local' }));
    await settle();
    expect(document.documentElement.hasAttribute(MACHINE_HIDDEN_ATTRIBUTE)).toBe(false);
    task.cancel();
  });

  describe('frame backdrop', () => {
    beforeEach(() => {
      vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
        setTimeout(() => callback(0), 0),
      );
    });
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    const backdropCalls = (main: ReturnType<typeof installMain>) =>
      main.invoke.mock.calls.filter(([channel]) => channel === 'machine-rail:backdrop');

    it("reports its own machine's backdrop while the rail is on", async () => {
      const main = installMain(railState({ machineIds: ['local', 'b'], selectedId: 'b' }));
      const { task } = createHarness('b');
      await vi.waitFor(() => expect(backdropCalls(main)).toHaveLength(1));
      const [, backdrop] = backdropCalls(main)[0] as [string, Record<string, unknown>];
      expect(backdrop).toEqual({
        background: expect.any(String),
        // A remote machine with no accent picked gets the default accent's tint.
        tint: expect.not.stringMatching(/^transparent$/),
        reducedMotion: expect.any(Boolean),
        themeMode: expect.stringMatching(/^(dark|light)$/),
        locale: expect.any(String),
      });
      task.cancel();
    });

    it('reports no tint for the local machine', async () => {
      const main = installMain(railState());
      const { task } = createHarness('local');
      await vi.waitFor(() => expect(backdropCalls(main)).toHaveLength(1));
      expect(backdropCalls(main)[0][1]).toMatchObject({ tint: 'transparent' });
      task.cancel();
    });

    it('reports nothing while the rail is off', async () => {
      const main = installMain(railState({ enabled: false }));
      const { task } = createHarness('b');
      await settle();
      const release = registerWindowScrim(document.body);
      await new Promise((resolve) => setTimeout(resolve, 5));
      release();
      expect(backdropCalls(main)).toHaveLength(0);
      task.cancel();
    });

    const openScrim = (color: string) => {
      const overlay = document.createElement('div');
      overlay.style.backgroundColor = color;
      document.body.append(overlay);
      const release = registerWindowScrim(overlay);
      return () => {
        release();
        overlay.remove();
      };
    };

    it('reports the colours of the modal scrims over its page, and drops them as the modals close', async () => {
      const main = installMain(railState({ machineIds: ['local', 'b'] }));
      const { task } = createHarness('local');
      await vi.waitFor(() => expect(backdropCalls(main)).toHaveLength(1));
      expect(backdropCalls(main)[0][1]).not.toHaveProperty('scrims');

      const closeModal = openScrim('rgba(0, 0, 0, 0.4)');
      await vi.waitFor(() => expect(backdropCalls(main)).toHaveLength(2));
      expect(backdropCalls(main)[1][1]).toMatchObject({
        scrims: ['rgba(0, 0, 0, 0.4)'],
        tint: 'transparent',
      });

      // A dialog stacked on the modal dims the page a second time.
      const closeStacked = openScrim('rgba(0, 0, 0, 0.8)');
      await vi.waitFor(() => expect(backdropCalls(main)).toHaveLength(3));
      expect(backdropCalls(main)[2][1]).toMatchObject({
        scrims: ['rgba(0, 0, 0, 0.4)', 'rgba(0, 0, 0, 0.8)'],
      });

      closeStacked();
      await vi.waitFor(() => expect(backdropCalls(main)).toHaveLength(4));
      expect(backdropCalls(main)[3][1]).toMatchObject({ scrims: ['rgba(0, 0, 0, 0.4)'] });

      closeModal();
      await vi.waitFor(() => expect(backdropCalls(main)).toHaveLength(5));
      expect(backdropCalls(main)[4][1]).not.toHaveProperty('scrims');
      task.cancel();
    });

    it('reports no more scrims than the frame page paints, keeping the topmost', async () => {
      const main = installMain(railState({ machineIds: ['local', 'b'] }));
      const { task } = createHarness('local');
      await vi.waitFor(() => expect(backdropCalls(main)).toHaveLength(1));

      const colors = Array.from(
        { length: MACHINE_RAIL_MAX_SCRIMS + 1 },
        (_, index) => `rgba(0, 0, 0, 0.${index + 1})`,
      );
      const closers = colors.map(openScrim);
      await vi.waitFor(() =>
        expect(backdropCalls(main).at(-1)?.[1]).toMatchObject({ scrims: colors.slice(1) }),
      );
      for (const close of closers) close();
      task.cancel();
    });
  });

  it('reports ready once its backend answers, dropping the splash of a machine not shown', async () => {
    const main = installMain(railState({ machineIds: ['local', 'b'], pendingId: 'b' }));
    const splash = document.createElement('div');
    splash.id = 'splash';
    document.body.append(splash);
    const { task } = createHarness('b');
    await settle();
    expect(main.invoke).not.toHaveBeenCalledWith('machine-rail:ready', {});
    main.pushBackendStatus({ status: 'connected' });
    await settle();
    expect(main.invoke).toHaveBeenCalledWith('machine-rail:ready', {});
    expect(document.getElementById('splash')).toBeNull();
    task.cancel();
  });

  it('keeps the splash of the machine on screen when it reports ready', async () => {
    const main = installMain(railState());
    const splash = document.createElement('div');
    splash.id = 'splash';
    document.body.append(splash);
    const { task } = createHarness('local');
    await settle();
    main.pushBackendStatus({ status: 'connected' });
    await settle();
    expect(main.invoke).toHaveBeenCalledWith('machine-rail:ready', {});
    expect(document.getElementById('splash')).toBe(splash);
    task.cancel();
  });

  it("reports its machine's degraded health to main, and its recovery", async () => {
    const main = installMain(railState());
    const { task, setHealth } = createHarness('local');
    await settle();
    setHealth('degraded');
    await settle();
    expect(main.invoke).toHaveBeenLastCalledWith('machine-rail:health', { degraded: true });
    setHealth('healthy');
    await settle();
    expect(main.invoke).toHaveBeenLastCalledWith('machine-rail:health', { degraded: false });
    task.cancel();
  });

  it('shows a toast forwarded from another machine under its name; activating it switches there', async () => {
    const main = installMain(railState({ machineIds: ['local', 'b'] }));
    const { task } = createHarness();
    await settle();
    notifyWarning.mockReturnValueOnce('toast-7');
    main.pushToast({ kind: 'warning', message: 'Agent needs you', machineId: 'b' });
    await settle();
    expect(notifyWarning).toHaveBeenCalledTimes(1);
    const [text, options] = notifyWarning.mock.calls[0] as [
      string,
      { class: string; description?: string },
    ];
    expect(text).toContain('Build box');
    expect(text).toContain('Agent needs you');
    expect(options.description).toBeUndefined();

    // A forwarded toast carrying a description keeps it in the body instead of packing the title.
    main.pushToast({
      kind: 'warning',
      message: 'intentd version mismatch',
      description: 'External intentd v0.11.478 differs from bundled v0.11.475.',
      machineId: 'b',
    });
    await settle();
    expect(notifyWarning).toHaveBeenCalledTimes(2);
    const [secondText, secondOptions] = notifyWarning.mock.calls[1] as [
      string,
      { class: string; description?: string },
    ];
    expect(secondText).toContain('Build box');
    expect(secondText).toContain('intentd version mismatch');
    expect(secondOptions.description).toBe(
      'External intentd v0.11.478 differs from bundled v0.11.475.',
    );

    // The toast host renders the toast with the classes it was given.
    const rendered = document.createElement('li');
    rendered.className = options.class;
    const close = document.createElement('button');
    const body = document.createElement('span');
    rendered.append(body, close);
    document.body.append(rendered);
    try {
      close.click();
      await settle();
      expect(main.invoke).not.toHaveBeenCalledWith('machine-rail:select', { id: 'b' });
      body.click();
      await settle();
      expect(main.invoke).toHaveBeenLastCalledWith('machine-rail:select', { id: 'b' });
      expect(notifyDismiss).toHaveBeenCalledWith('toast-7');
    } finally {
      rendered.remove();
    }
    task.cancel();
  });

  it('does nothing without the desktop bridge', async () => {
    const { dispatch, task } = createHarness();
    await settle();
    expect(dispatch).not.toHaveBeenCalled();
    expect(task.isRunning()).toBe(false);
  });
});
