import { createAction, createAsyncAction } from '@themislib/themis/utils/store/create-action';
import { describe, expect, it, vi } from 'vitest';
import { createAppStoreMock } from './store-mock';

describe('mock Store dispatch contract', () => {
  const request = createAsyncAction<[id: string], string>('test/loadRequested', 'test/load');

  it('returns the async result only after the request instance settles', async () => {
    const dispatch = vi.fn((action) => action);
    const store = createAppStoreMock({ dispatch });
    const action = request('item-1');
    const result = store.dispatch(action);
    expect(result).toBe(action.promise);
    expect(dispatch).toHaveBeenCalledWith(action);

    const completed = vi.fn();
    void result.then(completed);
    await Promise.resolve();
    expect(completed).not.toHaveBeenCalled();
    store.dispatch(action.success('loaded'));
    await expect(result).resolves.toBe('loaded');
    expect(completed).toHaveBeenCalledWith('loaded');
  });

  it('preserves an explicit caller rejection when the handler rejects synchronously', async () => {
    const error = new Error('load failed');
    const store = createAppStoreMock({
      dispatch: (action: ReturnType<typeof request>) => {
        action.failure(error);
        return action;
      },
    });
    await expect(store.dispatch(request('item-1'))).rejects.toBe(error);
  });

  it('keeps ordinary dispatch results unchanged', () => {
    const action = createAction('test/changed')();
    expect(createAppStoreMock().dispatch(action)).toBe(action);
    const result = { accepted: true };
    const store = createAppStoreMock({ dispatch: () => result });
    expect(store.dispatch(action)).toBe(result);
  });
});

describe('mock Store selector effect', () => {
  it('reads the saga runtime state, as the real selector effect does', async () => {
    const { runSaga } = await import('redux-saga');
    const store = createAppStoreMock({ state: { count: 1 } });
    const selectCount = store.createSelector(
      (state: { count: number }, offset: number) => state.count + offset,
    );
    let selected: number | undefined;
    runSaga({ getState: () => ({ count: 5 }) }, function* () {
      selected = yield* selectCount.effect(2);
    });
    expect(selected).toBe(7);
  });
});

describe('mock Store selector readable args', () => {
  it('re-selects when a readable arg changes and stops after unsubscribe', async () => {
    const { writable } = await import('svelte/store');
    const store = createAppStoreMock({ state: { names: { a: 'Alpha', b: 'Beta' } } });
    const selectName = store.createSelector(
      (state: { names: Record<string, string> }, id: string) => state.names[id],
    );
    const id = writable('a');
    const seen: string[] = [];
    const unsubscribe = selectName(id).subscribe((name) => seen.push(name));
    id.set('b');
    unsubscribe();
    id.set('a');
    expect(seen).toEqual(['Alpha', 'Beta']);
  });
});
