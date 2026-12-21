/**
 * Intent account saga: mirrors main's session state (first read plus every
 * `cloud-account:changed` push) and carries the user's requests to main.
 * Main runs the browser sign-in and holds every token; the renderer never
 * talks to the account API.
 */

import { buffers, eventChannel, type EventChannel } from 'redux-saga';
import { all, call, fork, put, take, takeEvery, takeLatest, takeLeading } from 'typed-redux-saga';

import { notify } from '$lib/components/patterns/notify';
import { electronAPI } from '$lib/client/live/backend-transport';
import { createLogger } from '$lib/utils/client-logger';
import { IPC_CHANNELS } from '$shared/ipc-registry';
import { m } from '$shared/paraglide/messages.js';
import type {
  CloudAccountProvider,
  CloudAccountSnapshot,
  CloudTenantRemovedEvent,
} from '$shared/types/cloud-account';
import {
  cloudAccountLabRequested,
  cloudAccountSignInCancelled,
  cloudAccountSignInRequested,
  cloudAccountSignOutFinished,
  cloudAccountSignOutRequested,
  cloudAccountStateReceived,
} from '../cloud-account-slice';

const logger = createLogger('CloudAccountSaga');
const CHANNELS = IPC_CHANNELS.CLOUD_ACCOUNT;

/** One function per request, each naming its channel, so the wire surface stays auditable. */
const cloudAccountRequests = {
  getState: async (): Promise<CloudAccountSnapshot | null> =>
    ((await electronAPI()?.invoke(CHANNELS.GET_STATE, {})) as CloudAccountSnapshot | undefined) ??
    null,
  setLab: async (enabled: boolean): Promise<CloudAccountSnapshot | null> =>
    ((await electronAPI()?.invoke(CHANNELS.SET_LAB, { enabled })) as
      CloudAccountSnapshot | undefined) ?? null,
  signIn: async (provider: CloudAccountProvider): Promise<CloudAccountSnapshot | null> =>
    ((await electronAPI()?.invoke(CHANNELS.SIGN_IN, { provider })) as
      CloudAccountSnapshot | undefined) ?? null,
  cancelSignIn: async (): Promise<CloudAccountSnapshot | null> =>
    ((await electronAPI()?.invoke(CHANNELS.CANCEL_SIGN_IN, {})) as
      CloudAccountSnapshot | undefined) ?? null,
  signOut: async (): Promise<CloudAccountSnapshot | null> =>
    ((await electronAPI()?.invoke(CHANNELS.SIGN_OUT, {})) as CloudAccountSnapshot | undefined) ??
    null,
};

function createChangedChannel(): EventChannel<CloudAccountSnapshot> {
  return eventChannel<CloudAccountSnapshot>((emit) => {
    const api = electronAPI();
    if (!api?.on) return () => {};
    const listenerId = api.on(CHANNELS.CHANGED, (state: CloudAccountSnapshot) => emit(state));
    return () => api.offById(CHANNELS.CHANGED, listenerId);
  }, buffers.sliding<CloudAccountSnapshot>(1));
}

function createTenantRemovedChannel(): EventChannel<CloudTenantRemovedEvent> {
  return eventChannel<CloudTenantRemovedEvent>((emit) => {
    const api = electronAPI();
    if (!api?.on) return () => {};
    const listenerId = api.on(CHANNELS.TENANT_REMOVED, (event: CloudTenantRemovedEvent) =>
      emit(event),
    );
    return () => api.offById(CHANNELS.TENANT_REMOVED, listenerId);
  }, buffers.expanding<CloudTenantRemovedEvent>());
}

/** Main sends this only to the renderer a window shows, so each window says it once. */
function* watchTenantRemoved() {
  const channel = yield* call(createTenantRemovedChannel);
  try {
    while (true) {
      const { name } = yield* take(channel);
      if (typeof name !== 'string') continue;
      yield* call(notify.info, m.cloudTenant_removed_toast({ name }));
    }
  } finally {
    channel.close();
  }
}

function* receive(state: CloudAccountSnapshot | null) {
  if (state) yield* put(cloudAccountStateReceived(state));
}

function* watchChanges() {
  const channel = yield* call(createChangedChannel);
  try {
    try {
      yield* receive(yield* call(cloudAccountRequests.getState));
    } catch (error) {
      logger.warn('cloud account state read failed', error);
    }
    while (true) {
      const state = yield* take(channel);
      yield* put(cloudAccountStateReceived(state));
    }
  } finally {
    channel.close();
  }
}

function* handleLab({ payload: [enabled] }: ReturnType<typeof cloudAccountLabRequested>) {
  try {
    yield* receive(yield* call(cloudAccountRequests.setLab, enabled));
  } catch (error) {
    logger.warn('cloud account Labs switch failed', error);
  }
}

function* handleSignIn({ payload: [provider] }: ReturnType<typeof cloudAccountSignInRequested>) {
  try {
    yield* receive(yield* call(cloudAccountRequests.signIn, provider));
  } catch (error) {
    logger.warn('cloud account sign-in request failed', error);
  }
}

function* handleCancel() {
  try {
    yield* receive(yield* call(cloudAccountRequests.cancelSignIn));
  } catch (error) {
    logger.warn('cloud account cancel failed', error);
  }
}

function* handleSignOut() {
  try {
    yield* receive(yield* call(cloudAccountRequests.signOut));
  } catch (error) {
    logger.warn('cloud account sign-out failed', error);
  } finally {
    yield* put(cloudAccountSignOutFinished());
  }
}

export function* cloudAccountSaga() {
  yield* all([
    fork(watchChanges),
    fork(watchTenantRemoved),
    takeLatest(cloudAccountLabRequested, handleLab),
    takeLeading(cloudAccountSignInRequested, handleSignIn),
    takeEvery(cloudAccountSignInCancelled, handleCancel),
    takeLeading(cloudAccountSignOutRequested, handleSignOut),
  ]);
}
