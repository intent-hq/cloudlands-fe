import { afterEach, describe, expect, it, vi } from 'vitest';
import { runSaga, stdChannel } from 'redux-saga';
import type { CloudAccountSnapshot, CloudAccountState } from '$shared/types/cloud-account';
import {
  cloudAccountLabRequested,
  cloudAccountReducer,
  cloudAccountSignInCancelled,
  cloudAccountSignInRequested,
  cloudAccountSignOutRequested,
} from '../cloud-account-slice';
import { cloudAccountSaga } from './cloud-account-saga';

const notifyInfo = vi.hoisted(() => vi.fn());
vi.mock('$lib/components/patterns/notify', () => ({ notify: { info: notifyInfo } }));

const settle = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

const USER = {
  id: '01JFUSER',
  displayName: 'Ada Lovelace',
  avatarUrl: null,
  primaryEmail: 'ada@example.com',
  identities: [],
};
const SIGNED_OUT: CloudAccountState = { status: 'signed-out', problem: null };
const on = (account: CloudAccountState): CloudAccountSnapshot => ({ labEnabled: true, account });
const OFF: CloudAccountSnapshot = { labEnabled: false, account: SIGNED_OUT };

/** A stand-in for main: answers each channel and can push `cloud-account:changed`. */
function installMain(answers: Record<string, (payload: any) => unknown>) {
  const listeners = new Map<string, (payload: any) => void>();
  const invoke = vi.fn(async (channel: string, payload?: unknown) => answers[channel]?.(payload));
  (window as unknown as { electronAPI?: unknown }).electronAPI = {
    invoke,
    on: vi.fn((channel: string, listener: (payload: any) => void) => {
      listeners.set(channel, listener);
      return 'listener-1';
    }),
    offById: vi.fn(),
  };
  return {
    invoke,
    push: (state: CloudAccountSnapshot) => listeners.get('cloud-account:changed')?.(state),
    pushRemoved: (event: unknown) => listeners.get('cloud-account:tenant-removed')?.(event),
  };
}

function createHarness() {
  let state = { cloudAccount: cloudAccountReducer(undefined, { type: '@@INIT' } as never) };
  const channel = stdChannel();
  const dispatch = vi.fn((action: any) => {
    state = { cloudAccount: cloudAccountReducer(state.cloudAccount, action) };
    channel.put(action);
    return action;
  });
  const task = runSaga({ channel, dispatch, getState: () => state }, cloudAccountSaga);
  return { dispatch, task, getState: () => state.cloudAccount };
}

describe('cloudAccountSaga', () => {
  afterEach(() => {
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
  });

  it('reads main state once, then follows cloud-account:changed pushes', async () => {
    const main = installMain({ 'cloud-account:get-state': () => on(SIGNED_OUT) });
    const { task, getState } = createHarness();
    await settle();
    expect(main.invoke.mock.calls).toEqual([['cloud-account:get-state', {}]]);
    expect(getState().labEnabled).toBe(true);
    main.push(on({ status: 'signed-in', user: USER }));
    await settle();
    expect(getState().account).toEqual({ status: 'signed-in', user: USER });
    task.cancel();
  });

  it('tells the user once when a cloud tenant left the list', async () => {
    notifyInfo.mockClear();
    const main = installMain({ 'cloud-account:get-state': () => on(SIGNED_OUT) });
    const { task } = createHarness();
    await settle();
    main.pushRemoved({ name: 'Acme' });
    main.pushRemoved({ name: 42 });
    await settle();
    expect(notifyInfo).toHaveBeenCalledTimes(1);
    expect(String(notifyInfo.mock.calls[0][0])).toContain('Acme');
    task.cancel();
  });

  it('sends sign-in, cancel and sign-out requests on their channels', async () => {
    const main = installMain({
      'cloud-account:get-state': () => on(SIGNED_OUT),
      'cloud-account:sign-in': () => on({ status: 'signing-in', provider: 'google' }),
      'cloud-account:cancel-sign-in': () => on(SIGNED_OUT),
      'cloud-account:sign-out': () => on(SIGNED_OUT),
    });
    const { task, dispatch, getState } = createHarness();
    await settle();

    dispatch(cloudAccountSignInRequested('google'));
    await settle();
    expect(main.invoke).toHaveBeenLastCalledWith('cloud-account:sign-in', { provider: 'google' });
    expect(getState().account).toEqual({ status: 'signing-in', provider: 'google' });

    dispatch(cloudAccountSignInCancelled());
    await settle();
    expect(main.invoke).toHaveBeenLastCalledWith('cloud-account:cancel-sign-in', {});
    expect(getState().account).toEqual(SIGNED_OUT);

    dispatch(cloudAccountSignOutRequested());
    expect(getState().signingOut).toBe(true);
    await settle();
    expect(main.invoke).toHaveBeenLastCalledWith('cloud-account:sign-out', {});
    expect(getState().signingOut).toBe(false);
    task.cancel();
  });

  it('the Labs switch goes to main, and off hides the account', async () => {
    let lab = false;
    const main = installMain({
      'cloud-account:get-state': () => OFF,
      'cloud-account:set-lab': (payload: { enabled: boolean }) => {
        lab = payload.enabled;
        return lab ? on(SIGNED_OUT) : OFF;
      },
    });
    const { task, dispatch, getState } = createHarness();
    await settle();
    expect(getState().labEnabled).toBe(false);

    dispatch(cloudAccountLabRequested(true));
    await settle();
    expect(main.invoke).toHaveBeenLastCalledWith('cloud-account:set-lab', { enabled: true });
    expect(getState().labEnabled).toBe(true);

    dispatch(cloudAccountLabRequested(false));
    await settle();
    expect(main.invoke).toHaveBeenLastCalledWith('cloud-account:set-lab', { enabled: false });
    expect(getState().labEnabled).toBe(false);
    task.cancel();
  });
});
