import { store } from '$store/renderer/store';
import type { ProviderAuthFlowState } from './provider-auth-flow-slice';

export const selectProviderAuthFlow = store.createSelector(
  (state): ProviderAuthFlowState => state.providerAuthFlow,
);

export const selectProviderAuthFlowSupported = store.createSelector(
  (state): boolean => state.providerAuthFlow.supported,
);
