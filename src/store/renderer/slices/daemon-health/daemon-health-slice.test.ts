/**
 * Daemon Health Slice Tests
 *
 * Tests for the daemon-health Redux reducer.
 */

import { describe, it, expect } from 'vitest';
import {
  daemonHealthReducer,
  initialState,
  connectionStatusChanged,
  heartbeatFailed,
  pollSystemStatus,
  systemStatusSuccess,
  systemStatusFailure,
  spawnSidecarRequested,
  spawnSidecarFailed,
  openLocalAndSpawnRequested,
  openLocalAndSpawnSucceeded,
  fetchSidecarRunLogRequested,
  fetchSidecarRunLogSucceeded,
  fetchSidecarRunLogFailed,
  pollUnslothStatus,
  unslothStatusSuccess,
  unslothStatusFailure,
  stopUnslothRequested,
  stopUnslothSucceeded,
  stopUnslothFailed,
  agentMemoryBreakdownClosed,
  agentMemoryUsageRequested,
  agentMemoryUsageSucceeded,
  agentMemoryUsageFailed,
} from './daemon-health-slice';
import { collaboratorSystemStatusProjection } from './daemon-health.test-fixtures';
import type {
  AgentMemoryUsageWirePayload,
  BackendTransportInfo,
  SidecarRunLog,
  SystemStatusWirePayload,
  UnslothStatusWirePayload,
} from './daemon-health-types';
import { CURRENT_PROTOCOL_VERSION } from '../../../../test/current-protocol-version';

