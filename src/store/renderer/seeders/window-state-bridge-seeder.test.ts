/**
 * The window bridges that do more than forward: the HUD full-screen toggle
 * (DOM Fullscreen API without a desktop bridge) and the `window:fullscreen`
 * event relay. The plain window channels are forwarded() and covered by
 * forwarded-channels-seeder.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { IPC_CHANNELS } from '$shared/ipc-registry';
import {
  addMockIpcListener,
  emitMockIpcEvent,
  mockInvoke,
  resetMockIpcRouter,
} from '$shared/ipc-mock-router';
import {
  registerWindowFullScreenBridge,
  registerWindowFullScreenEventRelay,
} from './window-state-bridge-seeder';

const originalElectronAPI = (window as any).electronAPI;

const ELECTRON_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Cloudlands/2.3.0 Chrome/136.0.7103.115 Electron/36.4.0 Safari/537.36';

function simulateElectronRuntime() {
  Object.defineProperty(navigator, 'userAgent', { value: ELECTRON_UA, configurable: true });
  vi.stubEnv('INTENT_BUILD_TARGET', 'electron');
}

describe('window full-screen bridge (HUD)', () => {
  beforeEach(() => {
    resetMockIpcRouter();
  });

  afterEach(() => {
    (window as any).electronAPI = originalElectronAPI;
    delete (navigator as any).userAgent;
    vi.unstubAllEnvs();
    resetMockIpcRouter();
  });

  it('forwards set full-screen to window.electronAPI.invoke when bridged', async () => {
    const invokeSpy = vi.fn(async (channel: string) => ({
      success: true,
      fullScreen: true,
      forwarded: channel,
    }));
    (window as any).electronAPI = { ...(originalElectronAPI || {}), invoke: invokeSpy };
    registerWindowFullScreenBridge();

    const setResult = await mockInvoke<{ success: boolean; forwarded: string }>(
      IPC_CHANNELS.WINDOW.SET_FULL_SCREEN,
      { fullScreen: true },
    );
    expect(setResult.success).toBe(true);
    expect(invokeSpy).toHaveBeenCalledWith(IPC_CHANNELS.WINDOW.SET_FULL_SCREEN, {
      fullScreen: true,
    });
  });

  it('falls back to the DOM Fullscreen API when no preload bridge exists', async () => {
    (window as any).electronAPI = undefined;
    const requestSpy = vi.fn(async () => {});
    (document.documentElement as any).requestFullscreen = requestSpy;
    registerWindowFullScreenBridge();

    const setResult = await mockInvoke<{ success: boolean; fullScreen: boolean }>(
      IPC_CHANNELS.WINDOW.SET_FULL_SCREEN,
      { fullScreen: true },
    );
    expect(requestSpy).toHaveBeenCalled();
    expect(setResult.success).toBe(true);
  });

  it('relays main-process window:fullscreen events onto the mock event channel', () => {
    simulateElectronRuntime();
    let bridgeListener: ((fullScreen: boolean) => void) | undefined;
    (window as any).electronAPI = {
      ...(originalElectronAPI || {}),
      on: vi.fn((channel: string, cb: (fullScreen: boolean) => void) => {
        if (channel === 'window:fullscreen') bridgeListener = cb;
        return 'listener-1';
      }),
    };
    registerWindowFullScreenEventRelay();
    expect(bridgeListener).toBeDefined();

    const received: boolean[] = [];
    const dispose = addMockIpcListener('window:fullscreen', (payload) => {
      received.push(payload as boolean);
    });
    bridgeListener!(true);
    bridgeListener!(false);
    expect(received).toEqual([true, false]);
    dispose();
  });

  it('does not relay through a non-preload bridge that already listens on the mock router', () => {
    const on = vi.fn((channel: string, cb: (payload: unknown) => void) => {
      addMockIpcListener(channel, cb);
      return 'listener-1';
    });
    (window as any).electronAPI = { ...(originalElectronAPI || {}), on };
    registerWindowFullScreenEventRelay();

    const received: unknown[] = [];
    const dispose = addMockIpcListener('window:fullscreen', (payload) => received.push(payload));
    emitMockIpcEvent('window:fullscreen', true);

    expect(on).not.toHaveBeenCalled();
    expect(received).toEqual([true]);
    dispose();
  });
});
