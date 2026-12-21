/**
 * Connections Selectors Tests
 */

import { describe, it, expect } from 'vitest';
import { createCollection } from '@themislib/themis/utils/collections/collection-utils';
import {
  LOCAL_CONNECTION_ID,
  SELECTABLE_CONNECTION_ACCENTS,
  isConnectionAccent,
} from '$shared/types/connections';
import {
  connectionAccentOptions,
  connectionShellTint,
  resolveConnectionAccent,
} from '$lib/utils/connection-accents';
import type { StoreState } from '../../types';
import type {
  ConnectionsState,
  ConnectionRecord,
  ConnectionAuthRejectedEvent,
  ConnectionHostCertWarning,
  ConnectionProtocolMismatchEvent,
} from './connections-types';
import { initialState, connectionsReducer, protocolMismatchReceived } from './connections-slice';
import {
  selectCloudTenantConnections,
  selectCurrentConnectionIsCloud,
  selectConnections,
  selectRemoteConnections,
  selectConnectionOpenStatus,
  selectCurrentConnectionId,
  selectCurrentConnection,
  selectConnectionStatus,
  selectIsConnecting,
  selectConnectionError,
  selectConnectionCertMismatch,
  selectCertWarningsByConnectionId,
  selectCurrentConnectionCertWarnings,
  selectActiveAuthRejected,
  selectActiveProtocolMismatch,
  selectProtocolMismatchModal,
  selectHostManagesConnections,
  selectHostTailcatUnavailable,
  selectNoBackendBound,
} from './connections-selectors';

const LOCAL: ConnectionRecord = {
  id: LOCAL_CONNECTION_ID,
  label: 'This machine (local)',
  host: null,
  port: null,
  fingerprint: null,
  isLocal: true,
};

const REMOTE: ConnectionRecord = {
  id: 'remote-1',
  label: 'Studio Mac',
  accent: 'violet',
  host: '10.0.0.5',
  port: 8443,
  fingerprint: 'AB:CD',
  isLocal: false,
  status: 'connected',
};

const CLOUD: ConnectionRecord = {
  id: 'cloud:tabc',
  label: 'Acme',
  host: 'tabc.cloud.intentapp.dev',
  port: 443,
  fingerprint: null,
  isLocal: false,
  cloud: { tenantId: 'tabc', role: 'member', problem: null },
};

function stateWith(overrides: Partial<ConnectionsState>): StoreState {
  const connections = Array.isArray(overrides.connections)
    ? createCollection<ConnectionRecord, 'id'>('id', overrides.connections)
    : overrides.connections;
  return {
    connections: { ...initialState, ...overrides, ...(connections ? { connections } : {}) },
  } as unknown as StoreState;
}

