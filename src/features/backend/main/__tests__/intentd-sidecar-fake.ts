import { vi } from 'vitest';
import type * as IntentdSidecar from '../intentd-sidecar';

/**
 * A complete fake of `../intentd-sidecar` built from only the exports a test
 * cares about. Every other export gets a default, so a new sidecar export means
 * one default here instead of an edit to every hand-written `vi.mock` factory
 * (cloudlands-fe#5257 edited 11 of them).
 *
 * ```ts
 * vi.mock('../intentd-sidecar', async () =>
 *   (await import('./intentd-sidecar-fake')).createIntentdSidecarFake({
 *     getLocalDaemonProtocolVersion: sidecar.getLocalDaemonProtocolVersion,
 *   }),
 * );
 * ```
 *
 * Overrides are returned as given, so `vi.mocked(...)` on an import from the
 * mocked module drives the same function. Every default is a `vi.fn`.
 */
type IntentdSidecarModule = typeof IntentdSidecar;

/** Functions keep their real signature; other exports only need to exist. */
type IntentdSidecarDefaults = {
  [K in keyof IntentdSidecarModule]: IntentdSidecarModule[K] extends (...args: never[]) => unknown
    ? IntentdSidecarModule[K]
    : unknown;
};

export function createIntentdSidecarFake(
  overrides: { [K in keyof IntentdSidecarModule]?: unknown } = {},
): IntentdSidecarModule {
  const defaults = {
    shouldSpawnSidecar: vi.fn(() => ({ shouldSpawn: false, reason: 'intentd-sidecar fake' })),
    getLocalDaemonProtocolVersion: vi.fn(() => null),
    isSidecarStarting: vi.fn(() => false),
    markSidecarConnected: vi.fn(),
    onSidecarStartingChanged: vi.fn(() => () => {}),
    onSidecarGaveUp: vi.fn(() => () => {}),
    onSidecarStartupFailed: vi.fn(() => () => {}),
    getSidecarStartupFailure: vi.fn(() => null),
    getSidecarRunLog: vi.fn(() => ({
      available: false,
      startedAt: null,
      endedAt: null,
      exitCode: null,
      signal: null,
      spawnError: null,
      lines: [],
    })),
    __resetIntentdSidecarForTesting: vi.fn(),
    __setSidecarPrioritySetterForTesting: vi.fn(),
    __setSidecarProcessForTesting: vi.fn(),
    __startWatchdogForTesting: vi.fn(),
    __SIDECAR_READY_TIMING_FOR_TESTING: {
      budgetMs: 60_000,
      probeIntervalMs: 1000,
      probeTimeoutMs: 3000,
    },
    resolveIntentdBinaryPath: vi.fn(() => null),
    resolveSocketPath: vi.fn(() => '/tmp/intentd-sidecar-fake.sock'),
    probeDaemonVersion: vi.fn(async () => ({ alive: false })),
    healthCheckProbe: vi.fn(async () => false),
    buildSidecarSpawnEnv: vi.fn((env: NodeJS.ProcessEnv) => ({ ...env })),
    startIntentdSidecar: vi.fn(async () => {}),
    stopIntentdSidecar: vi.fn(async () => {}),
    spawnSidecarOnDemand: vi.fn(async () => ({
      ok: false,
      spawned: false,
      reason: 'intentd-sidecar fake',
    })),
  } satisfies IntentdSidecarDefaults;
  return { ...defaults, ...overrides } as IntentdSidecarModule;
}
