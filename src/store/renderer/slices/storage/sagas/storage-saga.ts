/**
 * Storage Settings Saga
 *
 * Loads `storage.status`, triggers background scans, executes manual/proactive
 * cleanup actions via `appClient.storage`, and keeps the view fresh when
 * `storage:updated` or `storage:cleanup-completed` events arrive.
 */

import { eventChannel, type EventChannel } from 'redux-saga';
import {
  call,
  cancel,
  delay,
  fork,
  put,
  take,
  takeEvery,
  takeLatest,
  type SagaGenerator,
} from 'typed-redux-saga';
import type { Task } from 'redux-saga';
import { appClient } from '$lib/client';
import { resolveBackendTransport } from '$lib/client/live/backend-transport-factory';
import { notify } from '$lib/components/patterns/notify';
import { formatBytesBinary } from '$lib/i18n/format';
import { m } from '$shared/paraglide/messages.js';
import { store } from '$store/renderer/store';
import {
  storageCleanupSettled,
  storageDeleteRequested,
  storageDeleteSettled,
  storagePageClosed,
  storagePageOpened,
  storageRangeChanged,
  storageRunCleanupRequested,
  storageScanRequested,
  storageScanSettled,
  storageStatusFailed,
  storageStatusLoaded,
  storageStatusRequested,
  type StorageRangeHours,
} from '../storage-slice';

function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return String(err);
}

function createStorageEventsChannel(): EventChannel<string> {
  return eventChannel<string>((emit) => {
    const transport = resolveBackendTransport();
    const unlisten = transport.onNotification((raw: unknown) => {
      const msg = raw as {
        method?: string;
        params?: { event?: { type?: string }; type?: string };
      };
      const eventType = msg?.params?.event?.type ?? msg?.params?.type;
      if (eventType === 'storage:updated' || eventType === 'storage:cleanup-completed') {
        emit(eventType);
      }
    });
    return () => {
      unlisten();
    };
  });
}

function* fetchStorageStatus(rangeHours: StorageRangeHours): SagaGenerator<void> {
  try {
    const result = yield* call(() => appClient.storage.status(rangeHours));
    yield* put(storageStatusLoaded(rangeHours, result));
  } catch (err) {
    yield* put(storageStatusFailed(errorMessage(err)));
  }
}

function* handleStatusRequested(
  action: ReturnType<typeof storageStatusRequested>,
): SagaGenerator<void> {
  const rangeHours = action.payload[0] ?? store.state.storage.rangeHours;
  yield* call(fetchStorageStatus, rangeHours);
}

function* handleRangeChanged(action: ReturnType<typeof storageRangeChanged>): SagaGenerator<void> {
  const [rangeHours] = action.payload;
  yield* call(fetchStorageStatus, rangeHours);
}

function* handleScanRequested(action: ReturnType<typeof storageScanRequested>): SagaGenerator<void> {
  const [force = true] = action.payload;
  try {
    const res = yield* call(() => appClient.storage.scan(force));
    yield* put(storageScanSettled(res.scanning));
    if (!res.scanning) {
      yield* call(fetchStorageStatus, store.state.storage.rangeHours);
    }
  } catch (err) {
    yield* put(storageStatusFailed(errorMessage(err)));
    notify.error(m.settings_storage_scan_failed());
  }
}

function* handleDeleteRequested(
  action: ReturnType<typeof storageDeleteRequested>,
): SagaGenerator<void> {
  const [itemIds] = action.payload;
  try {
    const res = yield* call(() => appClient.storage.delete(itemIds));
    if (res.deleted.length > 0) {
      notify.success(
        m.settings_storage_delete_success({
          size: formatBytesBinary(res.totalBytesFreed),
        }),
      );
    }
    if (res.failed.length > 0) {
      notify.error(res.failed[0].error || m.settings_storage_delete_failed());
    }
    yield* call(fetchStorageStatus, store.state.storage.rangeHours);
  } catch (err) {
    notify.error(errorMessage(err) || m.settings_storage_delete_failed());
  } finally {
    yield* put(storageDeleteSettled(itemIds));
  }
}

function* handleRunCleanupRequested(
  action: ReturnType<typeof storageRunCleanupRequested>,
): SagaGenerator<void> {
  const [options] = action.payload;
  try {
    const res = yield* call(() =>
      appClient.storage.runCleanup({
        dryRun: false,
        includeArchivedWorkspaces: options?.includeArchivedWorkspaces,
      }),
    );
    if (res.deleted.length > 0) {
      notify.success(
        m.settings_storage_cleanup_success({
          size: formatBytesBinary(res.totalBytesFreed),
        }),
      );
    } else {
      notify.info(m.settings_storage_cleanup_nothingToClean());
    }
    yield* call(fetchStorageStatus, store.state.storage.rangeHours);
  } catch (err) {
    notify.error(errorMessage(err) || m.settings_storage_cleanup_failed());
  } finally {
    yield* put(storageCleanupSettled());
  }
}

function* watchLiveStorageEvents(): SagaGenerator<void> {
  const channel = yield* call(createStorageEventsChannel);
  try {
    while (true) {
      yield* take(channel);
      // Coalesce bursty updates briefly before re-fetching.
      yield* delay(250);
      yield* put(storageStatusRequested(store.state.storage.rangeHours));
    }
  } finally {
    channel.close();
  }
}

function* watchStoragePageLifecycle(): SagaGenerator<void> {
  let listenerTask: Task | null = null;
  while (true) {
    const action = yield* take([storagePageOpened, storagePageClosed]);
    if (action.type === storagePageOpened.type) {
      yield* put(storageStatusRequested(store.state.storage.rangeHours));
      if (!listenerTask) {
        listenerTask = (yield* fork(watchLiveStorageEvents)) as unknown as Task;
      }
    } else if (action.type === storagePageClosed.type && listenerTask) {
      yield* cancel(listenerTask);
      listenerTask = null;
    }
  }
}

export function* storageSaga(): SagaGenerator<void> {
  yield* fork(watchStoragePageLifecycle);
  yield* takeLatest(storageStatusRequested, handleStatusRequested);
  yield* takeLatest(storageRangeChanged, handleRangeChanged);
  yield* takeLatest(storageScanRequested, handleScanRequested);
  yield* takeEvery(storageDeleteRequested, handleDeleteRequested);
  yield* takeLatest(storageRunCleanupRequested, handleRunCleanupRequested);
}
