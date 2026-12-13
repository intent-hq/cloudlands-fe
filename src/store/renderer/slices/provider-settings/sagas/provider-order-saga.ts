import { buffers, channel, type Channel } from 'redux-saga';
import { all, call, put, race, take, takeEvery } from 'typed-redux-saga';
import { appClient } from '$lib/client';
import { notify } from '$lib/components/patterns/notify';
import { m } from '$shared/paraglide/messages.js';
import { parseProviderOrder } from '$shared/provider-order';
import { createLogger } from '$lib/utils/client-logger';
import { selectHostAdministrationContext } from '../../principal/principal-selectors';
import {
  hydrateProviderOrder,
  providerOrderHydrationStarted,
  providerOrderWriteSettled,
  setProviderOrder,
} from '../provider-settings-slice';
import { selectProviderOrderState } from '../provider-settings-selectors';

const logger = createLogger('ProviderOrderSaga');
type Edit = { order: string[]; editId: number; hostContext: string };

function* queueEdit(edits: Channel<Edit>) {
  const hostContext = yield* selectHostAdministrationContext.effect();
  if (!hostContext) return;
  const state = yield* selectProviderOrderState.effect();
  const pending = state?.pending;
  if (!pending || !state.supported) return;
  yield* put(edits, { order: pending.order, editId: pending.editId, hostContext });
}

function* persistEdits(edits: Channel<Edit>) {
  while (true) {
    const { order, editId, hostContext } = yield* take(edits);
    const changes = [{ path: 'providers.order', value: order }];
    try {
      let result: { applied: { path: string; value: unknown }[]; revision?: number };
      if (appClient.settings.updateSnapshot) {
        if ((yield* selectHostAdministrationContext.effect()) !== hostContext) continue;
        result = yield* call([appClient.settings, appClient.settings.updateSnapshot], changes);
      } else {
        if ((yield* selectHostAdministrationContext.effect()) !== hostContext) continue;
        result = {
          applied: yield* call([appClient.settings, appClient.settings.update], changes),
          revision: undefined,
        };
      }
      if ((yield* selectHostAdministrationContext.effect()) !== hostContext) continue;
      const applied = result.applied.find((change) => change.path === 'providers.order');
      if (applied) {
        if (!Array.isArray(applied.value)) {
          throw new Error('Invalid providers.order write acknowledgement');
        }
        yield* put(hydrateProviderOrder(parseProviderOrder(applied.value), result.revision));
      } else {
        // Unchanged write omits the entry from `applied` (PROTOCOL §5.12).
        yield* put(hydrateProviderOrder(order, result.revision));
      }
    } catch (error) {
      if ((yield* selectHostAdministrationContext.effect()) !== hostContext) continue;
      logger.warn('Failed to save provider order', { error });
      yield* call([notify, notify.error], m.settings_providers_reorderFailed_error());
    }
    yield* put(providerOrderWriteSettled(editId));
  }
}

export function* providerOrderSaga() {
  while (true) {
    // Keep only the latest queued reorder while a write is in flight.
    const edits = channel<Edit>(buffers.sliding(1));
    try {
      yield* race({
        writes: all([call(persistEdits, edits), takeEvery(setProviderOrder, queueEdit, edits)]),
        reconnect: take(providerOrderHydrationStarted),
      });
    } finally {
      edits.close();
    }
  }
}
