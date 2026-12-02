/**
 * DaemonStoppedOverlay component tests (#439).
 *
 * Drives the real daemon-health slice through connectionStatusChanged and
 * asserts the overlay's show / grace-period / dismiss / spawn-sidecar flows.
 * The spawn button goes through the real root-owned daemon-health saga to the
 * backend:spawn-sidecar channel (asserted on the stubbed electronAPI.invoke).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
// NOTE: testing-library's waitFor only detects JEST fake timers; with vitest
// fake timers its polling setTimeout never fires and every waitFor hangs.
// vi.waitFor auto-advances vitest fake timers, so it is used throughout.
import { render, cleanup, fireEvent, screen } from '@testing-library/svelte';
import { flushSync } from 'svelte';

vi.mock('$store/renderer/store', async () => {
  const { runSaga, stdChannel } = await import('redux-saga');
  const { daemonHealthReducer, initialState } =
    await import('$store/renderer/slices/daemon-health/daemon-health-slice');
  const { connectionsReducer, initialState: connectionsInitialState } =
    await import('$store/renderer/slices/connections/connections-slice');
  const { guestSessionsReducer, initialState: guestSessionsInitialState } =
    await import('$store/renderer/slices/guest-sessions/guest-sessions-slice');
  const { userPreferencesReducer, initialState: userPreferencesInitialState } =
    await import('$store/renderer/slices/user-preferences/user-preferences-slice');
  const freshState = () => ({
    daemonHealth: initialState,
    connections: connectionsInitialState,
    guestSessions: guestSessionsInitialState,
    userPreferences: userPreferencesInitialState,
  });
  let state = freshState();
  const listeners = new Set<() => void>();
  const channel = stdChannel();
  const store = {
    get state() {
      return state;
    },
    init() {
      state = freshState();
      listeners.forEach((listener) => listener());
      return () => {};
    },
    dispose() {
      listeners.clear();
    },
    dispatch(action: { type: string }) {
      state = {
        daemonHealth: daemonHealthReducer(state.daemonHealth, action as never),
        connections: connectionsReducer(state.connections, action as never),
        guestSessions: guestSessionsReducer(state.guestSessions, action as never),
        userPreferences: userPreferencesReducer(state.userPreferences, action as never),
      };
      channel.put(action);
      listeners.forEach((listener) => listener());
      return action;
    },
    createSelector<T, A extends unknown[]>(select: (value: typeof state, ...args: A) => T) {
      return Object.assign(
        (...args: A) => ({
          subscribe(run: (value: T) => void) {
            const update = () => run(select(state, ...args));
            update();
            listeners.add(update);
            return () => listeners.delete(update);
          },
        }),
        {
          select,
          effect: function* (...args: A) {
            return select(state, ...args);
          },
        },
      );
    },
    runSaga(saga: () => Generator) {
      const task = runSaga({ channel, dispatch: store.dispatch, getState: () => state }, saga);
      return () => task.cancel();
    },
  };
  return { store };
});

import { store as appStore } from '$store/renderer/store';
import { IPC_CHANNELS } from '$shared/ipc-registry';
import { mockInvoke, registerMockIpcHandler, resetMockIpcRouter } from '$shared/ipc-mock-router';
import { connectionStatusChanged } from '$store/renderer/slices/daemon-health/daemon-health-slice';
import type { ConnectionRecord } from '$shared/types/connections';
import type { BackendTransportInfo } from '$store/renderer/slices/daemon-health/daemon-health-types';
import { daemonHealthSaga } from '$store/renderer/slices/daemon-health/sagas/daemon-health-saga';
import {
  authRejectedReceived,
  browserHostDetected,
  certWarningsReceived,
  connectionsListReceived,
  connectOperationStarted,
  connectionWorkflowRequested,
  connectionWorkflowFinished,
} from '$store/renderer/slices/connections/connections-slice';
import { LOCAL_CONNECTION_ID } from '$shared/types/connections';
import {
  guestSessionsListReceived,
  leaveGuestSessionRequested,
  leaveOperationStarted,
  leaveOperationSettled,
} from '$store/renderer/slices/guest-sessions/guest-sessions-slice';
import type { GuestSessionRecord } from '$shared/types/guest-sessions';
import { setZoomFactor } from '$store/renderer/slices/user-preferences/user-preferences-slice';
import { WINDOW_TITLEBAR_HEIGHT_PX } from '$lib/components/layout/titlebar-geometry';

const route = vi.hoisted(() => ({ pathname: '/' }));

vi.mock('$app/stores', () => ({
  page: {
    subscribe: (run: (value: { url: URL }) => void) => {
      run({ url: new URL(`http://localhost${route.pathname}`) });
      return () => {};
    },
  },
}));

import DaemonStoppedOverlay, { DAEMON_STOPPED_GRACE_MS } from '../DaemonStoppedOverlay.svelte';
import { DAEMON_UPDATING_COUNTDOWN_MS } from '../DaemonUpdatingOverlay.svelte';

const BACKEND = IPC_CHANNELS.BACKEND;

const sidecarTransport: BackendTransportInfo = { mode: 'sidecar-uds', target: '/tmp/i.sock' };
const externalTransport: BackendTransportInfo = { mode: 'external-uds', target: '/tmp/i.sock' };

let invokeMock: ReturnType<typeof vi.fn>;
let stopDaemonHealthSaga: (() => void) | undefined;
// Transport the saga's boot-time GET_STATUS fetch reports; kept in sync
// with the scenario under test so the boot dispatch can't override it.
let bootTransport: BackendTransportInfo = sidecarTransport;

function overlay(): HTMLElement | null {
  return screen.queryByTestId('daemon-stopped-overlay');
}

/**
 * Dispatch and synchronously flush Svelte effects so the component's
 * grace-timer $effect arms BEFORE the test advances fake timers.
 */
function dispatchAndFlush(action: Parameters<typeof appStore.dispatch>[0]) {
  appStore.dispatch(action);
  flushSync();
}

async function showOverlay(
  transport: BackendTransportInfo,
  extras?: {
    sidecarGaveUp?: boolean;
    sidecarStartupFailed?: boolean;
    reason?: string;
    reconnectAttempts?: number;
    connectionLimited?: boolean;
    connectionLimitRetryAfterMs?: number | null;
  },
) {
  bootTransport = transport;
  dispatchAndFlush(connectionStatusChanged('connected', transport));
  // Let the saga's boot-time GET_STATUS fetch settle before the
  // disconnect, so its late 'connected' dispatch can't cancel the grace timer.
  await vi.advanceTimersByTimeAsync(10);
  dispatchAndFlush(connectionStatusChanged('disconnected', undefined, extras));
  await vi.advanceTimersByTimeAsync(DAEMON_STOPPED_GRACE_MS + 50);
  await vi.waitFor(() => {
    expect(overlay()).toBeTruthy();
  });
}

/**
 * Show the overlay without any prior successful connect this session — the
 * boot-time GET_STATUS fetch reports 'disconnected' so the hasEverConnected
 * latch never sets.
 */
async function showOverlayNeverConnected(
  transport?: BackendTransportInfo,
  extras?: {
    sidecarGaveUp?: boolean;
    sidecarStartupFailed?: boolean;
    reason?: string;
    sidecarStarting?: boolean;
  },
) {
  stopDaemonHealthSaga?.();
  invokeMock.mockImplementation(async (channel: string, ...args: unknown[]) => {
    if (channel === BACKEND.GET_STATUS) {
      return { status: 'disconnected' };
    }
    return mockInvoke(channel, ...args);
  });
  appStore.init();
  stopDaemonHealthSaga = appStore.runSaga(daemonHealthSaga);
  await vi.advanceTimersByTimeAsync(0);
  dispatchAndFlush(connectionStatusChanged('disconnected', transport, extras));
  await vi.advanceTimersByTimeAsync(DAEMON_STOPPED_GRACE_MS + 50);
  await vi.waitFor(() => {
    expect(overlay()).toBeTruthy();
  });
}

