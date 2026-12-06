import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runSaga, stdChannel } from 'redux-saga';

const mocks = vi.hoisted(() => ({
  settingsGet: vi.fn(),
  settingsUpdate: vi.fn(),
  canAdministerHost: true,
  warn: vi.fn(),
}));

vi.mock('$lib/client', () => ({
  appClient: {
    settings: {
      get: mocks.settingsGet,
      update: mocks.settingsUpdate,
    },
  },
}));

vi.mock('$lib/utils/client-logger', () => ({
  createLogger: () => ({ warn: mocks.warn, error: vi.fn(), info: vi.fn(), debug: vi.fn() }),
}));

vi.mock('../../principal/principal-selectors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../principal/principal-selectors')>()),
  selectCanAdministerHost: {
    effect: function* () {
      return mocks.canAdministerHost;
    },
  },
}));

import { SETUP_SCRIPT_BANNER_SETTINGS_PATH } from '$features/setup-scripts/banner-state';
import {
  dismissSetupScriptBannerForRepo,
  setupScriptBannerDismissPersisted,
} from '../setup-scripts-slice';
import { setupScriptsSaga } from './setup-scripts-saga';

const flushMicrotasks = async () => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
};

describe('setupScriptsSaga', () => {
  beforeEach(() => {
    mocks.settingsGet.mockReset();
    mocks.settingsUpdate.mockReset();
    mocks.warn.mockReset();
    mocks.canAdministerHost = true;
  });

  it('read-modify-writes setupScriptBanner.state on the daemon and preserves existing entries', async () => {
    mocks.settingsGet.mockResolvedValue({
      path: SETUP_SCRIPT_BANNER_SETTINGS_PATH,
      value: {
        futureField: 'keep',
        dismissedByRepoPath: { '/Users/alice/repo-a': true },
      },
    });
    mocks.settingsUpdate.mockResolvedValue({ applied: [], revision: 2 });

    const dispatched: unknown[] = [];
    const channel = stdChannel();
    const task = runSaga(
      { channel, dispatch: (action) => dispatched.push(action), getState: () => ({}) },
      setupScriptsSaga,
    );

    channel.put(dismissSetupScriptBannerForRepo('/Users/alice/folder-b/'));
    await flushMicrotasks();

    expect(mocks.settingsGet).toHaveBeenCalledWith(SETUP_SCRIPT_BANNER_SETTINGS_PATH);
    expect(mocks.settingsUpdate).toHaveBeenCalledWith([
      {
        path: SETUP_SCRIPT_BANNER_SETTINGS_PATH,
        value: {
          futureField: 'keep',
          dismissedByRepoPath: {
            '/Users/alice/repo-a': true,
            '/Users/alice/folder-b': true,
          },
        },
      },
    ]);
    expect(dispatched).toEqual([setupScriptBannerDismissPersisted('/Users/alice/folder-b')]);

    task.cancel();
  });

  it('serializes back-to-back dismissals so neither repo is clobbered', async () => {
    let storedBag: Record<string, unknown> = {};
    let resolveFirstUpdate!: () => void;
    const firstUpdatePending = new Promise<void>((resolve) => {
      resolveFirstUpdate = resolve;
    });

    mocks.settingsGet.mockImplementation(async () => ({
      path: SETUP_SCRIPT_BANNER_SETTINGS_PATH,
      value: structuredClone(storedBag),
    }));
    mocks.settingsUpdate.mockImplementationOnce(async (changes) => {
      await firstUpdatePending;
      storedBag = structuredClone(changes[0].value);
      return { applied: changes, revision: 1 };
    });
    mocks.settingsUpdate.mockImplementationOnce(async (changes) => {
      storedBag = structuredClone(changes[0].value);
      return { applied: changes, revision: 2 };
    });

    const channel = stdChannel();
    const task = runSaga({ channel, dispatch: vi.fn(), getState: () => ({}) }, setupScriptsSaga);

    channel.put(dismissSetupScriptBannerForRepo('/Users/alice/repo-a'));
    channel.put(dismissSetupScriptBannerForRepo('/Users/alice/repo-b'));
    await flushMicrotasks();

    expect(mocks.settingsUpdate).toHaveBeenCalledTimes(1);

    resolveFirstUpdate();
    await flushMicrotasks();

    expect(mocks.settingsUpdate).toHaveBeenCalledTimes(2);
    expect(storedBag).toEqual({
      dismissedByRepoPath: {
        '/Users/alice/repo-a': true,
        '/Users/alice/repo-b': true,
      },
    });

    task.cancel();
  });

  it('falls back silently when talking to an older daemon without setupScriptBanner.state', async () => {
    mocks.settingsGet.mockRejectedValue(new Error('unknown setting path: setupScriptBanner.state'));

    const dispatched: unknown[] = [];
    const channel = stdChannel();
    const task = runSaga(
      { channel, dispatch: (action) => dispatched.push(action), getState: () => ({}) },
      setupScriptsSaga,
    );

    channel.put(dismissSetupScriptBannerForRepo('/Users/alice/repo-a'));
    await flushMicrotasks();

    expect(mocks.settingsUpdate).not.toHaveBeenCalled();
    expect(dispatched).toEqual([]);
    expect(mocks.warn).toHaveBeenCalled();

    task.cancel();
  });

  it('skips daemon writes for non-admin callers', async () => {
    mocks.canAdministerHost = false;

    const channel = stdChannel();
    const task = runSaga({ channel, dispatch: vi.fn(), getState: () => ({}) }, setupScriptsSaga);

    channel.put(dismissSetupScriptBannerForRepo('/Users/alice/repo-a'));
    await flushMicrotasks();

    expect(mocks.settingsGet).not.toHaveBeenCalled();
    expect(mocks.settingsUpdate).not.toHaveBeenCalled();

    task.cancel();
  });
});
