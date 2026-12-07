import type { IpcMainInvokeEvent } from 'electron';
import type { Duplex } from 'stream';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' },
  BrowserWindow: class {},
  clipboard: {},
  globalShortcut: { unregister: vi.fn() },
  ipcMain: { handle: vi.fn() },
  Menu: {},
  nativeImage: {},
  Notification: class {},
  session: {},
  Tray: class {},
  WebContentsView: class {},
}));

import { IntentAppHost, type AppHostAdmin } from './app-host';

describe('IntentAppHost revoke confirmation', () => {
  it('ignores cancel-revoke-and-close and keeps the app view hidden while app.revoke is pending', async () => {
    let resolveRevoke!: () => void;
    const revokeCalls: unknown[] = [];
    const admin: AppHostAdmin = {
      request: <T = unknown>(method: string, params?: unknown): Promise<T> => {
        if (method === 'app.revoke') {
          revokeCalls.push(params);
          return new Promise<T>((resolve) => {
            resolveRevoke = () => resolve({ ok: true } as T);
          });
        }
        return Promise.resolve({ ok: true } as T);
      },
      ready: () => Promise.resolve(),
      createSocket: () => ({}) as Duplex,
    };

    const host = new IntentAppHost(admin, vi.fn(), '/tmp/preload.js');
    const visibility: boolean[] = [];
    const sentStates: { revokeConfirm: boolean; busy: boolean; secret: unknown }[] = [];
    const destroyWindow = vi.fn();

    const chrome = {
      contents: {
        id: 42,
        isDestroyed: () => false,
        send: (
          _channel: string,
          state: { revokeConfirm: boolean; busy: boolean; secret: unknown },
        ) => {
          sentStates.push({
            revokeConfirm: state.revokeConfirm,
            busy: state.busy,
            secret: state.secret,
          });
        },
        focus: vi.fn(),
      },
      view: {
        setBounds: vi.fn(),
        setVisible: vi.fn((visible: boolean) => {
          visibility.push(visible);
        }),
      },
      revokeConfirm: false,
      confirms: [],
      prompts: [],
      secrets: [{ requestId: 'sec_1', name: 'API_KEY', reason: null }],
      busy: false,
      error: null,
      notice: null,
      noticeTimer: null,
    };

    const entry = {
      appId: 'repo-tools',
      name: 'Repo Tools',
      version: '1.0.0',
      window: {
        isDestroyed: () => false,
        getContentSize: () => [800, 600],
        isAlwaysOnTop: () => false,
        setAlwaysOnTop: vi.fn(),
        destroy: destroyWindow,
      },
      contents: {
        id: 99,
        isDestroyed: () => false,
        send: vi.fn(),
      },
      contentsId: 99,
      requestedScopes: null,
      privileged: true,
      session: {
        sessionId: 'as_1',
        token: 'tok',
        level: 3,
        bundleHash: 'hash',
        features: ['exec'],
        grantedScopes: null,
      },
      connection: {
        close: vi.fn(),
      },
      chrome,
      shortcuts: new Set<string>(),
      notifications: new Map(),
      tray: null,
      ending: false,
      recovering: false,
    };

    (host as unknown as { open: Map<string, unknown> }).open.set('repo-tools', entry);
    const event = { sender: { id: 42 } } as unknown as IpcMainInvokeEvent;

    const prematureConfirm = await host.handleChromeInvoke(event, { action: 'revoke-and-close' });
    expect(prematureConfirm).toEqual({ ok: false });
    expect(revokeCalls).toHaveLength(0);

    const req = await host.handleChromeInvoke(event, { action: 'request-revoke-and-close' });
    expect(req).toEqual({ ok: true });
    expect(chrome.revokeConfirm).toBe(true);
    expect(sentStates.at(-1)?.secret).toBeNull();
    expect(visibility.at(-1)).toBe(false);

    const confirmPromise = host.handleChromeInvoke(event, { action: 'revoke-and-close' });
    expect(chrome.busy).toBe(true);
    expect(revokeCalls).toEqual([{ appId: 'repo-tools' }]);

    const cancelWhileBusy = await host.handleChromeInvoke(event, {
      action: 'cancel-revoke-and-close',
    });
    expect(cancelWhileBusy).toEqual({ ok: false });
    expect(chrome.revokeConfirm).toBe(true);
    expect(visibility).not.toContain(true);

    const duplicateConfirm = await host.handleChromeInvoke(event, { action: 'revoke-and-close' });
    expect(duplicateConfirm).toEqual({ ok: false });
    expect(revokeCalls).toHaveLength(1);

    resolveRevoke();
    expect(await confirmPromise).toEqual({ ok: true });
    expect(entry.ending).toBe(true);
    expect(sentStates.at(-1)).toEqual({ revokeConfirm: true, busy: true, secret: null });
  });
});
