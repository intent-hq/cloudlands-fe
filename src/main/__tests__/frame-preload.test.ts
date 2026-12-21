import { beforeEach, describe, expect, it, vi } from 'vitest';

const electron = vi.hoisted(() => ({
  exposed: new Map<string, unknown>(),
  invoke: vi.fn(async () => null as unknown),
  on: vi.fn(),
  removeListener: vi.fn(),
}));

vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: (key: string, api: unknown) => electron.exposed.set(key, api),
  },
  ipcRenderer: {
    invoke: electron.invoke,
    on: electron.on,
    removeListener: electron.removeListener,
  },
}));

import { IPC_CHANNELS } from '../../shared/ipc-registry';
import type { FrameBridge } from '../../shared/frame-route';

describe('frame page preload', () => {
  beforeEach(async () => {
    vi.resetModules();
    electron.exposed.clear();
    await import('../../preload/frame');
  });

  const bridge = () => electron.exposed.get('frameBridge') as FrameBridge;

  it('exposes only the frame backdrop and rail bridge, no general app IPC', () => {
    expect([...electron.exposed.keys()]).toEqual(['frameBridge']);
    expect(Object.keys(bridge()).sort()).toEqual([
      'benchAction',
      'closePopups',
      'focusShown',
      'getBackdrop',
      'getBench',
      'getRail',
      'onBackdrop',
      'onBench',
      'onMenuVisible',
      'onRail',
      'openAddMenu',
      'openApplicationMenu',
      'openItemMenu',
      'reorderMachines',
      'selectMachine',
      'setTooltip',
      'trustedShell',
    ]);
  });

  it('requests approved shell registration through the dedicated digest channel', async () => {
    const digest = 'a'.repeat(64);
    const shell = { digest, css: '' };
    electron.invoke.mockResolvedValueOnce(shell);
    await expect(bridge().trustedShell(digest)).resolves.toEqual(shell);
    expect(electron.invoke).toHaveBeenCalledWith(IPC_CHANNELS.MACHINE_RAIL.TRUSTED_SHELL, {
      digest,
    });
  });

  it('reads and follows the backdrop on the machine rail channels', async () => {
    const backdrop = {
      background: 'black',
      tint: 'teal',
      reducedMotion: false,
      themeMode: 'dark' as const,
    };
    electron.invoke.mockResolvedValueOnce(backdrop);
    await expect(bridge().getBackdrop()).resolves.toEqual(backdrop);
    expect(electron.invoke).toHaveBeenCalledWith(IPC_CHANNELS.MACHINE_RAIL.GET_BACKDROP, {});

    const seen: unknown[] = [];
    const off = bridge().onBackdrop((next) => seen.push(next));
    const [channel, listener] = electron.on.mock.calls.at(-1) as [
      string,
      (event: unknown, next: unknown) => void,
    ];
    expect(channel).toBe(IPC_CHANNELS.MACHINE_RAIL.BACKDROP_CHANGED);
    listener({}, backdrop);
    expect(seen).toEqual([backdrop]);
    off();
    expect(electron.removeListener).toHaveBeenCalledWith(channel, listener);
  });

  it('reads, follows, and forwards standalone frame rail actions on the allowlisted channels', async () => {
    const snapshot = { enabled: true, shown: true, items: [] };
    electron.invoke.mockResolvedValueOnce(snapshot);
    await expect(bridge().getRail()).resolves.toEqual(snapshot);
    expect(electron.invoke).toHaveBeenCalledWith(IPC_CHANNELS.MACHINE_RAIL.GET_FRAME_RAIL, {});

    const seen: unknown[] = [];
    const off = bridge().onRail((next) => seen.push(next));
    const [channel, listener] = electron.on.mock.calls.at(-1) as [
      string,
      (event: unknown, next: unknown) => void,
    ];
    expect(channel).toBe(IPC_CHANNELS.MACHINE_RAIL.FRAME_RAIL_CHANGED);
    listener({}, snapshot);
    expect(seen).toEqual([snapshot]);
    off();
    expect(electron.removeListener).toHaveBeenCalledWith(channel, listener);

    await bridge().selectMachine('b');
    expect(electron.invoke).toHaveBeenCalledWith(IPC_CHANNELS.MACHINE_RAIL.SELECT, { id: 'b' });
    await bridge().reorderMachines(['b', 'local']);
    expect(electron.invoke).toHaveBeenCalledWith(IPC_CHANNELS.MACHINE_RAIL.REORDER, {
      machineIds: ['b', 'local'],
    });
    await bridge().openAddMenu(120);
    expect(electron.invoke).toHaveBeenCalledWith(IPC_CHANNELS.MACHINE_RAIL.OPEN_ADD_MENU, {
      y: 120,
    });
    await bridge().openItemMenu('b', 84);
    expect(electron.invoke).toHaveBeenCalledWith(IPC_CHANNELS.MACHINE_RAIL.OPEN_ITEM_MENU, {
      id: 'b',
      y: 84,
    });
    await bridge().setTooltip({ label: 'Build box', y: 64 });
    expect(electron.invoke).toHaveBeenCalledWith(IPC_CHANNELS.MACHINE_RAIL.SET_TOOLTIP, {
      tooltip: { label: 'Build box', y: 64 },
    });
    await bridge().setTooltip(null);
    expect(electron.invoke).toHaveBeenCalledWith(IPC_CHANNELS.MACHINE_RAIL.SET_TOOLTIP, {
      tooltip: null,
    });
    await bridge().closePopups();
    expect(electron.invoke).toHaveBeenCalledWith(IPC_CHANNELS.MACHINE_RAIL.CLOSE_POPUPS, {});
    await bridge().focusShown();
    expect(electron.invoke).toHaveBeenCalledWith(IPC_CHANNELS.MACHINE_RAIL.FOCUS_SHOWN, {});
  });
});