describe('DaemonStoppedOverlay', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    route.pathname = '/';
    bootTransport = sidecarTransport;
    invokeMock = vi.fn(async (channel: string, ...args: unknown[]) => {
      if (channel === BACKEND.SPAWN_SIDECAR) {
        return { ok: true, spawned: true, reason: 'sidecar spawned' };
      }
      if (channel === BACKEND.OPEN_LOCAL_AND_SPAWN) {
        return { ok: true, spawned: true, reason: 'sidecar spawned' };
      }
      if (channel === BACKEND.GET_STATUS) {
        return { status: 'connected', transport: bootTransport };
      }
      return mockInvoke(channel, ...args);
    });
    vi.stubGlobal('electronAPI', {
      invoke: invokeMock,
      on: vi.fn(() => 'daemon-status-listener'),
      offById: vi.fn(),
    });
    appStore.init();
    stopDaemonHealthSaga = appStore.runSaga(daemonHealthSaga);
  });

  afterEach(() => {
    cleanup();
    stopDaemonHealthSaga?.();
    stopDaemonHealthSaga = undefined;
    resetMockIpcRouter();
    // Dispose the store so session latches (hasEverConnected,
    // sidecarStartupFailed) don't leak into the next test.
    appStore.dispose();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  describe('daemon startup', () => {
    const snapshot = {
      startupStatus: 1 as const,
      attemptId: 'boot-a',
      phase: 'preparing' as const,
      elapsedMs: 3000,
      phaseElapsedMs: 3000,
      progressAgeMs: 0,
      retryAfterMs: 1000,
    };

    it('shows startup progress at once, without recovery actions, and dismisses when ready', async () => {
      render(DaemonStoppedOverlay);
      bootTransport = externalTransport;
      dispatchAndFlush(connectionStatusChanged('connected', externalTransport));
      await vi.advanceTimersByTimeAsync(10);
      dispatchAndFlush(
        connectionStatusChanged('connecting', externalTransport, {
          daemonStartup: { state: 'starting', snapshot, available: true },
        }),
      );
      // No grace period: startup can take minutes.
      await vi.waitFor(() => expect(overlay()).toBeTruthy());
      const progress = screen.getByTestId('daemon-startup-progress');
      expect(overlay()!.getAttribute('aria-labelledby')).toBe(
        progress.querySelector('h2')!.getAttribute('id'),
      );
      // A starting daemon is not lost: no spawn fallback, no retry counter.
      expect(screen.queryByTestId('daemon-stopped-spawn-sidecar')).toBeNull();
      expect(screen.queryByTestId('daemon-stopped-retrying')).toBeNull();

      dispatchAndFlush(connectionStatusChanged('connected', externalTransport));
      await vi.waitFor(() => expect(overlay()).toBeNull());
    });

    it('shows a failed start with the reconnect indicator and the usual fallback', async () => {
      render(DaemonStoppedOverlay);
      bootTransport = externalTransport;
      dispatchAndFlush(connectionStatusChanged('connected', externalTransport));
      await vi.advanceTimersByTimeAsync(10);
      dispatchAndFlush(
        connectionStatusChanged('disconnected', externalTransport, {
          daemonStartup: {
            state: 'failed',
            snapshot: null,
            available: false,
            message: 'Daemon startup failed. Check daemon logs.',
          },
        }),
      );
      await vi.waitFor(() => expect(overlay()).toBeTruthy());
      expect(screen.getByTestId('daemon-startup-progress')).toBeTruthy();
      expect(screen.getByTestId('daemon-stopped-retrying')).toBeTruthy();
      expect(screen.getByTestId('daemon-stopped-spawn-sidecar')).toBeTruthy();
    });

    it('returns to the connection-lost posture when the daemon goes away while starting', async () => {
      render(DaemonStoppedOverlay);
      bootTransport = externalTransport;
      dispatchAndFlush(connectionStatusChanged('connected', externalTransport));
      await vi.advanceTimersByTimeAsync(10);
      dispatchAndFlush(
        connectionStatusChanged('connecting', externalTransport, {
          daemonStartup: { state: 'starting', snapshot, available: true },
        }),
      );
      await vi.waitFor(() => expect(overlay()).toBeTruthy());
      dispatchAndFlush(
        connectionStatusChanged('disconnected', externalTransport, { daemonStartup: null }),
      );
      expect(screen.queryByTestId('daemon-startup-progress')).toBeNull();
      expect(screen.getByTestId('daemon-stopped-spawn-sidecar')).toBeTruthy();
    });
  });

  it('stays hidden while the daemon is healthy', async () => {
    render(DaemonStoppedOverlay);
    appStore.dispatch(connectionStatusChanged('connected', sidecarTransport));
    await vi.advanceTimersByTimeAsync(DAEMON_STOPPED_GRACE_MS * 2);
    expect(overlay()).toBeNull();
  });

  it.each(['/sandbox', '/sandbox/directory-picker', '/test-comments', '/test-mentions/compact'])(
    'stays hidden while the daemon is disconnected on %s',
    async (pathname) => {
      route.pathname = pathname;
      render(DaemonStoppedOverlay);
      dispatchAndFlush(connectionStatusChanged('disconnected'));
      await vi.advanceTimersByTimeAsync(DAEMON_STOPPED_GRACE_MS * 2);
      expect(overlay()).toBeNull();
    },
  );

  it.each(['/sandboxed', '/testimonials', '/test'])(
    'shows the overlay for non-sandbox path %s',
    async (pathname) => {
      route.pathname = pathname;
      render(DaemonStoppedOverlay);
      await showOverlay(sidecarTransport);
      expect(overlay()).toBeTruthy();
    },
  );

  it('does not flash when the connection recovers within the grace period', async () => {
    render(DaemonStoppedOverlay);
    appStore.dispatch(connectionStatusChanged('connected', sidecarTransport));
    appStore.dispatch(connectionStatusChanged('disconnected'));
    await vi.advanceTimersByTimeAsync(DAEMON_STOPPED_GRACE_MS - 500);
    expect(overlay()).toBeNull();
    appStore.dispatch(connectionStatusChanged('connected', sidecarTransport));
    await vi.advanceTimersByTimeAsync(DAEMON_STOPPED_GRACE_MS * 2);
    expect(overlay()).toBeNull();
  });

  describe('update-caused disconnect (defers to DaemonUpdatingOverlay)', () => {
    async function dropForUpdate() {
      bootTransport = externalTransport;
      dispatchAndFlush(connectionStatusChanged('connected', externalTransport));
      await vi.advanceTimersByTimeAsync(10);
      dispatchAndFlush(
        connectionStatusChanged('disconnected', undefined, {
          daemonUpdateDisconnectedAt: Date.now(),
        }),
      );
    }

    it('stays hidden through the updating countdown, then appears without an extra grace period', async () => {
      render(DaemonStoppedOverlay);
      await dropForUpdate();

      await vi.advanceTimersByTimeAsync(DAEMON_STOPPED_GRACE_MS + 50);
      expect(overlay()).toBeNull();
      await vi.advanceTimersByTimeAsync(
        DAEMON_UPDATING_COUNTDOWN_MS - DAEMON_STOPPED_GRACE_MS - 150,
      );
      expect(overlay()).toBeNull();

      await vi.advanceTimersByTimeAsync(100);
      expect(overlay()).toBeTruthy();
      // Once shown it is the ordinary external-mode posture with its recovery actions.
      expect(screen.getByTestId('daemon-stopped-spawn-sidecar')).toBeTruthy();
    });

    it('never appears when the daemon reconnects during the countdown', async () => {
      render(DaemonStoppedOverlay);
      await dropForUpdate();
      await vi.advanceTimersByTimeAsync(5000);
      expect(overlay()).toBeNull();

      dispatchAndFlush(connectionStatusChanged('connected', externalTransport));
      await vi.advanceTimersByTimeAsync(DAEMON_UPDATING_COUNTDOWN_MS + DAEMON_STOPPED_GRACE_MS);
      expect(overlay()).toBeNull();
    });
  });

  it('appears after the grace period and auto-dismisses on reconnect', async () => {
    render(DaemonStoppedOverlay);
    await showOverlay(sidecarTransport);
    expect(screen.getByTestId('daemon-stopped-retrying').textContent).toContain(
      'Retrying connection',
    );

    appStore.dispatch(connectionStatusChanged('connected', sidecarTransport));
    await vi.waitFor(() => {
      expect(overlay()).toBeNull();
    });
  });

  it('hides the spawn button in sidecar mode while the supervisor is still retrying', async () => {
    render(DaemonStoppedOverlay);
    await showOverlay(sidecarTransport);
    expect(screen.queryByTestId('daemon-stopped-spawn-sidecar')).toBeNull();
    expect(overlay()!.textContent).toContain('restarting it automatically');
  });

  it('offers the sidecar fallback with the local-instead-of-remote caveat in external mode (#1750)', async () => {
    render(DaemonStoppedOverlay);
    await showOverlay(externalTransport);
    expect(screen.getByTestId('daemon-stopped-spawn-sidecar')).toBeTruthy();
    // External mode gets the "local intentd instead of the remote server" note,
    // not the local data-dir caveat. The positive match is the only signal that
    // the external-note branch rendered (the negative alone also passes with no
    // note at all), so it stays despite being copy.
    expect(overlay()!.textContent).toContain('workspaces and agents, not the remote server');
    expect(overlay()!.textContent).not.toContain('may use a different data directory');
  });

  it('offers the local sidecar fallback in external-ws mode', async () => {
    render(DaemonStoppedOverlay);
    await showOverlay({ mode: 'external-ws', target: 'ws://127.0.0.1:5181/ws' });
    expect(screen.getByTestId('daemon-stopped-spawn-sidecar')).toBeTruthy();
  });

  it('names the machine from the active connection record in the title and description (#1750)', async () => {
    const remote: ConnectionRecord = {
      id: 'conn-1',
      label: '192.168.1.20:5181',
      host: '192.168.1.20',
      port: 5181,
      fingerprint: 'ab:cd',
      hostname: 'studio.local',
      isLocal: false,
    };
    render(DaemonStoppedOverlay);
    appStore.dispatch(
      connectionsListReceived({
        connections: [remote],
        activeId: 'conn-1',
        windowBackendId: 'conn-1',
      }),
    );
    await showOverlay({ mode: 'external-ws', target: 'wss:192.168.1.20:5181' });
    expect(screen.getByRole('alertdialog', { name: /studio\.local/ })).toBeTruthy();
    expect(document.getElementById('daemon-stopped-description')!.textContent).toContain(
      'studio.local',
    );
    // The machine name lives in the title/description; no separate detail line.
    expect(screen.queryByTestId('daemon-stopped-connection-details')).toBeNull();
  });

  it('falls back to the transport target as the machine name when no remote record is active (#1750)', async () => {
    render(DaemonStoppedOverlay);
    await showOverlay(externalTransport);
    // external-uds adoption: the active connection is the local entry, so the
    // socket path from the transport is the best available target detail.
    expect(screen.getByRole('alertdialog', { name: /\/tmp\/i\.sock/ })).toBeTruthy();
  });

  it('does not name the transport target in sidecar mode', async () => {
    render(DaemonStoppedOverlay);
    await showOverlay(sidecarTransport);
    expect(overlay()!.textContent).not.toContain('/tmp/i.sock');
  });

  it('shows the reconnect attempt count in the retrying line (#1750)', async () => {
    render(DaemonStoppedOverlay);
    await showOverlay(externalTransport, { reconnectAttempts: 14 });
    expect(screen.getByTestId('daemon-stopped-retrying').textContent).toContain(
      'Retrying connection… (attempt 14)',
    );

    // A later status push with a higher count updates the line live.
    dispatchAndFlush(connectionStatusChanged('connecting', undefined, { reconnectAttempts: 15 }));
    expect(screen.getByTestId('daemon-stopped-retrying').textContent).toContain('(attempt 15)');
  });

  it('omits the attempt count before the first retry', async () => {
    render(DaemonStoppedOverlay);
    await showOverlay(sidecarTransport);
    const retrying = screen.getByTestId('daemon-stopped-retrying').textContent!;
    expect(retrying).toContain('Retrying connection');
    expect(retrying).not.toContain('attempt');
  });

  // Multiplayer guest caps (intent-hq/intentd#1917): a 503-refused connect
  // is transient, so the retry indicator stays, but the copy names the
  // host's connection cap instead of the generic lost-connection wording.
  it('names the host connection cap while main retries a 503-refused connect, and reverts', async () => {
    render(DaemonStoppedOverlay);
    await showOverlay(externalTransport, { reconnectAttempts: 1, connectionLimited: true });

    expect(screen.getByTestId('daemon-stopped-connection-limit')).toBeTruthy();
    expect(screen.getByTestId('daemon-stopped-retrying')).toBeTruthy();
    const limitedText = overlay()!.textContent!;

    // A later failure of another kind drops the cap posture.
    dispatchAndFlush(
      connectionStatusChanged('disconnected', undefined, {
        reconnectAttempts: 2,
        connectionLimited: false,
      }),
    );
    expect(screen.queryByTestId('daemon-stopped-connection-limit')).toBeNull();
    expect(overlay()!.textContent).not.toBe(limitedText);
  });

  // The 503 refusal carries the host's Retry-After; the cap copy shows that
  // actual wait (in seconds) rather than a vague "automatically".
  it('shows the wait main scheduled from the host Retry-After in the cap copy', async () => {
    render(DaemonStoppedOverlay);
    await showOverlay(externalTransport, {
      reconnectAttempts: 1,
      connectionLimited: true,
      connectionLimitRetryAfterMs: 45_000,
    });

    const capCopy = screen.getByTestId('daemon-stopped-connection-limit');
    expect(capCopy.textContent).toContain('45');

    // A refreshed refusal with a different wait updates the copy in place.
    dispatchAndFlush(
      connectionStatusChanged('disconnected', undefined, {
        reconnectAttempts: 2,
        connectionLimited: true,
        connectionLimitRetryAfterMs: 120_000,
      }),
    );
    const refreshed = screen.getByTestId('daemon-stopped-connection-limit').textContent!;
    expect(refreshed).toContain('120');
    expect(refreshed).not.toContain('45');
  });

  describe('passive per-host cert warnings (#1746 follow-up)', () => {
    const REMOTE: ConnectionRecord = {
      id: 'remote-1',
      label: 'Studio Mac',
      host: '10.0.0.5',
      port: 8443,
      fingerprint: 'AB:CD',
      isLocal: false,
    };
    const WARNING = {
      host: '10.0.0.6',
      expectedFingerprint: 'AB:CD',
      actualFingerprint: 'EF:01',
    };
    const wsTransport: BackendTransportInfo = {
      mode: 'external-ws',
      target: 'wss://10.0.0.5:8443/ws',
    };

    function bindWindowToRemote() {
      dispatchAndFlush(
        connectionsListReceived({
          connections: [REMOTE],
          activeId: REMOTE.id,
          windowBackendId: REMOTE.id,
        }),
      );
    }

    it('lists warned hosts passively while reconnecting, keeping the retry indicator', async () => {
      render(DaemonStoppedOverlay);
      await showOverlay(wsTransport);
      bindWindowToRemote();
      dispatchAndFlush(certWarningsReceived({ id: REMOTE.id, warnings: [WARNING] }));

      const warnings = screen.getByTestId('daemon-stopped-cert-warnings');
      expect(warnings.textContent).toContain('unexpected certificate');
      const hosts = screen.getAllByTestId('daemon-stopped-cert-warning-host');
      expect(hosts).toHaveLength(1);
      expect(hosts[0].textContent).toContain('10.0.0.6');
      // Passive: the retrying indicator stays — nothing is blocked.
      expect(screen.getByTestId('daemon-stopped-retrying')).toBeTruthy();
    });

    it('hides warnings latched for another backend than this window', async () => {
      render(DaemonStoppedOverlay);
      await showOverlay(wsTransport);
      // Window stays bound to local; another backend's warnings are not shown.
      dispatchAndFlush(certWarningsReceived({ id: REMOTE.id, warnings: [WARNING] }));
      expect(screen.queryByTestId('daemon-stopped-cert-warnings')).toBeNull();
    });

    it('drops the list when main clears the warnings (fresh client)', async () => {
      render(DaemonStoppedOverlay);
      await showOverlay(wsTransport);
      bindWindowToRemote();
      dispatchAndFlush(certWarningsReceived({ id: REMOTE.id, warnings: [WARNING] }));
      expect(screen.getByTestId('daemon-stopped-cert-warnings')).toBeTruthy();

      dispatchAndFlush(certWarningsReceived({ id: REMOTE.id, warnings: [] }));
      expect(screen.queryByTestId('daemon-stopped-cert-warnings')).toBeNull();
    });
  });

  it('shows the crash-loop posture after the supervisor gave up, with distinct copy and the reason', async () => {
    render(DaemonStoppedOverlay);
    await showOverlay(sidecarTransport, { sidecarGaveUp: true, reason: 'restart limit reached' });
    // The daemon ran, then crash-looped — "stopped and could not be
    // restarted", not "failed to start".
    expect(overlay()!.textContent).toContain('intentd stopped unexpectedly');
    expect(overlay()!.textContent).toContain('stopped and could not be restarted');
    expect(overlay()!.textContent).not.toContain('failed to start');
    expect(overlay()!.textContent).toContain('restart limit reached');
    // The app manages the sidecar itself — never "connect to a daemon" wording.
    expect(overlay()!.textContent).not.toContain('connection');
    // Shares the retry button and log affordance with the startup-failure posture.
    const button = screen.getByTestId('daemon-stopped-spawn-sidecar');
    expect(button.textContent).toContain('Try starting intentd again');
    expect(screen.getByTestId('daemon-stopped-show-logs')).toBeTruthy();
  });

  it('shows the failure posture with the reason when the sidecar spawn could not happen at all', async () => {
    render(DaemonStoppedOverlay);
    await showOverlay(sidecarTransport, {
      sidecarStartupFailed: true,
      reason: 'intentd binary not found',
    });
    expect(overlay()!.textContent).toContain('intentd failed to start');
    expect(overlay()!.textContent).toContain('runs its own intentd daemon');
    expect(overlay()!.textContent).toContain('intentd binary not found');
    expect(overlay()!.textContent).not.toContain('connection');

    // The retry button still dispatches spawnSidecarRequested → backend:spawn-sidecar.
    const button = screen.getByTestId('daemon-stopped-spawn-sidecar') as HTMLButtonElement;
    expect(button.textContent).toContain('Try starting intentd again');
    await fireEvent.click(button);
    await vi.waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith(BACKEND.SPAWN_SIDECAR);
    });
  });

  it('fetches backend:get-sidecar-run-log on demand and renders the last-run tail', async () => {
    // Contract-shaped payload (spec "Pinned IPC contract").
    const runLog = {
      available: true,
      startedAt: '2026-07-26T00:00:00.000Z',
      endedAt: '2026-07-26T00:00:05.000Z',
      exitCode: 1,
      signal: null,
      spawnError: null,
      lines: ['intentd starting', 'error: bind failed'],
    };
    invokeMock.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'backend:get-sidecar-run-log') return runLog;
      if (channel === BACKEND.GET_STATUS) return { status: 'connected', transport: bootTransport };
      return mockInvoke(channel, ...args);
    });

    render(DaemonStoppedOverlay);
    await showOverlay(sidecarTransport, {
      sidecarStartupFailed: true,
      reason: 'intentd binary not found',
    });

    await fireEvent.click(screen.getByTestId('daemon-stopped-show-logs'));
    await vi.waitFor(() => {
      expect(screen.queryByTestId('daemon-stopped-run-log')).toBeTruthy();
    });
    // Exact channel name pinned by the IPC contract.
    expect(invokeMock).toHaveBeenCalledWith('backend:get-sidecar-run-log');
    expect(screen.getByTestId('daemon-stopped-run-log-meta').textContent).toContain('Exit code: 1');
    const lines = screen.getByTestId('daemon-stopped-run-log-lines').textContent;
    expect(lines).toContain('intentd starting');
    expect(lines).toContain('error: bind failed');
  });

  it('shows the spawn error and a no-capture notice from the run-log payload', async () => {
    invokeMock.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'backend:get-sidecar-run-log') {
        return {
          available: false,
          startedAt: null,
          endedAt: null,
          exitCode: null,
          signal: null,
          spawnError: null,
          lines: [],
        };
      }
      if (channel === BACKEND.GET_STATUS) return { status: 'connected', transport: bootTransport };
      return mockInvoke(channel, ...args);
    });

    render(DaemonStoppedOverlay);
    await showOverlay(sidecarTransport, { sidecarStartupFailed: true });

    await fireEvent.click(screen.getByTestId('daemon-stopped-show-logs'));
    await vi.waitFor(() => {
      expect(screen.queryByTestId('daemon-stopped-run-log')).toBeTruthy();
    });
    expect(screen.getByTestId('daemon-stopped-run-log').textContent).toContain(
      'No sidecar run has been captured',
    );
  });

  it('says "could not connect" (not "was lost") when never connected in sidecar posture', async () => {
    render(DaemonStoppedOverlay);
    await showOverlayNeverConnected(sidecarTransport);
    expect(overlay()!.textContent).toContain('Could not connect to the intentd daemon');
    expect(overlay()!.textContent).toContain('starting it automatically');
    expect(overlay()!.textContent).not.toContain('was lost');
    expect(overlay()!.textContent).not.toContain('restarting');
  });

  // intent-hq/intent#10525: the app launched its own intentd, which has not
  // bound its socket yet — that is not a connection failure.
  it('says intentd is starting, not "could not connect", while the local sidecar launches', async () => {
    render(DaemonStoppedOverlay);
    await showOverlayNeverConnected(sidecarTransport, { sidecarStarting: true });
    const launching = screen.getByTestId('daemon-sidecar-launching');
    expect(launching.textContent).toContain('Starting intentd');
    expect(overlay()!.getAttribute('aria-labelledby')).toBe(
      launching.querySelector('h2')!.getAttribute('id'),
    );
    expect(overlay()!.textContent).not.toContain('Could not connect');
    expect(screen.queryByTestId('daemon-stopped-retrying')).toBeNull();
    expect(screen.queryByTestId('daemon-stopped-spawn-sidecar')).toBeNull();

    dispatchAndFlush(
      connectionStatusChanged('disconnected', sidecarTransport, { sidecarStarting: false }),
    );
    expect(screen.queryByTestId('daemon-sidecar-launching')).toBeNull();
    expect(overlay()!.textContent).toContain('Could not connect to the intentd daemon');
  });

  it('says "could not connect" with the sidecar fallback when never connected in external posture', async () => {
    render(DaemonStoppedOverlay);
    await showOverlayNeverConnected(externalTransport);
    // Sole discriminator between the never-connected and lost-connection
    // branches of the external copy.
    expect(overlay()!.textContent).not.toContain('was lost');
    // Buttons follow the same transport-mode rules as the lost-connection posture.
    expect(screen.getByTestId('daemon-stopped-spawn-sidecar').textContent).toContain(
      'Start local intentd',
    );
  });

  it('spawn button invokes backend:spawn-sidecar, disables while pending, and dismisses on reconnect', async () => {
    render(DaemonStoppedOverlay);
    await showOverlay(externalTransport);

    const button = screen.getByTestId('daemon-stopped-spawn-sidecar') as HTMLButtonElement;
    await fireEvent.click(button);

    await vi.waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith(BACKEND.SPAWN_SIDECAR);
    });
    // Pending until the reconnect status lands.
    await vi.waitFor(() => {
      expect(
        (screen.getByTestId('daemon-stopped-spawn-sidecar') as HTMLButtonElement).disabled,
      ).toBe(true);
    });
    expect(screen.getByTestId('daemon-stopped-spawn-sidecar').textContent).toContain(
      'Starting intentd',
    );

    // Reconnect (backend:status 'connected' via RESUB-1 main-side flow) dismisses.
    appStore.dispatch(connectionStatusChanged('connected', sidecarTransport));
    await vi.waitFor(() => {
      expect(overlay()).toBeNull();
    });
  });

  describe('Open-only recovery actions in a remote window', () => {
    const REMOTE = {
      id: 'remote-1',
      label: 'Studio Mac',
      host: '10.0.0.5',
      port: 8443,
      fingerprint: 'AB:CD',
      isLocal: false,
    };
    const OTHER = { ...REMOTE, id: 'remote-2', label: 'Other Mac', host: '10.0.0.6' };
    const LOCAL = {
      id: LOCAL_CONNECTION_ID,
      label: 'This machine (local)',
      host: null,
      port: null,
      fingerprint: null,
      isLocal: true,
    };
    const wsTransport: BackendTransportInfo = {
      mode: 'external-ws',
      target: 'wss://10.0.0.5:8443/ws',
    };

    function bindWindowToRemote(connections = [LOCAL, REMOTE, OTHER]) {
      dispatchAndFlush(
        connectionsListReceived({
          connections,
          activeId: REMOTE.id,
          windowBackendId: REMOTE.id,
        }),
      );
    }

    it('routes the local action through backend:open-local-and-spawn in a remote window', async () => {
      render(DaemonStoppedOverlay);
      await showOverlay(wsTransport);
      bindWindowToRemote();

      const button = screen.getByTestId('daemon-stopped-spawn-sidecar') as HTMLButtonElement;

      await fireEvent.click(button);
      await vi.waitFor(() => {
        expect(invokeMock).toHaveBeenCalledWith(BACKEND.OPEN_LOCAL_AND_SPAWN);
      });
      // The plain spawn channel (local-window path) must NOT fire from a
      // remote window — spawning without opening would target this window's
      // dead remote connection.
      expect(invokeMock).not.toHaveBeenCalledWith(BACKEND.SPAWN_SIDECAR);
    });

    it('keeps "Start local intentd" (plain spawn) when the window backend is local', async () => {
      render(DaemonStoppedOverlay);
      await showOverlay(externalTransport);
      // Default windowBackendId is local — external-uds adoption posture.
      const button = screen.getByTestId('daemon-stopped-spawn-sidecar') as HTMLButtonElement;
      expect(button.textContent).toContain('Start local intentd');

      await fireEvent.click(button);
      await vi.waitFor(() => {
        expect(invokeMock).toHaveBeenCalledWith(BACKEND.SPAWN_SIDECAR);
      });
      expect(invokeMock).not.toHaveBeenCalledWith(BACKEND.OPEN_LOCAL_AND_SPAWN);
    });

    it('lists other backends by name as actions that dispatch openConnectionRequested', async () => {
      render(DaemonStoppedOverlay);
      await showOverlay(wsTransport);
      bindWindowToRemote();

      const openButtons = screen.getAllByTestId('daemon-stopped-open-backend');
      expect(openButtons).toHaveLength(1);
      expect(openButtons[0].textContent).toContain('Other Mac');

      const dispatchSpy = vi.spyOn(appStore, 'dispatch');
      await fireEvent.click(openButtons[0]);
      const dispatched = dispatchSpy.mock.calls
        .map(([action]) => action as { type: string; payload?: unknown[] })
        .find((action) => action.type === connectionWorkflowRequested.type);
      expect(dispatched?.payload).toMatchObject({ intent: { kind: 'open', id: 'remote-2' } });
      // Open-only: the legacy retargeting action must never fire from the
      // overlay. Literal type string: the remove-switch change deleted the
      // action creator, and this negative assertion must survive that.
      expect(
        dispatchSpy.mock.calls.some(
          ([action]) =>
            (action as { type: string }).type === 'connections/switchConnectionRequested',
        ),
      ).toBe(false);
      dispatchSpy.mockRestore();
    });

    it('offers the local machine as a tab instead of Switch to Local on an intent-web host', async () => {
      // intent-web serves the app to a browser tab: it cannot spawn or open
      // desktop windows, but it can open the local machine in a new tab.
      render(DaemonStoppedOverlay);
      dispatchAndFlush(
        browserHostDetected({
          manageConnections: true,
          backendBound: true,
          tailcatAvailable: false,
        }),
      );
      await showOverlay(wsTransport);
      bindWindowToRemote();

      expect(screen.queryByTestId('daemon-stopped-spawn-sidecar')).toBeNull();
      expect(screen.queryByText('Switch to Local')).toBeNull();
      const openButtons = screen.getAllByTestId('daemon-stopped-open-backend');
      expect(openButtons.map((button) => button.textContent?.trim())).toEqual([
        expect.stringContaining('This machine (local)'),
        expect.stringContaining('Other Mac'),
      ]);
      await fireEvent.click(openButtons[0]);
      expect(invokeMock).not.toHaveBeenCalledWith(BACKEND.OPEN_LOCAL_AND_SPAWN);
    });

    it('surfaces a secret-unavailable open inline and prefills the re-pair modal for that backend (#3783)', async () => {
      render(DaemonStoppedOverlay);
      await showOverlay(wsTransport);
      bindWindowToRemote();

      // No connections saga runs here: settle the open's promise the way the
      // saga would, with the resolved (not rejected) secret-unavailable status.
      const originalDispatch = appStore.dispatch.bind(appStore);
      const dispatchSpy = vi.spyOn(appStore, 'dispatch').mockImplementation((action) => {
        const result = originalDispatch(action);
        if (action.type === connectionWorkflowRequested.type) {
          const { consumerId, requestId } = (
            action as ReturnType<typeof connectionWorkflowRequested>
          ).payload;
          originalDispatch(
            connectionWorkflowFinished(consumerId, requestId, { kind: 'secretUnavailable' }),
          );
        }
        return result;
      });

      await fireEvent.click(screen.getByTestId('daemon-stopped-open-backend'));

      const notice = await vi.waitFor(() =>
        screen.getByTestId('daemon-stopped-open-secret-unavailable'),
      );
      expect(notice.textContent).toContain('Other Mac');
      // Nothing opened: the overlay stays up rather than reading as success.
      expect(overlay()).toBeTruthy();

      // Recovery routes into the existing re-pair flow, prefilled for the
      // backend whose token is unavailable (not the auth-rejected one).
      await fireEvent.click(screen.getByTestId('daemon-stopped-reenter-token'));
      const hostInput = (await screen.findByLabelText(/host/i)) as HTMLInputElement;
      expect(hostInput.value).toBe('10.0.0.6');
      expect((screen.getByLabelText(/port/i) as HTMLInputElement).value).toBe('8443');
      expect((screen.getByLabelText(/name/i) as HTMLInputElement).value).toBe('Other Mac');

      // Closing the re-pair modal retires the notice: the outcome it reported
      // is stale once a re-add ran (or the user backed out to retry Open).
      await fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      await vi.waitFor(() =>
        expect(screen.queryByTestId('daemon-stopped-open-secret-unavailable')).toBeNull(),
      );
      expect(screen.queryByTestId('daemon-stopped-reenter-token')).toBeNull();
      expect(overlay()).toBeTruthy();
      dispatchSpy.mockRestore();
    });

    it('does not show the secret-unavailable notice when the open resolves opened', async () => {
      render(DaemonStoppedOverlay);
      await showOverlay(wsTransport);
      bindWindowToRemote();

      const originalDispatch = appStore.dispatch.bind(appStore);
      const dispatchSpy = vi.spyOn(appStore, 'dispatch').mockImplementation((action) => {
        const result = originalDispatch(action);
        if (action.type === connectionWorkflowRequested.type) {
          const { consumerId, requestId } = (
            action as ReturnType<typeof connectionWorkflowRequested>
          ).payload;
          originalDispatch(connectionWorkflowFinished(consumerId, requestId, { kind: 'done' }));
        }
        return result;
      });

      await fireEvent.click(screen.getByTestId('daemon-stopped-open-backend'));
      await vi.advanceTimersByTimeAsync(10);

      expect(screen.queryByTestId('daemon-stopped-open-secret-unavailable')).toBeNull();
      expect(screen.queryByTestId('daemon-stopped-reenter-token')).toBeNull();
      dispatchSpy.mockRestore();
    });
  });

  it('keeps the spawn section visible when the transport flips to sidecar-uds mid-spawn', async () => {
    render(DaemonStoppedOverlay);
    await showOverlay(externalTransport);

    await fireEvent.click(screen.getByTestId('daemon-stopped-spawn-sidecar'));
    await vi.waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith(BACKEND.SPAWN_SIDECAR);
    });

    // Main process flips connection mode immediately on spawn; a status
    // broadcast can carry a sidecar-uds transport while the daemon is still
    // down. The pending indicator must survive that flip.
    dispatchAndFlush(connectionStatusChanged('disconnected', sidecarTransport));
    const button = screen.getByTestId('daemon-stopped-spawn-sidecar') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.textContent).toContain('Starting intentd');
  });

  it('shows the spawn error and re-enables the button when the spawn fails', async () => {
    invokeMock.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === BACKEND.SPAWN_SIDECAR) {
        return { ok: false, spawned: false, reason: 'intentd binary not found' };
      }
      if (channel === BACKEND.GET_STATUS) {
        return { status: 'disconnected' };
      }
      return mockInvoke(channel, ...args);
    });

    render(DaemonStoppedOverlay);
    await showOverlay(externalTransport);

    await fireEvent.click(screen.getByTestId('daemon-stopped-spawn-sidecar'));
    await vi.waitFor(() => {
      expect(screen.getByTestId('daemon-stopped-spawn-error').textContent).toContain(
        'intentd binary not found',
      );
    });
    expect((screen.getByTestId('daemon-stopped-spawn-sidecar') as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  describe('auth-rejected posture (token rejected by the active remote backend)', () => {
    const REMOTE = {
      id: 'remote-1',
      label: 'Studio Mac',
      host: '10.0.0.5',
      port: 8443,
      fingerprint: 'AB:CD',
      accent: 'indigo' as const,
      isLocal: false,
    };
    const LOCAL = {
      id: LOCAL_CONNECTION_ID,
      label: 'This machine (local)',
      host: null,
      port: null,
      fingerprint: null,
      isLocal: true,
    };
    const wsTransport: BackendTransportInfo = {
      mode: 'external-ws',
      target: 'wss://10.0.0.5:8443/ws',
    };

    function activateRemote() {
      dispatchAndFlush(
        connectionsListReceived({
          connections: [LOCAL, REMOTE],
          activeId: REMOTE.id,
          windowBackendId: REMOTE.id,
        }),
      );
    }

    function rejectAuth(statusCode: number) {
      dispatchAndFlush(
        authRejectedReceived({ id: REMOTE.id, host: REMOTE.host, port: REMOTE.port, statusCode }),
      );
    }

    it('swaps the generic overlay for the actionable token-rejected state on 401', async () => {
      render(DaemonStoppedOverlay);
      await showOverlay(wsTransport);
      activateRemote();
      rejectAuth(401);

      expect(overlay()!.textContent).toContain('Authentication rejected');
      expect(overlay()!.textContent).toContain('rejected the stored access token (HTTP 401)');
      expect(overlay()!.textContent).toContain('10.0.0.5:8443');
      // Retrying with the same token cannot succeed — no misleading spinner.
      expect(screen.queryByTestId('daemon-stopped-retrying')).toBeNull();
      expect(screen.getByTestId('daemon-stopped-repair').textContent).toContain(
        'Re-pair with a new token',
      );
    });

    it('hides the machine-named title and attempt counter in the token-rejected state (#957)', async () => {
      render(DaemonStoppedOverlay);
      await showOverlay(wsTransport, { reconnectAttempts: 3 });
      activateRemote();
      // Before the rejection latches, the external posture names the active
      // remote in the title.
      expect(screen.getByRole('alertdialog', { name: /Studio Mac/ })).toBeTruthy();

      rejectAuth(401);

      // The auth-rejected copy already names host:port; the generic external
      // title and the retrying/attempt counter would be misleading.
      expect(screen.queryByRole('alertdialog', { name: /Studio Mac/ })).toBeNull();
      expect(screen.queryByTestId('daemon-stopped-retrying')).toBeNull();
    });

    it('explains the disabled WS API on 403', async () => {
      render(DaemonStoppedOverlay);
      await showOverlay(wsTransport);
      activateRemote();
      rejectAuth(403);

      expect(overlay()!.textContent).toContain('Authentication rejected');
      expect(overlay()!.textContent).toContain('WebSocket API is disabled');
      expect(overlay()!.textContent).toContain('(HTTP 403)');
    });

    it('keeps the open-backend fail-over list visible in the token-rejected state', async () => {
      const OTHER = { ...REMOTE, id: 'remote-2', label: 'Other Mac', host: '10.0.0.6' };
      render(DaemonStoppedOverlay);
      await showOverlay(wsTransport);
      dispatchAndFlush(
        connectionsListReceived({
          connections: [LOCAL, REMOTE, OTHER],
          activeId: REMOTE.id,
          windowBackendId: REMOTE.id,
        }),
      );
      rejectAuth(401);

      expect(screen.getByTestId('daemon-stopped-known-backends')).toBeTruthy();
    });

    it('ignores a rejection latched for the primary when it does not match this window backend', async () => {
      render(DaemonStoppedOverlay);
      await showOverlay(wsTransport);
      dispatchAndFlush(
        connectionsListReceived({
          connections: [LOCAL, REMOTE],
          activeId: REMOTE.id,
          windowBackendId: LOCAL_CONNECTION_ID,
        }),
      );
      rejectAuth(401);

      expect(overlay()!.textContent).not.toContain('Authentication rejected');
      expect(screen.queryByTestId('daemon-stopped-repair')).toBeNull();
      expect(screen.getByTestId('daemon-stopped-retrying')).toBeTruthy();
    });

    it('shows a rejection matching this window backend even when it is not the primary', async () => {
      render(DaemonStoppedOverlay);
      await showOverlay(wsTransport);
      dispatchAndFlush(
        connectionsListReceived({
          connections: [LOCAL, REMOTE],
          activeId: LOCAL_CONNECTION_ID,
          windowBackendId: REMOTE.id,
        }),
      );
      rejectAuth(401);

      expect(overlay()!.textContent).toContain('Authentication rejected');
      expect(screen.getByTestId('daemon-stopped-repair')).toBeTruthy();
      expect(screen.queryByTestId('daemon-stopped-retrying')).toBeNull();
    });

    it('returns to the generic posture when a new connect operation clears the latch', async () => {
      render(DaemonStoppedOverlay);
      await showOverlay(wsTransport);
      activateRemote();
      rejectAuth(401);
      expect(screen.getByTestId('daemon-stopped-repair')).toBeTruthy();

      dispatchAndFlush(connectOperationStarted());

      expect(overlay()!.textContent).not.toContain('Authentication rejected');
      expect(screen.queryByTestId('daemon-stopped-repair')).toBeNull();
    });

    it('opens the re-pair modal with saved metadata and address prefilled', async () => {
      render(DaemonStoppedOverlay);
      await showOverlay(wsTransport);
      activateRemote();
      rejectAuth(401);

      await fireEvent.click(screen.getByTestId('daemon-stopped-repair'));

      const hostInput = (await screen.findByLabelText(/host/i)) as HTMLInputElement;
      const portInput = screen.getByLabelText(/port/i) as HTMLInputElement;
      const nameInput = screen.getByLabelText(/name/i) as HTMLInputElement;
      expect(hostInput.value).toBe('10.0.0.5');
      expect(portInput.value).toBe('8443');
      expect(nameInput.value).toBe(REMOTE.label);
      expect(screen.getByRole('button', { name: /indigo/i }).getAttribute('aria-pressed')).toBe(
        'true',
      );
    });
  });

  describe('revoked-guest posture (multiplayer w4: auth rejected by a host joined as a guest)', () => {
    // The stored `label` is the join-time address; `hostname` is the pretty
    // name captured from the host after joining. The two differ so a raw
    // `.label` render is distinguishable from the hostname-first label.
    const GUEST: GuestSessionRecord = {
      id: 'guest-1',
      label: 'tc.example.ts.net',
      host: '10.0.0.9',
      hosts: ['10.0.0.9'],
      port: 8443,
      fingerprint: 'AB:CD',
      tcAddress: 'tc.example.ts.net',
      hostname: 'Clement’s Mac Studio',
      principalId: 'principal-1',
      login: 'octocat',
      tokenEncrypted: true,
      updatedAt: 1,
    };
    const GUEST_CONNECTION = {
      id: GUEST.id,
      label: GUEST.label,
      host: GUEST.host,
      port: GUEST.port,
      fingerprint: GUEST.fingerprint,
      accent: 'indigo' as const,
      isLocal: false,
    };
    const LOCAL = {
      id: LOCAL_CONNECTION_ID,
      label: 'This machine (local)',
      host: null,
      port: null,
      fingerprint: null,
      isLocal: true,
    };
    const wsTransport: BackendTransportInfo = {
      mode: 'external-ws',
      target: 'wss://10.0.0.9:8443/ws',
    };

    function bindWindowToGuest() {
      dispatchAndFlush(
        connectionsListReceived({
          connections: [LOCAL, GUEST_CONNECTION],
          activeId: GUEST.id,
          windowBackendId: GUEST.id,
        }),
      );
      dispatchAndFlush(
        guestSessionsListReceived({ sessions: [GUEST], openIds: [], connectedIds: [] }),
      );
    }

    function rejectAuth() {
      dispatchAndFlush(
        authRejectedReceived({ id: GUEST.id, host: GUEST.host, port: GUEST.port, statusCode: 401 }),
      );
    }

    it('replaces the re-pair state with the revoked copy and a Leave host action', async () => {
      render(DaemonStoppedOverlay);
      await showOverlay(wsTransport);
      bindWindowToGuest();
      rejectAuth();

      expect(overlay()!.textContent).toContain('You no longer have access');
      // Hostname-first: the revoked copy names the captured machine, not the
      // dialled address the session was stored under.
      const description = document.getElementById('daemon-stopped-description')!.textContent!;
      expect(description).toContain('Clement’s Mac Studio');
      expect(description).not.toContain('tc.example.ts.net');
      // A guest credential cannot be re-paired: no token re-entry, no
      // sidecar spawn, no misleading retry indicator.
      expect(screen.queryByTestId('daemon-stopped-repair')).toBeNull();
      expect(screen.queryByTestId('daemon-stopped-spawn-sidecar')).toBeNull();
      expect(screen.queryByTestId('daemon-stopped-retrying')).toBeNull();
      expect(screen.queryByTestId('daemon-stopped-known-backends')).toBeNull();
      expect(screen.getByTestId('daemon-stopped-guest-leave')).toBeTruthy();
    });

    it('falls back to the stored address when no hostname has been captured yet', async () => {
      render(DaemonStoppedOverlay);
      await showOverlay(wsTransport);
      dispatchAndFlush(
        connectionsListReceived({
          connections: [LOCAL, GUEST_CONNECTION],
          activeId: GUEST.id,
          windowBackendId: GUEST.id,
        }),
      );
      dispatchAndFlush(
        guestSessionsListReceived({
          sessions: [{ ...GUEST, hostname: null }],
          openIds: [],
          connectedIds: [],
        }),
      );
      rejectAuth();

      const description = document.getElementById('daemon-stopped-description')!.textContent!;
      expect(description).toContain('tc.example.ts.net');
      expect(description).not.toContain('Clement’s Mac Studio');
    });

    it('keeps the re-pair state for a rejected owner backend that is not a guest session', async () => {
      render(DaemonStoppedOverlay);
      await showOverlay(wsTransport);
      dispatchAndFlush(
        connectionsListReceived({
          connections: [LOCAL, GUEST_CONNECTION],
          activeId: GUEST.id,
          windowBackendId: GUEST.id,
        }),
      );
      rejectAuth();

      expect(overlay()!.textContent).toContain('Authentication rejected');
      expect(screen.getByTestId('daemon-stopped-repair')).toBeTruthy();
      expect(screen.queryByTestId('daemon-stopped-guest-leave')).toBeNull();
    });

    it('dispatches the saga-owned leave for this session and surfaces a failure', async () => {
      const dispatchSpy = vi.spyOn(appStore, 'dispatch');
      render(DaemonStoppedOverlay);
      await showOverlay(wsTransport);
      bindWindowToGuest();
      rejectAuth();
      dispatchSpy.mockClear();

      await fireEvent.click(screen.getByTestId('daemon-stopped-guest-leave'));

      const leave = dispatchSpy.mock.calls
        .map(([action]) => action as ReturnType<typeof leaveGuestSessionRequested>)
        .find((action) => action.type === leaveGuestSessionRequested.type);
      expect(leave?.payload).toEqual([GUEST.id]);
      dispatchAndFlush(leaveOperationStarted(GUEST.id));
      expect(screen.getByTestId('daemon-stopped-guest-leave').textContent).toContain('Leaving');

      dispatchAndFlush(leave!.failure(new Error('ipc failed')));
      dispatchAndFlush(leaveOperationSettled(GUEST.id));
      await vi.waitFor(() => {
        expect(screen.getByTestId('daemon-stopped-guest-leave-error').textContent).toContain(
          'Clement’s Mac Studio',
        );
      });
      expect(screen.getByTestId('daemon-stopped-guest-leave').textContent).toContain('Leave host');
      dispatchSpy.mockRestore();
    });
  });

  describe('offline-host posture (multiplayer: guest window, host unreachable)', () => {
    const GUEST: GuestSessionRecord = {
      id: 'guest-1',
      label: 'tc.example.ts.net',
      host: '10.0.0.9',
      hosts: ['10.0.0.9'],
      port: 8443,
      fingerprint: 'AB:CD',
      tcAddress: 'tc.example.ts.net',
      hostname: 'Clement’s Mac Studio',
      principalId: 'principal-1',
      login: 'octocat',
      tokenEncrypted: true,
      updatedAt: 1,
    };
    const GUEST_CONNECTION = {
      id: GUEST.id,
      label: GUEST.label,
      host: GUEST.host,
      port: GUEST.port,
      fingerprint: GUEST.fingerprint,
      accent: 'indigo' as const,
      isLocal: false,
    };
    // A paired (owner) remote backend: same shape as a guest connection, but
    // with no guest-session record behind it.
    const PAIRED = {
      id: 'conn-paired',
      label: 'studio.example.com',
      host: '10.0.0.5',
      port: 8443,
      fingerprint: 'EF:01',
      accent: 'amber' as const,
      isLocal: false,
    };
    const LOCAL = {
      id: LOCAL_CONNECTION_ID,
      label: 'This machine (local)',
      host: null,
      port: null,
      fingerprint: null,
      isLocal: true,
    };
    const wsTransport: BackendTransportInfo = {
      mode: 'external-ws',
      target: 'wss://10.0.0.9:8443/ws',
    };

    function bindWindowToGuest() {
      dispatchAndFlush(
        connectionsListReceived({
          connections: [LOCAL, GUEST_CONNECTION, PAIRED],
          activeId: GUEST.id,
          windowBackendId: GUEST.id,
        }),
      );
      dispatchAndFlush(
        guestSessionsListReceived({ sessions: [GUEST], openIds: [GUEST.id], connectedIds: [] }),
      );
    }

    function bindWindowToPaired() {
      dispatchAndFlush(
        connectionsListReceived({
          connections: [LOCAL, GUEST_CONNECTION, PAIRED],
          activeId: PAIRED.id,
          windowBackendId: PAIRED.id,
        }),
      );
      dispatchAndFlush(
        guestSessionsListReceived({ sessions: [GUEST], openIds: [], connectedIds: [] }),
      );
    }

    it('names the host, keeps the retry indicator and withholds every owner recovery', async () => {
      render(DaemonStoppedOverlay);
      await showOverlay(wsTransport, { reconnectAttempts: 3 });
      bindWindowToGuest();

      expect(overlay()!.dataset.posture).toBe('guest-offline');
      const description = document.getElementById('daemon-stopped-description')!.textContent!;
      expect(description).toContain('Clement’s Mac Studio');
      expect(screen.getByTestId('daemon-stopped-retrying').textContent).toContain('3');
      // No owner-side action in a guest window: nothing to spawn, open,
      // re-pair or fail over to — the host is simply away.
      expect(screen.queryByTestId('daemon-stopped-spawn-sidecar')).toBeNull();
      expect(screen.queryByTestId('daemon-stopped-known-backends')).toBeNull();
      expect(screen.queryByTestId('daemon-stopped-repair')).toBeNull();
      expect(screen.queryByTestId('daemon-stopped-connection-details')).toBeNull();
      expect(screen.getByTestId('daemon-stopped-close-window')).toBeTruthy();
      expect(screen.getByTestId('daemon-stopped-guest-leave')).toBeTruthy();
    });

    it('"Close window" asks main to close this window over window:close', async () => {
      const closeSpy = vi.fn(async () => ({ success: true }));
      registerMockIpcHandler(IPC_CHANNELS.WINDOW.CLOSE, closeSpy);
      render(DaemonStoppedOverlay);
      await showOverlay(wsTransport);
      bindWindowToGuest();

      await fireEvent.click(screen.getByTestId('daemon-stopped-close-window'));

      await vi.waitFor(() => {
        expect(closeSpy).toHaveBeenCalledOnce();
      });
      // The overlay stays until main actually tears the window down.
      expect(overlay()).toBeTruthy();
    });

    it('"Leave host" confirms first, then dispatches the saga-owned leave for this session', async () => {
      const dispatchSpy = vi.spyOn(appStore, 'dispatch');
      render(DaemonStoppedOverlay);
      await showOverlay(wsTransport);
      bindWindowToGuest();
      dispatchSpy.mockClear();

      await fireEvent.click(screen.getByTestId('daemon-stopped-guest-leave'));

      const findLeave = () =>
        dispatchSpy.mock.calls
          .map(([action]) => action as ReturnType<typeof leaveGuestSessionRequested>)
          .find((action) => action.type === leaveGuestSessionRequested.type);
      expect(screen.getByRole('dialog')).toBeTruthy();
      expect(findLeave()).toBeUndefined();

      const confirmButtons = screen.getAllByRole('button', { name: 'Leave host' });
      await fireEvent.click(confirmButtons[confirmButtons.length - 1]);

      await vi.waitFor(() => {
        expect(findLeave()?.payload).toEqual([GUEST.id]);
      });
      dispatchSpy.mockRestore();
    });

    it('stops short of the title bar and is not modal, so the daemon-status switcher stays reachable', async () => {
      // Stand-in for the title bar's daemon-status indicator: a sibling of the
      // overlay portal in the document, as WindowTitleBar is.
      const indicator = document.createElement('button');
      indicator.dataset.testid = 'titlebar-indicator';
      const onIndicator = vi.fn();
      indicator.addEventListener('click', onIndicator);
      document.body.appendChild(indicator);
      try {
        render(DaemonStoppedOverlay);
        await showOverlay(wsTransport);
        bindWindowToGuest();

        const el = overlay()!;
        expect(el.style.top).toBe(`${WINDOW_TITLEBAR_HEIGHT_PX}px`);
        expect(el.getAttribute('aria-modal')).toBeNull();
        // Zoom counter-scales the title bar, and the overlay follows it.
        dispatchAndFlush(setZoomFactor(1.25));
        expect(overlay()!.style.top).toBe(`${WINDOW_TITLEBAR_HEIGHT_PX / 1.25}px`);

        expect(indicator.closest('[aria-hidden="true"], [inert]')).toBeNull();
        await fireEvent.click(indicator);
        expect(onIndicator).toHaveBeenCalledOnce();
      } finally {
        indicator.remove();
      }
    });

    it('keeps the connection-limited posture for a guest window at the host cap', async () => {
      render(DaemonStoppedOverlay);
      await showOverlay(wsTransport, { connectionLimited: true });
      bindWindowToGuest();

      expect(screen.getByTestId('daemon-stopped-connection-limit')).toBeTruthy();
      expect(overlay()!.dataset.posture).toBeUndefined();
      expect(screen.queryByTestId('daemon-stopped-guest-offline')).toBeNull();
      expect(overlay()!.getAttribute('aria-modal')).toBe('true');
    });

    it('keeps the owner posture, copy and Switch to Local for a paired remote backend that is not a guest session', async () => {
      render(DaemonStoppedOverlay);
      await showOverlay(wsTransport);
      bindWindowToPaired();

      expect(overlay()!.dataset.posture).toBeUndefined();
      expect(overlay()!.style.top).toBe('0px');
      expect(overlay()!.getAttribute('aria-modal')).toBe('true');
      expect(screen.getByTestId('daemon-stopped-spawn-sidecar').textContent).toContain(
        'Switch to Local',
      );
      expect(screen.getByTestId('daemon-stopped-known-backends')).toBeTruthy();
      expect(screen.queryByTestId('daemon-stopped-guest-offline')).toBeNull();
      expect(screen.queryByTestId('daemon-stopped-close-window')).toBeNull();
    });
  });

  it('stays visible across repeated connecting/disconnected reconnect cycles in a guest window (host offline)', async () => {
    const GUEST: GuestSessionRecord = {
      id: 'guest-1',
      label: 'tc.example.ts.net',
      host: '10.0.0.9',
      hosts: ['10.0.0.9'],
      port: 8443,
      fingerprint: 'AB:CD',
      tcAddress: 'tc.example.ts.net',
      hostname: 'Host',
      principalId: 'principal-1',
      login: 'octocat',
      tokenEncrypted: true,
      updatedAt: 1,
    };
    const wsTransport: BackendTransportInfo = {
      mode: 'external-ws',
      target: 'wss://10.0.0.9:8443/ws',
    };
    const connections = [
      {
        id: LOCAL_CONNECTION_ID,
        label: 'local',
        host: null,
        port: null,
        fingerprint: null,
        isLocal: true,
      },
      {
        id: GUEST.id,
        label: GUEST.label,
        host: GUEST.host,
        port: GUEST.port,
        fingerprint: GUEST.fingerprint,
        accent: 'indigo' as const,
        isLocal: false,
      },
    ];
    const listPayload = () => ({ connections, activeId: GUEST.id, windowBackendId: GUEST.id });
    const guestPayload = (connected: boolean) => ({
      sessions: [GUEST],
      openIds: [GUEST.id],
      connectedIds: connected ? [GUEST.id] : [],
    });

    // Drive the real push path: main's `backend:status` pushes enter the
    // daemon-health saga's electron channel (takeWithBackoff) rather than the
    // reducer directly, exactly as a guest window receives them.
    const statusListeners = new Set<(payload: unknown) => void>();
    const pushStatus = (payload: Record<string, unknown>) => {
      for (const listener of statusListeners) listener(payload);
      flushSync();
    };
    stopDaemonHealthSaga?.();
    invokeMock.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === BACKEND.GET_STATUS) {
        // Boot snapshot of a guest window whose pooled client is mid-dial.
        return { status: 'connecting', transport: wsTransport, reconnectAttempts: 0 };
      }
      return mockInvoke(channel, ...args);
    });
    vi.stubGlobal('electronAPI', {
      invoke: invokeMock,
      on: vi.fn((channel: string, listener: (payload: unknown) => void) => {
        if (channel === BACKEND.STATUS) statusListeners.add(listener);
        return `listener-${channel}`;
      }),
      offById: vi.fn(),
    });
    appStore.init();
    stopDaemonHealthSaga = appStore.runSaga(daemonHealthSaga);

    render(DaemonStoppedOverlay);
    dispatchAndFlush(connectionsListReceived(listPayload()));
    dispatchAndFlush(guestSessionsListReceived(guestPayload(false)));
    await vi.advanceTimersByTimeAsync(0);
    pushStatus({ status: 'disconnected', transport: wsTransport, reconnectAttempts: 0 });
    await vi.advanceTimersByTimeAsync(DAEMON_STOPPED_GRACE_MS + 50);
    await vi.waitFor(() => {
      expect(overlay()).toBeTruthy();
    });

    // Per cycle (log evidence, ~8 s): 'connecting' (attempt N) → the tunnel
    // candidate times out at 3 s → 'disconnected' → client backoff. Every
    // status push also fans out a connections:changed / guest-sessions:changed
    // re-broadcast to the window.
    for (let attempt = 1; attempt <= 3; attempt++) {
      pushStatus({ status: 'connecting', transport: wsTransport, reconnectAttempts: attempt });
      dispatchAndFlush(connectionsListReceived(listPayload()));
      dispatchAndFlush(guestSessionsListReceived(guestPayload(false)));
      await vi.advanceTimersByTimeAsync(0);
      expect(overlay(), `hidden after connecting #${attempt}`).toBeTruthy();
      await vi.advanceTimersByTimeAsync(3000);
      expect(overlay(), `hidden mid-connect #${attempt}`).toBeTruthy();
      pushStatus({ status: 'disconnected', transport: wsTransport, reconnectAttempts: attempt });
      dispatchAndFlush(connectionsListReceived(listPayload()));
      dispatchAndFlush(connectionsListReceived(listPayload()));
      dispatchAndFlush(guestSessionsListReceived(guestPayload(false)));
      await vi.advanceTimersByTimeAsync(0);
      expect(overlay(), `hidden after disconnected #${attempt}`).toBeTruthy();
      await vi.advanceTimersByTimeAsync(5000);
      expect(overlay(), `hidden during backoff #${attempt}`).toBeTruthy();
    }
  });

  it('issues no daemon wire requests itself (reconnect resubscription is RESUB-1 main-side)', async () => {
    render(DaemonStoppedOverlay);
    await showOverlay(externalTransport);

    // Full lifecycle: show → spawn → reconnect → dismiss.
    await fireEvent.click(screen.getByTestId('daemon-stopped-spawn-sidecar'));
    await vi.advanceTimersByTimeAsync(100);
    appStore.dispatch(connectionStatusChanged('connected', sidecarTransport));
    await vi.waitFor(() => {
      expect(overlay()).toBeNull();
    });

    // No backend:request (e.g. events.subscribe) or backend:subscribe was
    // issued by this feature — only the spawn channel.
    const wireCalls = invokeMock.mock.calls.filter(
      ([channel]) => channel === BACKEND.REQUEST || channel === BACKEND.SUBSCRIBE,
    );
    const subscribeCalls = wireCalls.filter(([, payload]) => {
      const method = (payload as { method?: string } | undefined)?.method;
      return method === 'events.subscribe' || method === undefined;
    });
    expect(subscribeCalls.filter(([c]) => c === BACKEND.SUBSCRIBE)).toHaveLength(0);
    expect(
      wireCalls.filter(
        ([, payload]) =>
          (payload as { method?: string } | undefined)?.method === 'events.subscribe',
      ),
    ).toHaveLength(0);
  });
});
