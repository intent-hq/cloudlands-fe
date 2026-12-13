import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runSaga, stdChannel, type Task } from 'redux-saga';

const mocks = vi.hoisted(() => ({ update: vi.fn(), error: vi.fn() }));
vi.mock('$lib/client', () => ({ appClient: { settings: { updateSnapshot: mocks.update } } }));
vi.mock('$lib/components/patterns/notify', () => ({ notify: { error: mocks.error } }));

import {
  hydrateProviderOrder,
  initialState,
  providerOrderHydrationStarted,
  providerOrderSupportReceived,
  providerSettingsReducer,
  setProviderOrder,
} from '../provider-settings-slice';
import { selectProviderOrder } from '../provider-settings-selectors';
import { providerOrderSaga } from './provider-order-saga';
import { BackendError } from '$lib/client/live/backend-transport-types';
import { withLegacyPrincipal } from '../../../../../test/fixtures/principal-state';

const settle = async () => {
  for (let i = 0; i < 15; i++) await Promise.resolve();
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}

const response = (value: string[], revision = 2) => ({
  applied: [{ path: 'providers.order', value }],
  revision,
});

function setup() {
  let current = withLegacyPrincipal({
    providerSettings: providerSettingsReducer(initialState, providerOrderSupportReceived(true)),
  });
  const listeners = new Set<() => void>();
  const channel = stdChannel();
  const dispatch = (action: any) => {
    current = {
      ...current,
      providerSettings: providerSettingsReducer(current.providerSettings, action),
    };
    channel.put(action);
    for (const listener of listeners) listener();
  };
  const reduxStore = {
    getState: () => current,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  const task = runSaga(
    { channel, dispatch, getState: () => current, context: { reduxStore } },
    providerOrderSaga,
  );
  return {
    dispatch,
    task,
    state: () => current.providerSettings.providerOrder,
    order: () => selectProviderOrder.select(current as never),
  };
}

let task: Task;
beforeEach(() => vi.clearAllMocks());
afterEach(() => task?.cancel());

describe('Provider order daemon writes', () => {
  it('optimistically updates and coalesces rapid reorders to the latest order', async () => {
    const first = deferred<ReturnType<typeof response>>();
    mocks.update
      .mockReturnValueOnce(first.promise)
      .mockImplementation(async (changes) => ({ applied: changes, revision: 3 }));
    const h = setup();
    task = h.task;

    h.dispatch(setProviderOrder(['codex', 'claude-code', 'opencode']));
    h.dispatch(setProviderOrder(['opencode', 'codex', 'claude-code']));
    h.dispatch(setProviderOrder(['opencode', 'claude-code', 'codex']));

    expect(h.order()).toEqual(['opencode', 'claude-code', 'codex']);
    expect(mocks.update).toHaveBeenCalledTimes(1);

    first.resolve(response(['codex', 'claude-code', 'opencode'], 2));
    await settle();

    expect(mocks.update.mock.calls.map(([changes]) => changes[0].value)).toEqual([
      ['codex', 'claude-code', 'opencode'],
      ['opencode', 'claude-code', 'codex'],
    ]);
    expect(h.order()).toEqual(['opencode', 'claude-code', 'codex']);
    expect(h.state().pending).toBeNull();
  });

  it('reverts optimistic order and notifies on daemon rejection', async () => {
    const first = deferred<ReturnType<typeof response>>();
    mocks.update.mockReturnValueOnce(first.promise);
    const h = setup();
    task = h.task;

    h.dispatch(hydrateProviderOrder(['claude-code', 'codex'], 1));
    h.dispatch(setProviderOrder(['codex', 'claude-code']));
    expect(h.order()).toEqual(['codex', 'claude-code']);

    first.reject(
      new BackendError({
        message: 'invalid provider order',
        code: 'INVALID_PARAMS',
        rpcCode: -32602,
      }),
    );
    await settle();

    expect(mocks.error).toHaveBeenCalledTimes(1);
    expect(h.order()).toEqual(['claude-code', 'codex']);
    expect(h.state().pending).toBeNull();
  });

  it('does not clear newer intent on failure or let a stale revision overwrite a newer daemon event', async () => {
    const first = deferred<ReturnType<typeof response>>();
    const second = deferred<ReturnType<typeof response>>();
    mocks.update.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const h = setup();
    task = h.task;

    h.dispatch(setProviderOrder(['codex', 'claude-code']));
    h.dispatch(setProviderOrder(['opencode', 'codex', 'claude-code']));
    first.reject(new Error('transport error'));
    await settle();

    expect(h.order()).toEqual(['opencode', 'codex', 'claude-code']);
    expect(h.state().pending?.order).toEqual(['opencode', 'codex', 'claude-code']);

    h.dispatch(hydrateProviderOrder(['claude-code', 'opencode'], 10));
    second.resolve(response(['opencode', 'codex', 'claude-code'], 9));
    await settle();

    expect(h.order()).toEqual(['claude-code', 'opencode']);
    expect(h.state().pending).toBeNull();
  });

  it('abandons queued writes and resets support when rehydration starts', async () => {
    const first = deferred<ReturnType<typeof response>>();
    mocks.update.mockReturnValueOnce(first.promise);
    const h = setup();
    task = h.task;

    h.dispatch(setProviderOrder(['codex', 'claude-code']));
    h.dispatch(setProviderOrder(['opencode', 'codex']));
    h.dispatch(providerOrderHydrationStarted());
    h.dispatch(hydrateProviderOrder(['claude-code', 'codex'], 1));
    first.resolve(response(['codex', 'claude-code'], 20));
    await settle();

    expect(mocks.update).toHaveBeenCalledTimes(1);
    expect(h.order()).toEqual(['claude-code', 'codex']);
    expect(h.state().supported).toBe(false);
  });

  it('ignores writes when providers.order is unsupported by the daemon', async () => {
    const h = setup();
    task = h.task;
    h.dispatch(providerOrderHydrationStarted());
    h.dispatch(setProviderOrder(['codex', 'claude-code']));
    await settle();

    expect(mocks.update).not.toHaveBeenCalled();
    expect(h.order()).toEqual([]);
  });
});
