import { get, writable } from 'svelte/store';
import { describe, expect, it, vi } from 'vitest';
import { initialState } from '$store/renderer/slices/user-preferences/user-preferences-slice';
import { createMockSelector, withSelectorRuntime } from './selector-runtime';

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

describe('createMockSelector', () => {
  it('exposes callable readable, .select, .withStore and .effect for static values', () => {
    const enabled = { auggie: true };
    const selector = createMockSelector(enabled);

    expect(get(selector())).toBe(enabled);
    expect(selector.select({})).toBe(enabled);
    expect(get(selector.withStore({} as never)())).toBe(enabled);
    expect(selector.effect().next().value).toMatchObject({
      type: 'SELECT',
      payload: { selector: selector.select, args: [] },
    });
  });

  it('preserves falsy and nullish static values', () => {
    for (const value of [false, 0, '', null, undefined]) {
      const selector = createMockSelector(value);
      expect(get(selector())).toBe(value);
      expect(selector.select({})).toBe(value);
    }
  });

  it('exposes a live Readable directly and reads current value via .select without leaking subscribers', () => {
    const listeners = new Set<(value: Record<string, boolean>) => void>();
    let current: Record<string, boolean> = { auggie: true };
    const store$ = {
      subscribe(run: (value: Record<string, boolean>) => void) {
        run(current);
        listeners.add(run);
        return () => {
          listeners.delete(run);
        };
      },
    };
    const selector = createMockSelector(store$);

    expect(selector()).toBe(store$);
    expect(selector.select({})).toEqual({ auggie: true });
    expect(listeners.size).toBe(0);

    current = { 'claude-code': true };
    expect(selector.select({})).toEqual({ 'claude-code': true });
    expect(listeners.size).toBe(0);
  });

  it('propagates live writable updates and supports lazy readable factories with args', () => {
    const byId = {
      a: writable('alpha'),
      b: writable('beta'),
    };
    const factory = vi.fn((id: 'a' | 'b') => byId[id]);
    const selector = createMockSelector(factory);

    const streamA = selector('a');
    expect(factory).toHaveBeenCalledTimes(1);
    const seen: string[] = [];
    const unsub = streamA.subscribe((value) => seen.push(value));
    byId.a.set('alpha-2');
    unsub();

    expect(seen).toEqual(['alpha', 'alpha-2']);
    expect(selector.select({ ignored: true }, 'a')).toBe('alpha-2');
    expect(selector.select({ ignored: true }, 'b')).toBe('beta');
    expect(get(selector.withStore({} as never)('b'))).toBe('beta');
  });

  it('wraps plain value-getter factories and follows mutations on .select', () => {
    let active = 'auggie';
    const selector = createMockSelector((suffix?: string) =>
      suffix ? `${active}:${suffix}` : active,
    );

    expect(get(selector())).toBe('auggie');
    expect(selector.select({})).toBe('auggie');
    active = 'claude-code';
    expect(get(selector('fast'))).toBe('claude-code:fast');
    expect(selector.select({}, 'fast')).toBe('claude-code:fast');
  });

  it('honors custom select and withStore overrides', () => {
    const customSelect = vi.fn((state: { count: number }, delta: number) => state.count + delta);
    const customWithStore = vi.fn((store: { value: number }) => (delta: number) => ({
      subscribe: (run: (value: number) => void) => {
        run(store.value + delta);
        return () => {};
      },
    }));
    const selector = createMockSelector(0, {
      select: customSelect,
      withStore: customWithStore,
    });

    expect(get(selector(2))).toBe(0);
    expect(selector.select({ count: 5 }, 2)).toBe(7);
    expect(customSelect).toHaveBeenCalledWith({ count: 5 }, 2);
    expect(get(selector.withStore({ value: 10 })(3))).toBe(13);
    expect(selector.effect(4).next().value).toMatchObject({
      type: 'SELECT',
      payload: { selector: customSelect, args: [4] },
    });
  });

  it('tolerates custom readables whose subscribe returns no unsubscribe function', () => {
    const sloppy = {
      subscribe: (run: (value: string) => void) => {
        run('ok');
        return undefined as unknown as () => void;
      },
    };
    const selector = createMockSelector(sloppy);
    expect(selector.select({})).toBe('ok');
  });
});
