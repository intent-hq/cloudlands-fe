import { get } from 'svelte/store';
import { describe, expect, it } from 'vitest';
import { initialState } from '$store/renderer/slices/user-preferences/user-preferences-slice';
import { withSelectorRuntime } from './selector-runtime';

describe('withSelectorRuntime', () => {
  const fontStyle = (state: { userPreferences: typeof initialState }) =>
    state.userPreferences.agentFontStyle;

  it('reads real preference defaults when the fake state has none', () => {
    const store = withSelectorRuntime({ state: {} });
    const selector = store.createSelector(fontStyle);
    expect(get(selector())).toBe(initialState.agentFontStyle);
  });

  it('lets the fake state win and follows later mutation', () => {
    const state: Record<string, unknown> = {
      userPreferences: { ...initialState, agentFontStyle: 'monospace' },
    };
    const store = withSelectorRuntime({ state, dispatch: () => undefined });
    const selector = store.createSelector(fontStyle);
    expect(get(selector())).toBe('monospace');
    state.userPreferences = { ...initialState, agentFontStyle: 'sans' };
    expect(get(selector())).toBe('sans');
    expect(typeof store.dispatch).toBe('function');
  });

  it('works on a store without state', () => {
    const store = withSelectorRuntime({ dispatch: () => undefined });
    expect(store.createSelector(fontStyle).select).toBe(fontStyle);
    expect(get(store.createSelector(fontStyle)())).toBe(initialState.agentFontStyle);
  });
});
