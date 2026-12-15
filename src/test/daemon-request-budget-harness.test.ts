import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  bootApp,
  disposeBootedApp,
  FULL_APP_WARM_IMPORT_TIMEOUT_MS,
  stubWebBuild,
  type BootedApp,
} from './daemon-request-budget-harness';
import { createFakeDaemon } from './fake-daemon-socket';
import { enableDaemonRequestCounter } from '$lib/client/live/daemon-request-counter';

describe('daemon-request-budget-harness', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('gives full-app warmImport suites more headroom than the default 120s budget', () => {
    expect(FULL_APP_WARM_IMPORT_TIMEOUT_MS).toBeGreaterThan(120_000);
  });

  it('disposeBootedApp guards undefined app when beforeAll fails and clears web-build stubs', () => {
    const originalWebSocket = globalThis.WebSocket;
    const daemon = createFakeDaemon();
    stubWebBuild(daemon);
    enableDaemonRequestCounter();

    expect(globalThis.WebSocket).toBe(daemon.Socket);
    expect(import.meta.env.INTENT_BUILD_TARGET).toBe('web');

    expect(() => disposeBootedApp(undefined)).not.toThrow();
    expect(globalThis.WebSocket).toBe(originalWebSocket);
    expect(import.meta.env.INTENT_BUILD_TARGET).not.toBe('web');
  });

  it('disposeBootedApp delegates to app.dispose when bootApp succeeded', () => {
    const dispose = vi.fn();
    const app = { dispose } as unknown as BootedApp;

    disposeBootedApp(app);

    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('bootApp cleans up lifecycle and stubs when layout import fails mid-boot', async () => {
    const originalWebSocket = globalThis.WebSocket;
    const daemon = createFakeDaemon();
    stubWebBuild(daemon);

    await expect(
      bootApp(() => Promise.reject(new Error('simulated warmImport failure'))),
    ).rejects.toThrow('simulated warmImport failure');

    expect(globalThis.WebSocket).toBe(originalWebSocket);
    expect(import.meta.env.INTENT_BUILD_TARGET).not.toBe('web');
  });
});