describe('daemonHealthReducer', () => {
  it('has the correct initial state', () => {
    expect(initialState).toEqual({
      health: 'down',
      stats: null,
      lastUpdated: null,
      polling: false,
      transport: null,
      reconnectAttempts: 0,
      connectionLimited: false,
      connectionLimitRetryAfterMs: null,
      daemonStartup: null,
      sidecarStarting: false,
      hostLocality: null,
      sidecarGaveUp: false,
      sidecarGaveUpReason: null,
      sidecarStartupFailed: false,
      sidecarStartupFailedReason: null,
      hasEverConnected: false,
      sidecarSpawnPending: false,
      sidecarSpawnError: null,
      daemonUpdateDisconnectedAt: null,
      sidecarRunLog: null,
      sidecarRunLogPending: false,
      sidecarRunLogError: null,
      statusCheckFailure: null,
      connectionGeneration: 0,
      unslothStatus: null,
      unslothPolling: false,
      unslothStopping: false,
      unslothStoppingRepoId: null,
      unslothStopError: null,
      agentMemoryUsage: null,
      agentMemoryUsageFetching: false,
      agentMemoryUsageError: false,
    });
  });

  describe('connectionStatusChanged', () => {
    const sidecarTransport: BackendTransportInfo = {
      mode: 'sidecar-uds',
      target: '/tmp/intentd.sock',
    };
    const externalTransport: BackendTransportInfo = {
      mode: 'external-uds',
      target: '/tmp/intentd.sock',
      daemonVersion: '0.2.0',
    };

    it('transitions to healthy when connected', () => {
      const state = { ...initialState, health: 'down' as const };
      const next = daemonHealthReducer(state, connectionStatusChanged('connected'));
      expect(next.health).toBe('healthy');
    });

    it('transitions to down when disconnected', () => {
      const state = { ...initialState, health: 'healthy' as const };
      const next = daemonHealthReducer(state, connectionStatusChanged('disconnected'));
      expect(next.health).toBe('down');
    });

    it('transitions to down when connecting', () => {
      const state = { ...initialState, health: 'healthy' as const };
      const next = daemonHealthReducer(state, connectionStatusChanged('connecting'));
      expect(next.health).toBe('down');
    });

    it('stores transport at the top level when connected', () => {
      const next = daemonHealthReducer(
        initialState,
        connectionStatusChanged('connected', externalTransport),
      );
      expect(next.transport).toEqual(externalTransport);
    });

    it('clears locality reported by a different transport when switching to local UDS', () => {
      const state = {
        ...initialState,
        transport: { mode: 'external-ws', target: 'wss://remote.example' } as const,
        hostLocality: 'remote' as const,
      };

      const next = daemonHealthReducer(
        state,
        connectionStatusChanged('connected', sidecarTransport),
      );

      expect(next.transport).toEqual(sidecarTransport);
      expect(next.hostLocality).toBeNull();
    });

    it('clears stale stats when connecting to a different daemon (transport switch)', () => {
      // Stats (incl. version) polled from the previous daemon must not
      // survive a switch — the selector would compare the OLD daemon's
      // version against the NEW transport's pin until the next poll.
      const state = {
        ...initialState,
        health: 'down' as const,
        transport: {
          mode: 'external-ws',
          target: 'wss://remote.example',
          pinnedVersion: '2.0.0',
        } as const,
        stats: {
          clients: 1,
          agents: 0,
          listenMode: 'ws',
          os: 'linux',
          arch: 'x64',
          version: '1.0.0',
        },
        lastUpdated: '2026-08-14T00:00:00.000Z',
      };

      const next = daemonHealthReducer(
        state,
        connectionStatusChanged('connected', { ...sidecarTransport, pinnedVersion: '2.0.0' }),
      );

      expect(next.stats).toBeNull();
      expect(next.lastUpdated).toBeNull();
    });

    it('preserves stats when reconnecting to the same daemon (no transport change)', () => {
      const stats = {
        clients: 1,
        agents: 0,
        listenMode: 'uds',
        os: 'macos',
        arch: 'aarch64',
        version: '1.0.0',
      };
      const state = {
        ...initialState,
        health: 'down' as const,
        transport: sidecarTransport,
        stats,
        lastUpdated: '2026-08-14T00:00:00.000Z',
      };

      const next = daemonHealthReducer(
        state,
        connectionStatusChanged('connected', { ...sidecarTransport }),
      );

      expect(next.stats).toEqual({ ...stats, transport: sidecarTransport });
      expect(next.lastUpdated).toBe('2026-08-14T00:00:00.000Z');
    });

    it('preserves forced locality when reconnecting to the same transport', () => {
      const state = {
        ...initialState,
        transport: sidecarTransport,
        hostLocality: 'remote' as const,
      };

      const next = daemonHealthReducer(
        state,
        connectionStatusChanged('connected', { ...sidecarTransport }),
      );

      expect(next.hostLocality).toBe('remote');
    });

    it('preserves last-known transport across a disconnect without transport info', () => {
      const state = { ...initialState, health: 'healthy' as const, transport: sidecarTransport };
      const next = daemonHealthReducer(state, connectionStatusChanged('disconnected'));
      expect(next.transport).toEqual(sidecarTransport);
    });

    it('updates transport on a disconnect that carries transport info', () => {
      const state = { ...initialState, transport: sidecarTransport };
      const next = daemonHealthReducer(
        state,
        connectionStatusChanged('disconnected', externalTransport),
      );
      expect(next.transport).toEqual(externalTransport);
    });

    it('stores reconnectAttempts from disconnect/connecting extras (#1750)', () => {
      const down = daemonHealthReducer(
        initialState,
        connectionStatusChanged('disconnected', undefined, { reconnectAttempts: 3 }),
      );
      expect(down.reconnectAttempts).toBe(3);

      const connecting = daemonHealthReducer(
        down,
        connectionStatusChanged('connecting', undefined, { reconnectAttempts: 4 }),
      );
      expect(connecting.reconnectAttempts).toBe(4);
    });

    it('preserves reconnectAttempts on a disconnect without the extra', () => {
      const state = { ...initialState, reconnectAttempts: 5 };
      const next = daemonHealthReducer(state, connectionStatusChanged('disconnected'));
      expect(next.reconnectAttempts).toBe(5);
    });

    it('resets reconnectAttempts on a successful connect', () => {
      const state = { ...initialState, reconnectAttempts: 14 };
      const next = daemonHealthReducer(state, connectionStatusChanged('connected'));
      expect(next.reconnectAttempts).toBe(0);
    });

    // Multiplayer guest caps: main reports a 503-refused connect as
    // `connectionLimited`; the posture holds across retries until main
    // reports otherwise, and a successful connect clears it.
    it('tracks connectionLimited from the status extras and clears it on connect', () => {
      const limited = daemonHealthReducer(
        initialState,
        connectionStatusChanged('disconnected', undefined, { connectionLimited: true }),
      );
      expect(limited.connectionLimited).toBe(true);

      const retrying = daemonHealthReducer(
        limited,
        connectionStatusChanged('connecting', undefined, { reconnectAttempts: 1 }),
      );
      expect(retrying.connectionLimited).toBe(true);

      const otherFailure = daemonHealthReducer(
        retrying,
        connectionStatusChanged('disconnected', undefined, { connectionLimited: false }),
      );
      expect(otherFailure.connectionLimited).toBe(false);

      const connected = daemonHealthReducer(limited, connectionStatusChanged('connected'));
      expect(connected.connectionLimited).toBe(false);
    });

    // intent-hq/intent#10525: the app-managed intentd was spawned but has not
    // answered yet; the overlay says it is starting instead of "Cannot connect".
    it('tracks sidecarStarting from the status extras and clears it on connect', () => {
      const launching = daemonHealthReducer(
        initialState,
        connectionStatusChanged('disconnected', undefined, { sidecarStarting: true }),
      );
      expect(launching.sidecarStarting).toBe(true);

      const unscoped = daemonHealthReducer(launching, connectionStatusChanged('connecting'));
      expect(unscoped.sidecarStarting).toBe(true);

      const exited = daemonHealthReducer(
        launching,
        connectionStatusChanged('disconnected', undefined, { sidecarStarting: false }),
      );
      expect(exited.sidecarStarting).toBe(false);

      const connected = daemonHealthReducer(launching, connectionStatusChanged('connected'));
      expect(connected.sidecarStarting).toBe(false);
    });

    it('tracks the connection-limit retry wait alongside the posture', () => {
      const limited = daemonHealthReducer(
        initialState,
        connectionStatusChanged('disconnected', undefined, {
          connectionLimited: true,
          connectionLimitRetryAfterMs: 45_000,
        }),
      );
      expect(limited.connectionLimitRetryAfterMs).toBe(45_000);

      // A retry broadcast without the field keeps the last known wait.
      const retrying = daemonHealthReducer(
        limited,
        connectionStatusChanged('connecting', undefined, { reconnectAttempts: 1 }),
      );
      expect(retrying.connectionLimitRetryAfterMs).toBe(45_000);

      // A refreshed refusal replaces it.
      const refreshed = daemonHealthReducer(
        retrying,
        connectionStatusChanged('disconnected', undefined, {
          connectionLimited: true,
          connectionLimitRetryAfterMs: 120_000,
        }),
      );
      expect(refreshed.connectionLimitRetryAfterMs).toBe(120_000);

      // A failure of another kind drops it with the posture.
      const otherFailure = daemonHealthReducer(
        refreshed,
        connectionStatusChanged('disconnected', undefined, { connectionLimited: false }),
      );
      expect(otherFailure.connectionLimitRetryAfterMs).toBeNull();

      const connected = daemonHealthReducer(refreshed, connectionStatusChanged('connected'));
      expect(connected.connectionLimitRetryAfterMs).toBeNull();
    });

    it('latches sidecarGaveUp + reason on a give-up disconnect', () => {
      const state = { ...initialState, health: 'healthy' as const, transport: sidecarTransport };
      const next = daemonHealthReducer(
        state,
        connectionStatusChanged('disconnected', undefined, {
          sidecarGaveUp: true,
          reason: 'restart limit reached',
        }),
      );
      expect(next.sidecarGaveUp).toBe(true);
      expect(next.sidecarGaveUpReason).toBe('restart limit reached');
    });

    it('keeps sidecarGaveUp latched on subsequent disconnects without extras', () => {
      const state = {
        ...initialState,
        sidecarGaveUp: true,
        sidecarGaveUpReason: 'restart limit reached',
      };
      const next = daemonHealthReducer(state, connectionStatusChanged('disconnected'));
      expect(next.sidecarGaveUp).toBe(true);
      expect(next.sidecarGaveUpReason).toBe('restart limit reached');
    });

    it('clears sidecarGaveUp state on the next successful connect', () => {
      const state = {
        ...initialState,
        sidecarGaveUp: true,
        sidecarGaveUpReason: 'restart limit reached',
      };
      const next = daemonHealthReducer(state, connectionStatusChanged('connected'));
      expect(next.sidecarGaveUp).toBe(false);
      expect(next.sidecarGaveUpReason).toBeNull();
    });

    it('clears pending spawn state on connect (spawn succeeded → reconnected)', () => {
      const state = {
        ...initialState,
        sidecarSpawnPending: true,
        sidecarSpawnError: 'earlier failure',
      };
      const next = daemonHealthReducer(state, connectionStatusChanged('connected'));
      expect(next.sidecarSpawnPending).toBe(false);
      expect(next.sidecarSpawnError).toBeNull();
    });

    it('clears pending spawn when the spawned sidecar crash-loops to give-up', () => {
      const state = { ...initialState, sidecarSpawnPending: true };
      const next = daemonHealthReducer(
        state,
        connectionStatusChanged('disconnected', undefined, {
          sidecarGaveUp: true,
          reason: 'restart limit reached',
        }),
      );
      expect(next.sidecarSpawnPending).toBe(false);
      expect(next.sidecarGaveUp).toBe(true);
    });

    it('preserves pending spawn on an ordinary disconnect without a give-up', () => {
      const state = { ...initialState, sidecarSpawnPending: true };
      const next = daemonHealthReducer(state, connectionStatusChanged('disconnected'));
      expect(next.sidecarSpawnPending).toBe(true);
    });

    it('latches sidecarStartupFailed + reason on a startup-failure disconnect', () => {
      const state = { ...initialState, transport: sidecarTransport };
      const next = daemonHealthReducer(
        state,
        connectionStatusChanged('disconnected', undefined, {
          sidecarStartupFailed: true,
          reason: 'intentd binary not found',
        }),
      );
      expect(next.sidecarStartupFailed).toBe(true);
      expect(next.sidecarStartupFailedReason).toBe('intentd binary not found');
    });

    it('keeps sidecarStartupFailed latched on subsequent disconnects without extras', () => {
      const state = {
        ...initialState,
        sidecarStartupFailed: true,
        sidecarStartupFailedReason: 'intentd binary not found',
      };
      const next = daemonHealthReducer(state, connectionStatusChanged('disconnected'));
      expect(next.sidecarStartupFailed).toBe(true);
      expect(next.sidecarStartupFailedReason).toBe('intentd binary not found');
    });

    it('clears sidecarStartupFailed state on the next successful connect', () => {
      const state = {
        ...initialState,
        sidecarStartupFailed: true,
        sidecarStartupFailedReason: 'intentd binary not found',
      };
      const next = daemonHealthReducer(state, connectionStatusChanged('connected'));
      expect(next.sidecarStartupFailed).toBe(false);
      expect(next.sidecarStartupFailedReason).toBeNull();
    });

    it('clears pending spawn when the spawn could not happen at all (startup failure)', () => {
      const state = { ...initialState, sidecarSpawnPending: true };
      const next = daemonHealthReducer(
        state,
        connectionStatusChanged('disconnected', undefined, {
          sidecarStartupFailed: true,
          reason: 'intentd binary not found',
        }),
      );
      expect(next.sidecarSpawnPending).toBe(false);
      expect(next.sidecarStartupFailed).toBe(true);
    });

    it('latches hasEverConnected on the first successful connect', () => {
      expect(initialState.hasEverConnected).toBe(false);
      const next = daemonHealthReducer(initialState, connectionStatusChanged('connected'));
      expect(next.hasEverConnected).toBe(true);
    });

    it('keeps hasEverConnected latched for the session across later disconnects', () => {
      const connected = daemonHealthReducer(initialState, connectionStatusChanged('connected'));
      const next = daemonHealthReducer(connected, connectionStatusChanged('disconnected'));
      expect(next.hasEverConnected).toBe(true);
    });

    it('does not set hasEverConnected on disconnect or connecting statuses', () => {
      const afterDisconnect = daemonHealthReducer(
        initialState,
        connectionStatusChanged('disconnected'),
      );
      expect(afterDisconnect.hasEverConnected).toBe(false);
      const afterConnecting = daemonHealthReducer(
        initialState,
        connectionStatusChanged('connecting'),
      );
      expect(afterConnecting.hasEverConnected).toBe(false);
    });

    describe('daemonUpdateDisconnectedAt', () => {
      const t0 = new Date('2026-09-04T10:00:00.000Z').getTime();

      it('stores the drop time main stamped on an update-caused disconnect', () => {
        const state = { ...initialState, health: 'healthy' as const };
        const next = daemonHealthReducer(
          state,
          connectionStatusChanged('disconnected', undefined, { daemonUpdateDisconnectedAt: t0 }),
        );
        expect(next.daemonUpdateDisconnectedAt).toBe(t0);
        expect(next.health).toBe('down');
      });

      it('stores the time on a flagged connecting status too', () => {
        const next = daemonHealthReducer(
          initialState,
          connectionStatusChanged('connecting', undefined, { daemonUpdateDisconnectedAt: t0 }),
        );
        expect(next.daemonUpdateDisconnectedAt).toBe(t0);
      });

      it('mirrors the value main repeats across later pushes for the same restart', () => {
        const first = daemonHealthReducer(
          initialState,
          connectionStatusChanged('disconnected', undefined, { daemonUpdateDisconnectedAt: t0 }),
        );
        const second = daemonHealthReducer(
          first,
          connectionStatusChanged('connecting', undefined, {
            daemonUpdateDisconnectedAt: t0,
            reconnectAttempts: 2,
          }),
        );
        const third = daemonHealthReducer(
          second,
          connectionStatusChanged('disconnected', undefined, { daemonUpdateDisconnectedAt: t0 }),
        );
        expect(second.daemonUpdateDisconnectedAt).toBe(t0);
        expect(third.daemonUpdateDisconnectedAt).toBe(t0);
      });

      it('clears the time on a successful connect', () => {
        const state = { ...initialState, daemonUpdateDisconnectedAt: t0 };
        const next = daemonHealthReducer(state, connectionStatusChanged('connected'));
        expect(next.daemonUpdateDisconnectedAt).toBeNull();
      });

      it('leaves the time untouched on a disconnect without the marker', () => {
        const unflagged = daemonHealthReducer(
          initialState,
          connectionStatusChanged('disconnected'),
        );
        expect(unflagged.daemonUpdateDisconnectedAt).toBeNull();

        const state = { ...initialState, daemonUpdateDisconnectedAt: t0 };
        const next = daemonHealthReducer(
          state,
          connectionStatusChanged('disconnected', undefined, { reconnectAttempts: 1 }),
        );
        expect(next.daemonUpdateDisconnectedAt).toBe(t0);
      });

      it('stores a fresh time for a new update after a reconnect cleared the previous one', () => {
        const first = daemonHealthReducer(
          initialState,
          connectionStatusChanged('disconnected', undefined, { daemonUpdateDisconnectedAt: t0 }),
        );
        const reconnected = daemonHealthReducer(first, connectionStatusChanged('connected'));
        expect(reconnected.daemonUpdateDisconnectedAt).toBeNull();

        const again = daemonHealthReducer(
          reconnected,
          connectionStatusChanged('disconnected', undefined, {
            daemonUpdateDisconnectedAt: t0 + 60_000,
          }),
        );
        expect(again.daemonUpdateDisconnectedAt).toBe(t0 + 60_000);
      });
    });
  });

  describe('spawnSidecarRequested / spawnSidecarFailed', () => {
    it('marks the spawn pending and clears a previous error on request', () => {
      const state = { ...initialState, sidecarSpawnError: 'intentd binary not found' };
      const next = daemonHealthReducer(state, spawnSidecarRequested());
      expect(next.sidecarSpawnPending).toBe(true);
      expect(next.sidecarSpawnError).toBeNull();
    });

    it('clears pending and stores the error on failure', () => {
      const state = { ...initialState, sidecarSpawnPending: true };
      const next = daemonHealthReducer(state, spawnSidecarFailed('intentd binary not found'));
      expect(next.sidecarSpawnPending).toBe(false);
      expect(next.sidecarSpawnError).toBe('intentd binary not found');
    });
  });

  describe('openLocalAndSpawnRequested / openLocalAndSpawnSucceeded', () => {
    it('marks the spawn pending and clears a previous error on request', () => {
      const state = { ...initialState, sidecarSpawnError: 'intentd binary not found' };
      const next = daemonHealthReducer(state, openLocalAndSpawnRequested());
      expect(next.sidecarSpawnPending).toBe(true);
      expect(next.sidecarSpawnError).toBeNull();
    });

    it('clears pending on success — this window keeps its dead backend, so no connected status ever resets it', () => {
      const state = { ...initialState, sidecarSpawnPending: true };
      const next = daemonHealthReducer(state, openLocalAndSpawnSucceeded());
      expect(next.sidecarSpawnPending).toBe(false);
    });
  });

  describe('fetchSidecarRunLog actions', () => {
    const runLog: SidecarRunLog = {
      available: true,
      startedAt: '2026-07-26T00:00:00.000Z',
      endedAt: '2026-07-26T00:00:05.000Z',
      exitCode: 1,
      signal: null,
      spawnError: null,
      lines: ['intentd starting', 'error: bind failed'],
    };

    it('marks the fetch pending and clears a previous error on request', () => {
      const state = { ...initialState, sidecarRunLogError: 'earlier failure' };
      const next = daemonHealthReducer(state, fetchSidecarRunLogRequested());
      expect(next.sidecarRunLogPending).toBe(true);
      expect(next.sidecarRunLogError).toBeNull();
    });

    it('stores the payload and clears pending on success', () => {
      const state = { ...initialState, sidecarRunLogPending: true };
      const next = daemonHealthReducer(state, fetchSidecarRunLogSucceeded(runLog));
      expect(next.sidecarRunLogPending).toBe(false);
      expect(next.sidecarRunLog).toEqual(runLog);
    });

    it('clears pending and stores the error on failure', () => {
      const state = { ...initialState, sidecarRunLogPending: true };
      const next = daemonHealthReducer(state, fetchSidecarRunLogFailed('bridge unavailable'));
      expect(next.sidecarRunLogPending).toBe(false);
      expect(next.sidecarRunLogError).toBe('bridge unavailable');
    });

    it('drops the fetched run log on the next successful connect', () => {
      const state = {
        ...initialState,
        sidecarRunLog: runLog,
        sidecarRunLogPending: true,
        sidecarRunLogError: 'earlier failure',
      };
      const next = daemonHealthReducer(state, connectionStatusChanged('connected'));
      expect(next.sidecarRunLog).toBeNull();
      expect(next.sidecarRunLogPending).toBe(false);
      expect(next.sidecarRunLogError).toBeNull();
    });

    it('ignores a late success when no fetch is pending (connect reset cancels it)', () => {
      // Connect cleared the log and pending flag; the in-flight fetch then
      // resolves late — it must not re-populate the stale log.
      const state = { ...initialState, sidecarRunLogPending: false };
      const next = daemonHealthReducer(state, fetchSidecarRunLogSucceeded(runLog));
      expect(next).toBe(state);
      expect(next.sidecarRunLog).toBeNull();
    });

    it('ignores a late failure when no fetch is pending', () => {
      const state = { ...initialState, sidecarRunLogPending: false };
      const next = daemonHealthReducer(state, fetchSidecarRunLogFailed('bridge unavailable'));
      expect(next).toBe(state);
      expect(next.sidecarRunLogError).toBeNull();
    });
  });

  describe('heartbeatFailed', () => {
    it('transitions to degraded', () => {
      const state = { ...initialState, health: 'healthy' as const };
      const next = daemonHealthReducer(state, heartbeatFailed());
      expect(next.health).toBe('degraded');
    });
  });

  describe('pollSystemStatus', () => {
    it('sets polling to true', () => {
      const state = { ...initialState, polling: false };
      const next = daemonHealthReducer(state, pollSystemStatus());
      expect(next.polling).toBe(true);
    });
  });

  describe('systemStatusSuccess', () => {
    it('populates stats from a full payload', () => {
      const payload: SystemStatusWirePayload = {
        running: true,
        listenMode: 'uds',
        transports: ['uds'],
        port: null,
        clients: 3,
        agents: 2,
        maxAgents: 8,
        version: '0.1.0',
        buildCommit: '0123456789abcdef',
        uptimeSeconds: 120,
        cpuPercent: 12.34,
        hostCpuPercent: 74.5,
        loadAverage: { one: 1.42, five: 1.18, fifteen: 0.95 },
        memoryBytes: 104857600,
        workspacesDiskAvailableBytes: 453316378624,
        workspacesDiskTotalBytes: 1099511627776,
        childProcesses: 9,
        childMemoryBytes: 3650000000,
        childMemoryPeakBytes: 6970000000,
        agentMemoryBytes: 3221225472,
        agentProcessCount: 2,
        fingerprint: 'abc123',
        hostname: 'studio.local',
        protocolVersion: CURRENT_PROTOCOL_VERSION,
        host: {
          os: 'macos',
          arch: 'aarch64',
          hasDisplay: true,
          locality: 'local',
        },
      };
      const state = { ...initialState, polling: true };
      const receivedAt = '2026-07-30T20:00:00.000Z';
      const next = daemonHealthReducer(state, systemStatusSuccess(payload, receivedAt, 0));

      expect(next.polling).toBe(false);
      expect(next.stats).toEqual({
        clients: 3,
        agents: 2,
        maxAgents: 8,
        listenMode: 'uds',
        port: null,
        version: '0.1.0',
        buildCommit: '0123456789abcdef',
        protocolVersion: CURRENT_PROTOCOL_VERSION,
        protocolVersionText: CURRENT_PROTOCOL_VERSION,
        uptimeSeconds: 120,
        cpuPercent: 12.34,
        hostCpuPercent: 74.5,
        loadAverage: { one: 1.42, five: 1.18, fifteen: 0.95 },
        memoryBytes: 104857600,
        workspacesDiskAvailableBytes: 453316378624,
        workspacesDiskTotalBytes: 1099511627776,
        hostname: 'studio.local',
        childProcesses: 9,
        childMemoryBytes: 3650000000,
        childMemoryPeakBytes: 6970000000,
        agentMemoryBytes: 3221225472,
        agentProcessCount: 2,
        os: 'macos',
        arch: 'aarch64',
        transport: undefined,
      });
      expect(next.lastUpdated).toBe(receivedAt);
      expect(next.hostLocality).toBe('local');
    });

    it('copies remoteLinks when present and leaves it absent for an older daemon', () => {
      const poll = (extra: Partial<SystemStatusWirePayload>) =>
        daemonHealthReducer(
          { ...initialState, polling: true },
          systemStatusSuccess(
            { ...collaboratorSystemStatusProjection, ...extra } as SystemStatusWirePayload,
            '2026-11-03T07:00:00.000Z',
            0,
          ),
        ).stats;
      expect(poll({ remoteLinks: { backends: 1, machines: 2 } })?.remoteLinks).toEqual({
        backends: 1,
        machines: 2,
      });
      expect(poll({})?.remoteLinks).toBeUndefined();
    });

    it('copies valid hostCpuPercent and drops absent or malformed values', () => {
      const poll = (extra: Record<string, unknown>) =>
        daemonHealthReducer(
          { ...initialState, polling: true },
          systemStatusSuccess(
            { ...collaboratorSystemStatusProjection, ...extra } as SystemStatusWirePayload,
            '2026-12-30T09:30:00.000Z',
            0,
          ),
        ).stats;
      expect(poll({ hostCpuPercent: 0 })?.hostCpuPercent).toBe(0);
      expect(Object.is(poll({ hostCpuPercent: -0 })?.hostCpuPercent, 0)).toBe(true);
      expect(poll({ hostCpuPercent: 64.5 })?.hostCpuPercent).toBe(64.5);
      expect(poll({ hostCpuPercent: 100 })?.hostCpuPercent).toBe(100);
      expect(poll({})?.hostCpuPercent).toBeUndefined();
      expect(poll({ hostCpuPercent: null })?.hostCpuPercent).toBeUndefined();
      expect(poll({ hostCpuPercent: -0.1 })?.hostCpuPercent).toBeUndefined();
      expect(poll({ hostCpuPercent: 100.1 })?.hostCpuPercent).toBeUndefined();
      expect(poll({ hostCpuPercent: Number.NaN })?.hostCpuPercent).toBeUndefined();
      expect(poll({ hostCpuPercent: Number.POSITIVE_INFINITY })?.hostCpuPercent).toBeUndefined();
    });

    it('copies valid loadAverage and drops absent or malformed values', () => {
      const poll = (extra: Record<string, unknown>) =>
        daemonHealthReducer(
          { ...initialState, polling: true },
          systemStatusSuccess(
            { ...collaboratorSystemStatusProjection, ...extra } as SystemStatusWirePayload,
            '2026-12-07T06:00:00.000Z',
            0,
          ),
        ).stats;
      expect(poll({ loadAverage: { one: 0, five: 1.5, fifteen: 2.25 } })?.loadAverage).toEqual({
        one: 0,
        five: 1.5,
        fifteen: 2.25,
      });
      expect(poll({})?.loadAverage).toBeUndefined();
      expect(poll({ loadAverage: null })?.loadAverage).toBeUndefined();
      expect(
        poll({ loadAverage: { one: -0.1, five: 1, fifteen: 1 } })?.loadAverage,
      ).toBeUndefined();
      expect(
        poll({ loadAverage: { one: Number.NaN, five: 1, fifteen: 1 } })?.loadAverage,
      ).toBeUndefined();
      expect(
        poll({ loadAverage: { one: 1, five: Number.POSITIVE_INFINITY, fifteen: 1 } })?.loadAverage,
      ).toBeUndefined();
      expect(poll({ loadAverage: { one: 1, five: 1 } })?.loadAverage).toBeUndefined();
    });

    it('parses protocolVersion once, keeping only the wire text of a malformed one', () => {
      const poll = (protocolVersion: unknown) =>
        daemonHealthReducer(
          { ...initialState, polling: true },
          systemStatusSuccess(
            {
              ...collaboratorSystemStatusProjection,
              protocolVersion,
            } as unknown as SystemStatusWirePayload,
            '2026-09-16T13:00:00.000Z',
            0,
          ),
        ).stats;
      expect(poll(' 16.0 ')?.protocolVersion).toBe('16.0');
      // Malformed: no gate can use it, but the status panel still shows the text.
      expect(poll('16-dev')?.protocolVersion).toBeUndefined();
      expect(poll('16-dev')?.protocolVersionText).toBe('16-dev');
      expect(poll(undefined)?.protocolVersion).toBeUndefined();
      expect(poll(undefined)?.protocolVersionText).toBeUndefined();
    });

    it('keeps counts and telemetry absent for the collaborator projection (intentd #1934)', () => {
      // Exactly the guest-safe key set a Collaborator caller receives — the
      // typed literal lives in a check-covered module so a re-required wire
      // field fails `pnpm run check`, not only this runtime test.
      const payload = collaboratorSystemStatusProjection;
      // COLLABORATOR_STATUS_FIELDS / COLLABORATOR_STATUS_HOST_FIELDS, including intent#6788.
      expect(Object.keys(payload).sort()).toEqual(
        [
          'running',
          'listenMode',
          'port',
          'version',
          'buildCommit',
          'protocolVersion',
          'fingerprint',
          'localIps',
          'tcAddress',
          'hostname',
          'prettyHostname',
          'collaborationName',
          'host',
        ].sort(),
      );
      expect(Object.keys(payload.host).sort()).toEqual(
        ['os', 'arch', 'locality', 'deviceKind', 'hardwareModel'].sort(),
      );
      expect(payload).not.toHaveProperty('transports');
      expect(payload).not.toHaveProperty('clients');
      expect(payload).not.toHaveProperty('agents');
      expect(payload).not.toHaveProperty('maxAgents');
      expect(payload.host).not.toHaveProperty('hasDisplay');
      const state = { ...initialState, polling: true };
      const receivedAt = '2026-09-16T13:00:00.000Z';
      const next = daemonHealthReducer(state, systemStatusSuccess(payload, receivedAt, 0));

      expect(next.polling).toBe(false);
      expect(next.stats).toEqual({
        listenMode: payload.listenMode,
        port: payload.port,
        version: payload.version,
        buildCommit: payload.buildCommit,
        protocolVersion: payload.protocolVersion,
        protocolVersionText: payload.protocolVersion,
        hostname: payload.hostname,
        os: payload.host.os,
        arch: payload.host.arch,
      });
      expect(next.stats?.clients).toBeUndefined();
      expect(next.stats?.agents).toBeUndefined();
      expect(next.stats?.maxAgents).toBeUndefined();
      expect(next.stats?.uptimeSeconds).toBeUndefined();
      expect(next.stats?.cpuPercent).toBeUndefined();
      expect(next.stats?.hostCpuPercent).toBeUndefined();
      expect(next.stats?.loadAverage).toBeUndefined();
      expect(next.stats?.memoryBytes).toBeUndefined();
      expect(next.stats?.workspacesDiskAvailableBytes).toBeUndefined();
      expect(next.stats?.workspacesDiskTotalBytes).toBeUndefined();
      // Nothing numeric was coerced from a missing field.
      for (const value of Object.values(next.stats ?? {})) {
        expect(Number.isNaN(value)).toBe(false);
      }
      expect(next.lastUpdated).toBe(receivedAt);
      expect(next.hostLocality).toBe('remote');
    });

    it('treats new fields as optional (graceful degradation)', () => {
      const payload: SystemStatusWirePayload = {
        running: true,
        listenMode: 'tcp',
        transports: ['tcp'],
        port: 9000,
        clients: 1,
        agents: 0,
        // maxAgents, version, uptimeSeconds, cpuPercent, memoryBytes,
        // workspacesDisk* missing (older daemon)
        fingerprint: null,
        protocolVersion: CURRENT_PROTOCOL_VERSION,
        host: {
          os: 'linux',
          arch: 'x86_64',
          hasDisplay: false,
          locality: 'remote',
        },
      };
      const state = { ...initialState, polling: true };
      const next = daemonHealthReducer(
        state,
        systemStatusSuccess(payload, '2026-07-30T20:00:01.000Z', 0),
      );

      expect(next.polling).toBe(false);
      expect(next.stats).toEqual({
        clients: 1,
        agents: 0,
        maxAgents: undefined,
        listenMode: 'tcp',
        port: 9000,
        version: undefined,
        buildCommit: undefined,
        protocolVersion: CURRENT_PROTOCOL_VERSION,
        protocolVersionText: CURRENT_PROTOCOL_VERSION,
        uptimeSeconds: undefined,
        cpuPercent: undefined,
        memoryBytes: undefined,
        workspacesDiskAvailableBytes: undefined,
        workspacesDiskTotalBytes: undefined,
        hostname: undefined,
        os: 'linux',
        arch: 'x86_64',
        transport: undefined,
      });
      expect(next.hostLocality).toBe('remote');
    });

    it('preserves the last-known hostLocality when the payload omits it (older daemon)', () => {
      const payload = {
        running: true,
        listenMode: 'uds',
        transports: ['uds'],
        clients: 1,
        agents: 0,
        protocolVersion: CURRENT_PROTOCOL_VERSION,
        host: { os: 'macos', arch: 'aarch64', hasDisplay: true },
      } as unknown as SystemStatusWirePayload;
      const state = { ...initialState, hostLocality: 'local' as const };
      const next = daemonHealthReducer(
        state,
        systemStatusSuccess(payload, '2026-07-30T20:00:02.000Z', 0),
      );

      expect(next.hostLocality).toBe('local');
    });

    it('falls back to the top-level transport when stats are built for the first time (#1963)', () => {
      const bootTransport: BackendTransportInfo = {
        mode: 'sidecar-uds',
        target: '/tmp/intentd.sock',
      };
      // Boot ordering: the connect event lands while stats are still null, so
      // the transport only exists at the top level of the slice.
      const connected = daemonHealthReducer(
        initialState,
        connectionStatusChanged('connected', bootTransport),
      );
      expect(connected.stats).toBeNull();
      expect(connected.transport).toEqual(bootTransport);

      const payload: SystemStatusWirePayload = {
        running: true,
        listenMode: 'uds',
        transports: ['uds'],
        port: null,
        clients: 1,
        agents: 0,
        maxAgents: 8,
        version: '0.1.0',
        uptimeSeconds: 5,
        cpuPercent: 1.0,
        memoryBytes: 1024,
        fingerprint: 'abc123',
        protocolVersion: CURRENT_PROTOCOL_VERSION,
        host: {
          os: 'macos',
          arch: 'aarch64',
          hasDisplay: true,
          locality: 'local',
        },
      };
      const next = daemonHealthReducer(
        connected,
        systemStatusSuccess(payload, '2026-08-11T00:00:00.000Z', connected.connectionGeneration),
      );

      expect(next.stats?.transport).toEqual(bootTransport);
    });
  });

  describe('connection generation (#4439)', () => {
    const payload: SystemStatusWirePayload = {
      running: true,
      listenMode: 'uds',
      transports: ['uds'],
      port: null,
      clients: 1,
      agents: 0,
      protocolVersion: CURRENT_PROTOCOL_VERSION,
      host: { os: 'macos', arch: 'aarch64', hasDisplay: true, locality: 'local' },
    };
    const failure = { kind: 'timeout' as const, failedAt: '2026-09-05T10:00:00.000Z' };
    const uds: BackendTransportInfo = { mode: 'external-uds', target: '/tmp/intentd.sock' };
    // Remote WebSocket as main reports it: `external-ws` with the sanitized URL
    // (userinfo and query already stripped by formatTransportInfo).
    const remoteWs: BackendTransportInfo = {
      mode: 'external-ws',
      target: 'ws://127.0.0.1:5181/ws',
    };

    it('starts a new generation on every connection lifecycle change', () => {
      const a = daemonHealthReducer(initialState, connectionStatusChanged('connected', uds));
      const down = daemonHealthReducer(a, connectionStatusChanged('disconnected'));
      const connecting = daemonHealthReducer(down, connectionStatusChanged('connecting'));
      const b = daemonHealthReducer(connecting, connectionStatusChanged('connected', uds));
      const switched = daemonHealthReducer(b, connectionStatusChanged('connected', remoteWs));
      expect(switched.transport).toEqual(remoteWs);
      expect([a, down, connecting, b, switched].map((s) => s.connectionGeneration)).toEqual([
        1, 2, 3, 4, 5,
      ]);
    });

    it('a repeated connected notification for the same connection is metadata, not a new lifecycle', () => {
      const a = daemonHealthReducer(initialState, connectionStatusChanged('connected', uds));
      const polling = daemonHealthReducer(a, pollSystemStatus());
      const repeat = daemonHealthReducer(
        polling,
        connectionStatusChanged('connected', { ...uds, updateSupported: true }),
      );
      expect(repeat.connectionGeneration).toBe(a.connectionGeneration);
      expect(repeat.polling).toBe(true);
      expect(repeat.transport).toEqual({ ...uds, updateSupported: true });

      const applied = daemonHealthReducer(
        repeat,
        systemStatusSuccess(payload, '2026-09-05T10:00:10.000Z', a.connectionGeneration),
      );
      expect(applied.polling).toBe(false);
      expect(applied.stats?.clients).toBe(1);
      expect(applied.lastUpdated).toBe('2026-09-05T10:00:10.000Z');
    });

    it('a same-connection metadata refresh keeps degraded health and its failure context', () => {
      const a = daemonHealthReducer(initialState, connectionStatusChanged('connected', uds));
      const degraded = daemonHealthReducer(a, systemStatusFailure(failure, a.connectionGeneration));
      expect(degraded.health).toBe('degraded');

      const refreshed = daemonHealthReducer(
        degraded,
        connectionStatusChanged('connected', { ...uds, updateSupported: true }),
      );
      expect(refreshed.health).toBe('degraded');
      expect(refreshed.statusCheckFailure).toBe(degraded.statusCheckFailure);
      expect(refreshed.lastUpdated).toBe(degraded.lastUpdated);
      expect(refreshed.connectionGeneration).toBe(a.connectionGeneration);
      expect(refreshed.transport).toEqual({ ...uds, updateSupported: true });

      const again = daemonHealthReducer(
        refreshed,
        systemStatusFailure(
          { ...failure, failedAt: '2026-09-05T10:00:10.000Z' },
          a.connectionGeneration,
        ),
      );
      expect(again.health).toBe('degraded');
      expect(again.statusCheckFailure?.consecutiveFailures).toBe(2);

      const recovered = daemonHealthReducer(
        again,
        systemStatusSuccess(payload, '2026-09-05T10:00:20.000Z', a.connectionGeneration),
      );
      expect(recovered.health).toBe('healthy');
      expect(recovered.statusCheckFailure).toBeNull();

      const reconnected = daemonHealthReducer(
        daemonHealthReducer(again, connectionStatusChanged('disconnected')),
        connectionStatusChanged('connected', uds),
      );
      expect(reconnected.health).toBe('healthy');
      expect(reconnected.statusCheckFailure).toBeNull();
      expect(reconnected.connectionGeneration).toBe(a.connectionGeneration + 2);
    });

    it('a lifecycle change invalidates the in-flight poll flag', () => {
      const polling = daemonHealthReducer(
        { ...initialState, health: 'healthy' as const },
        pollSystemStatus(),
      );
      expect(polling.polling).toBe(true);
      expect(daemonHealthReducer(polling, connectionStatusChanged('disconnected')).polling).toBe(
        false,
      );
      expect(daemonHealthReducer(polling, connectionStatusChanged('connected', uds)).polling).toBe(
        false,
      );
    });

    it('ignores a failure from a previous connection once the new one is healthy', () => {
      const a = daemonHealthReducer(initialState, connectionStatusChanged('connected', uds));
      const down = daemonHealthReducer(a, connectionStatusChanged('disconnected'));
      const b = daemonHealthReducer(down, connectionStatusChanged('connected', uds));
      const polling = daemonHealthReducer(b, pollSystemStatus());

      const next = daemonHealthReducer(
        polling,
        systemStatusFailure(failure, a.connectionGeneration),
      );
      expect(next).toBe(polling);
    });

    it('ignores a success from a previous connection while the new one is down', () => {
      const a = daemonHealthReducer(initialState, connectionStatusChanged('connected', uds));
      const down = daemonHealthReducer(a, connectionStatusChanged('disconnected'));
      const next = daemonHealthReducer(
        down,
        systemStatusSuccess(payload, '2026-09-05T10:00:10.000Z', a.connectionGeneration),
      );
      expect(next).toBe(down);
    });

    it('ignores a success from before a direct transport switch, even after the new connection has fresh stats', () => {
      const a = daemonHealthReducer(initialState, connectionStatusChanged('connected', uds));
      const b = daemonHealthReducer(a, connectionStatusChanged('connected', remoteWs));
      expect(b.stats).toBeNull();

      const staleAfterSwitch = daemonHealthReducer(
        b,
        systemStatusSuccess(
          { ...payload, hostname: 'old-daemon' },
          '2026-09-05T10:00:05.000Z',
          a.connectionGeneration,
        ),
      );
      expect(staleAfterSwitch).toBe(b);

      const fresh = daemonHealthReducer(
        b,
        systemStatusSuccess(
          { ...payload, hostname: 'new-daemon', host: { ...payload.host, locality: 'remote' } },
          '2026-09-05T10:00:06.000Z',
          b.connectionGeneration,
        ),
      );
      const staleAfterFresh = daemonHealthReducer(
        fresh,
        systemStatusSuccess(
          { ...payload, hostname: 'old-daemon' },
          '2026-09-05T10:00:07.000Z',
          a.connectionGeneration,
        ),
      );
      expect(staleAfterFresh).toBe(fresh);
      expect(staleAfterFresh.stats?.hostname).toBe('new-daemon');
      expect(staleAfterFresh.hostLocality).toBe('remote');
      expect(staleAfterFresh.lastUpdated).toBe('2026-09-05T10:00:06.000Z');
    });

    it('ignores a stale failure from before a switch instead of degrading the new connection', () => {
      const a = daemonHealthReducer(initialState, connectionStatusChanged('connected', uds));
      const b = daemonHealthReducer(a, connectionStatusChanged('connected', remoteWs));
      const next = daemonHealthReducer(b, systemStatusFailure(failure, a.connectionGeneration));
      expect(next).toBe(b);
      expect(next.health).toBe('healthy');
      expect(next.statusCheckFailure).toBeNull();
    });

    it('still applies results from the current connection', () => {
      const a = daemonHealthReducer(initialState, connectionStatusChanged('connected', uds));
      const degraded = daemonHealthReducer(a, systemStatusFailure(failure, a.connectionGeneration));
      expect(degraded.health).toBe('degraded');
      const recovered = daemonHealthReducer(
        degraded,
        systemStatusSuccess(payload, '2026-09-05T10:00:10.000Z', a.connectionGeneration),
      );
      expect(recovered.health).toBe('healthy');
      expect(recovered.stats?.clients).toBe(1);
    });
  });

  describe('systemStatusFailure', () => {
    const failure = { kind: 'status-check-failed' as const, failedAt: '2026-09-05T10:00:00.000Z' };
    const laterFailure = { kind: 'timeout' as const, failedAt: '2026-09-05T10:00:10.000Z' };

    it('clears polling flag', () => {
      const state = { ...initialState, health: 'healthy' as const, polling: true };
      const next = daemonHealthReducer(state, systemStatusFailure(failure, 0));
      expect(next.polling).toBe(false);
    });

    it('degrades a healthy connection and records the failure context (#4439)', () => {
      const state = { ...initialState, health: 'healthy' as const, polling: true };
      const next = daemonHealthReducer(state, systemStatusFailure(failure, 0));
      expect(next.health).toBe('degraded');
      expect(next.statusCheckFailure).toEqual({
        kind: 'status-check-failed',
        failedAt: '2026-09-05T10:00:00.000Z',
        consecutiveFailures: 1,
      });
    });

    it('keeps the last-success freshness while degraded', () => {
      const state = {
        ...initialState,
        health: 'healthy' as const,
        lastUpdated: '2026-09-05T09:59:50.000Z',
      };
      const next = daemonHealthReducer(state, systemStatusFailure(failure, 0));
      expect(next.lastUpdated).toBe('2026-09-05T09:59:50.000Z');
    });

    it('refreshes the context and counts consecutive failures while already degraded', () => {
      const degraded = daemonHealthReducer(
        { ...initialState, health: 'healthy' as const },
        systemStatusFailure(failure, 0),
      );
      const next = daemonHealthReducer(degraded, systemStatusFailure(laterFailure, 0));
      expect(next.health).toBe('degraded');
      expect(next.statusCheckFailure).toEqual({
        kind: 'timeout',
        failedAt: '2026-09-05T10:00:10.000Z',
        consecutiveFailures: 2,
      });
    });

    it('records nothing for a same-connection failure while already down', () => {
      const state = { ...initialState, health: 'down' as const, polling: true };
      const next = daemonHealthReducer(state, systemStatusFailure(failure, 0));
      expect(next.health).toBe('down');
      expect(next.statusCheckFailure).toBeNull();
      expect(next.polling).toBe(false);
    });

    it('stores only the serializable category and timing, never the raw error', () => {
      const next = daemonHealthReducer(
        { ...initialState, health: 'healthy' as const },
        systemStatusFailure(failure, 0),
      );
      expect(Object.keys(next.statusCheckFailure ?? {}).sort()).toEqual([
        'consecutiveFailures',
        'failedAt',
        'kind',
      ]);
    });
  });

  describe('degraded → recovery (#4439)', () => {
    const failure = { kind: 'status-check-failed' as const, failedAt: '2026-09-05T10:00:00.000Z' };
    const payload: SystemStatusWirePayload = {
      running: true,
      listenMode: 'uds',
      transports: ['uds'],
      port: null,
      clients: 1,
      agents: 0,
      protocolVersion: CURRENT_PROTOCOL_VERSION,
      host: { os: 'macos', arch: 'aarch64', hasDisplay: true, locality: 'local' },
    };

    it('restores healthy and clears the failure context on the next successful check', () => {
      const degraded = daemonHealthReducer(
        { ...initialState, health: 'healthy' as const },
        systemStatusFailure(failure, 0),
      );
      expect(degraded.health).toBe('degraded');

      const next = daemonHealthReducer(
        degraded,
        systemStatusSuccess(payload, '2026-09-05T10:00:10.000Z', 0),
      );
      expect(next.health).toBe('healthy');
      expect(next.statusCheckFailure).toBeNull();
      expect(next.lastUpdated).toBe('2026-09-05T10:00:10.000Z');
    });

    it('recovers from a heartbeat-triggered degradation too', () => {
      const degraded = daemonHealthReducer(
        { ...initialState, health: 'healthy' as const },
        heartbeatFailed(),
      );
      const next = daemonHealthReducer(
        degraded,
        systemStatusSuccess(payload, '2026-09-05T10:00:10.000Z', 0),
      );
      expect(next.health).toBe('healthy');
    });

    it('does not let a late success override a newer disconnected state', () => {
      const down = daemonHealthReducer(
        { ...initialState, health: 'degraded' as const },
        connectionStatusChanged('disconnected'),
      );
      const next = daemonHealthReducer(
        down,
        systemStatusSuccess(payload, '2026-09-05T10:00:10.000Z', 0),
      );
      expect(next).toBe(down);
      expect(next.health).toBe('down');
    });

    it('does not let a late success override a newer connecting state', () => {
      const connecting = daemonHealthReducer(
        { ...initialState, health: 'degraded' as const },
        connectionStatusChanged('connecting'),
      );
      const next = daemonHealthReducer(
        connecting,
        systemStatusSuccess(payload, '2026-09-05T10:00:10.000Z', 0),
      );
      expect(next).toBe(connecting);
      expect(next.health).toBe('down');
    });

    it('does not revive health from a same-connection success while down', () => {
      const down = daemonHealthReducer(
        { ...initialState, health: 'degraded' as const },
        connectionStatusChanged('disconnected'),
      );
      const next = daemonHealthReducer(
        down,
        systemStatusSuccess(payload, '2026-09-05T10:00:10.000Z', down.connectionGeneration),
      );
      expect(next.health).toBe('down');
    });

    it('keeps the failure context across a disconnect and clears it on reconnect', () => {
      const degraded = daemonHealthReducer(
        { ...initialState, health: 'healthy' as const },
        systemStatusFailure(failure, 0),
      );
      const down = daemonHealthReducer(degraded, connectionStatusChanged('disconnected'));
      expect(down.statusCheckFailure).not.toBeNull();

      const reconnected = daemonHealthReducer(down, connectionStatusChanged('connected'));
      expect(reconnected.health).toBe('healthy');
      expect(reconnected.statusCheckFailure).toBeNull();
    });
  });

  describe('unsloth status', () => {
    const runningStatus: UnslothStatusWirePayload = {
      running: true,
      repoId: 'unsloth/Qwen3-4B-GGUF',
      port: 52415,
      pid: 12345,
      uptimeSecs: 42,
      phase: 'ready',
      cpuPercent: 250.5,
      memoryBytes: 4294967296,
      attachedAgentCount: 2,
    };

    it('pollUnslothStatus sets the unslothPolling flag', () => {
      const next = daemonHealthReducer(initialState, pollUnslothStatus());
      expect(next.unslothPolling).toBe(true);
    });

    it('unslothStatusSuccess stores the running wire payload as-is', () => {
      const state = { ...initialState, unslothPolling: true };
      const next = daemonHealthReducer(state, unslothStatusSuccess(runningStatus));
      expect(next.unslothPolling).toBe(false);
      expect(next.unslothStatus).toEqual(runningStatus);
    });

    it('unslothStatusSuccess stores the { running: false } degrade shape', () => {
      const state = {
        ...initialState,
        unslothPolling: true,
        unslothStatus: runningStatus,
      };
      const notRunning: UnslothStatusWirePayload = { running: false, attachedAgentCount: 0 };
      const next = daemonHealthReducer(state, unslothStatusSuccess(notRunning));
      expect(next.unslothStatus).toEqual(notRunning);
    });

    it('unslothStatusSuccess stores the bare { running: false } payload (agent manager not attached)', () => {
      const state = { ...initialState, unslothPolling: true };
      const bare: UnslothStatusWirePayload = { running: false };
      const next = daemonHealthReducer(state, unslothStatusSuccess(bare));
      expect(next.unslothStatus).toEqual(bare);
    });

    it('unslothStatusFailure clears the stored status (no stale server rows)', () => {
      const state = {
        ...initialState,
        unslothPolling: true,
        unslothStatus: runningStatus,
      };
      const next = daemonHealthReducer(state, unslothStatusFailure());
      expect(next.unslothPolling).toBe(false);
      expect(next.unslothStatus).toBeNull();
    });
  });

  describe('unsloth stop', () => {
    it('stopUnslothRequested sets stopping and clears a prior error', () => {
      const state = { ...initialState, unslothStopError: 'previous failure' };
      const next = daemonHealthReducer(state, stopUnslothRequested());
      expect(next.unslothStopping).toBe(true);
      expect(next.unslothStopError).toBeNull();
    });

    it('stopUnslothSucceeded clears the stopping flag', () => {
      const state = { ...initialState, unslothStopping: true };
      const next = daemonHealthReducer(state, stopUnslothSucceeded(true));
      expect(next.unslothStopping).toBe(false);
      expect(next.unslothStopError).toBeNull();
    });

    it('stopUnslothSucceeded with stopped: false (no-op) also clears the flag', () => {
      const state = { ...initialState, unslothStopping: true };
      const next = daemonHealthReducer(state, stopUnslothSucceeded(false));
      expect(next.unslothStopping).toBe(false);
    });

    it('stopUnslothFailed clears the flag and stores the error', () => {
      const state = { ...initialState, unslothStopping: true };
      const next = daemonHealthReducer(state, stopUnslothFailed('transport error'));
      expect(next.unslothStopping).toBe(false);
      expect(next.unslothStopError).toBe('transport error');
    });
  });

  describe('agent memory breakdown', () => {
    const usage: AgentMemoryUsageWirePayload = {
      sampledAt: '2026-09-20T06:00:00.000Z',
      totalBytes: 3221225472,
      agents: [
        {
          agentId: 'agent-1',
          agentName: 'Implement dark mode',
          workspaceId: 'ws-1',
          provider: 'claude',
          model: 'claude-sonnet-4',
          rootPid: 100,
          processCount: 1,
          memoryBytes: 3221225472,
          processes: [
            {
              pid: 100,
              parentPid: 1,
              name: 'claude-code-acp',
              cmdline: 'claude-code-acp --stdio',
              memoryBytes: 3221225472,
            },
          ],
        },
      ],
    };

    it('agentMemoryUsageRequested marks a fetch in flight', () => {
      const next = daemonHealthReducer(initialState, agentMemoryUsageRequested());
      expect(next.agentMemoryUsageFetching).toBe(true);
    });

    it('agentMemoryUsageSucceeded stores the wire payload as-is and clears a prior error', () => {
      const state = {
        ...initialState,
        agentMemoryUsageFetching: true,
        agentMemoryUsageError: true,
      };
      const next = daemonHealthReducer(state, agentMemoryUsageSucceeded(usage));
      expect(next.agentMemoryUsageFetching).toBe(false);
      expect(next.agentMemoryUsageError).toBe(false);
      expect(next.agentMemoryUsage).toEqual(usage);
    });

    it('agentMemoryUsageSucceeded stores rows run for another backend with their owner tag', () => {
      const remote: AgentMemoryUsageWirePayload = {
        sampledAt: '2026-11-03T07:00:00.000Z',
        totalBytes: 10,
        agents: [
          {
            agentId: 'remote-1',
            workspaceId: 'backend-ws-1',
            provider: 'claude-code',
            remoteOwner: { backendId: 'backend-1', backendName: 'Studio' },
            rootPid: 1,
            processCount: 1,
            memoryBytes: 10,
            processes: [],
          },
        ],
      };
      const next = daemonHealthReducer(
        { ...initialState, agentMemoryUsageFetching: true },
        agentMemoryUsageSucceeded(remote),
      );
      expect(next.agentMemoryUsage).toEqual(remote);
    });

    it('agentMemoryUsageSucceeded is ignored when no fetch is in flight (late resolve after close)', () => {
      const next = daemonHealthReducer(initialState, agentMemoryUsageSucceeded(usage));
      expect(next).toBe(initialState);
      expect(next.agentMemoryUsage).toBeNull();
    });

    it('agentMemoryUsageFailed flags the error but keeps the last good usage', () => {
      const state = { ...initialState, agentMemoryUsageFetching: true, agentMemoryUsage: usage };
      const next = daemonHealthReducer(state, agentMemoryUsageFailed());
      expect(next.agentMemoryUsageFetching).toBe(false);
      expect(next.agentMemoryUsageError).toBe(true);
      expect(next.agentMemoryUsage).toEqual(usage);
    });

    it('agentMemoryUsageFailed is ignored when no fetch is in flight', () => {
      const next = daemonHealthReducer(initialState, agentMemoryUsageFailed());
      expect(next).toBe(initialState);
    });

    it('agentMemoryBreakdownClosed drops the usage and cancels an in-flight fetch', () => {
      const state = {
        ...initialState,
        agentMemoryUsageFetching: true,
        agentMemoryUsageError: true,
        agentMemoryUsage: usage,
      };
      const closed = daemonHealthReducer(state, agentMemoryBreakdownClosed());
      expect(closed.agentMemoryUsage).toBeNull();
      expect(closed.agentMemoryUsageFetching).toBe(false);
      expect(closed.agentMemoryUsageError).toBe(false);

      const late = daemonHealthReducer(closed, agentMemoryUsageSucceeded(usage));
      expect(late.agentMemoryUsage).toBeNull();
    });
  });
});

