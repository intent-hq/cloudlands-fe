import { runSaga, stdChannel } from 'redux-saga';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The update saga lazy-imports $lib/components/patterns/notify for its outcome toasts.
const notify = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  dismiss: vi.fn(),
}));
vi.mock('$lib/components/patterns/notify', () => ({ notify }));
const navigation = vi.hoisted(() => ({ navigateToSettings: vi.fn().mockResolvedValue(undefined) }));
vi.mock('$lib/utils/workspace-navigation', () => navigation);

import {
  CONNECTION_CHANNELS,
  CONNECTIONS_CHANGED_EVENT,
  CONNECTION_AUTH_REJECTED_EVENT,
  CONNECTION_CERT_MISMATCH_EVENT,
  CONNECTION_CERT_WARNINGS_EVENT,
  CONNECTION_PROTOCOL_MISMATCH_EVENT,
  KEYCHAIN_SYNC_STATUS_EVENT,
  LOCAL_CONNECTION_ID,
} from '$shared/types/connections';
import { m } from '$shared/paraglide/messages.js';
import type { ConnectionRecord } from '$shared/types/connections';
import {
  addConnectionRequested,
  captureFingerprintRequested,
  connectionsReducer,
  forgetConnectionRequested,
  initialState,
  loadKeychainSyncStateRequested,
  openConnectionRequested,
  rotateConnectionSecretRequested,
  setKeychainSyncEnabledRequested,
  testConnectionRequested,
  updateConnectionRequested,
  updateBackendRequested,
  connectionWorkflowRequested,
  connectionWorkflowCleared,
} from '../connections-slice';
import { initialState as initialGuestState } from '../../guest-sessions/guest-sessions-slice';
import { selectIsConnecting, selectIsOpeningConnection } from '../connections-selectors';
import type { StoreState } from '../../../types';
import { connectionsSaga } from './connections-saga';
import { answerRemoteMachinesRefresh } from '../connections.test-helpers';
import { getItems } from '@themislib/themis/utils/collections/collection-utils';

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
  accent: 'blue',
  host: '10.0.0.5',
  port: 8443,
  fingerprint: 'AB:CD',
  isLocal: false,
};

const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

let callbacks: Record<string, (payload: unknown) => void>;
let invoke: ReturnType<typeof vi.fn>;
let offById: ReturnType<typeof vi.fn>;

function start() {
  const channel = stdChannel();
  const dispatched: any[] = [];
  let state = { connections: initialState, guestSessions: initialGuestState };
  const dispatch = (action: any) => {
    dispatched.push(action);
    state = { ...state, connections: connectionsReducer(state.connections, action) };
    channel.put(action);
    answerRemoteMachinesRefresh(action, dispatch);
    return action;
  };
  const task = runSaga({ channel, dispatch, getState: () => state }, connectionsSaga);
  return { channel, dispatch, dispatched, getState: () => state, task };
}

