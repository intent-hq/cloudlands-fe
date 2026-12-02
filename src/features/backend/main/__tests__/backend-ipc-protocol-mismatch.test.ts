// fixture-protocol-version-file: every hello here exercises local-vs-remote major comparison.
/**
 * T15 — protocol-compatibility check on remote connect (warn-but-allow).
 *
 * The shared JsonRpcClient's `onHelloResult` observer feeds the protocol-compat
 * check: it records the LOCAL sidecar's `protocolVersion` from the local
 * handshake, then — after an `openBackendWindow` of a remote — compares the
 * remote's handshake `protocolVersion` (major) against it. A major mismatch
 * broadcasts a single non-blocking `connections:protocol-mismatch`; a matching
 * or unknown version broadcasts nothing. The connection always proceeds
 * (warn-but-allow).
 *
 * The real JsonRpcClient/window module/connections store are mocked so the
 * handshake + open run without a live socket or the Electron window graph.
 */

import { BrowserWindow, ipcMain } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const ctorOpts = vi.hoisted(() => ({ list: [] as Array<Record<string, unknown>> }));

vi.mock('../json-rpc-client', () => {
  class FakeJsonRpcClient {
    constructor(opts: Record<string, unknown>) {
      ctorOpts.list.push(opts);
    }
    on(): this {
      return this;
    }
    off(): this {
      return this;
    }
    start(): void {}
    dispose(): void {}
    request = vi.fn(async () => ({}));
    registerMethod(): () => void {
      return () => {};
    }
    getConfig(): unknown {
      return { transport: 'uds', socketPath: '/tmp/test.sock' };
    }
    getStatus(): string {
      return 'disconnected';
    }
    getReconnectAttempts(): number {
      return 0;
    }
    isConnectionLimited(): boolean {
      return false;
    }
    getConnectionLimitRetryAfterMs(): number | null {
      return null;
    }
  }
  return { JsonRpcClient: FakeJsonRpcClient };
});

vi.mock('../keychain-sync-lifecycle', () => ({
  initKeychainSyncLifecycle: vi.fn(() => ({ dispose: vi.fn() })),
}));

vi.mock('../client-identity', () => ({
  getOrCreateClientId: vi.fn(async () => 'cli-test'),
  getLocalMachineName: () => undefined,
  persistClientId: vi.fn(async () => {}),
}));

const sidecar = vi.hoisted(() => ({
  getLocalDaemonProtocolVersion: vi.fn<() => string | null>(() => null),
}));
vi.mock('../intentd-sidecar', () => ({
  onSidecarGaveUp: vi.fn(),
  isSidecarStarting: () => false,
  onSidecarStartingChanged: () => () => {},
  onSidecarStartupFailed: vi.fn(() => () => {}),
  getSidecarRunLog: vi.fn(() => ({ available: false })),
  getSidecarStartupFailure: vi.fn(() => null),
  spawnSidecarOnDemand: vi.fn(),
  getLocalDaemonProtocolVersion: sidecar.getLocalDaemonProtocolVersion,
}));

vi.mock('../../../browser/main/browser-exec-reverse', () => ({
  registerBrowserExecReverseHandler: vi.fn(),
}));

