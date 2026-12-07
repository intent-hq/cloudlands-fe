import { IPC_CHANNELS } from '$shared/ipc-registry';
import { mockInvoke, subscribeMockIpcEvent } from '$shared/ipc-mock-router';

/**
 * Browser-side `window.electronAPI` stand-in for Playwright CT host fixtures
 * (intent-hq/intent#5276).
 *
 * The CT bundle has no preload bridge, so the Electron IPC transport rejects
 * every daemon request with `BackendError: Backend bridge unavailable` before
 * any IPC happens. A fixture that mounts a real code path which reads from the
 * daemon on mount (e.g. `ChatPanel`'s queue hydration via `agent.getQueue`)
 * then exercises its error fallback while the geometry assertions still pass.
 *
 * `installMockElectronBridge(methods)` installs a bridge whose
 * `backend:request` answers come from `methods`, keyed by JSON-RPC method
 * name, in the `{ ok, result }` envelope the transport unwraps. A method
 * without a handler answers `{ ok: false }` with a `MOCK_UNHANDLED_METHOD`
 * error naming it, so a fixture that reaches an unscripted daemon method fails
 * loudly (via the caller's error log) instead of resolving `undefined`. A
 * fixture that scripts the daemon as one `(method, params)` function passes it
 * instead; an error it throws answers `MOCK_UNHANDLED_METHOD` the same way. Every
 * other invoke channel is routed to the in-memory mock IPC router, exactly like
 * the dev browser mock does. Event listeners (`on`/`off`/`offById`/
 * `removeAllListeners`) subscribe to the same router, so a spec or fixture
 * delivers a main-process event with `emitMockIpcEvent(channel, payload)`.
 * The bridge keeps the dev-mock version sentinel so
 * `getPlatform()` still reports `web` — the fixture renders as before, only the
 * daemon seam is scripted.
 *
 * Specs reach it through the `mockBackend` `hooksConfig` of `mount()` (see
 * `playwright/index.ts`), which installs the bridge before the component
 * mounts; the harness page is reloaded per test, so nothing needs disposing.
 * A fixture that installs it for part of a page's life calls the returned
 * `restore()`, which detaches its listeners and reinstates the previous bridge.
 */

export type MockBackendMethodHandler = (params: unknown) => unknown | Promise<unknown>;
export type MockBackendRequestHandler = (
  method: string,
  params: unknown,
) => unknown | Promise<unknown>;

/** Mirrors `BROWSER_MOCK_ELECTRON_VERSION` in `$lib/utils/platform-capabilities`. */
const BROWSER_MOCK_ELECTRON_VERSION = '0.0.0-browser';

interface BackendRequestPayload {
  method: string;
  params?: unknown;
}

type MockBridgeListener = (...args: unknown[]) => void;

/**
 * The event half of the bridge: `on`/`off`/`offById`/`removeAllListeners`
 * backed by the mock IPC router, with the preload bridge's semantics: ids are
 * unique across bridges and scoped to their channel, `off` drops one
 * registration, and a throwing listener is logged without stopping delivery. A fixture that must keep its own `invoke`
 * (e.g. one that reports a native platform) spreads these into its bridge so
 * `emitMockIpcEvent` still reaches its listeners. `detachAll()` unsubscribes
 * every listener it registered.
 */
let listenerIdCounter = 0;

export function createMockBridgeListeners() {
  const listeners = new Map<
    string,
    { channel: string; callback: MockBridgeListener; unsubscribe: () => void }
  >();
  const detach = (id: string) => {
    listeners.get(id)?.unsubscribe();
    listeners.delete(id);
  };
  const removeWhere = (
    match: (entry: { channel: string; callback: MockBridgeListener }) => boolean,
  ) => {
    for (const [id, entry] of listeners) if (match(entry)) detach(id);
  };
  return {
    on: (channel: string, callback: MockBridgeListener) => {
      const id = `ct-mock-bridge-${++listenerIdCounter}`;
      const unsubscribe = subscribeMockIpcEvent(channel, (payload) => {
        try {
          callback(payload);
        } catch (error) {
          console.error(`[CT mock bridge] Error in event handler for ${channel}:`, error);
        }
      });
      listeners.set(id, { channel, callback, unsubscribe });
      return id;
    },
    off: (channel: string, callback: MockBridgeListener) => {
      for (const [id, entry] of listeners) {
        if (entry.channel !== channel || entry.callback !== callback) continue;
        detach(id);
        return;
      }
    },
    offById: (channel: string, id: string) => {
      if (listeners.get(id)?.channel === channel) detach(id);
    },
    removeAllListeners: (channel: string) => removeWhere((entry) => entry.channel === channel),
    detachAll: () => removeWhere(() => true),
  };
}

// Installed bridges, oldest first, each with the bridge it replaced. A catalog
// page showing every state destroys its previews in mount order, so a bridge
// can be restored while a newer one is still active: it then passes what it
// replaced to the bridge above it instead of reinstating it.
const installedBridges: Array<{ api: unknown; previous: Window['electronAPI'] }> = [];

export function installMockElectronBridge(
  methods: Record<string, MockBackendMethodHandler> | MockBackendRequestHandler,
): () => void {
  const previous = window.electronAPI;
  const { detachAll, ...listeners } = createMockBridgeListeners();
  const api = {
    versions: { electron: BROWSER_MOCK_ELECTRON_VERSION },
    invoke: async (channel: string, payload?: unknown): Promise<unknown> => {
      // The scripted daemon acknowledges a hello: a `client.hello` handler supplies
      // its capabilities, otherwise none (no node authority, no truncated reads).
      if (channel === IPC_CHANNELS.BACKEND.NODE_CAPABILITIES) {
        const hello = typeof methods === 'function' ? undefined : methods['client.hello'];
        return { ok: true, result: hello ? await hello({}) : { server: { capabilities: {} } } };
      }
      if (channel !== IPC_CHANNELS.BACKEND.REQUEST) return mockInvoke(channel, payload);
      const { method, params } = payload as BackendRequestPayload;
      if (typeof methods === 'function') {
        try {
          return { ok: true, result: await methods(method, params) };
        } catch (error) {
          return { ok: false, error: { code: 'MOCK_UNHANDLED_METHOD', message: String(error) } };
        }
      }
      const handler = methods[method];
      if (!handler) {
        return {
          ok: false,
          error: {
            code: 'MOCK_UNHANDLED_METHOD',
            message: `CT mock electron bridge: no handler for daemon method "${method}"`,
          },
        };
      }
      return { ok: true, result: await handler(params) };
    },
    send: () => {},
    ...listeners,
    devInstance: null,
    devPort: null,
  };
  window.electronAPI = api as unknown as Window['electronAPI'];
  const entry = { api, previous };
  installedBridges.push(entry);
  let restored = false;
  return () => {
    if (restored) return;
    restored = true;
    detachAll();
    const index = installedBridges.indexOf(entry);
    installedBridges.splice(index, 1);
    const newer = installedBridges[index];
    if (newer) newer.previous = entry.previous;
    else if (window.electronAPI === (api as unknown)) window.electronAPI = entry.previous;
  };
}