describe('connectionsSaga', () => {
  beforeEach(() => {
    navigation.navigateToSettings.mockClear();
    callbacks = {};
    notify.success.mockClear();
    notify.error.mockClear();
    notify.warning.mockClear();
    notify.dismiss.mockClear();
    invoke = vi.fn(async (channel: string, params?: unknown) => {
      if (channel === CONNECTION_CHANNELS.LIST)
        return {
          connections: [LOCAL],
          activeId: LOCAL_CONNECTION_ID,
          windowBackendId: LOCAL_CONNECTION_ID,
        };
      if (channel === CONNECTION_CHANNELS.CAPTURE_FINGERPRINT)
        return { fingerprint: 'AB:CD', tokenValid: true };
      if (channel === CONNECTION_CHANNELS.ADD) return { connection: REMOTE, switched: false };
      if (channel === CONNECTION_CHANNELS.UPDATE)
        return { status: 'updated', connection: { ...REMOTE, ...(params as object) } };
      if (channel === CONNECTION_CHANNELS.TEST)
        return { status: 'success', fingerprint: REMOTE.fingerprint };
      if (channel === CONNECTION_CHANNELS.ROTATE_SECRET)
        return { status: 'updated', connection: REMOTE };
      if (channel === CONNECTION_CHANNELS.OPEN)
        return { status: 'opened', id: (params as { id: string }).id };
      if (channel === CONNECTION_CHANNELS.FORGET) return { id: (params as { id: string }).id };
      throw new Error(`unexpected channel ${channel}`);
    });
    offById = vi.fn();
    vi.stubGlobal('electronAPI', {
      invoke,
      on: vi.fn((channel: string, handler: (payload: unknown) => void) => {
        callbacks[channel] = handler;
        return `listener-${channel}`;
      }),
      offById,
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  it('uses latest reads per consumer and ignores late capture results after clear', async () => {
    const releases: Array<(value: { fingerprint: string; tokenValid: boolean }) => void> = [];
    const original = invoke.getMockImplementation()!;
    invoke.mockImplementation((channel: string, params?: unknown) =>
      channel === CONNECTION_CHANNELS.CAPTURE_FINGERPRINT
        ? new Promise((resolve) => releases.push(resolve))
        : original(channel, params),
    );
    const run = start();
    const request = () =>
      connectionWorkflowRequested('modal', {
        kind: 'capture',
        params: { host: 'example.invalid', port: 5181 },
      });
    run.dispatch(request());
    run.dispatch(request());
    expect(releases).toHaveLength(2);
    releases[1]({ fingerprint: 'new', tokenValid: true });
    await vi.waitFor(() =>
      expect(getItems(run.getState().connections.workflows)[0].outcome).toEqual({
        kind: 'captured',
        fingerprint: 'new',
      }),
    );
    releases[0]({ fingerprint: 'old', tokenValid: true });
    await settle();
    expect(getItems(run.getState().connections.workflows)[0].outcome).toEqual({
      kind: 'captured',
      fingerprint: 'new',
    });
    run.dispatch(request());
    run.dispatch(connectionWorkflowCleared('modal'));
    releases[2]({ fingerprint: 'closed', tokenValid: true });
    await settle();
    expect(getItems(run.getState().connections.workflows)).toEqual([]);
    expect(invoke).toHaveBeenCalledWith(CONNECTION_CHANNELS.CAPTURE_FINGERPRINT, {
      host: 'example.invalid',
      port: 5181,
    });
    run.task.cancel();
    await run.task.toPromise();
  });

  it('stops follow-up connect effects when its consumer closes during add', async () => {
    let release!: (value: { connection: ConnectionRecord; switched: boolean }) => void;
    const original = invoke.getMockImplementation()!;
    invoke.mockImplementation((channel: string, params?: unknown) =>
      channel === CONNECTION_CHANNELS.ADD
        ? new Promise((resolve) => {
            release = resolve;
          })
        : original(channel, params),
    );
    const run = start();
    run.dispatch(
      connectionWorkflowRequested('modal', {
        kind: 'connect',
        enableSync: true,
        params: {
          label: 'Host',
          host: 'example.invalid',
          port: 5181,
          fingerprint: 'AA',
          token: 'fixture-only',
        },
      }),
    );
    run.dispatch(connectionWorkflowCleared('modal'));
    release({ connection: REMOTE, switched: false });
    await settle();
    expect(invoke).not.toHaveBeenCalledWith(CONNECTION_CHANNELS.OPEN, { id: REMOTE.id });
    expect(invoke).not.toHaveBeenCalledWith(CONNECTION_CHANNELS.SYNC_SET_ENABLED, {
      enabled: true,
    });
    expect(getItems(run.getState().connections.workflows)).toEqual([]);
    run.task.cancel();
    await run.task.toPromise();
  });

  it.each([
    ['backend-unsupported', "can't run agents on runners, so GPU rig wasn't added"],
  ] as const)(
    'shows the %s refusal when main refuses a node before saving',
    async (reason, text) => {
      const original = invoke.getMockImplementation()!;
      invoke.mockImplementation((channel: string, params?: unknown) =>
        channel === CONNECTION_CHANNELS.ADD
          ? Promise.reject(
              new Error(
                `Error invoking remote method 'connections:add': Error: node-refused:${reason}`,
              ),
            )
          : original(channel, params),
      );
      const run = start();
      run.dispatch(
        connectionWorkflowRequested('modal', {
          kind: 'connect',
          enableSync: false,
          params: {
            label: 'GPU rig',
            host: 'h',
            port: 7443,
            fingerprint: 'AA',
            token: 'fixture-only',
          },
        }),
      );
      await vi.waitFor(() =>
        expect(getItems(run.getState().connections.workflows)[0]?.outcome?.kind).toBe('error'),
      );
      const outcome = getItems(run.getState().connections.workflows)[0].outcome as {
        message: string;
      };
      expect(outcome.message).toContain(text);
      expect(invoke).not.toHaveBeenCalledWith(CONNECTION_CHANNELS.OPEN, expect.anything());
      run.task.cancel();
      await run.task.toPromise();
    },
  );

  it('preserves shared add and open busy state throughout the connect workflow', async () => {
    let releaseAdd!: (value: { connection: ConnectionRecord; switched: boolean }) => void;
    let releaseOpen!: (value: { status: 'opened'; id: string }) => void;
    const original = invoke.getMockImplementation()!;
    invoke.mockImplementation((channel: string, params?: unknown) => {
      if (channel === CONNECTION_CHANNELS.ADD)
        return new Promise((resolve) => {
          releaseAdd = resolve;
        });
      if (channel === CONNECTION_CHANNELS.OPEN)
        return new Promise((resolve) => {
          releaseOpen = resolve;
        });
      return original(channel, params);
    });
    const run = start();
    const params = {
      label: 'Host',
      host: 'example.invalid',
      port: 5181,
      fingerprint: 'AA',
      token: 'fixture-only',
    };
    run.dispatch(
      connectionWorkflowRequested('modal', { kind: 'connect', enableSync: false, params }),
    );
    expect(run.getState().connections.status).toBe('connecting');
    // This harness's backend lacks remote machines: a node would be refused before saving.
    expect(invoke).toHaveBeenCalledWith(CONNECTION_CHANNELS.ADD, {
      ...params,
      refuseNode: 'backend-unsupported',
    });
    releaseAdd({ connection: REMOTE, switched: false });
    await vi.waitFor(() => expect(run.getState().connections.openingIds).toEqual([REMOTE.id]));
    expect(run.getState().connections.status).toBe('connecting');
    expect(invoke).toHaveBeenCalledWith(CONNECTION_CHANNELS.OPEN, { id: REMOTE.id });
    releaseOpen({ status: 'opened', id: REMOTE.id });
    await vi.waitFor(() =>
      expect(getItems(run.getState().connections.workflows)[0].outcome).toEqual({ kind: 'done' }),
    );
    expect(run.getState().connections.openingIds).toEqual([]);
    expect(run.getState().connections.status).toBe('idle');
    run.task.cancel();
    await run.task.toPromise();
  });

  it('serializes unlike writes to one device without blocking another device', async () => {
    let release!: (value: unknown) => void;
    const original = invoke.getMockImplementation()!;
    invoke.mockImplementation((channel: string, params?: unknown) =>
      channel === CONNECTION_CHANNELS.UPDATE
        ? new Promise((resolve) => {
            release = resolve;
          })
        : original(channel, params),
    );
    const run = start();
    run.dispatch(
      connectionWorkflowRequested('edit', {
        kind: 'save',
        enableSync: false,
        params: { id: REMOTE.id, label: 'Renamed' },
      }),
    );
    run.dispatch(connectionWorkflowRequested('remove', { kind: 'forget', id: REMOTE.id }));
    run.dispatch(connectionWorkflowRequested('other', { kind: 'forget', id: 'remote-2' }));
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(CONNECTION_CHANNELS.FORGET, { id: 'remote-2' }),
    );
    expect(invoke).not.toHaveBeenCalledWith(CONNECTION_CHANNELS.FORGET, { id: REMOTE.id });
    release({ status: 'updated', connection: { ...REMOTE, label: 'Renamed' } });
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(CONNECTION_CHANNELS.FORGET, { id: REMOTE.id }),
    );
    await vi.waitFor(() =>
      expect(
        getItems(run.getState().connections.workflows).every((entry) => entry.phase === 'settled'),
      ).toBe(true),
    );
    run.task.cancel();
    await run.task.toPromise();
  });

  it('routes a current secret-unavailable recovery but never one cleared during open', async () => {
    const original = invoke.getMockImplementation()!;
    let release!: (value: { status: 'secret-unavailable' }) => void;
    invoke.mockImplementation((channel: string, params?: unknown) =>
      channel === CONNECTION_CHANNELS.OPEN
        ? new Promise((resolve) => {
            release = resolve;
          })
        : original(channel, params),
    );
    const run = start();
    const request = () =>
      connectionWorkflowRequested('indicator', {
        kind: 'open',
        id: REMOTE.id,
        recovery: 'settings',
      });
    run.dispatch(request());
    run.dispatch(connectionWorkflowCleared('indicator'));
    release({ status: 'secret-unavailable' });
    await settle();
    expect(navigation.navigateToSettings).not.toHaveBeenCalled();
    expect(notify.error).not.toHaveBeenCalled();
    run.dispatch(request());
    await settle();
    release({ status: 'secret-unavailable' });
    await vi.waitFor(() =>
      expect(navigation.navigateToSettings).toHaveBeenCalledWith({ tab: 'devices' }),
    );
    expect(notify.error).toHaveBeenCalledTimes(1);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('asks main to switch to the host for a Switch to open, and only then', async () => {
    const run = start();
    run.dispatch(
      connectionWorkflowRequested('row', { kind: 'open', id: REMOTE.id, switchTo: true }),
    );
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(CONNECTION_CHANNELS.OPEN, {
        id: REMOTE.id,
        switchTo: true,
      }),
    );
    invoke.mockClear();
    run.dispatch(connectionWorkflowRequested('other', { kind: 'open', id: REMOTE.id }));
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(CONNECTION_CHANNELS.OPEN, { id: REMOTE.id }),
    );
    run.task.cancel();
    await run.task.toPromise();
  });

  it('hydrates the initial list, replays sticky mismatch, and preserves the exact list request', async () => {
    const mismatch = {
      id: 'remote-1',
      host: '10.0.0.5',
      port: 8443,
      localProtocolVersion: '1', // fixture-protocol-version: mismatch payload needs two different majors
      remoteProtocolVersion: '2', // fixture-protocol-version: mismatch payload needs two different majors
    };
    invoke.mockImplementation(async (channel: string) =>
      channel === CONNECTION_CHANNELS.LIST
        ? {
            connections: [LOCAL, REMOTE],
            activeId: LOCAL.id,
            windowBackendId: REMOTE.id,
            protocolMismatch: mismatch,
          }
        : { fingerprint: 'AB:CD' },
    );
    const run = start();
    await settle();

    expect(invoke).toHaveBeenCalledWith(CONNECTION_CHANNELS.LIST);
    expect(getItems(run.getState().connections.connections)).toEqual([LOCAL, REMOTE]);
    expect(run.getState().connections.activeId).toBe(LOCAL.id);
    expect(run.getState().connections.windowBackendId).toBe(REMOTE.id);
    expect(run.getState().connections.protocolMismatch).toEqual(mismatch);

    run.task.cancel();
    await run.task.toPromise();
  });

  it('boot-origin replay latches the mismatch with the modal suppressed', async () => {
    const mismatch = {
      id: 'remote-1',
      host: '10.0.0.5',
      port: 8443,
      localProtocolVersion: '1', // fixture-protocol-version: mismatch payload needs two different majors
      remoteProtocolVersion: '2', // fixture-protocol-version: mismatch payload needs two different majors
      origin: 'boot',
    };
    invoke.mockImplementation(async (channel: string) =>
      channel === CONNECTION_CHANNELS.LIST
        ? {
            connections: [LOCAL, REMOTE],
            activeId: REMOTE.id,
            windowBackendId: REMOTE.id,
            protocolMismatch: mismatch,
          }
        : { fingerprint: 'AB:CD' },
    );
    const run = start();
    await settle();

    // Origin carried through the replay: menu warning state latched, modal
    // pre-dismissed (boot restore is not modal-worthy).
    expect(run.getState().connections.protocolMismatch).toEqual(mismatch);
    expect(run.getState().connections.protocolMismatchModalDismissed).toBe(true);

    run.task.cancel();
    await run.task.toPromise();
  });

  it('passes through token-free saved-secret guidance for an exact test request', async () => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === CONNECTION_CHANNELS.LIST)
        return {
          connections: [LOCAL, REMOTE],
          activeId: LOCAL_CONNECTION_ID,
          windowBackendId: LOCAL_CONNECTION_ID,
        };
      if (channel === CONNECTION_CHANNELS.TEST) return { status: 'secret-unavailable' };
      throw new Error(`unexpected channel ${channel}`);
    });
    const run = start();
    await settle();
    const params = { id: REMOTE.id, host: '10.0.0.99', port: 9443 };
    const action = testConnectionRequested(params);

    run.channel.put(action);

    await expect(action.promise).resolves.toEqual({ status: 'secret-unavailable' });
    expect(invoke).toHaveBeenCalledWith(CONNECTION_CHANNELS.TEST, params);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('replays a sticky auth rejection from the initial list fetch', async () => {
    const authRejected = { id: 'remote-1', host: '10.0.0.5', port: 8443, statusCode: 401 };
    invoke.mockImplementation(async (channel: string) =>
      channel === CONNECTION_CHANNELS.LIST
        ? {
            connections: [LOCAL, REMOTE],
            activeId: REMOTE.id,
            windowBackendId: REMOTE.id,
            authRejected,
          }
        : { fingerprint: 'AB:CD' },
    );
    const run = start();
    await settle();

    expect(run.getState().connections.authRejected).toEqual(authRejected);

    run.task.cancel();
    await run.task.toPromise();
  });

  it('replays a sticky cert mismatch from the initial list fetch', async () => {
    // Boot-wide restore: the pooled client's mismatch fired before this window
    // existed, so the one-shot push was lost — the initial list replays it and
    // the blocking trust modal still shows.
    const certMismatch = {
      id: 'remote-1',
      host: '10.0.0.5',
      port: 8443,
      expectedFingerprint: 'AA:BB',
      actualFingerprint: 'EE:FF',
    };
    invoke.mockImplementation(async (channel: string) =>
      channel === CONNECTION_CHANNELS.LIST
        ? {
            connections: [LOCAL, REMOTE],
            activeId: REMOTE.id,
            windowBackendId: REMOTE.id,
            certMismatch,
          }
        : { fingerprint: 'AB:CD' },
    );
    const run = start();
    await settle();

    expect(run.getState().connections.certMismatch).toEqual(certMismatch);

    run.task.cancel();
    await run.task.toPromise();
  });

  it('sends exact command payloads and settles each awaitable action with contract responses', async () => {
    const run = start();
    await settle();

    const capture = captureFingerprintRequested({
      host: REMOTE.host!,
      port: REMOTE.port!,
      token: 'secret',
    });
    run.channel.put(capture);
    await expect(capture.promise).resolves.toEqual({ fingerprint: 'AB:CD', tokenValid: true });
    expect(invoke).toHaveBeenCalledWith(CONNECTION_CHANNELS.CAPTURE_FINGERPRINT, {
      host: REMOTE.host,
      port: REMOTE.port,
      token: 'secret',
    });

    const add = addConnectionRequested({
      label: REMOTE.label,
      host: REMOTE.host!,
      port: REMOTE.port!,
      fingerprint: REMOTE.fingerprint!,
      token: 'secret',
    });
    run.channel.put(add);
    await expect(add.promise).resolves.toEqual({ connection: REMOTE, switched: false });
    expect(invoke).toHaveBeenCalledWith(CONNECTION_CHANNELS.ADD, {
      label: REMOTE.label,
      host: REMOTE.host,
      port: REMOTE.port,
      fingerprint: REMOTE.fingerprint,
      token: 'secret',
    });

    const update = updateConnectionRequested({
      id: REMOTE.id,
      label: 'Editing Mac',
      accent: null,
    });
    run.channel.put(update);
    await expect(update.promise).resolves.toEqual({
      status: 'updated',
      connection: { ...REMOTE, id: REMOTE.id, label: 'Editing Mac', accent: null },
    });
    expect(invoke).toHaveBeenCalledWith(CONNECTION_CHANNELS.UPDATE, {
      id: REMOTE.id,
      label: 'Editing Mac',
      accent: null,
    });

    const test = testConnectionRequested({ id: REMOTE.id, host: '10.0.0.99', port: 9443 });
    run.channel.put(test);
    await expect(test.promise).resolves.toEqual({
      status: 'success',
      fingerprint: REMOTE.fingerprint,
    });
    expect(invoke).toHaveBeenCalledWith(CONNECTION_CHANNELS.TEST, {
      id: REMOTE.id,
      host: '10.0.0.99',
      port: 9443,
    });

    const rotate = rotateConnectionSecretRequested({ id: REMOTE.id, token: 'replacement' });
    run.channel.put(rotate);
    await expect(rotate.promise).resolves.toEqual({ status: 'updated', connection: REMOTE });
    expect(invoke).toHaveBeenCalledWith(CONNECTION_CHANNELS.ROTATE_SECRET, {
      id: REMOTE.id,
      token: 'replacement',
    });

    const open = openConnectionRequested(REMOTE.id);
    run.channel.put(open);
    await expect(open.promise).resolves.toEqual({ status: 'opened', id: REMOTE.id });
    expect(invoke).toHaveBeenCalledWith(CONNECTION_CHANNELS.OPEN, { id: REMOTE.id });

    const forget = forgetConnectionRequested(REMOTE.id);
    run.channel.put(forget);
    await expect(forget.promise).resolves.toBeUndefined();
    expect(invoke).toHaveBeenCalledWith(CONNECTION_CHANNELS.FORGET, { id: REMOTE.id });
    expect(run.getState().connections.status).toBe('idle');

    run.task.cancel();
    await run.task.toPromise();
  });

  it('settles concurrent update, test, and secret-rotation actions independently', async () => {
    const releases = new Map<string, (value: unknown) => void>();
    const results: Record<string, unknown> = {
      [CONNECTION_CHANNELS.UPDATE]: { status: 'updated', connection: REMOTE },
      [CONNECTION_CHANNELS.TEST]: { status: 'success', fingerprint: REMOTE.fingerprint },
      [CONNECTION_CHANNELS.ROTATE_SECRET]: { status: 'updated', connection: REMOTE },
    };
    invoke.mockImplementation(async (channel: string, params?: unknown) => {
      if (channel === CONNECTION_CHANNELS.LIST)
        return { connections: [LOCAL, REMOTE], activeId: LOCAL.id, windowBackendId: LOCAL.id };
      if ((params as { id?: string } | undefined)?.id === 'remote-pending') {
        return new Promise((resolve) => releases.set(channel, resolve));
      }
      return results[channel];
    });
    const run = start();
    await settle();

    const pairs = [
      [
        CONNECTION_CHANNELS.UPDATE,
        updateConnectionRequested({ id: 'remote-pending', label: 'Pending', accent: 'blue' }),
        updateConnectionRequested({ id: 'remote-second', label: 'Second', accent: 'violet' }),
      ],
      [
        CONNECTION_CHANNELS.TEST,
        testConnectionRequested({ id: 'remote-pending', host: 'pending.local', port: 5181 }),
        testConnectionRequested({ id: 'remote-second', host: 'second.local', port: 5181 }),
      ],
      [
        CONNECTION_CHANNELS.ROTATE_SECRET,
        rotateConnectionSecretRequested({ id: 'remote-pending', token: 'pending' }),
        rotateConnectionSecretRequested({ id: 'remote-second', token: 'second' }),
      ],
    ] as const;

    for (const [channel, first, second] of pairs) {
      run.channel.put(first);
      await vi.waitFor(() => expect(releases.has(channel)).toBe(true));
      run.channel.put(second);
      await expect(second.promise).resolves.toEqual(results[channel]);
      releases.get(channel)!(results[channel]);
      await expect(first.promise).resolves.toEqual(results[channel]);
    }

    run.task.cancel();
    await run.task.toPromise();
  });

  it('opens two backends back-to-back and tracks each in flight per id (takeEvery, not takeLeading)', async () => {
    let releaseFirst!: (value: { status: 'opened'; id: string }) => void;
    const firstResult = new Promise<{ status: 'opened'; id: string }>((resolve) => {
      releaseFirst = resolve;
    });
    invoke.mockImplementation(async (channel: string, params?: unknown) => {
      if (channel === CONNECTION_CHANNELS.LIST)
        return { connections: [LOCAL, REMOTE], activeId: LOCAL.id, windowBackendId: LOCAL.id };
      if (channel === CONNECTION_CHANNELS.OPEN) {
        const { id } = params as { id: string };
        return id === 'remote-1' ? firstResult : { status: 'opened', id };
      }
      return {};
    });
    const run = start();
    await settle();

    const first = openConnectionRequested('remote-1');
    const second = openConnectionRequested('remote-2');
    run.channel.put(first);
    run.channel.put(second);
    await vi.waitFor(() =>
      expect(run.getState().connections.openingIds).toEqual(['remote-1', 'remote-2']),
    );

    // The second settles while the first is still awaiting its RPC; the
    // global status stays busy for the remaining open.
    await expect(second.promise).resolves.toEqual({ status: 'opened', id: 'remote-2' });
    expect(run.getState().connections.openingIds).toEqual(['remote-1']);
    expect(run.getState().connections.status).toBe('connecting');

    releaseFirst({ status: 'opened', id: 'remote-1' });
    await expect(first.promise).resolves.toEqual({ status: 'opened', id: 'remote-1' });
    expect(run.getState().connections.openingIds).toEqual([]);
    expect(run.getState().connections.status).toBe('idle');
    expect(invoke).toHaveBeenCalledWith(CONNECTION_CHANNELS.OPEN, { id: 'remote-1' });
    expect(invoke).toHaveBeenCalledWith(CONNECTION_CHANNELS.OPEN, { id: 'remote-2' });

    run.task.cancel();
    await run.task.toPromise();
  });

  it('serializes repeat same-id opens and settles every promise', async () => {
    const deferred: Array<(value: { status: 'opened'; id: string }) => void> = [];
    invoke.mockImplementation(async (channel: string) => {
      if (channel === CONNECTION_CHANNELS.LIST)
        return { connections: [LOCAL, REMOTE], activeId: LOCAL.id, windowBackendId: LOCAL.id };
      if (channel === CONNECTION_CHANNELS.OPEN)
        return new Promise<{ status: 'opened'; id: string }>((resolve) => {
          deferred.push(resolve);
        });
      return {};
    });
    const run = start();
    await settle();

    const first = openConnectionRequested('remote-1');
    const second = openConnectionRequested('remote-1');
    run.channel.put(first);
    run.channel.put(second);
    await vi.waitFor(() => expect(deferred).toHaveLength(1));
    expect(run.getState().connections.openingIds).toEqual(['remote-1']);

    // Only the first RPC settles: the second open is still outstanding, so the
    // id stays tracked and the global status stays busy.
    deferred[0]({ status: 'opened', id: 'remote-1' });
    await expect(first.promise).resolves.toEqual({ status: 'opened', id: 'remote-1' });
    await vi.waitFor(() => expect(deferred).toHaveLength(2));
    expect(run.getState().connections.openingIds).toEqual(['remote-1']);
    expect(run.getState().connections.status).toBe('connecting');

    deferred[1]({ status: 'opened', id: 'remote-1' });
    await expect(second.promise).resolves.toEqual({ status: 'opened', id: 'remote-1' });
    expect(run.getState().connections.openingIds).toEqual([]);
    expect(run.getState().connections.status).toBe('idle');

    run.task.cancel();
    await run.task.toPromise();
  });

  it('keeps a repeat same-id open tracked and busy when the first one fails', async () => {
    type OpenResult = { status: 'opened'; id: string };
    const deferred: Array<{
      resolve: (value: OpenResult) => void;
      reject: (error: Error) => void;
    }> = [];
    invoke.mockImplementation(async (channel: string) => {
      if (channel === CONNECTION_CHANNELS.LIST)
        return { connections: [LOCAL, REMOTE], activeId: LOCAL.id, windowBackendId: LOCAL.id };
      if (channel === CONNECTION_CHANNELS.OPEN)
        return new Promise<OpenResult>((resolve, reject) => {
          deferred.push({ resolve, reject });
        });
      return {};
    });
    const run = start();
    await settle();
    const storeState = () => run.getState() as unknown as StoreState;

    const first = openConnectionRequested('remote-1');
    const second = openConnectionRequested('remote-1');
    run.channel.put(first);
    run.channel.put(second);
    await vi.waitFor(() => expect(deferred).toHaveLength(1));
    let secondSettled = false;
    second.promise.then(
      () => (secondSettled = true),
      () => (secondSettled = true),
    );

    // Only the first RPC fails: its own promise rejects and the error is
    // surfaced, but the outstanding second open keeps the id tracked and the
    // busy selectors true.
    deferred[0].reject(new Error('boom'));
    await expect(first.promise).rejects.toThrow('boom');
    await vi.waitFor(() => expect(deferred).toHaveLength(2));
    expect(secondSettled).toBe(false);
    expect(run.getState().connections.openingIds).toEqual(['remote-1']);
    expect(run.getState().connections.error).toBeNull();
    expect(selectIsOpeningConnection.select(storeState(), 'remote-1')).toBe(true);
    expect(selectIsConnecting.select(storeState())).toBe(true);

    deferred[1].resolve({ status: 'opened', id: 'remote-1' });
    await expect(second.promise).resolves.toEqual({ status: 'opened', id: 'remote-1' });
    expect(run.getState().connections.openingIds).toEqual([]);
    expect(run.getState().connections.status).toBe('idle');
    expect(run.getState().connections.error).toBeNull();
    expect(selectIsOpeningConnection.select(storeState(), 'remote-1')).toBe(false);
    expect(selectIsConnecting.select(storeState())).toBe(false);

    run.task.cancel();
    await run.task.toPromise();
  });

  it('rejects every outstanding same-id open and clears the id when the root saga is cancelled', async () => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === CONNECTION_CHANNELS.LIST)
        return { connections: [LOCAL, REMOTE], activeId: LOCAL.id, windowBackendId: LOCAL.id };
      if (channel === CONNECTION_CHANNELS.OPEN) return await new Promise(() => {});
      return {};
    });
    const run = start();
    await settle();

    const first = openConnectionRequested('remote-1');
    const second = openConnectionRequested('remote-1');
    run.channel.put(first);
    run.channel.put(second);
    await vi.waitFor(() => expect(run.getState().connections.openingIds).toEqual(['remote-1']));

    run.task.cancel();
    await run.task.toPromise();
    await expect(first.promise).rejects.toThrow('Connection open was cancelled');
    await expect(second.promise).rejects.toThrow('Connection request was cancelled');
    expect(run.getState().connections.openingIds).toEqual([]);
    expect(selectIsConnecting.select(run.getState() as unknown as StoreState)).toBe(false);
  });

  it('passes through token-free open guidance without leaking an IPC exception', async () => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === CONNECTION_CHANNELS.LIST)
        return {
          connections: [LOCAL, REMOTE],
          activeId: LOCAL_CONNECTION_ID,
          windowBackendId: LOCAL_CONNECTION_ID,
        };
      if (channel === CONNECTION_CHANNELS.OPEN) return { status: 'secret-unavailable' };
      throw new Error(`unexpected channel ${channel}`);
    });
    const run = start();
    await settle();
    const action = openConnectionRequested(REMOTE.id);

    run.channel.put(action);

    await expect(action.promise).resolves.toEqual({ status: 'secret-unavailable' });
    expect(invoke).toHaveBeenCalledWith(CONNECTION_CHANNELS.OPEN, { id: REMOTE.id });
    run.task.cancel();
    await run.task.toPromise();
  });

  it('folds all push events and removes every listener on cancellation', async () => {
    const run = start();
    await settle();
    expect(Object.keys(callbacks).sort()).toEqual([
      CONNECTION_AUTH_REJECTED_EVENT,
      CONNECTION_CERT_MISMATCH_EVENT,
      CONNECTION_CERT_WARNINGS_EVENT,
      CONNECTIONS_CHANGED_EVENT,
      CONNECTION_PROTOCOL_MISMATCH_EVENT,
      KEYCHAIN_SYNC_STATUS_EVENT,
    ]);

    callbacks[CONNECTIONS_CHANGED_EVENT]!({
      connections: [LOCAL, REMOTE],
      activeId: LOCAL.id,
      windowBackendId: REMOTE.id,
    });
    callbacks[CONNECTION_CERT_MISMATCH_EVENT]!({
      id: REMOTE.id,
      host: REMOTE.host,
      port: REMOTE.port,
      expectedFingerprint: 'AB:CD',
      actualFingerprint: 'EF:01',
    });
    callbacks[CONNECTION_PROTOCOL_MISMATCH_EVENT]!({
      id: REMOTE.id,
      host: REMOTE.host,
      port: REMOTE.port,
      localProtocolVersion: '1', // fixture-protocol-version: mismatch payload needs two different majors
      remoteProtocolVersion: '2', // fixture-protocol-version: mismatch payload needs two different majors
    });
    callbacks[CONNECTION_AUTH_REJECTED_EVENT]!({
      id: REMOTE.id,
      host: REMOTE.host,
      port: REMOTE.port,
      statusCode: 401,
    });
    callbacks[CONNECTION_CERT_WARNINGS_EVENT]!({
      id: REMOTE.id,
      warnings: [{ host: '10.0.0.6', expectedFingerprint: 'AB:CD', actualFingerprint: 'EF:01' }],
    });
    await settle();

    expect(getItems(run.getState().connections.connections)).toEqual([LOCAL, REMOTE]);
    expect(run.getState().connections.activeId).toBe(LOCAL.id);
    expect(run.getState().connections.windowBackendId).toBe(REMOTE.id);
    expect(run.getState().connections.certMismatch?.actualFingerprint).toBe('EF:01');
    expect(run.getState().connections.protocolMismatch?.remoteProtocolVersion).toBe('2');
    expect(run.getState().connections.authRejected).toEqual({
      id: REMOTE.id,
      host: REMOTE.host,
      port: REMOTE.port,
      statusCode: 401,
    });
    expect(getItems(run.getState().connections.certWarnings[REMOTE.id])).toEqual([
      { host: '10.0.0.6', expectedFingerprint: 'AB:CD', actualFingerprint: 'EF:01' },
    ]);

    run.task.cancel();
    await run.task.toPromise();
    expect(offById.mock.calls).toEqual([
      [CONNECTIONS_CHANGED_EVENT, `listener-${CONNECTIONS_CHANGED_EVENT}`],
      [CONNECTION_CERT_MISMATCH_EVENT, `listener-${CONNECTION_CERT_MISMATCH_EVENT}`],
      [CONNECTION_CERT_WARNINGS_EVENT, `listener-${CONNECTION_CERT_WARNINGS_EVENT}`],
      [CONNECTION_PROTOCOL_MISMATCH_EVENT, `listener-${CONNECTION_PROTOCOL_MISMATCH_EVENT}`],
      [CONNECTION_AUTH_REJECTED_EVENT, `listener-${CONNECTION_AUTH_REJECTED_EVENT}`],
      [KEYCHAIN_SYNC_STATUS_EVENT, `listener-${KEYCHAIN_SYNC_STATUS_EVENT}`],
    ]);
  });

  it('rejects a failed operation and records its status error', async () => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === CONNECTION_CHANNELS.LIST)
        return { connections: [LOCAL], activeId: LOCAL.id, windowBackendId: LOCAL.id };
      if (channel === CONNECTION_CHANNELS.OPEN) throw new Error('no such connection');
      return {};
    });
    const run = start();
    await settle();
    const action = openConnectionRequested('missing');
    run.channel.put(action);
    await expect(action.promise).rejects.toThrow('no such connection');
    expect(run.getState().connections.status).toBe('error');
    expect(run.getState().connections.error).toBe('no such connection');
    run.task.cancel();
    await run.task.toPromise();
  });

  it('queues same-target adds while other action owners remain independent', async () => {
    let resolveAdd: ((value: { connection: ConnectionRecord }) => void) | undefined;
    invoke.mockImplementation(async (channel: string) => {
      if (channel === CONNECTION_CHANNELS.LIST)
        return { connections: [LOCAL], activeId: LOCAL.id, windowBackendId: LOCAL.id };
      if (channel === CONNECTION_CHANNELS.ADD)
        return await new Promise<{ connection: ConnectionRecord }>((resolve) => {
          resolveAdd = resolve;
        });
      if (channel === CONNECTION_CHANNELS.CAPTURE_FINGERPRINT) return { fingerprint: 'AB:CD' };
      return {};
    });
    const run = start();
    await settle();

    const first = addConnectionRequested({
      label: REMOTE.label,
      host: REMOTE.host!,
      port: REMOTE.port!,
      fingerprint: REMOTE.fingerprint!,
      token: 'secret',
    });
    const second = addConnectionRequested({
      label: 'second',
      host: REMOTE.host!,
      port: REMOTE.port!,
      fingerprint: REMOTE.fingerprint!,
      token: 'secret',
    });
    run.channel.put(first);
    await settle();
    run.channel.put(second);

    const capture = captureFingerprintRequested({ host: REMOTE.host!, port: REMOTE.port! });
    run.channel.put(capture);
    await expect(capture.promise).resolves.toEqual({ fingerprint: 'AB:CD' });
    expect(
      invoke.mock.calls.filter(([channel]) => channel === CONNECTION_CHANNELS.ADD),
    ).toHaveLength(1);

    resolveAdd?.({ connection: REMOTE });
    await expect(first.promise).resolves.toEqual({ connection: REMOTE });
    await vi.waitFor(() =>
      expect(
        invoke.mock.calls.filter(([channel]) => channel === CONNECTION_CHANNELS.ADD),
      ).toHaveLength(2),
    );
    resolveAdd?.({ connection: REMOTE });
    await expect(second.promise).resolves.toEqual({ connection: REMOTE });
    run.task.cancel();
    await run.task.toPromise();
  });

  it('rejects an active awaitable request when the root saga is cancelled', async () => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === CONNECTION_CHANNELS.LIST)
        return { connections: [LOCAL], activeId: LOCAL.id, windowBackendId: LOCAL.id };
      if (channel === CONNECTION_CHANNELS.OPEN) return await new Promise(() => {});
      return {};
    });
    const run = start();
    await settle();
    const action = openConnectionRequested(REMOTE.id);
    run.channel.put(action);
    await settle();

    run.task.cancel();
    await run.task.toPromise();
    await expect(action.promise).rejects.toThrow('Connection open was cancelled');
    expect(run.getState().connections.error).toBe('Connection open was cancelled');
  });

  it('loads the keychain-sync state and stores it (T4)', async () => {
    const syncState = { supported: true, enabled: false, status: null };
    invoke.mockImplementation(async (channel: string) => {
      if (channel === CONNECTION_CHANNELS.LIST)
        return { connections: [LOCAL], activeId: LOCAL.id, windowBackendId: LOCAL.id };
      if (channel === CONNECTION_CHANNELS.SYNC_GET_STATE) return syncState;
      return {};
    });
    const run = start();
    await settle();

    const action = loadKeychainSyncStateRequested();
    run.channel.put(action);
    await expect(action.promise).resolves.toEqual(syncState);
    expect(invoke).toHaveBeenCalledWith(CONNECTION_CHANNELS.SYNC_GET_STATE);
    expect(run.getState().connections.keychainSync).toEqual(syncState);

    run.task.cancel();
    await run.task.toPromise();
  });

  it('sets the keychain-sync pref with the exact wire params and stores the result (T4)', async () => {
    const syncState = { supported: true, enabled: true, status: { state: 'active' } };
    invoke.mockImplementation(async (channel: string) => {
      if (channel === CONNECTION_CHANNELS.LIST)
        return { connections: [LOCAL], activeId: LOCAL.id, windowBackendId: LOCAL.id };
      if (channel === CONNECTION_CHANNELS.SYNC_SET_ENABLED) return syncState;
      return {};
    });
    const run = start();
    await settle();

    const action = setKeychainSyncEnabledRequested(true);
    run.channel.put(action);
    await expect(action.promise).resolves.toEqual(syncState);
    expect(invoke).toHaveBeenCalledWith(CONNECTION_CHANNELS.SYNC_SET_ENABLED, { enabled: true });
    expect(run.getState().connections.keychainSync).toEqual(syncState);

    run.task.cancel();
    await run.task.toPromise();
  });

  it('folds a sync-status push into an already-loaded sync state (T4)', async () => {
    const syncState = { supported: true, enabled: true, status: { state: 'active' } };
    invoke.mockImplementation(async (channel: string) => {
      if (channel === CONNECTION_CHANNELS.LIST)
        return { connections: [LOCAL], activeId: LOCAL.id, windowBackendId: LOCAL.id };
      if (channel === CONNECTION_CHANNELS.SYNC_GET_STATE) return syncState;
      return {};
    });
    const run = start();
    await settle();

    const load = loadKeychainSyncStateRequested();
    run.channel.put(load);
    await load.promise;

    const status = { state: 'unavailable', reason: 'unavailable', message: 'keychain locked' };
    callbacks[KEYCHAIN_SYNC_STATUS_EVENT]!(status);
    await settle();

    expect(run.getState().connections.keychainSync).toEqual({
      supported: true,
      enabled: true,
      status,
    });

    run.task.cancel();
    await run.task.toPromise();
  });

  it('requests a backend update and toasts success', async () => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === CONNECTION_CHANNELS.LIST)
        return { connections: [LOCAL, REMOTE], activeId: LOCAL.id, windowBackendId: LOCAL.id };
      if (channel === CONNECTION_CHANNELS.UPDATE_BACKEND) return { ok: true };
      return {};
    });
    const run = start();
    await settle();

    const action = updateBackendRequested('remote-1');
    run.channel.put(action);
    await expect(action.promise).resolves.toEqual({ ok: true });
    expect(invoke).toHaveBeenCalledWith(CONNECTION_CHANNELS.UPDATE_BACKEND, { id: 'remote-1' });
    expect(notify.success).toHaveBeenCalledTimes(1);
    expect(notify.error).not.toHaveBeenCalled();

    run.task.cancel();
    await run.task.toPromise();
  });

  it('handles concurrent updates to different backends (takeEvery, not takeLeading)', async () => {
    // The first backend's RPC stays pending until we release it; the second
    // action arrives while the first is in flight and must not be dropped.
    let releaseFirst!: (value: { ok: true }) => void;
    const firstResult = new Promise<{ ok: true }>((resolve) => {
      releaseFirst = resolve;
    });
    invoke.mockImplementation(async (channel: string, params?: unknown) => {
      if (channel === CONNECTION_CHANNELS.LIST)
        return { connections: [LOCAL, REMOTE], activeId: LOCAL.id, windowBackendId: LOCAL.id };
      if (channel === CONNECTION_CHANNELS.UPDATE_BACKEND) {
        return (params as { id: string }).id === 'remote-1' ? firstResult : { ok: true };
      }
      return {};
    });
    const run = start();
    await settle();

    const first = updateBackendRequested('remote-1');
    const second = updateBackendRequested('remote-2');
    run.channel.put(first);
    run.channel.put(second);
    // The second settles while the first is still awaiting its RPC.
    await expect(second.promise).resolves.toEqual({ ok: true });
    releaseFirst({ ok: true });
    await expect(first.promise).resolves.toEqual({ ok: true });
    expect(invoke).toHaveBeenCalledWith(CONNECTION_CHANNELS.UPDATE_BACKEND, { id: 'remote-1' });
    expect(invoke).toHaveBeenCalledWith(CONNECTION_CHANNELS.UPDATE_BACKEND, { id: 'remote-2' });
    expect(notify.success).toHaveBeenCalledTimes(2);

    run.task.cancel();
    await run.task.toPromise();
  });

  it('toasts a specific error per structured update failure and resolves the action', async () => {
    const results: Array<{ ok: false; reason: string; message?: string }> = [
      { ok: false, reason: 'unsupported' },
      { ok: false, reason: 'not-connected' },
      { ok: false, reason: 'failed', message: 'daemon is not sitter-supervised' },
    ];
    let index = 0;
    invoke.mockImplementation(async (channel: string) => {
      if (channel === CONNECTION_CHANNELS.LIST)
        return { connections: [LOCAL, REMOTE], activeId: LOCAL.id, windowBackendId: LOCAL.id };
      if (channel === CONNECTION_CHANNELS.UPDATE_BACKEND) return results[index++];
      return {};
    });
    const run = start();
    await settle();

    for (const expected of results) {
      const action = updateBackendRequested('remote-1');
      run.channel.put(action);
      // A structured failure resolves (no throw) — the toast carries the news.
      await expect(action.promise).resolves.toEqual(expected);
    }
    expect(notify.error).toHaveBeenCalledTimes(3);
    // The daemon's message rides in the full-width description so the 2-line title never clips it.
    expect(notify.error.mock.calls[2]![1]).toEqual({
      description: 'daemon is not sitter-supervised',
    });
    expect(notify.success).not.toHaveBeenCalled();

    run.task.cancel();
    await run.task.toPromise();
  });

  it.each([
    { label: 'missing', message: undefined },
    { label: 'empty', message: '' },
    { label: 'whitespace-only', message: '   \n\t ' },
  ])(
    'toasts the generic failure copy when a failed update has a $label message (#5756)',
    async ({ message }) => {
      const result = { ok: false, reason: 'failed', ...(message === undefined ? {} : { message }) };
      invoke.mockImplementation(async (channel: string) => {
        if (channel === CONNECTION_CHANNELS.LIST)
          return { connections: [LOCAL, REMOTE], activeId: LOCAL.id, windowBackendId: LOCAL.id };
        if (channel === CONNECTION_CHANNELS.UPDATE_BACKEND) return result;
        return {};
      });
      const run = start();
      await settle();

      const action = updateBackendRequested('remote-1');
      run.channel.put(action);
      await expect(action.promise).resolves.toEqual(result);
      expect(notify.error).toHaveBeenCalledTimes(1);
      expect(notify.error).toHaveBeenCalledWith('Backend update failed', undefined);

      run.task.cancel();
      await run.task.toPromise();
    },
  );

  it('puts a present failure message in the toast description so it is not truncated', async () => {
    const result = { ok: false, reason: 'failed', message: 'daemon is not sitter-supervised' };
    invoke.mockImplementation(async (channel: string) => {
      if (channel === CONNECTION_CHANNELS.LIST)
        return { connections: [LOCAL, REMOTE], activeId: LOCAL.id, windowBackendId: LOCAL.id };
      if (channel === CONNECTION_CHANNELS.UPDATE_BACKEND) return result;
      return {};
    });
    const run = start();
    await settle();

    const action = updateBackendRequested('remote-1');
    run.channel.put(action);
    await expect(action.promise).resolves.toEqual(result);
    expect(notify.error).toHaveBeenCalledWith('Backend update failed', {
      description: 'daemon is not sitter-supervised',
    });

    run.task.cancel();
    await run.task.toPromise();
  });

  it('rejects the update action and toasts on an IPC-level failure', async () => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === CONNECTION_CHANNELS.LIST)
        return { connections: [LOCAL, REMOTE], activeId: LOCAL.id, windowBackendId: LOCAL.id };
      if (channel === CONNECTION_CHANNELS.UPDATE_BACKEND) throw new Error('bridge unavailable');
      return {};
    });
    const run = start();
    await settle();

    const action = updateBackendRequested('remote-1');
    run.channel.put(action);
    await expect(action.promise).rejects.toThrow('bridge unavailable');
    expect(notify.error).toHaveBeenCalledTimes(1);

    run.task.cancel();
    await run.task.toPromise();
  });

  describe('daemon-behind-pin toast on connect', () => {
    const BEHIND = { ...REMOTE, daemonVersion: '0.9.0', updateSupported: true };
    // The toast is scoped to the window's own backend, so the simulated
    // window is bound to the behind remote unless a test overrides it.
    const changed = (
      connections: ConnectionRecord[],
      connectedIds: string[],
      pinnedVersion?: string,
      windowBackendId: string = BEHIND.id,
    ) =>
      callbacks[CONNECTIONS_CHANGED_EVENT]!({
        connections,
        activeId: LOCAL.id,
        windowBackendId,
        connectedIds,
        ...(pinnedVersion !== undefined ? { pinnedVersion } : {}),
      });

    it('toasts once on the transition to connected, not on re-broadcasts', async () => {
      const run = start();
      await settle();

      // v-prefixed reported versions must not double the template's own "v".
      const vBehind = { ...BEHIND, daemonVersion: 'v0.9.0' };
      changed([LOCAL, vBehind], [BEHIND.id], 'v0.10.0');
      await vi.waitFor(() => expect(notify.warning).toHaveBeenCalledTimes(1));
      const [message, options] = notify.warning.mock.calls[0]!;
      // The short title shares the header row with Update + close and is
      // clamped to two lines; the full version sentence lives in the
      // full-width description so it is never truncated.
      expect(String(message)).toBe(m.layout_daemonStatus_daemonBehind_title());
      const description = String(options.description);
      expect(description).toContain('Studio Mac');
      expect(description).toContain('v0.9.0');
      expect(description).toContain('v0.10.0');
      expect(description).not.toContain('vv');
      expect(options.id).toBe(`connections-daemon-behind-${BEHIND.id}`);
      // Sticky: never auto-dismisses — dismissal is programmatic.
      expect(options.duration).toBe(Number.POSITIVE_INFINITY);
      expect(options.action.label).toEqual(expect.any(String));
      // Machine rail: it waits on its own machine, not on the one on screen.
      expect(options.stayOnMachine).toBe(true);

      // Same connected pool re-broadcast: no second toast, and the sticky
      // toast still applies — no dismissal either.
      changed([LOCAL, vBehind], [BEHIND.id], 'v0.10.0');
      await settle();
      expect(notify.warning).toHaveBeenCalledTimes(1);
      expect(notify.dismiss).not.toHaveBeenCalled();

      run.task.cancel();
      await run.task.toPromise();
    });

    it('toasts again after a disconnect/reconnect cycle', async () => {
      const run = start();
      await settle();

      changed([LOCAL, BEHIND], [BEHIND.id], '0.10.0');
      await vi.waitFor(() => expect(notify.warning).toHaveBeenCalledTimes(1));
      changed([LOCAL, BEHIND], [], '0.10.0');
      await settle();
      changed([LOCAL, BEHIND], [BEHIND.id], '0.10.0');
      await vi.waitFor(() => expect(notify.warning).toHaveBeenCalledTimes(2));

      run.task.cancel();
      await run.task.toPromise();
    });

    it('dismisses the sticky toast when the tracked backend disconnects', async () => {
      const run = start();
      await settle();

      changed([LOCAL, BEHIND], [BEHIND.id], '0.10.0');
      await vi.waitFor(() => expect(notify.warning).toHaveBeenCalledTimes(1));
      expect(notify.dismiss).not.toHaveBeenCalled();

      changed([LOCAL, BEHIND], [], '0.10.0');
      await vi.waitFor(() => expect(notify.dismiss).toHaveBeenCalledTimes(1));
      expect(notify.dismiss).toHaveBeenCalledWith(`connections-daemon-behind-${BEHIND.id}`);

      // The toast was already dismissed: a further disconnected re-broadcast
      // must not dismiss again.
      changed([LOCAL, BEHIND], [], '0.10.0');
      await settle();
      expect(notify.dismiss).toHaveBeenCalledTimes(1);

      run.task.cancel();
      await run.task.toPromise();
    });

    it('dismisses the sticky toast when the daemon comes back at/above the pin', async () => {
      const run = start();
      await settle();

      changed([LOCAL, BEHIND], [BEHIND.id], '0.10.0');
      await vi.waitFor(() => expect(notify.warning).toHaveBeenCalledTimes(1));

      // The version refresh (e.g. after a successful update) re-evaluates the
      // still-connected backend as no longer behind the pin.
      changed([LOCAL, { ...BEHIND, daemonVersion: '0.10.0' }], [BEHIND.id], '0.10.0');
      await vi.waitFor(() => expect(notify.dismiss).toHaveBeenCalledTimes(1));
      expect(notify.dismiss).toHaveBeenCalledWith(`connections-daemon-behind-${BEHIND.id}`);
      expect(notify.warning).toHaveBeenCalledTimes(1);

      run.task.cancel();
      await run.task.toPromise();
    });

    it('keeps the sticky toast through inconclusive re-broadcasts while connected', async () => {
      const run = start();
      await settle();

      changed([LOCAL, BEHIND], [BEHIND.id], '0.10.0');
      await vi.waitFor(() => expect(notify.warning).toHaveBeenCalledTimes(1));

      // Still connected, but the broadcast lost its verdict inputs (e.g. a
      // refresh raced the fire-and-forget captures): no daemonVersion, no
      // pinnedVersion, no updateSupported. None of these may dismiss.
      changed([LOCAL, { ...BEHIND, daemonVersion: undefined }], [BEHIND.id], '0.10.0');
      await settle();
      changed([LOCAL, BEHIND], [BEHIND.id], undefined);
      await settle();
      changed([LOCAL, { ...BEHIND, updateSupported: undefined }], [BEHIND.id], '0.10.0');
      await settle();
      expect(notify.dismiss).not.toHaveBeenCalled();
      expect(notify.warning).toHaveBeenCalledTimes(1);

      // A later conclusive verdict (back at the pin) still dismisses.
      changed([LOCAL, { ...BEHIND, daemonVersion: '0.10.0' }], [BEHIND.id], '0.10.0');
      await vi.waitFor(() => expect(notify.dismiss).toHaveBeenCalledTimes(1));
      expect(notify.dismiss).toHaveBeenCalledWith(`connections-daemon-behind-${BEHIND.id}`);

      run.task.cancel();
      await run.task.toPromise();
    });

    it('never dismisses when no toast was raised', async () => {
      const run = start();
      await settle();

      // Evaluated but suppressed (updateSupported: false): no toast raised,
      // so its disconnect must not fire a spurious dismiss.
      changed([LOCAL, { ...BEHIND, updateSupported: false }], [BEHIND.id], '0.10.0');
      await settle();
      changed([LOCAL, { ...BEHIND, updateSupported: false }], [], '0.10.0');
      await settle();
      expect(notify.warning).not.toHaveBeenCalled();
      expect(notify.dismiss).not.toHaveBeenCalled();

      run.task.cancel();
      await run.task.toPromise();
    });

    it('toasts on the version-bearing follow-up when the connect broadcast precedes the capture', async () => {
      const run = start();
      await settle();

      // The fire-and-forget daemonVersion capture hasn't landed yet: the
      // first 'connected' broadcast carries no version — inconclusive, so the
      // id must NOT count as evaluated.
      changed([LOCAL, { ...BEHIND, daemonVersion: null }], [BEHIND.id], '0.10.0');
      await settle();
      expect(notify.warning).not.toHaveBeenCalled();

      // The capture's write/broadcast arrives: still counts as the transition.
      changed([LOCAL, BEHIND], [BEHIND.id], '0.10.0');
      await vi.waitFor(() => expect(notify.warning).toHaveBeenCalledTimes(1));

      // Unchanged re-broadcast after the conclusive one: silent.
      changed([LOCAL, BEHIND], [BEHIND.id], '0.10.0');
      await settle();
      expect(notify.warning).toHaveBeenCalledTimes(1);

      run.task.cancel();
      await run.task.toPromise();
    });

    it('never toasts a behind daemon that reports updateSupported: false', async () => {
      const run = start();
      await settle();

      changed([LOCAL, { ...BEHIND, updateSupported: false }], [BEHIND.id], '0.10.0');
      await settle();
      expect(notify.warning).not.toHaveBeenCalled();

      // Re-broadcasts of the same conclusive state stay silent too.
      changed([LOCAL, { ...BEHIND, updateSupported: false }], [BEHIND.id], '0.10.0');
      await settle();
      expect(notify.warning).not.toHaveBeenCalled();

      run.task.cancel();
      await run.task.toPromise();
    });

    it('toasts when the flag refreshes false→true at an unchanged daemonVersion', async () => {
      const run = start();
      await settle();

      // A stale/conclusive false is evaluated but suppressed.
      changed([LOCAL, { ...BEHIND, updateSupported: false }], [BEHIND.id], '0.10.0');
      await settle();
      expect(notify.warning).not.toHaveBeenCalled();

      // The fire-and-forget capture then flips the flag with the SAME
      // daemonVersion: the refresh must re-evaluate and toast exactly once.
      changed([LOCAL, BEHIND], [BEHIND.id], '0.10.0');
      await vi.waitFor(() => expect(notify.warning).toHaveBeenCalledTimes(1));

      // Unchanged re-broadcast after the toast: silent.
      changed([LOCAL, BEHIND], [BEHIND.id], '0.10.0');
      await settle();
      expect(notify.warning).toHaveBeenCalledTimes(1);

      run.task.cancel();
      await run.task.toPromise();
    });

    it('toasts on the flag-bearing follow-up when the connect broadcast precedes the updateSupported capture', async () => {
      const run = start();
      await settle();

      // The fire-and-forget updateSupported capture hasn't landed yet:
      // unknown is inconclusive, so the id must NOT count as evaluated.
      changed([LOCAL, { ...BEHIND, updateSupported: null }], [BEHIND.id], '0.10.0');
      await settle();
      expect(notify.warning).not.toHaveBeenCalled();

      // The capture's write/broadcast arrives: still counts as the transition.
      changed([LOCAL, BEHIND], [BEHIND.id], '0.10.0');
      await vi.waitFor(() => expect(notify.warning).toHaveBeenCalledTimes(1));

      run.task.cancel();
      await run.task.toPromise();
    });

    it('announces an already-connected behind backend once at startup hydration', async () => {
      invoke.mockImplementation(async (channel: string) => {
        if (channel === CONNECTION_CHANNELS.LIST)
          return {
            connections: [LOCAL, BEHIND],
            activeId: LOCAL.id,
            windowBackendId: BEHIND.id,
            connectedIds: [BEHIND.id],
            pinnedVersion: '0.10.0',
          };
        return {};
      });
      const run = start();
      await vi.waitFor(() => expect(notify.warning).toHaveBeenCalledTimes(1));

      // The first post-hydration broadcast of the same pool stays silent —
      // the hydration announcement seeded the tracker.
      changed([LOCAL, BEHIND], [BEHIND.id], '0.10.0');
      await settle();
      expect(notify.warning).toHaveBeenCalledTimes(1);

      run.task.cancel();
      await run.task.toPromise();
    });

    it('stays silent for equal/newer/unknown versions, missing pin, local sidecar, and not-connected', async () => {
      const run = start();
      await settle();

      const equal = { ...BEHIND, id: 'remote-eq', daemonVersion: '0.10.0' };
      const newer = { ...BEHIND, id: 'remote-new', daemonVersion: '0.11.0' };
      const unknown = { ...BEHIND, id: 'remote-unk', daemonVersion: null };
      const notConnected = { ...BEHIND, id: 'remote-off', daemonVersion: '0.9.0' };
      const pool = [LOCAL, equal, newer, unknown, notConnected];
      const connectedIds = [equal.id, newer.id, unknown.id];
      // One broadcast per window-backend binding: each candidate is evaluated
      // as the window's own backend and must still stay silent.
      for (const own of [LOCAL.id, equal.id, newer.id, unknown.id, notConnected.id]) {
        changed(pool, connectedIds, '0.10.0', own);
      }
      await settle();
      expect(notify.warning).not.toHaveBeenCalled();

      // Behind but no pinned version reported: silent.
      changed([LOCAL, BEHIND], [BEHIND.id]);
      await settle();
      expect(notify.warning).not.toHaveBeenCalled();

      run.task.cancel();
      await run.task.toPromise();
    });

    it("never toasts a behind daemon that is not the window's own backend", async () => {
      const run = start();
      await settle();

      // Window bound to the local backend: another backend's behind daemon
      // is not this window's to announce.
      changed([LOCAL, BEHIND], [BEHIND.id], '0.10.0', LOCAL.id);
      await settle();
      expect(notify.warning).not.toHaveBeenCalled();

      // Window bound to a different remote: same silence.
      const other = { ...REMOTE, id: 'remote-2', daemonVersion: '0.10.0' };
      changed([LOCAL, BEHIND, other], [BEHIND.id, other.id], '0.10.0', other.id);
      await settle();
      expect(notify.warning).not.toHaveBeenCalled();

      // The skipped backend was never marked evaluated: the window that owns
      // it still announces on its own broadcast.
      changed([LOCAL, BEHIND], [BEHIND.id], '0.10.0', BEHIND.id);
      await vi.waitFor(() => expect(notify.warning).toHaveBeenCalledTimes(1));
      expect(notify.warning.mock.calls[0]![1].id).toBe(`connections-daemon-behind-${BEHIND.id}`);

      run.task.cancel();
      await run.task.toPromise();
    });

    it('dispatches updateBackendRequested for the right id when Update is clicked', async () => {
      invoke.mockImplementation(async (channel: string) => {
        if (channel === CONNECTION_CHANNELS.LIST)
          return { connections: [LOCAL], activeId: LOCAL.id, windowBackendId: LOCAL.id };
        if (channel === CONNECTION_CHANNELS.UPDATE_BACKEND) return { ok: true };
        return {};
      });
      const run = start();
      await settle();

      changed([LOCAL, BEHIND], [BEHIND.id], '0.10.0');
      await vi.waitFor(() => expect(notify.warning).toHaveBeenCalledTimes(1));
      const [, options] = notify.warning.mock.calls[0]!;
      options.action.onClick();
      await vi.waitFor(() =>
        expect(invoke).toHaveBeenCalledWith(CONNECTION_CHANNELS.UPDATE_BACKEND, {
          id: BEHIND.id,
        }),
      );
      // The outcome surfaces via the existing per-result update toast.
      await vi.waitFor(() => expect(notify.success).toHaveBeenCalledTimes(1));

      run.task.cancel();
      await run.task.toPromise();
    });

    it('toasts the local entry once its adopted external daemon is captured behind the pin', async () => {
      const run = start();
      await settle();

      // Sidecar-shaped local record (no captured version/flag): inconclusive,
      // silent, and not marked evaluated.
      changed([LOCAL], [LOCAL.id], '0.10.0', LOCAL.id);
      await settle();
      expect(notify.warning).not.toHaveBeenCalled();

      // The external-daemon capture enriches the local record: toast once.
      const localExternal = { ...LOCAL, daemonVersion: '0.9.0', updateSupported: true };
      changed([localExternal], [LOCAL.id], '0.10.0', LOCAL.id);
      await vi.waitFor(() => expect(notify.warning).toHaveBeenCalledTimes(1));
      const [, options] = notify.warning.mock.calls[0]!;
      expect(String(options.description)).toContain('This computer');
      expect(String(options.description)).toContain('v0.9.0');
      expect(String(options.description)).toContain('v0.10.0');
      expect(options.id).toBe(`connections-daemon-behind-${LOCAL.id}`);

      // Unchanged re-broadcast: silent.
      changed([localExternal], [LOCAL.id], '0.10.0', LOCAL.id);
      await settle();
      expect(notify.warning).toHaveBeenCalledTimes(1);

      run.task.cancel();
      await run.task.toPromise();
    });

    it("names the local entry's toast via the localized label, not the persisted fallback", async () => {
      const run = start();
      await settle();

      // The main-process record's `label` is an untranslated English
      // fallback — the toast must use the localized message instead (same as
      // DeviceRow), so a divergent persisted label never leaks through.
      const localExternal = {
        ...LOCAL,
        label: 'persisted-fallback-label',
        daemonVersion: '0.9.0',
        updateSupported: true,
      };
      changed([localExternal], [LOCAL.id], '0.10.0', LOCAL.id);
      await vi.waitFor(() => expect(notify.warning).toHaveBeenCalledTimes(1));
      const [, options] = notify.warning.mock.calls[0]!;
      expect(String(options.description)).toContain('This computer');
      expect(String(options.description)).not.toContain('persisted-fallback-label');

      run.task.cancel();
      await run.task.toPromise();
    });

    it("dispatches updateBackendRequested for the local entry when its toast's Update is clicked", async () => {
      invoke.mockImplementation(async (channel: string) => {
        if (channel === CONNECTION_CHANNELS.LIST)
          return { connections: [LOCAL], activeId: LOCAL.id, windowBackendId: LOCAL.id };
        if (channel === CONNECTION_CHANNELS.UPDATE_BACKEND) return { ok: true };
        return {};
      });
      const run = start();
      await settle();

      const localExternal = { ...LOCAL, daemonVersion: '0.9.0', updateSupported: true };
      changed([localExternal], [LOCAL.id], '0.10.0', LOCAL.id);
      await vi.waitFor(() => expect(notify.warning).toHaveBeenCalledTimes(1));
      const [, options] = notify.warning.mock.calls[0]!;
      options.action.onClick();
      await vi.waitFor(() =>
        expect(invoke).toHaveBeenCalledWith(CONNECTION_CHANNELS.UPDATE_BACKEND, {
          id: LOCAL.id,
        }),
      );
      // The outcome surfaces via the existing per-result update toast.
      await vi.waitFor(() => expect(notify.success).toHaveBeenCalledTimes(1));

      run.task.cancel();
      await run.task.toPromise();
    });

    it('never toasts the local entry when its external daemon reports updateSupported: false', async () => {
      const run = start();
      await settle();

      const localExternal = { ...LOCAL, daemonVersion: '0.9.0', updateSupported: false };
      changed([localExternal], [LOCAL.id], '0.10.0', LOCAL.id);
      await settle();
      expect(notify.warning).not.toHaveBeenCalled();

      run.task.cancel();
      await run.task.toPromise();
    });
  });
});
