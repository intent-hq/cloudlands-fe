import { store } from '../../store';
import { initialState, type CloudAccountSliceState } from './cloud-account-slice';

export const selectCloudAccount = store.createSelector(
  (state): CloudAccountSliceState => state.cloudAccount ?? initialState,
);

export const selectCloudAccountLabEnabled = store.createSelector(
  (state): boolean => state.cloudAccount?.labEnabled ?? false,
);