describe('connections selectors', () => {
  it('reads the list, window backend id, status, error and cert-mismatch', () => {
    const state = stateWith({
      connections: [LOCAL, REMOTE],
      activeId: 'remote-1',
      windowBackendId: LOCAL_CONNECTION_ID,
      status: 'error',
      error: 'boom',
      certMismatch: null,
    });
    expect(selectConnections.select(state)).toEqual([LOCAL, REMOTE]);
    expect(selectCurrentConnectionId.select(state)).toBe(LOCAL_CONNECTION_ID);
    expect(selectConnectionStatus.select(state)).toBe('error');
    expect(selectConnectionError.select(state)).toBe('boom');
    expect(selectConnectionCertMismatch.select(state)).toBeNull();
  });

  it('keeps cloud tenants out of the saved machine lists and lists them on their own', () => {
    const state = stateWith({
      connections: createCollection<ConnectionRecord, 'id'>('id', [LOCAL, REMOTE, CLOUD]),
    });
    expect(selectConnections.select(state)).toEqual([LOCAL, REMOTE]);
    expect(selectRemoteConnections.select(state)).toEqual([REMOTE]);
    expect(selectCloudTenantConnections.select(state)).toEqual([CLOUD]);
  });

  it('knows when this window shows a cloud tenant', () => {
    expect(
      selectCurrentConnectionIsCloud.select(stateWith({ windowBackendId: 'cloud:tabc' })),
    ).toBe(true);
    expect(selectCurrentConnectionIsCloud.select(stateWith({ windowBackendId: 'remote-1' }))).toBe(
      false,
    );
  });

  it('selects remote machines and their transient open state', () => {
    const state = stateWith({ connections: [LOCAL, REMOTE] });
    expect(selectRemoteConnections.select(state)).toEqual([REMOTE]);
    expect(selectConnectionOpenStatus.select(state, REMOTE.id)).toBe('connected');
    expect(selectConnectionOpenStatus.select(state, 'missing')).toBe('not-open');
  });

  describe('current-window connection selectors', () => {
    it('resolve the window backend while persisted activeId remains local', () => {
      const state = stateWith({
        connections: [LOCAL, REMOTE],
        activeId: LOCAL_CONNECTION_ID,
        windowBackendId: REMOTE.id,
      });
      expect(selectCurrentConnectionId.select(state)).toBe(REMOTE.id);
      expect(selectCurrentConnection.select(state)).toEqual(REMOTE);
    });

    it('changes the shell tint with the backend bound to the current window', () => {
      const remoteState = stateWith({
        connections: [LOCAL, REMOTE],
        activeId: LOCAL_CONNECTION_ID,
        windowBackendId: REMOTE.id,
      });
      const remote = selectCurrentConnection.select(remoteState);
      expect(connectionShellTint(remote?.accent, remote?.isLocal ?? true)).toContain(
        'var(--color-violet-500)',
      );

      const localState = stateWith({
        connections: [LOCAL, REMOTE],
        activeId: REMOTE.id,
        windowBackendId: LOCAL_CONNECTION_ID,
      });
      const local = selectCurrentConnection.select(localState);
      expect(connectionShellTint(local?.accent, local?.isLocal ?? true)).toBeUndefined();
    });
  });

  describe('selectIsConnecting', () => {
    it('is true only while an operation is in flight', () => {
      expect(selectIsConnecting.select(stateWith({ status: 'connecting' }))).toBe(true);
      expect(selectIsConnecting.select(stateWith({ status: 'idle' }))).toBe(false);
      expect(selectIsConnecting.select(stateWith({ status: 'error' }))).toBe(false);
    });
  });

  describe('selectActiveAuthRejected', () => {
    const AUTH_REJECTED: ConnectionAuthRejectedEvent = {
      id: 'remote-1',
      host: '10.0.0.5',
      port: 8443,
      statusCode: 401,
    };

    it('surfaces the rejection only in windows bound to the affected backend', () => {
      // This window is bound to the rejected remote (even though the primary
      // stayed local): surface the rejection here.
      const boundToRejected = stateWith({
        authRejected: AUTH_REJECTED,
        activeId: LOCAL_CONNECTION_ID,
        windowBackendId: 'remote-1',
      });
      expect(selectActiveAuthRejected.select(boundToRejected)).toEqual(AUTH_REJECTED);

      // This window is bound to local; another backend's rejection is not its problem.
      const boundToLocal = stateWith({
        authRejected: AUTH_REJECTED,
        activeId: 'remote-1',
        windowBackendId: LOCAL_CONNECTION_ID,
      });
      expect(selectActiveAuthRejected.select(boundToLocal)).toBeNull();
    });

    it('returns null when nothing is latched', () => {
      expect(selectActiveAuthRejected.select(stateWith({ activeId: 'remote-1' }))).toBeNull();
    });
  });

  describe('protocol-mismatch selectors', () => {
    const PROTOCOL_MISMATCH: ConnectionProtocolMismatchEvent = {
      id: 'remote-1',
      host: '10.0.0.5',
      port: 8443,
      localProtocolVersion: '1', // fixture-protocol-version: mismatch payload needs two different majors
      remoteProtocolVersion: '2', // fixture-protocol-version: mismatch payload needs two different majors
    };

    it('surfaces the mismatch only in windows bound to the affected backend', () => {
      // This window is bound to the mismatched remote (even though the primary
      // stayed local): surface the mismatch here.
      const boundToMismatched = stateWith({
        protocolMismatch: PROTOCOL_MISMATCH,
        activeId: LOCAL_CONNECTION_ID,
        windowBackendId: 'remote-1',
      });
      expect(selectActiveProtocolMismatch.select(boundToMismatched)).toEqual(PROTOCOL_MISMATCH);

      // This window is bound to local; another backend's mismatch is not its problem.
      const boundToLocal = stateWith({
        protocolMismatch: PROTOCOL_MISMATCH,
        activeId: 'remote-1',
        windowBackendId: LOCAL_CONNECTION_ID,
      });
      expect(selectActiveProtocolMismatch.select(boundToLocal)).toBeNull();
      expect(selectProtocolMismatchModal.select(boundToLocal)).toBeNull();
    });

    it('shows the modal only when active and not yet dismissed', () => {
      const shown = stateWith({
        protocolMismatch: PROTOCOL_MISMATCH,
        activeId: 'remote-1',
        windowBackendId: 'remote-1',
        protocolMismatchModalDismissed: false,
      });
      expect(selectProtocolMismatchModal.select(shown)).toEqual(PROTOCOL_MISMATCH);

      // Dismissed ("continue anyway"): modal hidden, but the menu warning stays.
      const dismissed = stateWith({
        protocolMismatch: PROTOCOL_MISMATCH,
        activeId: 'remote-1',
        windowBackendId: 'remote-1',
        protocolMismatchModalDismissed: true,
      });
      expect(selectProtocolMismatchModal.select(dismissed)).toBeNull();
      expect(selectActiveProtocolMismatch.select(dismissed)).toEqual(PROTOCOL_MISMATCH);
    });

    it('boot-origin mismatch keeps the menu warning but never shows the modal', () => {
      const event: ConnectionProtocolMismatchEvent = { ...PROTOCOL_MISMATCH, origin: 'boot' };
      const connections = connectionsReducer(
        { ...initialState, activeId: 'remote-1', windowBackendId: 'remote-1' },
        protocolMismatchReceived(event),
      );
      const state = stateWith(connections);
      expect(selectActiveProtocolMismatch.select(state)).toEqual(event);
      expect(selectProtocolMismatchModal.select(state)).toBeNull();
    });

    it('switch-origin mismatch shows the modal until dismissed (unchanged behavior)', () => {
      const event: ConnectionProtocolMismatchEvent = { ...PROTOCOL_MISMATCH, origin: 'switch' };
      const connections = connectionsReducer(
        { ...initialState, activeId: 'remote-1', windowBackendId: 'remote-1' },
        protocolMismatchReceived(event),
      );
      const state = stateWith(connections);
      expect(selectActiveProtocolMismatch.select(state)).toEqual(event);
      expect(selectProtocolMismatchModal.select(state)).toEqual(event);
    });
  });

  describe('cert-warnings selectors', () => {
    const HOST_WARNING: ConnectionHostCertWarning = {
      host: '10.0.0.6',
      expectedFingerprint: 'AB:CD',
      actualFingerprint: 'EF:01',
    };
    const WARNED = createCollection<ConnectionHostCertWarning, 'host'>('host', [HOST_WARNING]);

    it('exposes the per-connection warnings map as ordered lists', () => {
      const state = stateWith({ certWarnings: { 'remote-1': WARNED } });
      expect(selectCertWarningsByConnectionId.select(state)).toEqual({
        'remote-1': [HOST_WARNING],
      });
    });

    it('surfaces only THIS WINDOW backend warnings for the current connection', () => {
      const boundToWarned = stateWith({
        certWarnings: { 'remote-1': WARNED },
        activeId: LOCAL_CONNECTION_ID,
        windowBackendId: 'remote-1',
      });
      expect(selectCurrentConnectionCertWarnings.select(boundToWarned)).toEqual([HOST_WARNING]);

      const boundToLocal = stateWith({
        certWarnings: { 'remote-1': WARNED },
        activeId: 'remote-1',
        windowBackendId: LOCAL_CONNECTION_ID,
      });
      expect(selectCurrentConnectionCertWarnings.select(boundToLocal)).toEqual([]);
    });

    it('returns a referentially stable empty list when none are latched', () => {
      const a = selectCurrentConnectionCertWarnings.select(stateWith({}));
      const b = selectCurrentConnectionCertWarnings.select(
        stateWith({ windowBackendId: 'remote-1' }),
      );
      expect(a).toEqual([]);
      expect(a).toBe(b);
    });
  });
});

