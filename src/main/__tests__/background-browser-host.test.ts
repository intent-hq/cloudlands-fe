import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BrowserWindow as BrowserWindowType } from 'electron';

const electronMocks = vi.hoisted(() => ({
  getAllWindows: vi.fn<() => BrowserWindowType[]>(() => []),
}));

vi.mock('electron', () => ({
  BrowserWindow: {
    getAllWindows: electronMocks.getAllWindows,
  },
}));

import {
  __resetBackgroundBrowserHostForTesting,
  destroyAllBackgroundBrowserHosts,
  destroyBackgroundBrowserHost,
  getBackgroundBrowserHostBackendIds,
  isBackgroundBrowserHostWindow,
  isCreatingBackgroundBrowserHost,
  markBackgroundBrowserHostWindow,
  runWhileCreatingBackgroundBrowserHost,
  setBackgroundBrowserHostCreator,
  startBackgroundBrowserHost,
} from '../background-browser-host';
import { getAppWindows } from '../offscreen-window';

function makeFakeWindow(offscreen = false) {
  let destroyed = false;
  const closedListeners: Array<() => void> = [];
  const win = {
    webContents: { isOffscreen: () => offscreen },
    isDestroyed: () => destroyed,
    once: vi.fn((event: string, listener: () => void) => {
      if (event === 'closed') closedListeners.push(listener);
    }),
    destroy: vi.fn(() => {
      destroyed = true;
      for (const listener of closedListeners.splice(0)) listener();
    }),
    emitClosed: () => {
      destroyed = true;
      for (const listener of closedListeners.splice(0)) listener();
    },
  };
  return win as unknown as BrowserWindowType & {
    destroy: ReturnType<typeof vi.fn>;
    emitClosed: () => void;
  };
}

describe('background browser host windows (#11974)', () => {
  afterEach(() => {
    __resetBackgroundBrowserHostForTesting();
    electronMocks.getAllWindows.mockReset().mockReturnValue([]);
  });

  it('returns false when no host creator is registered', async () => {
    await expect(startBackgroundBrowserHost('local')).resolves.toBe(false);
    expect(getBackgroundBrowserHostBackendIds()).toEqual([]);
  });

  it('creates one hidden host per backend, deduplicates concurrent starts, and excludes it from getAppWindows', async () => {
    const hostWin = makeFakeWindow();
    const visibleWin = makeFakeWindow();
    let resolveCreate!: (win: BrowserWindowType) => void;
    const creator = vi.fn(
      () =>
        new Promise<BrowserWindowType>((resolve) => {
          resolveCreate = resolve;
        }),
    );
    setBackgroundBrowserHostCreator(creator);

    const p1 = startBackgroundBrowserHost('local');
    const p2 = startBackgroundBrowserHost('local');
    resolveCreate(hostWin);

    await expect(Promise.all([p1, p2])).resolves.toEqual([true, true]);
    expect(creator).toHaveBeenCalledTimes(1);
    expect(isBackgroundBrowserHostWindow(hostWin)).toBe(true);
    expect(isBackgroundBrowserHostWindow(visibleWin)).toBe(false);
    expect(getBackgroundBrowserHostBackendIds()).toEqual(['local']);

    // Repeat start reuses the live host without creating another.
    await expect(startBackgroundBrowserHost('local')).resolves.toBe(true);
    expect(creator).toHaveBeenCalledTimes(1);

    // Excluded from getAppWindows so saved frames, Dock activate and frame pickers ignore it.
    electronMocks.getAllWindows.mockReturnValue([visibleWin, hostWin]);
    expect(getAppWindows()).toEqual([visibleWin]);
  });

  it('destroys per-backend and all host windows and forgets closed hosts', async () => {
    const localHost = makeFakeWindow();
    const remoteHost = makeFakeWindow();
    markBackgroundBrowserHostWindow(localHost, 'local');
    markBackgroundBrowserHostWindow(remoteHost, 'remote-1');
    expect(getBackgroundBrowserHostBackendIds()).toEqual(['local', 'remote-1']);

    destroyBackgroundBrowserHost('remote-1');
    expect(remoteHost.destroy).toHaveBeenCalledTimes(1);
    expect(localHost.destroy).not.toHaveBeenCalled();
    expect(getBackgroundBrowserHostBackendIds()).toEqual(['local']);

    destroyAllBackgroundBrowserHosts();
    expect(localHost.destroy).toHaveBeenCalledTimes(1);
    expect(getBackgroundBrowserHostBackendIds()).toEqual([]);
  });

  it('drops the registry entry when a host window closes externally and allows restart', async () => {
    const first = makeFakeWindow();
    const second = makeFakeWindow();
    const creator = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    setBackgroundBrowserHostCreator(creator);

    await expect(startBackgroundBrowserHost('local')).resolves.toBe(true);
    first.emitClosed();
    expect(getBackgroundBrowserHostBackendIds()).toEqual([]);

    await expect(startBackgroundBrowserHost('local')).resolves.toBe(true);
    expect(creator).toHaveBeenCalledTimes(2);
    expect(isBackgroundBrowserHostWindow(second)).toBe(true);
  });

  it('tracks synchronous BrowserWindow creation via runWhileCreatingBackgroundBrowserHost', () => {
    expect(isCreatingBackgroundBrowserHost()).toBe(false);
    let observedInside = false;
    const result = runWhileCreatingBackgroundBrowserHost(() => {
      observedInside = isCreatingBackgroundBrowserHost();
      return 'created';
    });
    expect(result).toBe('created');
    expect(observedInside).toBe(true);
    expect(isCreatingBackgroundBrowserHost()).toBe(false);
  });

  it('destroys an in-flight host if destroyBackgroundBrowserHost runs before creation resolves', async () => {
    const staleWin = makeFakeWindow();
    const freshWin = makeFakeWindow();
    let resolveStale!: (win: BrowserWindowType) => void;
    const creator = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<BrowserWindowType>((resolve) => {
            resolveStale = resolve;
          }),
      )
      .mockResolvedValueOnce(freshWin);
    setBackgroundBrowserHostCreator(creator);

    const inflight = startBackgroundBrowserHost('remote-1');
    destroyBackgroundBrowserHost('remote-1');

    // A restart after destroy starts fresh rather than joining the doomed call.
    await expect(startBackgroundBrowserHost('remote-1')).resolves.toBe(true);
    expect(getBackgroundBrowserHostBackendIds()).toEqual(['remote-1']);

    // Resolving the stale start destroys its window and leaves the fresh host intact.
    resolveStale(staleWin);
    await expect(inflight).resolves.toBe(false);
    expect(staleWin.destroy).toHaveBeenCalledTimes(1);
    expect(freshWin.destroy).not.toHaveBeenCalled();
    expect(getBackgroundBrowserHostBackendIds()).toEqual(['remote-1']);
  });

  it('destroys an in-flight host if destroyAllBackgroundBrowserHosts runs before creation resolves', async () => {
    const staleWin = makeFakeWindow();
    let resolveStale!: (win: BrowserWindowType) => void;
    setBackgroundBrowserHostCreator(
      () =>
        new Promise<BrowserWindowType>((resolve) => {
          resolveStale = resolve;
        }),
    );

    const inflight = startBackgroundBrowserHost('local');
    destroyAllBackgroundBrowserHosts();
    resolveStale(staleWin);

    await expect(inflight).resolves.toBe(false);
    expect(staleWin.destroy).toHaveBeenCalledTimes(1);
    expect(getBackgroundBrowserHostBackendIds()).toEqual([]);
  });
});
