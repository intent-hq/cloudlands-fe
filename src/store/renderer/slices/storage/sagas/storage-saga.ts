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
  delay,
  put,
  race,
  take,
  takeEvery,
  takeLatest,
  type SagaGenerator,
} from 'typed-redux-saga';
import { appClient } from '$lib/client';
import {
  backendSubscribe,
  backendUnsubscribe,
  onBackendNotification,
  onBackendReconnected,
} from '$lib/client/live/backend-transport';
import { notify } from '$lib/components/patterns/notify';
import { formatBytesBinary } from '$lib/i18n/format';
import { m } from '$shared/paraglide/messages.js';
import { store } from '$store/renderer/store';
import {
  storageCategoryChanged,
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

const STORAGE_EVENT_TYPES = ['storage:updated', 'storage:cleanup-completed'] as const;
const MAX_DELETE_BATCH = 100;

type StorageChannelSignal = 'event' | 'reconnected';

function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return String(err);
}

function createStorageEventsChannel(): EventChannel<StorageChannelSignal> {
  return eventChannel<StorageChannelSignal>((emit) => {
    const unlistenNotification = onBackendNotification((raw) => {
      const msg = raw as {
        method?: string;
        params?: { event?: { type?: string }; type?: string };
      };
      const eventType = msg?.params?.event?.type ?? msg?.params?.type;
      if (eventType === 'storage:updated' || eventType === 'storage:cleanup-completed') {
        emit('event');
      }
    });
    const unlistenReconnect = onBackendReconnected(() => {
      emit('reconnected');
    });
    return () => {
      unlistenNotification();
      unlistenReconnect();
    };
  });
}

function* fetchStorageStatus(rangeHours: StorageRangeHours, category: string): SagaGenerator<void> {
  try {
    const result = yield* call(() =>
      appClient.storage.status({
        rangeHours,
        category: category === 'all' ? undefined : category,
      }),
    );
    yield* put(storageStatusLoaded(rangeHours, category, result));
  } catch (err) {
    yield* put(storageStatusFailed(errorMessage(err)));
  }
}

function* handleStatusRequested(
  action: ReturnType<typeof storageStatusRequested>,
): SagaGenerator<void> {
  const rangeHours = action.payload[0] ?? store.state.storage.rangeHours;
  const category = action.payload[1] ?? store.state.storage.category;
  yield* call(fetchStorageStatus, rangeHours, category);
}

function* handleRangeChanged(action: ReturnType<typeof storageRangeChanged>): SagaGenerator<void> {
  const [rangeHours] = action.payload;
  yield* call(fetchStorageStatus, rangeHours, store.state.storage.category);
}

function* handleCategoryChanged(
  action: ReturnType<typeof storageCategoryChanged>,
): SagaGenerator<void> {
  const [category] = action.payload;
  yield* call(fetchStorageStatus, store.state.storage.rangeHours, category);
}

function* handleScanRequested(
  action: ReturnType<typeof storageScanRequested>,
): SagaGenerator<void> {
  const [force = true] = action.payload;
  try {
    const res = yield* call(() => appClient.storage.scan(force));
    yield* put(storageScanSettled(res.scanning));
    if (!res.scanning) {
      yield* call(fetchStorageStatus, store.state.storage.rangeHours, store.state.storage.category);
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
    let totalDeleted = 0;
    let totalBytesFreed = 0;
    let firstFailure: string | null = null;
    for (let offset = 0; offset < itemIds.length; offset += MAX_DELETE_BATCH) {
      const batch = itemIds.slice(offset, offset + MAX_DELETE_BATCH);
      const res = yield* call(() => appClient.storage.delete(batch));
      totalDeleted += res.deleted.length;
      totalBytesFreed += res.totalBytesFreed;
      if (!firstFailure && res.failed.length > 0) {
        firstFailure = res.failed[0].error || m.settings_storage_delete_failed();
      }
    }
    if (totalDeleted > 0) {
      notify.success(
        m.settings_storage_delete_success({
          size: formatBytesBinary(totalBytesFreed),
        }),
      );
    }
    if (firstFailure) {
      notify.error(firstFailure);
    }
    yield* call(fetchStorageStatus, store.state.storage.rangeHours, store.state.storage.category);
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
    yield* call(fetchStorageStatus, store.state.storage.rangeHours, store.state.storage.category);
  } catch (err) {
    notify.error(errorMessage(err) || m.settings_storage_cleanup_failed());
  } finally {
    yield* put(storageCleanupSettled());
  }
}

interface StorageSubscriptionLease {
  closed: boolean;
  subscriptionId: string | null;
}

async function acquireStorageSubscription(lease: StorageSubscriptionLease): Promise<void> {
  try {
    const res = await backendSubscribe({ eventTypes: [...STORAGE_EVENT_TYPES] });
    const subId = res?.subscriptionId ?? null;
    if (!subId) return;
    if (lease.closed) {
      await unsubscribeStorageEvents(subId);
      return;
    }
    lease.subscriptionId = subId;
  } catch {
    // Offline or mock transport — fall back cleanly to manual status reads.
  }
}

async function unsubscribeStorageEvents(subscriptionId: string | null): Promise<void> {
  if (!subscriptionId) return;
  try {
    await backendUnsubscribe(subscriptionId);
  } catch {
    // Best-effort teardown on close.
  }
}

function* watchLiveStorageEvents(): SagaGenerator<void> {
  const lease: StorageSubscriptionLease = { closed: false, subscriptionId: null };
  const channel = yield* call(createStorageEventsChannel);
  try {
    // Subscribe before loading initial status so a triggered background scan's
    // completion event cannot race ahead of registration; runs inside the
    // forked task so `storagePageClosed` can cancel at any point without leak.
    yield* call(acquireStorageSubscription, lease);
    yield* put(storageStatusRequested(store.state.storage.rangeHours));
    while (true) {
      const signal = yield* take(channel);
      if (signal === 'reconnected') {
        lease.subscriptionId = null;
        yield* call(acquireStorageSubscription, lease);
        yield* put(storageStatusRequested(store.state.storage.rangeHours));
        continue;
      }
      // Coalesce bursty updates briefly before re-fetching.
      yield* delay(250);
      yield* put(storageStatusRequested(store.state.storage.rangeHours));
    }
  } finally {
    lease.closed = true;
    const activeSubId = lease.subscriptionId;
    lease.subscriptionId = null;
    channel.close();
    yield* call(unsubscribeStorageEvents, activeSubId);
  }
}

function* handleStoragePageOpened(): SagaGenerator<void> {
  yield* race({
    closed: take(storagePageClosed),
    live: call(watchLiveStorageEvents),
  });
}

export function* storageSaga(): SagaGenerator<void> {
  yield* takeLatest(storagePageOpened, handleStoragePageOpened);
  yield* takeLatest(storageStatusRequested, handleStatusRequested);
  yield* takeLatest(storageRangeChanged, handleRangeChanged);
  yield* takeLatest(storageCategoryChanged, handleCategoryChanged);
  yield* takeLatest(storageScanRequested, handleScanRequested);
  yield* takeEvery(storageDeleteRequested, handleDeleteRequested);
  yield* takeLatest(storageRunCleanupRequested, handleRunCleanupRequested);
}
