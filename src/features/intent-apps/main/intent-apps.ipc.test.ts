/**
 * The library side of Intent apps in main, against a scripted local daemon:
 * the exact `app.*` requests (docs/protocol/methods/apps.md), the capability
 * gate (`server.capabilities.intentApps: 1`), the event re-read and the push
 * to renderers.
 */
import { createHash } from 'crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  type Responder = (params: unknown) => unknown;
  /** A scripted daemon: one per machine. */
  const daemon = (backendId: string, config: Record<string, unknown>) => ({
    backendId,
    config,
    hello: { server: { capabilities: { intentApps: 1 } } } as unknown,
    responses: new Map<string, Responder>(),
    requests: [] as { method: string; params: unknown }[],
    /** `labs.intentApps`; undefined models a daemon without the setting. */
    labSetting: false as boolean | undefined,
    /** `settings.*` requests, kept apart so the app-library assertions stay exact. */
    settingsRequests: [] as { method: string; params: unknown }[],
    /** Holds `settings.*` answers until it resolves. */
    settingsGate: Promise.resolve() as Promise<void>,
    /** `settings.*` fails like a dropped connection. */
    settingsOffline: false,
  });
  return {
    handlers: new Map<string, (event: unknown, payload: unknown) => Promise<unknown>>(),
    prefs: new Map<string, unknown>(),
    local: daemon('local', { transport: 'uds', socketPath: '/tmp/intentd.sock' }),
    remote: daemon('conn-remote', {
      transport: 'wss',
      host: 'build-box.example',
      port: 7443,
      token: 'owner-token',
      fingerprint: 'AA:BB',
    }),
    remoteConnected: true,
    notificationListeners: [] as ((
      backendId: string,
      n: { method: string; params: unknown },
    ) => void)[],
    reconnectListeners: [] as ((backendId: string) => void)[],
    renderers: [] as { backendId: string; sent: { channel: string; payload: unknown }[] }[],
    focusedBackendId: 'local',
    /** Apps with an open window, as every mocked host reports them. */
    openAppIds: [] as string[],
    hosts: [] as {
      admin: {
        request(method: string, params?: unknown): Promise<unknown>;
        createSocket(): unknown;
        hostBlockedPaths?(): Promise<string[] | null>;
        privileged?(): Promise<boolean>;
      };
      machine: { key: string | null; label(): string | null };
      openApp: ReturnType<typeof import('vitest').vi.fn>;
      m3: Record<string, ReturnType<typeof import('vitest').vi.fn>>;
      onRevokeFailed: (appId: string, message: string) => void;
    }[],
    createBackendSocket: null as unknown as ReturnType<typeof import('vitest').vi.fn>,
  };
});

