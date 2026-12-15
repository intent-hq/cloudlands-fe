/**
 * Shared boot for the daemon request budget tests: the real renderer (root
 * layout, store, every app saga, IPC seeders and the browser WebSocket
 * transport) as a dev web build against a scripted daemon, with the dev-only
 * request counter on from the first request.
 *
 * Each test file still declares its own `vi.mock` calls (they are hoisted per
 * file) and must call `stubWebBuild` at module top level, before the boot.
 */
import { vi } from 'vitest';
import { cleanup, render } from '@testing-library/svelte';
import { createRawSnippet, type Component } from 'svelte';
import { installBrowserMock } from '$lib/browser-mock';
import {
  disableDaemonRequestCounter,
  enableDaemonRequestCounter,
  type DaemonRequestBudgets,
  type DaemonRequestCounter,
} from '$lib/client/live/daemon-request-counter';
import { resolveBackendTransport } from '$lib/client/live/backend-transport-factory';
import type { FakeDaemon } from './fake-daemon-socket';
import { setPage } from './fake-sveltekit-page';
import { isCiEnv } from '../../scripts/vitest-timeouts.mjs';

/** The backend id a web build's window uses; its persisted keys are `backend:<id>:<key>`. */
export const WEB_BUILD_BACKEND_ID = 'browser-websocket';

/**
 * Dedicated `warmImport` budget for full-app boot suites. `+layout.svelte` compiles
 * ~4,000 renderer modules (~55-70s cold unloaded), which exceeds the default 120s
 * `warmImport` timeout under 4x CPU starvation (`pnpm test:loaded` / busy hosts).
 */
export const FULL_APP_WARM_IMPORT_TIMEOUT_MS = 300_000;

/** A dev web build talking to `daemon`, with the browser mock answering Electron-only IPC. */
export function stubWebBuild(daemon: FakeDaemon): void {
  vi.stubEnv('DEV', true);
  vi.stubEnv('INTENT_BUILD_TARGET', 'web');
  vi.stubEnv('VITE_INTENTD_WS_URL', 'ws://127.0.0.1:7376/intentd/ws?token=request-budgets');
  delete (window as Partial<Window>).electronAPI;
  vi.stubGlobal('WebSocket', daemon.Socket);
  setPage('/');
  installBrowserMock();
}

export type BootedApp = {
  counter: DaemonRequestCounter;
  store: typeof import('$store/renderer/store').store;
  dispose(): void;
};

/**
 * Tears down a booted app if `bootApp` completed, and still clears top-level
 * web-build stubs when `warmImport` or `beforeAll` failed before boot finished.
 */
export function disposeBootedApp(app: BootedApp | undefined): void {
  if (app) {
    app.dispose();
    return;
  }
  cleanup();
  disableDaemonRequestCounter();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
}

/** Start the store and its sagas, then render the root layout. */
export async function bootApp(layout: () => Promise<{ default: Component }>): Promise<BootedApp> {
  const counter = enableDaemonRequestCounter()!;
  let stopRoot: (() => void) | undefined;
  const dispose = () => {
    cleanup();
    stopRoot?.();
    // Close the cached transport's socket and polls before the WebSocket stub goes.
    (resolveBackendTransport() as { dispose?: () => void }).dispose?.();
    disableDaemonRequestCounter();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  };
  try {
    const { store } = await import('$store/renderer/store');
    const { startRootStoreLifecycle } = await import('$store/renderer/root-store-lifecycle');
    stopRoot = startRootStoreLifecycle(store, { startSagas: () => [] });
    render((await layout()).default, {
      props: { children: createRawSnippet(() => ({ render: () => '<div></div>' })) },
    });
    return { counter, store, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}

/** Timer polls (the 10 s daemon-health read): their count follows wall time, not the flow. */
const POLLED_METHODS = new Set(['system.status']);

/**
 * Resolves once every request is answered and none has gone out for a quiet
 * period (longer on CI, where a slow async step can pause before its next
 * request and leak it into the next flow). Periodic polls are ignored. Throws,
 * naming the methods still being sent, when the flow never goes quiet.
 */
export async function settle(daemon: FakeDaemon, timeoutMs = 30_000): Promise<void> {
  const quietMs = isCiEnv() ? 3_000 : 1_500;
  const busy = () => daemon.frames.filter((f) => !POLLED_METHODS.has(f.method)).length;
  const deadline = performance.now() + timeoutMs;
  const start = daemon.frames.length;
  let seen = busy();
  let quietSince = performance.now();
  while (performance.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    if (busy() !== seen || daemon.pending() > 0) {
      seen = busy();
      quietSince = performance.now();
    } else if (performance.now() - quietSince >= quietMs) return;
  }
  const late = [...new Set(daemon.frames.slice(start).map((f) => f.method))];
  throw new Error(`requests never settled; still sending: ${late.join(', ')}`);
}

/** Methods sent that have no budget, with their counts. Timer polls need none. */
export function unbudgeted(
  counts: Record<string, number>,
  budgets: DaemonRequestBudgets,
): Record<string, number> {
  return Object.fromEntries(
    Object.entries(counts).filter(
      ([method]) => !(method in budgets) && !POLLED_METHODS.has(method),
    ),
  );
}