const store = vi.hoisted(() => ({
  list: vi.fn(),
  getActiveId: vi.fn(),
  setActiveId: vi.fn(),
  getDecryptedToken: vi.fn(),
  setHostname: vi.fn(),
  getDetectHosts: vi.fn(),
  setHosts: vi.fn(),
}));
vi.mock('../desktop-connections-store', () => ({
  LOCAL_CONNECTION_ID: 'local',
  list: store.list,
  getActiveId: store.getActiveId,
  setActiveId: store.setActiveId,
  getDecryptedToken: store.getDecryptedToken,
  setHostname: store.setHostname,
  getDetectHosts: store.getDetectHosts,
  setHosts: store.setHosts,
  onConnectionsMutated: () => () => {},
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const REMOTE = {
  id: 'remote-1',
  label: 'Studio Mac',
  host: '10.0.0.5',
  port: 8443,
  fingerprint: 'AA:BB:CC:DD',
  isLocal: false,
};
const LOCAL = {
  id: 'local',
  label: 'This machine (local)',
  host: null,
  port: null,
  fingerprint: null,
  isLocal: true,
};

let send: ReturnType<typeof vi.fn>;

async function loadModule() {
  const mod = await import('../backend.ipc');
  mod.__setBackendWindowHooksForTesting({
    openOrFocus: vi.fn(async () => {}),
  });
  return mod;
}

/** Invoke the onHelloResult observer captured from the Nth client construction. */
function fireHello(index: number, result: unknown): void {
  const onHelloResult = ctorOpts.list[index]?.onHelloResult as (r: unknown) => void;
  onHelloResult(result);
}

function protocolMismatchCalls(): unknown[] {
  return send.mock.calls
    .filter(([channel]) => channel === 'connections:protocol-mismatch')
    .map(([, payload]) => payload);
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  ctorOpts.list = [];
  store.getActiveId.mockResolvedValue('local');
  store.list.mockResolvedValue([LOCAL, REMOTE]);
  store.setActiveId.mockResolvedValue(undefined);
  store.getDecryptedToken.mockResolvedValue('secret-token');
  store.setHostname.mockResolvedValue(undefined);
  store.getDetectHosts.mockResolvedValue(false);
  store.setHosts.mockResolvedValue(undefined);
  sidecar.getLocalDaemonProtocolVersion.mockReturnValue(null);
  send = vi.fn();
  // Stamp the fake window with the remote backend: the mismatch broadcast is
  // scoped to the mismatching backend's windows, and these suites assert the
  // events for `remote-1`.
  const window = { id: 1, backendId: 'remote-1', isDestroyed: () => false, webContents: { send } };
  vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([window as never]);
  vi.mocked(BrowserWindow.fromWebContents).mockImplementation((sender: unknown) =>
    sender === window.webContents ? (window as never) : null,
  );
});

afterEach(() => {
  vi.doUnmock('../backend.ipc');
});

describe('protocol-compat check on remote connect', () => {
  it('broadcasts connections:protocol-mismatch when the remote major differs from local', async () => {
    const mod = await loadModule();
    mod.getBackendClient(); // client #0 (local)
    fireHello(0, { clientId: 'c', protocolVersion: '1' }); // record local baseline

    await mod.openBackendWindow('remote-1'); // client #1 (remote)
    fireHello(1, { clientId: 'c', protocolVersion: '2.0' }); // remote handshake

    const calls = protocolMismatchCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      id: 'remote-1',
      host: '10.0.0.5',
      port: 8443,
      localProtocolVersion: '1',
      remoteProtocolVersion: '2.0',
      // A user-initiated connect mismatch is modal-worthy ('switch' is the
      // legacy wire value for that origin).
      origin: 'switch',
    });
  });

  it.each([
    ['1', '2'],
    ['2', '1'],
  ])('allows retained RPCs after a major mismatch (%s local, %s remote)', async (local, remote) => {
    const mod = await loadModule();
    mod.getBackendClient();
    fireHello(0, { protocolVersion: local });
    await mod.openBackendWindow('remote-1');
    fireHello(1, { protocolVersion: remote });
    expect(protocolMismatchCalls()).toHaveLength(1);

    const client = await mod.connectBackendClient('remote-1');
    const result = { outcome: 'unchanged', pullRequests: [] };
    vi.mocked(client.request).mockResolvedValueOnce(result);
    mod.registerBackendHandlers();
    const handler = vi
      .mocked(ipcMain.handle)
      .mock.calls.find(([channel]) => channel === 'backend:request')?.[1];
    expect(handler).toBeDefined();
    const sender = BrowserWindow.getAllWindows()[0].webContents;
    expect(
      await handler!({ sender } as never, {
        method: 'pr.refresh',
        params: { workspaceId: 'ws-1' },
      }),
    ).toEqual({ ok: true, result });
    expect(client.request).toHaveBeenCalledWith(
      'pr.refresh',
      { workspaceId: 'ws-1' },
      { timeoutMs: undefined },
    );
  });

  it('broadcasts nothing when the remote major matches local (minor differences are fine)', async () => {
    const mod = await loadModule();
    mod.getBackendClient();
    fireHello(0, { protocolVersion: '2.1' });

    await mod.openBackendWindow('remote-1');
    fireHello(1, { protocolVersion: '2.9' });

    expect(protocolMismatchCalls()).toHaveLength(0);
  });

  it('broadcasts nothing when the remote protocolVersion is unknown', async () => {
    const mod = await loadModule();
    mod.getBackendClient();
    fireHello(0, { protocolVersion: '1' });

    await mod.openBackendWindow('remote-1');
    fireHello(1, { clientId: 'c' }); // no protocolVersion

    expect(protocolMismatchCalls()).toHaveLength(0);
  });

  it('warns at most once per client even if the handshake repeats on reconnect', async () => {
    const mod = await loadModule();
    mod.getBackendClient();
    fireHello(0, { protocolVersion: '1' });

    await mod.openBackendWindow('remote-1');
    fireHello(1, { protocolVersion: '3' });
    fireHello(1, { protocolVersion: '3' }); // reconnect re-runs hello
    fireHello(1, { protocolVersion: '3' });

    expect(protocolMismatchCalls()).toHaveLength(1);
  });

  it('does not warn on the local handshake itself (no active remote)', async () => {
    const mod = await loadModule();
    mod.getBackendClient();
    fireHello(0, { protocolVersion: '1' });

    expect(protocolMismatchCalls()).toHaveLength(0);
  });

  // Finding 1 (#823): the local baseline must be available even when the local
  // client's own `client.hello` has not resolved yet. The sidecar manager's
  // startup handshake probe provides that stable fallback.
  it('warns using the sidecar-probe baseline when the local client.hello never resolved (early open)', async () => {
    sidecar.getLocalDaemonProtocolVersion.mockReturnValue('1');
    const mod = await loadModule();
    mod.getBackendClient(); // client #0 (local) — its hello NEVER fires
    await mod.openBackendWindow('remote-1'); // client #1 (remote)
    fireHello(1, { protocolVersion: '2' });

    const calls = protocolMismatchCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      id: 'remote-1',
      host: '10.0.0.5',
      port: 8443,
      localProtocolVersion: '1',
      remoteProtocolVersion: '2',
      origin: 'switch',
    });
  });

  it('prefers the local client.hello baseline over the sidecar probe when both are known', async () => {
    sidecar.getLocalDaemonProtocolVersion.mockReturnValue('1');
    const mod = await loadModule();
    mod.getBackendClient();
    fireHello(0, { protocolVersion: '2' }); // live local hello reports major 2
    await mod.openBackendWindow('remote-1');
    fireHello(1, { protocolVersion: '2.5' }); // same major as the client-hello baseline

    expect(protocolMismatchCalls()).toHaveLength(0);
  });
});

