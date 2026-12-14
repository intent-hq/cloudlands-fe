import { takeLatestFromSelector } from '@themislib/themis/saga';
import { channel } from 'redux-saga';
import { all, call, cancelled, delay, join, put, takeEvery } from 'typed-redux-saga';
import { notify } from '$lib/components/patterns/notify';
import { m } from '$shared/paraglide/messages.js';
import { getModelsForProviderForLoadingState } from '../../model/model-utils';
import { setLoadingStateForProvider } from '../../model/model-slice';
import {
  selectNormalizedProviderId,
  selectProviderDisplayName,
} from '../../provider-catalog/provider-catalog-selectors';
import {
  selectObservedModelProviders,
  selectObservedModelProviderKeys,
  selectProviderModelsCacheEntry,
  selectProviderModelsClearEpoch,
  selectProviderModelsRequests,
} from '../provider-models-selectors';
import {
  providerModelsCacheCleared,
  providerModelsLoaded,
  providerModelsRequested,
  providerModelsRequestStarted,
  providerModelsRequestSettled,
} from '../provider-models-slice';
import type { ProviderModelsRequest, ProviderModelsRequestMode } from '../provider-models-types';
import { takeLatestInContext } from '../../../utils/context-saga-effects';
import { providerModelsContextKey } from '../provider-models-utils';
import { hostExecutionInvalidated } from '../../host-execution/host-execution-slice';
import type { ModelWarningKind } from '$shared/models/wire-model-info';

/** @internal Wait past the daemon's 60s `MODELS_NEGATIVE_TTL` before one automatic recovery probe. */
export const EMPTY_WARNING_RETRY_DELAY_MS = 65_000;

function isRetryableEmptyWarning(warningKind: ModelWarningKind | undefined): boolean {
  return warningKind !== 'cli-missing' && warningKind !== 'prerequisite-missing';
}

type CatalogRead = {
  providerId: string;
  workspaceId?: string;
  mode: ProviderModelsRequestMode | null;
};

type RetrySchedule = {
  providerId: string;
  workspaceId?: string;
  epoch: number | null;
};

