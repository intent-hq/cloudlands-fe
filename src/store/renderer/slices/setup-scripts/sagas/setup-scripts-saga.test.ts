import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runSaga, stdChannel } from 'redux-saga';

const mocks = vi.hoisted(() => ({
  settingsGet: vi.fn(),
  settingsUpdate: vi.fn(),
  warn: vi.fn(),
  hostContext: 'host-a:owner' as string | null,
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
  selectHostAdministrationContext: {
    select: (state: { hostContext?: string | null }) => state.hostContext ?? null,
    effect: function* () {
      return mocks.hostContext;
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
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
};

function startSetupScriptsSaga(dispatched: unknown[] = []) {
  const channel = stdChannel();
  const listeners = new Set<() => void>();
  let state = { hostContext: mocks.hostContext };
  const reduxStore = {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  const task = runSaga(
    {
      channel,
      dispatch: (action) => dispatched.push(action),
      getState: () => state,
      context: { reduxStore },
    },
    setupScriptsSaga,
  );
  const setHostContext = (next: string | null) => {
    mocks.hostContext = next;
    state = { hostContext: next };
    for (const listener of listeners) listener();
  };
  return { channel, task, setHostContext };
}

describe('setupScriptsSaga', () => {
  beforeEach(() => {
    mocks.settingsGet.mockReset();
    mocks.settingsUpdate.mockReset();
    mocks.warn.mockReset();
    mocks.hostContext = 'host-a:owner';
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
    const { channel, task } = startSetupScriptsSaga(dispatched);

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

    const { channel, task } = startSetupScriptsSaga();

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

  it('cancels an in-flight read/write and discards queued dismissals when switching hosts', async () => {
    let resolveOldGet!: (value: unknown) => void;
    const oldGetPending = new Promise<unknown>((resolve) => {
      resolveOldGet = resolve;
    });

    mocks.settingsGet.mockImplementationOnce(() => oldGetPending);
    mocks.settingsGet.mockResolvedValue({
      path: SETUP_SCRIPT_BANNER_SETTINGS_PATH,
      value: { dismissedByRepoPath: {} },
    });
    mocks.settingsUpdate.mockResolvedValue({ applied: [], revision: 1 });

    const dispatched: unknown[] = [];
    const { channel, task, setHostContext } = startSetupScriptsSaga(dispatched);

    // Queue two dismissals while connected to host A: first is waiting on settings.get, second is buffered.
    channel.put(dismissSetupScriptBannerForRepo('/Users/alice/old-host-a'));
    channel.put(dismissSetupScriptBannerForRepo('/Users/alice/old-host-b'));
    await flushMicrotasks();
    expect(mocks.settingsGet).toHaveBeenCalledTimes(1);

    // Switch to host B before the old read finishes.
    setHostContext('host-b:owner');
    await flushMicrotasks();

    // Even when the old read resolves late, neither old-host path is written to host B or dispatched.
    resolveOldGet({
      path: SETUP_SCRIPT_BANNER_SETTINGS_PATH,
      value: { dismissedByRepoPath: { '/Users/alice/stale-from-host-a': true } },
    });
    await flushMicrotasks();

    expect(mocks.settingsUpdate).not.toHaveBeenCalled();
    expect(dispatched).toEqual([]);

    // A new dismissal on host B persists cleanly against host B only.
    channel.put(dismissSetupScriptBannerForRepo('/Users/alice/new-host-repo'));
    await flushMicrotasks();

    expect(mocks.settingsUpdate).toHaveBeenCalledTimes(1);
    expect(mocks.settingsUpdate).toHaveBeenCalledWith([
      {
        path: SETUP_SCRIPT_BANNER_SETTINGS_PATH,
        value: {
          dismissedByRepoPath: {
            '/Users/alice/new-host-repo': true,
          },
        },
      },
    ]);
    expect(dispatched).toEqual([setupScriptBannerDismissPersisted('/Users/alice/new-host-repo')]);

    task.cancel();
  });

  it('does not dispatch persisted state when host changes during an in-flight settings.update', async () => {
    let resolveOldUpdate!: (value: unknown) => void;
    const oldUpdatePending = new Promise<unknown>((resolve) => {
      resolveOldUpdate = resolve;
    });

    mocks.settingsGet.mockResolvedValue({
      path: SETUP_SCRIPT_BANNER_SETTINGS_PATH,
      value: { dismissedByRepoPath: {} },
    });
    mocks.settingsUpdate.mockImplementationOnce(() => oldUpdatePending);

    const dispatched: unknown[] = [];
    const { channel, task, setHostContext } = startSetupScriptsSaga(dispatched);

    channel.put(dismissSetupScriptBannerForRepo('/Users/alice/old-host-repo'));
    await flushMicrotasks();
    expect(mocks.settingsUpdate).toHaveBeenCalledTimes(1);

    setHostContext('host-b:owner');
    await flushMicrotasks();

    resolveOldUpdate({ applied: [], revision: 1 });
    await flushMicrotasks();

    expect(dispatched).toEqual([]);

    task.cancel();
  });

  it('falls back silently when talking to an older daemon without setupScriptBanner.state', async () => {
    mocks.settingsGet.mockRejectedValue(new Error('unknown setting path: setupScriptBanner.state'));

    const dispatched: unknown[] = [];
    const { channel, task } = startSetupScriptsSaga(dispatched);

    channel.put(dismissSetupScriptBannerForRepo('/Users/alice/repo-a'));
    await flushMicrotasks();

    expect(mocks.settingsUpdate).not.toHaveBeenCalled();
    expect(dispatched).toEqual([]);
    expect(mocks.warn).toHaveBeenCalled();

    task.cancel();
  });

  it('skips daemon writes for non-admin callers', async () => {
    mocks.hostContext = null;

    const { channel, task } = startSetupScriptsSaga();

    channel.put(dismissSetupScriptBannerForRepo('/Users/alice/repo-a'));
    await flushMicrotasks();

    expect(mocks.settingsGet).not.toHaveBeenCalled();
    expect(mocks.settingsUpdate).not.toHaveBeenCalled();

    task.cancel();
  });
});
