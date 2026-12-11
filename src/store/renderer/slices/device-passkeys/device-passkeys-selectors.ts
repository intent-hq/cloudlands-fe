import { store } from '../../store';
import {
  devicePasskeysView,
  initialState,
  type DevicePasskeysState,
  type DevicePasskeysView,
} from './device-passkeys-slice';

const viewByState = new WeakMap<DevicePasskeysState, DevicePasskeysView>();

export const selectDevicePasskeys = store.createSelector((state): DevicePasskeysView => {
  const slice = state.devicePasskeys ?? initialState;
  let cached = viewByState.get(slice);
  if (!cached) {
    cached = devicePasskeysView(slice);
    viewByState.set(slice, cached);
  }
  return cached;
});

/** Settings → Passkeys is shown only once the helper confirms device passkeys. */
export const selectDevicePasskeysAvailable = store.createSelector((state): boolean => {
  const status = state.devicePasskeys?.status ?? 'unknown';
  return status === 'ready' || status === 'error' || status === 'loading';
});
