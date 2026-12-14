import type { Readable } from 'svelte/store';
import { select } from 'typed-redux-saga';
import { initialState as userPreferencesInitialState } from '$store/renderer/slices/user-preferences/user-preferences-slice';
import { createAppStoreMock } from './store-mock';

const isReadable = <T = unknown>(value: unknown): value is Readable<T> =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { subscribe?: unknown }).subscribe === 'function';

const staticReadable = <T>(value: T): Readable<T> => ({
  subscribe: (run: (value: T) => void) => {
    run(value);
    return () => {};
  },
});

const readReadable = <T>(store: Readable<T>): T => {
  let value!: T;
  const unsubscribe = store.subscribe((next) => {
    value = next;
  });
  if (typeof unsubscribe === 'function') unsubscribe();
  return value;
};

export type MockSelectorOptions<T, TArgs extends any[] = any[]> = {
  select?: (state: any, ...args: TArgs) => T;
  withStore?: (store: any) => (...args: TArgs) => Readable<T>;
};

export type MockSelector<T, TArgs extends any[] = any[]> = ((...args: TArgs) => Readable<T>) & {
  select: (state?: any, ...args: TArgs) => T;
  effect: (...args: TArgs) => ReturnType<typeof select>;
  withStore: (store?: any) => (...args: TArgs) => Readable<T>;
};

/**
 * Builds a mock store selector exposing both the callable Svelte readable stream
 * and `.select` / `.withStore` / `.effect`, matching real `store.createSelector`
 * exports so selectors composed through `.select(state)` keep working in tests.
 *
 * Accepts a live `Readable<T>`, a factory `(...args) => Readable<T> | T`, or a
 * static value `T`. Pass `options.select` / `options.withStore` to override
 * those methods directly.
 */
export function createMockSelector<T>(
  source: Readable<T>,
  options?: MockSelectorOptions<T, any[]>,
): MockSelector<T, any[]>;
export function createMockSelector<T, TArgs extends any[] = any[]>(
  source: (...args: TArgs) => Readable<T>,
  options?: MockSelectorOptions<T, TArgs>,
): MockSelector<T, TArgs>;
export function createMockSelector<T, TArgs extends any[] = any[]>(
  source: (...args: TArgs) => T,
  options?: MockSelectorOptions<T, TArgs>,
): MockSelector<T, TArgs>;
export function createMockSelector<T>(
  source: T,
  options?: MockSelectorOptions<T, any[]>,
): MockSelector<T, any[]>;
export function createMockSelector<T, TArgs extends any[] = any[]>(
  source: Readable<T> | ((...args: TArgs) => Readable<T> | T) | T,
  options?: MockSelectorOptions<T, TArgs>,
): MockSelector<T, TArgs> {
  const call = (...args: TArgs): Readable<T> => {
    if (isReadable<T>(source)) return source;
    if (typeof source === 'function') {
      const result = (source as (...a: TArgs) => Readable<T> | T)(...args);
      return isReadable<T>(result) ? result : staticReadable(result);
    }
    return staticReadable(source);
  };

  const selectFn: (state?: any, ...args: TArgs) => T =
    options?.select ??
    ((_state?: any, ...args: TArgs): T => {
      if (isReadable<T>(source)) return readReadable(source);
      if (typeof source === 'function') {
        const result = (source as (...a: TArgs) => Readable<T> | T)(...args);
        return isReadable<T>(result) ? readReadable(result) : result;
      }
      return source;
    });

  const withStore: (store?: any) => (...args: TArgs) => Readable<T> =
    options?.withStore ??
    ((_store?: any) =>
      (...args: TArgs) =>
        call(...args));

  return Object.assign(call, {
    select: selectFn,
    effect: (...args: TArgs) => select(selectFn, ...args),
    withStore,
  });
}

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