describe('daemon startup state', () => {
  const snapshot = {
    startupStatus: 1 as const,
    attemptId: 'boot-a',
    phase: 'preparing' as const,
    elapsedMs: 1000,
    phaseElapsedMs: 1000,
    progressAgeMs: 0,
    retryAfterMs: 1000,
  };

  it('tracks starting and failed while down, and clears it on connect', () => {
    let state = daemonHealthReducer(
      initialState,
      connectionStatusChanged('connecting', undefined, {
        daemonStartup: { state: 'starting', snapshot, available: true },
      }),
    );
    expect(state.health).toBe('down');
    expect(state.daemonStartup).toEqual({ state: 'starting', snapshot, available: true });

    state = daemonHealthReducer(
      state,
      connectionStatusChanged('disconnected', undefined, {
        daemonStartup: { state: 'failed', snapshot: null, available: false, message: 'boom' },
      }),
    );
    expect(state.daemonStartup?.state).toBe('failed');
    expect(state.daemonStartup?.message).toBe('boom');

    state = daemonHealthReducer(state, connectionStatusChanged('connected'));
    expect(state.health).toBe('healthy');
    expect(state.daemonStartup).toBeNull();
  });

  it('drops a startup state the next broadcast no longer reports', () => {
    let state = daemonHealthReducer(
      initialState,
      connectionStatusChanged('connecting', undefined, {
        daemonStartup: { state: 'starting', snapshot, available: true },
      }),
    );
    state = daemonHealthReducer(
      state,
      connectionStatusChanged('disconnected', undefined, { daemonStartup: null }),
    );
    expect(state.daemonStartup).toBeNull();
  });

  it('keeps the posture when an unscoped push omits it, and drops it on a daemon switch', () => {
    const transport = { mode: 'external-uds' as const, target: '/tmp/a.sock' };
    let state = daemonHealthReducer(
      initialState,
      connectionStatusChanged('connecting', transport, {
        daemonStartup: { state: 'starting', snapshot, available: true },
      }),
    );
    state = daemonHealthReducer(state, connectionStatusChanged('connecting', transport));
    expect(state.daemonStartup?.state).toBe('starting');
    state = daemonHealthReducer(
      state,
      connectionStatusChanged('connecting', { mode: 'external-ws', target: 'wss:other:1' }),
    );
    expect(state.daemonStartup).toBeNull();
  });
});
