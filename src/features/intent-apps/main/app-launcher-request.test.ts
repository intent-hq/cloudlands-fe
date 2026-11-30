import { describe, expect, it, vi } from 'vitest';
import type { BrowserWindow, WebContents } from 'electron';
import { AppLauncherRequests, type LauncherWindows } from './app-launcher-request';

function setup(options: { withWindow?: boolean; minimized?: boolean } = {}) {
  const shown = { send: vi.fn() } as unknown as WebContents & { send: ReturnType<typeof vi.fn> };
  const other = { send: vi.fn() } as unknown as WebContents;
  const window = {
    isDestroyed: () => false,
    isMinimized: () => options.minimized ?? false,
    restore: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
  };
  let current: BrowserWindow | null =
    options.withWindow === false ? null : (window as unknown as BrowserWindow);
  const windows: LauncherWindows = {
    target: () => current,
    shownRenderer: () => shown,
    isShownRenderer: (_window, sender) => sender === shown,
  };
  const requests = new AppLauncherRequests(windows, 'intent-apps:open-launcher');
  return {
    requests,
    shown,
    other,
    window,
    attach: () => (current = window as unknown as BrowserWindow),
  };
}

describe('AppLauncherRequests', () => {
  it('brings the window forward and hints its shown renderer', () => {
    const { requests, shown, window } = setup({ minimized: true });
    requests.request();
    expect(window.restore).toHaveBeenCalled();
    expect(window.focus).toHaveBeenCalled();
    expect(shown.send).toHaveBeenCalledWith('intent-apps:open-launcher');
  });

  it('gives the request to the shown renderer once', () => {
    const { requests, shown, other } = setup();
    expect(requests.take(shown)).toBe(false);
    requests.request();
    expect(requests.take(other)).toBe(false);
    expect(requests.take(shown)).toBe(true);
    expect(requests.take(shown)).toBe(false);
  });

  it('keeps a request made before any window for the first renderer', () => {
    const { requests, shown, attach } = setup({ withWindow: false });
    requests.request();
    expect(shown.send).not.toHaveBeenCalled();
    expect(requests.take(shown)).toBe(false);
    attach();
    expect(requests.take(shown)).toBe(true);
  });
});
