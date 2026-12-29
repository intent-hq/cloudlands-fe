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
  markBackgroundBrowserHostWindow,
  runWhileCreatingBackgroundBrowserHost,
} from '../background-browser-host';
import { markPrintWindow, runWhileCreatingPrintWindow } from '../print-window';
import { getAppWindows, isNonAppWindow, isOffscreenWindow } from '../offscreen-window';

function makeWindow(opts: { offscreen?: boolean; destroyed?: boolean } = {}): BrowserWindowType {
  const destroyed = opts.destroyed ?? false;
  return {
    isDestroyed: () => destroyed,
    once: vi.fn(),
    webContents: {
      isOffscreen: () => opts.offscreen ?? false,
    },
  } as unknown as BrowserWindowType;
}

describe('offscreen-window helpers', () => {
  afterEach(() => {
    __resetBackgroundBrowserHostForTesting();
    electronMocks.getAllWindows.mockReset().mockReturnValue([]);
  });

  it('detects offscreen windows and safely handles destroyed or partial mocks', () => {
    expect(isOffscreenWindow(makeWindow({ offscreen: true }))).toBe(true);
    expect(isOffscreenWindow(makeWindow({ offscreen: false }))).toBe(false);
    expect(isOffscreenWindow(makeWindow({ offscreen: true, destroyed: true }))).toBe(false);
    expect(isOffscreenWindow({} as BrowserWindowType)).toBe(false);
  });

  it('classifies offscreen, background browser host, and print windows as non-app windows', () => {
    const appWin = makeWindow();
    const offscreenWin = makeWindow({ offscreen: true });
    const bgHostWin = makeWindow();
    const printWin = makeWindow();

    markBackgroundBrowserHostWindow(bgHostWin, 'local');
    markPrintWindow(printWin);

    expect(isNonAppWindow(appWin)).toBe(false);
    expect(isNonAppWindow(offscreenWin)).toBe(true);
    expect(isNonAppWindow(bgHostWin)).toBe(true);
    expect(isNonAppWindow(printWin)).toBe(true);
  });

  it('honors synchronous creation guards only when duringCreation is enabled', () => {
    const fresh = makeWindow();

    runWhileCreatingBackgroundBrowserHost(() => {
      expect(isNonAppWindow(fresh)).toBe(false);
      expect(isNonAppWindow(fresh, { duringCreation: true })).toBe(true);
    });
    expect(isNonAppWindow(fresh, { duringCreation: true })).toBe(false);

    runWhileCreatingPrintWindow(() => {
      expect(isNonAppWindow(fresh)).toBe(false);
      expect(isNonAppWindow(fresh, { duringCreation: true })).toBe(true);
    });
    expect(isNonAppWindow(fresh, { duringCreation: true })).toBe(false);
  });

  it('filters all non-app helper windows out of getAppWindows()', () => {
    const appWin = makeWindow();
    const offscreenWin = makeWindow({ offscreen: true });
    const bgHostWin = makeWindow();
    const printWin = makeWindow();

    markBackgroundBrowserHostWindow(bgHostWin, 'local');
    markPrintWindow(printWin);
    electronMocks.getAllWindows.mockReturnValue([offscreenWin, bgHostWin, printWin, appWin]);

    expect(getAppWindows()).toEqual([appWin]);
  });
});