/** The local renderer's pushes (the first renderer). */
const sent = () => mocks.renderers[0].sent;
/** Requests that reached the local daemon. */
const localRequests = () => mocks.local.requests;

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) =>
      name === 'userData'
        ? '/Users/me/Library/Application Support/Intent'
        : '/Users/me/Library/Application Support/Intent',
  },
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, payload: unknown) => Promise<unknown>) =>
      mocks.handlers.set(channel, handler),
  },
}));
vi.mock('../../../main/local-prefs', () => ({
  getLocalPref: async (key: string) => mocks.prefs.get(key),
  setLocalPref: async (key: string, value: unknown) => void mocks.prefs.set(key, value),
}));
vi.mock('../../../main/offscreen-window', () => ({
  getAppWindows: () => [{ isDestroyed: () => false }],
}));
vi.mock('../../../main/window-backend', () => ({
  getRendererWebContents: () =>
    mocks.renderers.map((renderer) => ({
      backendId: renderer.backendId,
      isDestroyed: () => false,
      send: (channel: string, payload: unknown) => renderer.sent.push({ channel, payload }),
    })),
  getBackendIdForWebContents: (contents: { backendId?: string }) => contents.backendId ?? 'local',
}));
vi.mock('../../../main/window', () => ({
  getFocusedWindowBackendId: () => mocks.focusedBackendId,
}));
vi.mock('../../backend/main/desktop-connections-store', () => ({
  list: async () => [{ id: 'conn-remote', label: 'Build box' }],
}));
vi.mock('../../backend/main/backend-connection', async () => {
  const { vi: vitest } = await import('vitest');
  mocks.createBackendSocket = vitest.fn((config: unknown) => ({ config }));
  return { createBackendSocket: mocks.createBackendSocket };
});
vi.mock('../../backend/main/backend.ipc', () => {
  const client = (daemon: typeof mocks.local) => ({
    readHelloSnapshot: async () => daemon.hello,
    getConfig: () => daemon.config,
    request: async (method: string, params: unknown) => {
      if (method.startsWith('settings.')) {
        daemon.settingsRequests.push({ method, params });
        await daemon.settingsGate;
        if (daemon.settingsOffline) throw new Error('Backend client is not connected');
        if (daemon.labSetting === undefined)
          throw Object.assign(new Error('Unknown setting: labs.intentApps'), { rpcCode: -32602 });
        if (method === 'settings.get') return { path: 'labs.intentApps', value: daemon.labSetting };
        const [change] = (params as { changes: { value: boolean }[] }).changes;
        daemon.labSetting = change.value;
        return { applied: [change], revision: 1 };
      }
      daemon.requests.push({ method, params });
      const respond = daemon.responses.get(method);
      if (!respond) throw new Error(`unexpected ${method} on ${daemon.backendId}`);
      return respond(params);
    },
  });
  return {
    getBackendClientForId: (backendId: string) => {
      if (backendId === 'local') return client(mocks.local);
      if (backendId === 'conn-remote' && mocks.remoteConnected) return client(mocks.remote);
      throw new Error(`Backend client is not connected: ${backendId}`);
    },
    onAnyBackendNotification: (
      listener: (backendId: string, n: { method: string; params: unknown }) => void,
    ) => {
      mocks.notificationListeners.push(listener);
      return () => {};
    },
    onAnyBackendReconnected: (listener: (backendId: string) => void) => {
      mocks.reconnectListeners.push(listener);
      return () => {};
    },
  };
});
vi.mock('../../backend/main/transfer-connections', () => ({
  TRANSFER_REQUEST_TIMEOUT_MS: 300_000,
  // The real one sends transfer methods of a remote machine on a transfer
  // connection to the same machine; here every call reaches that machine's daemon.
  requestRouted: (
    client: { request(m: string, p: unknown): Promise<unknown> },
    m: string,
    p: unknown,
  ) => client.request(m, p),
}));
vi.mock('./app-package', () => ({
  readAppPackage: async (path: string) => ({
    fileName: `${path.split('/').pop()}.intentapp`,
    bytes: Buffer.from('PK-package-bytes'),
  }),
}));
vi.mock('./app-host', async () => {
  const { vi: vitest } = await import('vitest');
  return {
    LOCAL_APP_HOST_MACHINE: { key: null, label: () => null },
    IntentAppHost: class {
      openAppIds = () => [...mocks.openAppIds];
      registerIpc = () => {};
      openApp = vitest.fn(async () => {});
      onPermissionRequest = vitest.fn();
      onPermissionResolved = vitest.fn();
      setPendingPermissions = vitest.fn();
      onSecretRequested = vitest.fn();
      onSecretsChanged = vitest.fn();
      reconcileSecretRequests = vitest.fn();
      closeAll = () => {};
      clearAppStorage = async () => {};
      readBundle = async () => ({ mimeType: 'image/png', contentBase64: 'iVBO' });
      constructor(
        admin: (typeof mocks.hosts)[number]['admin'],
        _onOpenChanged: unknown,
        _preload: unknown,
        machine: (typeof mocks.hosts)[number]['machine'],
        onRevokeFailed: (appId: string, message: string) => void,
      ) {
        mocks.hosts.push({
          admin,
          machine,
          openApp: this.openApp,
          onRevokeFailed,
          m3: {
            onPermissionRequest: this.onPermissionRequest,
            onPermissionResolved: this.onPermissionResolved,
            setPendingPermissions: this.setPendingPermissions,
            onSecretRequested: this.onSecretRequested,
            onSecretsChanged: this.onSecretsChanged,
          },
        });
      }
    },
  };
});

const APP = {
  id: 'pomodoro-timer',
  name: 'Pomodoro Timer',
  version: '1.0.0',
  description: 'A focus timer.',
  icon: 'icon.png',
  entry: 'index.html',
  bundleHash: 'sha256:9f2c',
  fileCount: 4,
  sizeBytes: 18234,
  permissions: { level: 2, features: ['models', 'notifications'] },
  window: {
    width: 960,
    height: 640,
    minWidth: null,
    minHeight: null,
    resizable: true,
    alwaysOnTop: false,
  },
  approval: { status: 'pending', level: null, features: [], bundleHash: null, approvedAt: null },
  source: { workspaceId: 'ws-1', path: 'apps/pomodoro' },
  publisher: null,
  updateUrl: null,
  signature: null,
  installedAt: '2026-11-26T11:59:00.000Z',
  updatedAt: '2026-11-26T11:59:00.000Z',
  open: false,
};

async function setup() {
  vi.resetModules();
  mocks.handlers.clear();
  mocks.local.requests.length = 0;
  mocks.remote.requests.length = 0;
  mocks.renderers = [{ backendId: 'local', sent: [] }];
  mocks.notificationListeners.length = 0;
  mocks.reconnectListeners.length = 0;
  mocks.hosts.length = 0;
  const module = await import('./intent-apps.ipc');
  module.setupIntentAppsIPC();
  return module;
}

function invoke(channel: string, payload: unknown = {}, backendId = 'local') {
  const handler = mocks.handlers.get(channel);
  if (!handler) throw new Error(`no handler for ${channel}`);
  return handler({ sender: { backendId } }, payload);
}