/** One catalog coordinator, composed by the registered modelReloadSaga. */
export function* providerModelsSaga() {
  // Coalescing metadata only; the shared keyed watcher owns task lifetime.
  const flights = new Map<
    string,
    {
      providerId: string;
      workspaceId?: string;
      mode: ProviderModelsRequestMode;
      invalidated: boolean;
    }
  >();
  const reads = channel<CatalogRead>();
  const retries = channel<RetrySchedule>();
  // Pending debounce admissions, not catalog state. Retain additions across
  // membership bursts, and remember which request existed when each arrived.
  const pendingObservations = new Map<
    string,
    { providerId: string; workspaceId?: string; requestId?: string }
  >();
  // Metadata only; `retryWatcher` (takeLatestInContext) owns retry task lifetime.
  const scheduledRetries = new Map<string, RetrySchedule>();
  const autoRetriedKeys = new Set<string>();
  let autoRetryEpoch = 0;

  function syncAutoRetryEpoch(epoch: number) {
    if (epoch !== autoRetryEpoch) {
      autoRetryEpoch = epoch;
      autoRetriedKeys.clear();
    }
  }

  function* cancelAutoRetry(key: string) {
    const entry = scheduledRetries.get(key);
    if (!entry) return;
    scheduledRetries.delete(key);
    yield* put(retries, {
      providerId: entry.providerId,
      workspaceId: entry.workspaceId,
      epoch: null,
    });
  }

  function* cancelAllAutoRetries() {
    const entries = [...scheduledRetries.values()];
    scheduledRetries.clear();
    autoRetriedKeys.clear();
    for (const entry of entries) {
      yield* put(retries, {
        providerId: entry.providerId,
        workspaceId: entry.workspaceId,
        epoch: null,
      });
    }
  }

  function* scheduleAutoRetry(
    key: string,
    providerId: string,
    workspaceId: string | undefined,
    epoch: number,
  ) {
    syncAutoRetryEpoch(epoch);
    if (autoRetriedKeys.has(key)) return;
    const schedule: RetrySchedule = { providerId, workspaceId, epoch };
    scheduledRetries.set(key, schedule);
    yield* put(retries, schedule);
  }

  function* retryAfterNegativeTtl(schedule: RetrySchedule) {
    const { providerId, workspaceId, epoch } = schedule;
    if (epoch === null) return;
    const key = providerModelsContextKey(providerId, workspaceId);
    try {
      yield* delay(EMPTY_WARNING_RETRY_DELAY_MS);
      if (scheduledRetries.get(key) === schedule) scheduledRetries.delete(key);
      if ((yield* selectProviderModelsClearEpoch.effect()) !== epoch) return;
      const observed = yield* selectObservedModelProviders.effect();
      if (!observed[key]) return;
      const cached = yield* selectProviderModelsCacheEntry.effect(providerId, workspaceId);
      if (!cached || cached.models.length > 0 || !cached.warning) return;
      if (!isRetryableEmptyWarning(cached.warningKind)) return;
      autoRetriedKeys.add(key);
      yield* put(providerModelsRequested(providerId, 'background', workspaceId));
    } finally {
      if ((yield* cancelled()) && scheduledRetries.get(key) === schedule) {
        scheduledRetries.delete(key);
      }
    }
  }

  function* load({ providerId, workspaceId, mode }: CatalogRead) {
    if (mode === null) return;
    const key = providerModelsContextKey(providerId, workspaceId);
    if (mode !== 'silentRetry') {
      yield* call(cancelAutoRetry, key);
    }
    if (mode === 'refresh' || mode === 'retry') autoRetriedKeys.delete(key);
    const flight = { providerId, workspaceId, mode, invalidated: false };
    flights.set(key, flight);
    try {
      do {
        flight.invalidated = false;
        const request: ProviderModelsRequest = {
          providerId,
          workspaceId,
          requestId: crypto.randomUUID(),
          epoch: yield* selectProviderModelsClearEpoch.effect(),
          mode: flight.mode,
          status: 'loading',
        };
        yield* put(providerModelsRequestStarted(request));
        try {
          const result =
            request.mode === 'refresh' || request.mode === 'retry'
              ? yield* call(getModelsForProviderForLoadingState, providerId, {
                  forceRefresh: true,
                  ...(workspaceId ? { workspaceId } : {}),
                })
              : yield* call(
                  getModelsForProviderForLoadingState,
                  providerId,
                  ...(workspaceId ? [{ workspaceId }] : []),
                );
          if ((yield* selectProviderModelsClearEpoch.effect()) !== request.epoch) continue;
          if (request.mode !== 'silentRetry' || result.models.length > 0) {
            yield* put(providerModelsLoaded(providerId, result, request.epoch, workspaceId));
          }
          if (!workspaceId && (request.mode !== 'silentRetry' || result.models.length > 0)) {
            const { models: _models, ...labels } = result;
            yield* put(setLoadingStateForProvider({ ...labels, providerId, status: 'success' }));
          }
          yield* put(providerModelsRequestSettled({ ...request, status: 'success' }));
          if (result.models.length > 0) {
            yield* call(cancelAutoRetry, key);
            autoRetriedKeys.delete(key);
          } else if (
            request.mode !== 'silentRetry' &&
            result.warning &&
            isRetryableEmptyWarning(result.warningKind)
          ) {
            yield* call(scheduleAutoRetry, key, providerId, workspaceId, request.epoch);
          }
          if (request.mode === 'silentRetry' && result.models.length === 0)
            yield* call(warnNoModels, providerId, workspaceId);
        } catch (error) {
          if ((yield* selectProviderModelsClearEpoch.effect()) !== request.epoch) continue;
          const message = error instanceof Error ? error.message : String(error);
          yield* put(providerModelsRequestSettled({ ...request, status: 'error', error: message }));
          if (request.mode === 'silentRetry') {
            yield* call(warnNoModels, providerId, workspaceId);
          } else if (!workspaceId) {
            yield* put(setLoadingStateForProvider({ providerId, status: 'error', error: message }));
          }
        } finally {
          if (yield* cancelled())
            yield* put(providerModelsRequestSettled({ ...request, status: 'cancelled' }));
          if (flight.invalidated) flight.mode = 'background';
        }
        flight.mode = 'background';
      } while (flight.invalidated);
    } finally {
      if (flights.get(key) === flight) flights.delete(key);
    }
  }

  function* warnNoModels(providerId: string, workspaceId?: string) {
    const provider = yield* selectProviderDisplayName.effect(providerId, workspaceId);
    yield* call(notify.warning, m.chat_modelPicker_noModelsForProvider_toast({ provider }), {
      description: m.chat_modelPicker_tryRefreshing_description(),
    });
  }

  function* request(providerId: string, mode: ProviderModelsRequestMode, workspaceId?: string) {
    providerId = yield* selectNormalizedProviderId.effect(providerId, workspaceId);
    const previous = flights.get(providerModelsContextKey(providerId, workspaceId));
    if (previous) {
      // Background membership changes join a forced probe; they cannot replace
      // it with stale cached data. Repeated refresh/retry clicks join that probe.
      if (mode === 'background' || previous.mode === 'refresh' || previous.mode === 'retry') return;
    }
    yield* put(reads, { providerId, workspaceId, mode });
  }

  function* prune() {
    const observed = yield* selectObservedModelProviders.effect();
    for (const [key, { providerId, workspaceId }] of flights) {
      if (!observed[key]) yield* put(reads, { providerId, workspaceId, mode: null });
    }
    for (const key of [...scheduledRetries.keys()]) {
      if (!observed[key]) {
        yield* call(cancelAutoRetry, key);
        autoRetriedKeys.delete(key);
      }
    }
    for (const key of [...autoRetriedKeys]) {
      if (!observed[key]) autoRetriedKeys.delete(key);
    }
  }

  try {
    const watcher = yield* takeLatestInContext(
      reads,
      ({ providerId, workspaceId }) => providerModelsContextKey(providerId, workspaceId),
      load,
    );
    const retryWatcher = yield* takeLatestInContext(
      retries,
      ({ providerId, workspaceId }) => providerModelsContextKey(providerId, workspaceId),
      retryAfterNegativeTtl,
    );
    yield* takeEvery(
      providerModelsRequested,
      function* ({ payload: [providerId, mode, workspaceId] }) {
        yield* call(request, providerId, mode, workspaceId);
      },
    );
    yield* takeLatestFromSelector(selectObservedModelProviderKeys, function* ({ prevPayload }) {
      yield* call(prune);
      const observed = yield* selectObservedModelProviders.effect();
      for (const key of pendingObservations.keys()) {
        if (!observed[key]) pendingObservations.delete(key);
      }
      for (const [key, { providerId, workspaceId }] of Object.entries(observed)) {
        const requests = yield* selectProviderModelsRequests.effect(workspaceId);
        if (!prevPayload?.includes(key) && requests[providerId]?.status !== 'loading') {
          pendingObservations.set(key, {
            providerId,
            workspaceId,
            requestId: requests[providerId]?.requestId,
          });
        }
      }
      // Keep the existing 50ms membership debounce, owned by the saga lifetime.
      yield* delay(50);
      for (const [
        key,
        { providerId, workspaceId, requestId: previousRequestId },
      ] of pendingObservations) {
        pendingObservations.delete(key);
        const cached = yield* selectProviderModelsCacheEntry.effect(providerId, workspaceId);
        const current = (yield* selectProviderModelsRequests.effect(workspaceId))[providerId];
        // A cached (even empty) catalog needs no membership-driven fetch.
        // Explicit retries/invalidations during the debounce already handled
        // this admission, including failures that must remain actionable.
        if (!cached && current?.requestId === previousRequestId) {
          yield* put(providerModelsRequested(providerId, 'background', workspaceId));
        }
      }
    });
    yield* takeEvery([providerModelsCacheCleared, hostExecutionInvalidated], function* () {
      yield* call(cancelAllAutoRetries);
      for (const [key, { providerId, workspaceId }] of Object.entries(
        yield* selectObservedModelProviders.effect(),
      )) {
        const flight = flights.get(key);
        // A burst of backend/config invalidations never overlaps model RPCs:
        // discard the old epoch and run one trailing request after it settles.
        if (flight) flight.invalidated = true;
        else yield* put(providerModelsRequested(providerId, 'background', workspaceId));
      }
    });
    yield* all([join(watcher), join(retryWatcher)]);
  } finally {
    reads.close();
    retries.close();
    flights.clear();
    pendingObservations.clear();
    scheduledRetries.clear();
    autoRetriedKeys.clear();
  }
}
