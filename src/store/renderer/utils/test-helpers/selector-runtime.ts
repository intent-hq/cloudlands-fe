import { initialState as userPreferencesInitialState } from '$store/renderer/slices/user-preferences/user-preferences-slice';
import { createAppStoreMock } from './store-mock';

/**
 * Gives a hand-written `$store/renderer/store` fake the shared mock's working
 * `createSelector`, reading the fake's own `state` on every call. Real selector
 * modules a test spreads (user-preferences-selectors, cloudlands-fe#5258) then load,
 * and a selector the test does not override reads the real preference defaults
 * instead of throwing. The merge is shallow: a fake `state.userPreferences` replaces
 * the defaults whole.
 */
export function withSelectorRuntime<TStore extends object>(store: TStore) {
  const { createSelector } = createAppStoreMock({
    state: () => ({
      userPreferences: userPreferencesInitialState,
      ...((store as { state?: Record<string, unknown> }).state ?? {}),
    }),
  });
  return Object.assign(store, { createSelector });
}