// Finding 2 (#823): the one-shot broadcast races window creation, so the
// mismatch is also latched in main and replayed on `connections:list`.
describe('sticky protocol mismatch replayed on connections:list', () => {
  it('carries the window-backend mismatch so a late renderer can replay it', async () => {
    const mod = await loadModule();
    mod.getBackendClient();
    fireHello(0, { protocolVersion: '1' });
    await mod.openBackendWindow('remote-1');
    fireHello(1, { protocolVersion: '2' });

    // The replay is per-window backend: a window bound to the mismatching
    // remote gets it, a local-bound window does not.
    const list = await mod.__listConnectionsForTesting('remote-1');
    expect(list.protocolMismatch).toEqual({
      id: 'remote-1',
      host: '10.0.0.5',
      port: 8443,
      localProtocolVersion: '1',
      remoteProtocolVersion: '2',
      // The replayed sticky payload carries the origin tag too.
      origin: 'switch',
    });
    expect((await mod.__listConnectionsForTesting('local')).protocolMismatch ?? null).toBeNull();
  });

  it('reports no sticky mismatch before any remote handshake mismatches', async () => {
    const mod = await loadModule();
    mod.getBackendClient();
    fireHello(0, { protocolVersion: '1' });

    const list = await mod.__listConnectionsForTesting();
    expect(list.protocolMismatch ?? null).toBeNull();
  });

  it('clears the sticky mismatch after disposing the remote client', async () => {
    const mod = await loadModule();
    mod.getBackendClient();
    fireHello(0, { protocolVersion: '1' });
    await mod.openBackendWindow('remote-1');
    fireHello(1, { protocolVersion: '2' });
    expect((await mod.__listConnectionsForTesting('remote-1')).protocolMismatch).not.toBeNull();

    mod.disconnectBackendClient('remote-1'); // disposal clears the sticky state
    const list = await mod.__listConnectionsForTesting('remote-1');
    expect(list.protocolMismatch ?? null).toBeNull();
  });

  it('clears the sticky mismatch after a rebuild whose handshake matches', async () => {
    const mod = await loadModule();
    mod.getBackendClient();
    fireHello(0, { protocolVersion: '1' });
    await mod.openBackendWindow('remote-1');
    fireHello(1, { protocolVersion: '2' });
    expect((await mod.__listConnectionsForTesting('remote-1')).protocolMismatch).not.toBeNull();

    // Rebuild (fresh client clears the latch); the new handshake matches local.
    mod.disconnectBackendClient('remote-1');
    await mod.connectBackendClient('remote-1');
    fireHello(2, { protocolVersion: '1' });
    const list = await mod.__listConnectionsForTesting('remote-1');
    expect(list.protocolMismatch ?? null).toBeNull();
  });
});