/** The host of a machine, by the partition key it got (null: this computer). */
const hostOf = (local: boolean) =>
  mocks.hosts.find((host) => (host.machine.key === null) === local);

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('Intent apps library in main', () => {
  beforeEach(() => {
    mocks.prefs.clear();
    mocks.focusedBackendId = 'local';
    mocks.remoteConnected = true;
    mocks.openAppIds = [];
    for (const daemon of [mocks.local, mocks.remote]) {
      daemon.hello = { server: { capabilities: { intentApps: 1, intentAppPackages: 1 } } };
      daemon.responses.clear();
      daemon.labSetting = false;
      daemon.settingsRequests = [];
      daemon.settingsGate = Promise.resolve();
      daemon.settingsOffline = false;
      daemon.responses.set('events.subscribe', () => ({ subscriptionId: 'sub-1' }));
      daemon.responses.set('app.list', () => ({ apps: [APP] }));
      daemon.responses.set('file.attachmentUpload.begin', () => ({
        uploadId: `upload-${daemon.backendId}`,
        maxChunkBytes: 8,
      }));
      daemon.responses.set('file.attachmentUpload.chunk', (params) => params);
      daemon.responses.set('file.attachmentUpload.abort', (params) => ({
        ...(params as object),
        aborted: true,
      }));
      daemon.responses.set('app.install', (params) => ({
        app: APP,
        replaced: false,
        approvalReset: false,
        dryRun: (params as { dryRun?: boolean }).dryRun === true,
      }));
    }
  });

  it('stays off and sends nothing to the daemon while the Labs switch is off', async () => {
    await setup();
    await settle();
    expect(await invoke('intent-apps:get-state')).toMatchObject({
      labEnabled: false,
      supported: false,
      apps: [],
    });
    expect(localRequests()).toEqual([]);
    expect(mocks.local.settingsRequests).toEqual([]);
    expect(await invoke('intent-apps:install', { path: '/tmp/app' })).toMatchObject({
      ok: false,
      error: { code: 'lab-off' },
    });
  });

  it('with the Labs switch off: no daemon call, no window, no push, on every entry point', async () => {
    const module = await setup();
    await settle();
    // Open entry (argv, second instance, intent://app link).
    module.requestOpenApp('pomodoro-timer');
    // App events and reconnects from the daemon.
    mocks.notificationListeners[0]('local', {
      method: 'events.event',
      params: { subscriptionId: 'sub-1', event: { type: 'app:installed', data: { appId: 'x' } } },
    });
    // Renderer requests that a Settings page could send.
    await invoke('intent-apps:get-state');
    await invoke('intent-apps:refresh');
    for (const [channel, payload] of [
      ['intent-apps:install', { path: '/tmp/app' }],
      ['intent-apps:approve', { appId: 'a-b', bundleHash: 'sha256:x', level: 1, features: [] }],
      ['intent-apps:revoke', { appId: 'a-b' }],
      ['intent-apps:uninstall', { appId: 'a-b' }],
      ['intent-apps:open', { appId: 'a-b' }],
    ] as const) {
      expect(await invoke(channel, payload)).toMatchObject({
        ok: false,
        error: { code: 'lab-off' },
      });
    }
    await settle();
    expect(localRequests()).toEqual([]);
    expect(mocks.local.settingsRequests).toEqual([]);
    expect(hostOf(true)?.openApp).not.toHaveBeenCalled();
    expect(sent()).toEqual([]);
  });

  it('keeps a user who enabled Intent apps before labs.intentApps existed enrolled', async () => {
    mocks.prefs.set('intentAppsLabEnabled', true);
    await setup();
    await settle();
    expect(mocks.local.labSetting).toBe(true);
    expect(mocks.local.settingsRequests).toEqual([
      { method: 'settings.get', params: { path: 'labs.intentApps' } },
      {
        method: 'settings.update',
        params: { changes: [{ path: 'labs.intentApps', value: true }] },
      },
    ]);

    // In sync: a refresh does not ask again.
    mocks.local.settingsRequests.length = 0;
    await invoke('intent-apps:refresh');
    expect(mocks.local.settingsRequests).toEqual([]);

    // A restarted daemon may hold another value: read it again after a reconnect.
    mocks.local.labSetting = false;
    mocks.reconnectListeners[0]('local');
    await settle();
    expect(mocks.local.labSetting).toBe(true);
  });

  it('turns labs.intentApps off only when the user turns the switch off', async () => {
    // Another desktop app enabled it: this one, with the switch off, leaves it on.
    mocks.local.labSetting = true;
    await setup();
    await settle();
    await invoke('intent-apps:get-state');
    mocks.reconnectListeners[0]('local');
    await settle();
    expect(mocks.local.labSetting).toBe(true);
    expect(mocks.local.settingsRequests).toEqual([]);

    await invoke('intent-apps:set-lab', { enabled: true });
    await invoke('intent-apps:set-lab', { enabled: false });
    expect(mocks.local.labSetting).toBe(false);
    expect(mocks.local.settingsRequests.at(-1)).toEqual({
      method: 'settings.update',
      params: { changes: [{ path: 'labs.intentApps', value: false }] },
    });
  });

  it('turns labs.intentApps off when the switch turns off during an enable', async () => {
    let release = () => {};
    mocks.local.settingsGate = new Promise<void>((resolve) => (release = resolve));
    mocks.prefs.set('intentAppsLabEnabled', true);
    await setup();
    await settle();
    // The startup enable is waiting on settings.get.
    expect(mocks.local.settingsRequests.map((request) => request.method)).toEqual(['settings.get']);
    const off = invoke('intent-apps:set-lab', { enabled: false });
    release();
    await off;
    await settle();
    expect(mocks.local.labSetting).toBe(false);
  });

  it('retries a switch-off that could not reach the daemon after it reconnects', async () => {
    mocks.prefs.set('intentAppsLabEnabled', true);
    await setup();
    await settle();
    expect(mocks.local.labSetting).toBe(true);

    mocks.local.settingsOffline = true;
    await invoke('intent-apps:set-lab', { enabled: false });
    expect(mocks.local.labSetting).toBe(true);

    mocks.local.settingsOffline = false;
    mocks.reconnectListeners[0]('local');
    await settle();
    expect(mocks.local.labSetting).toBe(false);

    // Delivered: later reconnects send nothing.
    mocks.local.settingsRequests.length = 0;
    mocks.reconnectListeners[0]('local');
    await settle();
    expect(mocks.local.settingsRequests).toEqual([]);
  });

  it('turns on with a daemon that has no labs.intentApps setting', async () => {
    mocks.local.labSetting = undefined;
    await setup();
    const state = await invoke('intent-apps:set-lab', { enabled: true });
    expect(state).toMatchObject({ labEnabled: true, supported: true, apps: [APP] });
    expect(mocks.local.settingsRequests.map((request) => request.method)).not.toContain(
      'settings.update',
    );
  });

  it('turns on, subscribes to the three app events and reads app.list', async () => {
    await setup();
    const state = await invoke('intent-apps:set-lab', { enabled: true });
    expect(mocks.prefs.get('intentAppsLabEnabled')).toBe(true);
    expect(localRequests()).toEqual([
      {
        method: 'events.subscribe',
        params: { eventTypes: ['app:installed', 'app:removed', 'app:approval-changed'] },
      },
      { method: 'app.list', params: {} },
    ]);
    expect(state).toMatchObject({ labEnabled: true, supported: true, apps: [APP] });
    expect(sent().at(-1)).toEqual({ channel: 'intent-apps:changed', payload: state });
  });

  it('hides the library on a daemon without intentApps: 1 (catalog presence is no probe)', async () => {
    mocks.local.hello = { server: { capabilities: { intentApps: 2 } } };
    mocks.prefs.set('intentAppsLabEnabled', true);
    await setup();
    await settle();
    expect(await invoke('intent-apps:refresh')).toMatchObject({
      labEnabled: true,
      supported: false,
    });
    expect(localRequests().map((request) => request.method)).not.toContain('app.list');
  });

  it('uploads a package, checks it, and installs the same upload (the package wire)', async () => {
    mocks.prefs.set('intentAppsLabEnabled', true);
    await setup();
    await settle();
    mocks.local.requests.length = 0;

    const checked = await invoke('intent-apps:install', { path: '/tmp/pomodoro', dryRun: true });
    expect(checked).toMatchObject({
      ok: true,
      result: { dryRun: true, app: { id: 'pomodoro-timer' }, uploadId: 'upload-local' },
    });
    const bytes = Buffer.from('PK-package-bytes');
    expect(localRequests()).toEqual([
      {
        method: 'file.attachmentUpload.begin',
        params: {
          purpose: 'app-package',
          fileName: 'pomodoro.intentapp',
          sizeBytes: bytes.length,
          sha256: createHash('sha256').update(bytes).digest('hex'),
        },
      },
      // maxChunkBytes 8: two chunks, seq from 0.
      {
        method: 'file.attachmentUpload.chunk',
        params: { uploadId: 'upload-local', seq: 0, data: bytes.subarray(0, 8).toString('base64') },
      },
      {
        method: 'file.attachmentUpload.chunk',
        params: { uploadId: 'upload-local', seq: 1, data: bytes.subarray(8).toString('base64') },
      },
      {
        method: 'app.install',
        params: { uploadId: 'upload-local', replace: false, dryRun: true },
      },
    ]);

    mocks.local.requests.length = 0;
    expect(
      await invoke('intent-apps:install', { uploadId: 'upload-local', replace: true }),
    ).toMatchObject({ ok: true, result: { dryRun: false } });
    await settle();
    expect(localRequests().slice(0, 2)).toEqual([
      { method: 'app.install', params: { uploadId: 'upload-local', replace: true, dryRun: false } },
      { method: 'file.attachmentUpload.abort', params: { uploadId: 'upload-local' } },
    ]);
    // The install ended the upload: it cannot be used again.
    expect(await invoke('intent-apps:install', { uploadId: 'upload-local' })).toMatchObject({
      ok: false,
      error: { code: 'upload-invalid' },
    });
  });

  it('keeps the upload of a failed check, and discards it on request', async () => {
    mocks.prefs.set('intentAppsLabEnabled', true);
    await setup();
    await settle();
    mocks.local.responses.set('app.install', () => {
      throw Object.assign(new Error('App exists'), {
        rpcCode: -32602,
        data: { code: 'app-exists' },
      });
    });
    expect(await invoke('intent-apps:install', { path: '/tmp/pomodoro', dryRun: true })).toEqual({
      ok: false,
      error: { code: 'app-exists', message: 'App exists', uploadId: 'upload-local' },
    });
    mocks.local.requests.length = 0;
    expect(await invoke('intent-apps:discard-package', { uploadId: 'upload-local' })).toEqual({
      ok: true,
    });
    expect(localRequests()).toEqual([
      { method: 'file.attachmentUpload.abort', params: { uploadId: 'upload-local' } },
    ]);
  });

  it('offers no package install on a daemon without intentAppPackages: 1', async () => {
    mocks.local.hello = { server: { capabilities: { intentApps: 1 } } };
    mocks.prefs.set('intentAppsLabEnabled', true);
    await setup();
    await settle();
    expect(await invoke('intent-apps:get-state')).toMatchObject({
      supported: true,
      packages: false,
    });
    mocks.local.requests.length = 0;
    expect(
      await invoke('intent-apps:install', { path: '/tmp/pomodoro', dryRun: true }),
    ).toMatchObject({ ok: false, error: { code: 'not-supported' } });
    expect(localRequests()).toEqual([]);
  });

  it('sends app.approve, app.revoke and app.uninstall exactly as the contract names them', async () => {
    mocks.prefs.set('intentAppsLabEnabled', true);
    await setup();
    await settle();
    mocks.local.responses.set('app.approve', () => ({
      app: { ...APP, approval: { ...APP.approval, status: 'approved' } },
    }));
    mocks.local.responses.set('app.revoke', () => ({ app: APP, revoked: true }));
    mocks.local.responses.set('app.uninstall', () => ({ removed: true }));
    mocks.local.requests.length = 0;

    await invoke('intent-apps:approve', {
      appId: 'pomodoro-timer',
      bundleHash: 'sha256:9f2c',
      level: 2,
      features: ['models'],
    });
    await invoke('intent-apps:revoke', { appId: 'pomodoro-timer' });
    await invoke('intent-apps:uninstall', { appId: 'pomodoro-timer' });
    expect(localRequests().filter((r) => r.method !== 'app.list')).toEqual([
      {
        method: 'app.approve',
        params: {
          appId: 'pomodoro-timer',
          bundleHash: 'sha256:9f2c',
          level: 2,
          features: ['models'],
        },
      },
      { method: 'app.revoke', params: { appId: 'pomodoro-timer' } },
      { method: 'app.uninstall', params: { appId: 'pomodoro-timer' } },
    ]);
  });

  it('re-reads app.list on an app event of its subscription and ignores others', async () => {
    mocks.prefs.set('intentAppsLabEnabled', true);
    await setup();
    await settle();
    await invoke('intent-apps:refresh');
    mocks.local.requests.length = 0;
    const notify = (n: { method: string; params: unknown }) =>
      mocks.notificationListeners[0]('local', n);
    notify({
      method: 'events.event',
      params: { subscriptionId: 'sub-1', event: { type: 'agent:started', data: {} } },
    });
    notify({
      method: 'events.event',
      params: { subscriptionId: 'other', event: { type: 'app:installed', data: { appId: 'x' } } },
    });
    await settle();
    expect(localRequests()).toEqual([]);
    notify({
      method: 'events.event',
      params: {
        subscriptionId: 'sub-1',
        event: { type: 'app:approval-changed', data: { appId: 'pomodoro-timer' } },
      },
    });
    await settle();
    expect(localRequests()).toEqual([{ method: 'app.list', params: {} }]);
  });

  it('opens through the host from a renderer, and refuses while the lab is off', async () => {
    await setup();
    await settle();
    expect(await invoke('intent-apps:open', { appId: 'pomodoro-timer' })).toMatchObject({
      ok: false,
      error: { code: 'lab-off' },
    });
    await invoke('intent-apps:set-lab', { enabled: true });
    expect(await invoke('intent-apps:open', { appId: 'pomodoro-timer' })).toEqual({
      ok: true,
      result: undefined,
    });
    expect(hostOf(true)?.openApp).toHaveBeenCalledWith('pomodoro-timer');
  });
  describe('a window connected to a remote machine', () => {
    const REMOTE = 'conn-remote';

    async function setupRemote() {
      mocks.prefs.set('intentAppsLabEnabled', true);
      const module = await setup();
      mocks.renderers.push({ backendId: REMOTE, sent: [] });
      await settle();
      mocks.local.requests.length = 0;
      return module;
    }

    it('reads, installs, approves and opens on that machine, never on this computer', async () => {
      await setupRemote();
      const remoteApp = { ...APP, id: 'side-by-side', name: 'Side by side' };
      mocks.remote.responses.set('app.list', () => ({ apps: [remoteApp] }));
      mocks.remote.responses.set('app.install', (params) => ({
        app: remoteApp,
        replaced: false,
        approvalReset: false,
        dryRun: (params as { dryRun?: boolean }).dryRun === true,
      }));
      mocks.remote.responses.set('file.attachmentUpload.begin', () => ({
        uploadId: 'upload-remote',
        maxChunkBytes: 1024,
      }));
      mocks.remote.responses.set('app.approve', () => ({ app: remoteApp }));

      const state = await invoke('intent-apps:get-state', {}, REMOTE);
      expect(state).toMatchObject({ labEnabled: true, supported: true, apps: [remoteApp] });
      expect(
        await invoke('intent-apps:install', { path: '/tmp/side-by-side', dryRun: true }, REMOTE),
      ).toMatchObject({
        ok: true,
        result: { app: { id: 'side-by-side' }, uploadId: 'upload-remote' },
      });
      // This computer cannot use the remote machine's upload.
      expect(await invoke('intent-apps:install', { uploadId: 'upload-remote' })).toMatchObject({
        ok: false,
        error: { code: 'upload-invalid' },
      });
      expect(
        await invoke('intent-apps:install', { uploadId: 'upload-remote' }, REMOTE),
      ).toMatchObject({ ok: true, result: { dryRun: false } });
      await invoke(
        'intent-apps:approve',
        { appId: 'side-by-side', bundleHash: 'sha256:9f2c', level: 2, features: ['models'] },
        REMOTE,
      );
      expect(await invoke('intent-apps:open', { appId: 'side-by-side' }, REMOTE)).toEqual({
        ok: true,
        result: undefined,
      });
      await settle();

      expect(mocks.remote.requests.map((request) => request.method)).toEqual([
        'events.subscribe',
        'app.list',
        'file.attachmentUpload.begin',
        'file.attachmentUpload.chunk',
        'app.install',
        'app.install',
        'file.attachmentUpload.abort',
        'app.list',
        'app.approve',
        'app.list',
      ]);
      expect(mocks.remote.requests[5].params).toEqual({
        uploadId: 'upload-remote',
        replace: false,
        dryRun: false,
      });
      expect(mocks.remote.requests[8].params).toEqual({
        appId: 'side-by-side',
        bundleHash: 'sha256:9f2c',
        level: 2,
        features: ['models'],
      });
      expect(localRequests()).toEqual([]);
      expect(hostOf(false)?.openApp).toHaveBeenCalledWith('side-by-side');
      expect(hostOf(true)?.openApp).not.toHaveBeenCalled();
      // The local window keeps this computer's library; the remote window gets its own.
      expect(JSON.stringify(sent())).not.toContain('side-by-side');
      expect(mocks.renderers[1].sent.at(-1)?.payload).toMatchObject({ apps: [remoteApp] });
    });

    it("gives the remote host that machine's partition key, title and transport", async () => {
      await setupRemote();
      await invoke('intent-apps:get-state', {}, REMOTE);
      const host = hostOf(false)!;
      expect(host.machine.key).toMatch(/^[0-9a-f]{16}$/);
      expect(host.machine.label()).toBe('Build box');
      expect(hostOf(true)!.machine.key).toBeNull();

      // The app session opens on that machine's administrator connection ...
      mocks.remote.responses.set('app.session.open', () => ({ sessionId: 's-1', token: 't' }));
      await host.admin.request('app.session.open', { appId: 'side-by-side' });
      expect(mocks.remote.requests.at(-1)).toEqual({
        method: 'app.session.open',
        params: { appId: 'side-by-side' },
      });
      // ... and the app connection (attach first, then every bridge call such as
      // app.complete) is a new socket with the same WSS transport and owner token.
      mocks.createBackendSocket.mockClear();
      host.admin.createSocket();
      expect(mocks.createBackendSocket).toHaveBeenCalledWith(mocks.remote.config);
    });

    it("re-reads only that machine's library on its app events and reconnects", async () => {
      await setupRemote();
      await invoke('intent-apps:get-state', {}, REMOTE);
      mocks.remote.requests.length = 0;
      const event = {
        method: 'events.event',
        params: { subscriptionId: 'sub-1', event: { type: 'app:installed', data: { appId: 'x' } } },
      };
      mocks.notificationListeners[0](REMOTE, event);
      await settle();
      expect(mocks.remote.requests).toEqual([{ method: 'app.list', params: {} }]);
      expect(localRequests()).toEqual([]);
      mocks.remote.requests.length = 0;
      mocks.reconnectListeners[0](REMOTE);
      await settle();
      expect(mocks.remote.requests.map((request) => request.method)).toEqual([
        'events.subscribe',
        'app.list',
      ]);
      expect(localRequests()).toEqual([]);
    });

    it('shows an error, not a crash, while the machine is not connected', async () => {
      await setupRemote();
      mocks.remoteConnected = false;
      expect(await invoke('intent-apps:get-state', {}, REMOTE)).toMatchObject({
        labEnabled: true,
        supported: false,
        error: expect.stringContaining('not connected'),
      });
    });

    it('hides the library on a guest connection (the library is owner-only)', async () => {
      await setupRemote();
      mocks.remote.responses.set('events.subscribe', () => {
        throw Object.assign(new Error('Forbidden'), { rpcCode: -32003 });
      });
      expect(await invoke('intent-apps:get-state', {}, REMOTE)).toEqual({
        labEnabled: true,
        supported: false,
        packages: false,
        privileged: false,
        homeDir: null,
        apps: [],
        openAppIds: [],
        error: null,
        revokeFailure: null,
      });
    });

    it('opens the open entry on the only machine that has the app, and locally first', async () => {
      const module = await setupRemote();
      mocks.remote.responses.set('app.list', () => ({ apps: [{ ...APP, id: 'side-by-side' }] }));
      await invoke('intent-apps:get-state', {}, REMOTE);
      module.requestOpenApp('side-by-side');
      await settle();
      expect(hostOf(false)?.openApp).toHaveBeenCalledWith('side-by-side');
      module.requestOpenApp('pomodoro-timer');
      await settle();
      expect(hostOf(true)?.openApp).toHaveBeenCalledWith('pomodoro-timer');
      expect(hostOf(false)?.openApp).not.toHaveBeenCalledWith('pomodoro-timer');
    });
  });

  describe('privileged capabilities (intentAppsPrivileged: 1)', () => {
    async function setupPrivileged() {
      mocks.local.hello = {
        server: { capabilities: { intentApps: 1, intentAppPackages: 1, intentAppsPrivileged: 1 } },
      };
      mocks.prefs.set('intentAppsLabEnabled', true);
      const module = await setup();
      await settle();
      return module;
    }
    const event = (type: string, data: unknown) => ({
      method: 'events.event',
      params: { subscriptionId: 'sub-1', event: { type, data } },
    });

    it('follows the M3 events only when the daemon advertises them', async () => {
      mocks.prefs.set('intentAppsLabEnabled', true);
      await setup();
      await settle();
      const plain = localRequests().find((r) => r.method === 'events.subscribe');
      expect(plain?.params).toEqual({
        eventTypes: ['app:installed', 'app:removed', 'app:approval-changed'],
      });
      expect(await invoke('intent-apps:get-state')).toMatchObject({ privileged: false });

      await setupPrivileged();
      const subscribe = localRequests().find((r) => r.method === 'events.subscribe');
      expect(subscribe?.params).toEqual({
        eventTypes: [
          'app:installed',
          'app:removed',
          'app:approval-changed',
          'app:permission-request',
          'app:permission-resolved',
          'app:secret-requested',
          'app:secrets-changed',
        ],
      });
      expect(await invoke('intent-apps:get-state')).toMatchObject({
        privileged: true,
        homeDir: expect.any(String),
      });
    });

    it('hands prompts and secret events to the app host of that machine', async () => {
      await setupPrivileged();
      mocks.local.responses.set('app.list', () => ({ apps: [APP] }));
      const host = hostOf(true)!;
      const prompt = {
        requestId: 'aperm_1',
        appId: 'repo-tools',
        sessionId: 'as_1',
        title: 'Run command',
        description: 'git status',
        options: [
          {
            id: 'allow_once',
            label: 'Allow',
            description: null,
            destructive: false,
            kind: 'allow_once',
          },
        ],
        agentName: null,
        riskLevel: 'high',
        timestamp: 1,
      };
      for (const listener of mocks.notificationListeners) {
        listener('local', event('app:permission-request', prompt));
        listener(
          'local',
          event('app:permission-resolved', {
            appId: 'repo-tools',
            requestId: 'aperm_1',
            outcome: 'allowed',
          }),
        );
        listener(
          'local',
          event('app:secret-requested', {
            appId: 'repo-tools',
            requestId: 'sr_1',
            name: 'GITHUB_TOKEN',
            reason: null,
          }),
        );
        listener(
          'local',
          event('app:secrets-changed', { appId: 'repo-tools', names: ['GITHUB_TOKEN'] }),
        );
        // A bad app id never reaches the host.
        listener(
          'local',
          event('app:secret-requested', { appId: '../x', requestId: 'sr_2', name: 'A' }),
        );
      }
      expect(host.m3.onPermissionRequest).toHaveBeenCalledWith(prompt);
      expect(host.m3.onPermissionResolved).toHaveBeenCalledWith('repo-tools', 'aperm_1');
      expect(host.m3.onSecretRequested).toHaveBeenCalledTimes(1);
      expect(host.m3.onSecretRequested).toHaveBeenCalledWith({
        appId: 'repo-tools',
        requestId: 'sr_1',
        name: 'GITHUB_TOKEN',
        reason: null,
      });
      expect(host.m3.onSecretsChanged).toHaveBeenCalledWith('repo-tools', ['GITHUB_TOKEN']);
    });

    it('reads the open prompts again after a reconnect, for the open windows', async () => {
      await setupPrivileged();
      mocks.openAppIds = ['repo-tools'];
      const prompt = { requestId: 'aperm_9', appId: 'repo-tools', options: [] };
      mocks.local.responses.set('app.pendingPermissions', () => ({ requests: [prompt] }));
      // An ordinary library event does not read the prompts.
      for (const listener of mocks.notificationListeners) {
        listener('local', event('app:installed', { appId: 'repo-tools' }));
      }
      await settle();
      expect(localRequests().some((r) => r.method === 'app.pendingPermissions')).toBe(false);
      for (const listener of mocks.reconnectListeners) listener('local');
      await settle();
      await settle();
      expect(localRequests().find((r) => r.method === 'app.pendingPermissions')?.params).toEqual(
        {},
      );
      expect(hostOf(true)!.m3.setPendingPermissions).toHaveBeenCalledWith([prompt]);
    });

    it('sends the granted scopes, the policy and the acknowledgement with app.approve', async () => {
      await setupPrivileged();
      mocks.local.responses.set('app.approve', () => ({ app: APP }));
      const params = {
        appId: 'repo-tools',
        bundleHash: 'sha256:7c1d',
        level: 3,
        features: ['network', 'exec'],
        grantedScopes: {
          network: { origins: ['https://api.github.com'], methods: ['GET'] },
          exec: { commands: ['git'], cwdMode: 'temp' },
        },
        executionPolicy: { exec: 'auto' },
        riskAcknowledged: true,
      };
      expect(await invoke('intent-apps:approve', params)).toMatchObject({ ok: true });
      expect(localRequests().find((r) => r.method === 'app.approve')?.params).toEqual(params);
    });

    it('refuses an approve with an unknown scope key before the daemon', async () => {
      await setupPrivileged();
      await expect(
        invoke('intent-apps:approve', {
          appId: 'repo-tools',
          bundleHash: 'sha256:7c1d',
          level: 3,
          features: [],
          grantedScopes: { root: { all: true } },
        }),
      ).rejects.toThrow();
      expect(localRequests().some((r) => r.method === 'app.approve')).toBe(false);
    });

    it('shows a failed Revoke & Close in the library until the app is no longer approved', async () => {
      await setupPrivileged();
      const approved = {
        ...APP,
        approval: { ...APP.approval, status: 'approved', bundleHash: APP.bundleHash },
      };
      mocks.local.responses.set('app.list', () => ({ apps: [approved] }));
      hostOf(true)!.onRevokeFailed('pomodoro-timer', 'daemon busy');
      await settle();
      expect(await invoke('intent-apps:get-state')).toMatchObject({
        revokeFailure: { appId: 'pomodoro-timer', message: 'daemon busy' },
      });
      mocks.local.responses.set('app.list', () => ({
        apps: [{ ...approved, approval: { ...approved.approval, status: 'revoked' } }],
      }));
      await invoke('intent-apps:refresh');
      expect(await invoke('intent-apps:get-state')).toMatchObject({ revokeFailure: null });
    });

    it("blocks this desktop app's profile for sessions on this computer only", async () => {
      await setupPrivileged();
      expect(await hostOf(true)!.admin.hostBlockedPaths!()).toEqual([
        '/Users/me/Library/Application Support/Intent',
      ]);
      await invoke('intent-apps:get-state', {}, 'conn-remote');
      expect(await hostOf(false)!.admin.hostBlockedPaths!()).toBeNull();
      // The host learns which link rule applies (apps.md "Links").
      expect(await hostOf(true)!.admin.privileged!()).toBe(true);
      expect(await hostOf(false)!.admin.privileged!()).toBe(false);
    });

    it('forwards previewGrant with a package dry run and keeps the upload', async () => {
      await setupPrivileged();
      const checked = (await invoke('intent-apps:install', {
        path: '/home/me/repo-tools.intentapp',
        dryRun: true,
      })) as { ok: boolean; result: { uploadId: string } };
      const uploadId = checked.result.uploadId;
      const previewGrant = {
        level: 3,
        features: ['fsRead'],
        grantedScopes: { fs: { read: ['~/'] } },
      };
      expect(
        await invoke('intent-apps:install', { uploadId, dryRun: true, previewGrant }),
      ).toMatchObject({ ok: true });
      expect(
        localRequests()
          .filter((r) => r.method === 'app.install')
          .at(-1)?.params,
      ).toEqual({
        uploadId,
        replace: false,
        dryRun: true,
        previewGrant,
      });
      expect(localRequests().some((r) => r.method === 'file.attachmentUpload.abort')).toBe(false);
    });

    it('reads the audit log of an app', async () => {
      await setupPrivileged();
      mocks.local.responses.set('app.audit.list', () => ({ entries: [], nextCursor: null }));
      expect(
        await invoke('intent-apps:audit-list', { appId: 'repo-tools', cursor: 'c1', limit: 50 }),
      ).toEqual({ ok: true, result: { entries: [], nextCursor: null } });
      expect(localRequests().find((r) => r.method === 'app.audit.list')?.params).toEqual({
        appId: 'repo-tools',
        cursor: 'c1',
        limit: 50,
      });
    });

    it('refuses the folder picker for another machine', async () => {
      await setupPrivileged();
      expect(await invoke('intent-apps:pick-folder', {}, 'conn-remote')).toMatchObject({
        ok: false,
        error: { code: 'not-supported' },
      });
    });
  });
});