describe('connection accent presentation', () => {
  it('excludes legacy and warm status colors from new choices while accepting saved values', () => {
    expect(SELECTABLE_CONNECTION_ACCENTS).toEqual(['blue', 'violet', 'emerald', 'teal']);
    for (const legacyAccent of ['indigo', 'rose', 'orange'] as const) {
      expect(isConnectionAccent(legacyAccent)).toBe(true);
      expect(connectionAccentOptions()).not.toContain(legacyAccent);
      expect(connectionAccentOptions(legacyAccent)).toContain(legacyAccent);
    }
  });

  it('distinguishes legacy missing accents from an explicit blank', () => {
    expect(resolveConnectionAccent(undefined)).toBe('blue');
    expect(resolveConnectionAccent(null)).toBeNull();
  });

  it('derives a low-opacity semantic tint only for named remote accents', () => {
    expect(connectionShellTint('teal', false)).toBe(
      'linear-gradient(color-mix(in srgb, var(--color-teal-500) 7%, transparent) 0 0)',
    );
    expect(connectionShellTint(null, false)).toBeUndefined();
    expect(connectionShellTint('teal', true)).toBeUndefined();
    expect(connectionShellTint(undefined, false)).toContain('var(--color-blue-500)');
    expect(connectionShellTint('rose', false)).toContain('var(--color-rose-500)');
    expect(connectionShellTint('orange', false)).toContain('var(--color-orange-500)');
  });
});

describe('page host selectors', () => {
  const host = {
    manageConnections: true,
    backendBound: true,
    tailcatAvailable: true,
  };
  it('report nothing outside a page host (desktop app, plain web)', () => {
    const state = stateWith({});
    expect(selectHostManagesConnections.select(state)).toBe(false);
    expect(selectNoBackendBound.select(state)).toBe(false);
    expect(selectHostTailcatUnavailable.select(state)).toBe(false);
  });
  it('flag an unbound intent-web tab and a host without tailcat', () => {
    const state = stateWith({
      browserHost: { ...host, backendBound: false, tailcatAvailable: false },
    });
    expect(selectHostManagesConnections.select(state)).toBe(true);
    expect(selectNoBackendBound.select(state)).toBe(true);
    expect(selectHostTailcatUnavailable.select(state)).toBe(true);
  });
  it('do not flag tailcat on a host that does not manage connections', () => {
    const state = stateWith({
      browserHost: { ...host, manageConnections: false, tailcatAvailable: false },
    });
    expect(selectHostTailcatUnavailable.select(state)).toBe(false);
    expect(selectHostManagesConnections.select(state)).toBe(false);
  });
});
