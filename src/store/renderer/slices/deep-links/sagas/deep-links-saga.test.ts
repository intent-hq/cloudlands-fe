import { runSaga, stdChannel } from 'redux-saga';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  isElectron: vi.fn(() => true),
  invoke: vi.fn(),
  navigateToRoute: vi.fn(async () => undefined),
  list: vi.fn(),
  create: vi.fn(),
  notifyError: vi.fn(),
  notifySuccess: vi.fn(),
  notifyInfo: vi.fn(),
  admission: 'admitted' as string | null,
  handleNotificationNavigate: vi.fn(async () => undefined),
}));

vi.mock('$features/notifications/notification-navigation', () => ({
  handleNotificationNavigate: mocks.handleNotificationNavigate,
}));

vi.mock('$lib/electron-bridge', () => ({ isElectron: mocks.isElectron, invoke: mocks.invoke }));
vi.mock('$lib/utils/navigation.client', async () => {
  const { landingNavigation } =
    await import('$store/renderer/utils/test-helpers/landing-navigation');
  return { navigateToRoute: landingNavigation(mocks.navigateToRoute) };
});
vi.mock('$lib/utils/client-logger', () => ({
  createLogger: () => ({ warn: vi.fn(), debug: vi.fn(), info: vi.fn() }),
}));
vi.mock('$lib/components/patterns/notify', () => ({
  notify: { error: mocks.notifyError, success: mocks.notifySuccess, info: mocks.notifyInfo },
}));
vi.mock('../../principal/principal-selectors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../principal/principal-selectors')>()),
  selectPrincipalActionContext: {
    // Mirrors the real selector's saga effect: the current admission context.
    *effect() {
      return mocks.admission;
    },
  },
}));
vi.mock('../../workspace/utils/workspace.client', () => ({
  workspaceClient: { list: mocks.list, create: mocks.create },
}));

import type { Workspace } from '$shared/types';
import { setShowCreateModal } from '../../sidebar-nav/sidebar-nav-slice';
import { openWorkspaceTab } from '../../tab-state/tab-state-slice';
import { setUpdateChannel } from '../../user-preferences/user-preferences-slice';
import type { DeepLinkActionPayload } from '../deep-links-types';
import { deepLinksSaga, drainPendingDeepLinks, handleDeepLinkAction } from './deep-links-saga';
import { nodeConnectionOpened, nodeLinkReceived } from '$features/nodes/nodes-slice';

function workspace(overrides: Omit<Partial<Workspace>, 'id'> & { id?: string }): Workspace {
  return {
    id: 'ws-1',
    title: 'Workspace',
    status: 'Active',
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    ...overrides,
  } as Workspace;
}

const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

let appState: {
  userPreferences: { updateChannel: string };
  sidebarNav: { showCreateModal: boolean };
};

async function run(action: DeepLinkActionPayload) {
  const dispatched: unknown[] = [];
  await runSaga(
    { dispatch: (a) => dispatched.push(a), getState: () => appState },
    handleDeepLinkAction,
    action,
  ).toPromise();
  return dispatched;
}

beforeEach(() => {
  mocks.admission = 'admitted';
  appState = {
    userPreferences: { updateChannel: 'stable' },
    sidebarNav: { showCreateModal: false },
  };
  sessionStorage.clear();
  mocks.list.mockResolvedValue({ ok: true, data: [] });
  mocks.isElectron.mockReturnValue(true);
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('intent://open?path (the intent CLI)', () => {
  it('opens the workspace already working in the folder and creates nothing', async () => {
    mocks.list.mockResolvedValue({
      ok: true,
      data: [
        workspace({ id: 'other', repositoryPath: '/Users/me/other' }),
        workspace({ id: 'home', repositoryPath: '/Users/me', skipWorktree: true }),
      ],
    });
    const dispatched = await run({ type: 'open', params: { path: '/Users/me/' } });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.navigateToRoute).toHaveBeenCalledWith('/workspace/home');
    // The tab opens once the navigation resolves, through the shared helper.
    expect(dispatched).toContainEqual(openWorkspaceTab('home'));
  });

  it('matches a workspace created through the symlinked path the CLI sends as alias', async () => {
    mocks.list.mockResolvedValue({
      ok: true,
      data: [workspace({ id: 'tmp', repositoryPath: '/tmp/proj', skipWorktree: true })],
    });
    await run({ type: 'open', params: { path: '/private/tmp/proj', alias: '/tmp/proj' } });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.navigateToRoute).toHaveBeenCalledWith('/workspace/tmp');
  });

  it('matches a worktree workspace by its worktree folder', async () => {
    mocks.list.mockResolvedValue({
      ok: true,
      data: [
        workspace({
          id: 'wt',
          repositoryPath: '/Users/me/repo',
          worktreePath: '/Users/me/intent/workspaces/wt/repo',
        }),
      ],
    });
    await run({ type: 'open', params: { path: '/Users/me/intent/workspaces/wt/repo' } });
    expect(mocks.navigateToRoute).toHaveBeenCalledWith('/workspace/wt');
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('opens New Space on a folder with no workspace, with no worktree chosen, and never creates', async () => {
    const dispatched = await run({ type: 'open', params: { path: '/Users/me/' } });
    expect(mocks.list).toHaveBeenCalledWith();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(dispatched).toEqual([setShowCreateModal(true)]);
    expect(JSON.parse(sessionStorage.getItem('workspace-prefill') ?? 'null')).toEqual({
      repoPath: '/Users/me',
      skipIsolation: true,
      title: 'me',
    });
  });

  it('opens New Space rather than reviving a folder whose only workspace is archived', async () => {
    mocks.list.mockResolvedValue({
      ok: true,
      data: [workspace({ id: 'old', repositoryPath: '/Users/me', archived: true })],
    });
    const dispatched = await run({ type: 'open', params: { path: '/Users/me' } });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(dispatched).toEqual([setShowCreateModal(true)]);
    expect(mocks.navigateToRoute).not.toHaveBeenCalled();
  });

  it('shows an error when the workspace list cannot be read', async () => {
    mocks.list.mockResolvedValue({ ok: false, error: 'daemon offline' });
    await run({ type: 'open', params: { path: '/Users/me' } });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.notifyError.mock.calls[0][1]).toEqual({ description: 'daemon offline' });
  });
});

describe('intent://open?id', () => {
  it('targets the requested conversation in an existing machine view', async () => {
    mocks.list.mockResolvedValue({ ok: true, data: [workspace({ id: 'ws-9' })] });
    await run({ type: 'open', params: { id: 'ws-9', agentId: 'a/b' } });
    expect(mocks.navigateToRoute).toHaveBeenCalledWith('/workspace/ws-9?agent=a%2Fb');
  });

  it('opens an existing workspace', async () => {
    mocks.list.mockResolvedValue({ ok: true, data: [workspace({ id: 'ws-9' })] });
    const dispatched = await run({ type: 'open', params: { id: 'ws-9' } });
    expect(dispatched).toContainEqual(openWorkspaceTab('ws-9'));
    expect(mocks.navigateToRoute).toHaveBeenCalledWith('/workspace/ws-9');
  });

  it('opens no tab and reports the error when the navigation fails', async () => {
    mocks.navigateToRoute.mockRejectedValueOnce(new Error('route rejected'));
    mocks.list.mockResolvedValue({ ok: true, data: [workspace({ id: 'ws-9' })] });
    const dispatched = await run({ type: 'open', params: { id: 'ws-9' } });
    expect(mocks.navigateToRoute).toHaveBeenCalledWith('/workspace/ws-9');
    expect(dispatched).not.toContainEqual(openWorkspaceTab('ws-9'));
    expect(mocks.notifyError).toHaveBeenCalledTimes(1);
  });

  it('shows an error for an unknown workspace id', async () => {
    const dispatched = await run({ type: 'open', params: { id: 'missing' } });
    expect(mocks.notifyError).toHaveBeenCalledTimes(1);
    expect(dispatched).toEqual([]);
    expect(mocks.navigateToRoute).not.toHaveBeenCalled();
  });
});

describe('intent://create and intent://clone', () => {
  it('opens the New Space form prefilled from the link and never auto-creates', async () => {
    const dispatched = await run({
      type: 'create',
      params: {
        repo: '/Users/me/repo',
        branch: 'main',
        prompt: 'Fix the finding',
        specialist: 'implementor',
        newWindow: 'true',
        autoCreate: 'true',
      },
    });
    expect(dispatched).toEqual([setShowCreateModal(true)]);
    expect(JSON.parse(sessionStorage.getItem('workspace-prefill') ?? 'null')).toEqual({
      repoPath: '/Users/me/repo',
      branch: 'main',
      prompt: 'Fix the finding',
      specialist: 'implementor',
    });
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('reopens an already-open New Space form so the new prefill is applied', async () => {
    appState.sidebarNav.showCreateModal = true;
    const dispatched = await run({ type: 'create', params: { repo: '/r', prompt: 'p' } });
    expect(dispatched).toEqual([setShowCreateModal(false), setShowCreateModal(true)]);
  });

  it('prefills a clone link as a GitHub repository', async () => {
    await run({ type: 'clone', params: { repo: 'https://github.com/o/r', branch: 'dev' } });
    expect(JSON.parse(sessionStorage.getItem('workspace-prefill') ?? 'null')).toEqual({
      githubUrl: 'https://github.com/o/r',
      branch: 'dev',
    });
  });

  it('rejects a clone link without a repository', async () => {
    const dispatched = await run({ type: 'clone', params: {} });
    expect(dispatched).toEqual([]);
    expect(mocks.notifyError).toHaveBeenCalledTimes(1);
  });
});

describe('intent://settings', () => {
  it('switches stable to beta through the persisted preference and confirms it', async () => {
    const dispatched = await run({ type: 'settings', params: { beta: 'true' } });
    expect(dispatched).toEqual([setUpdateChannel('beta')]);
    expect(mocks.notifySuccess).toHaveBeenCalledTimes(1);
  });

  it('switches beta back to stable for beta=false', async () => {
    appState.userPreferences.updateChannel = 'beta';
    const dispatched = await run({ type: 'settings', params: { beta: 'false' } });
    expect(dispatched).toEqual([setUpdateChannel('stable')]);
  });

  it.each(['alpha', 'disabled'])(
    'never overrides the %s channel chosen in Settings',
    async (channel) => {
      appState.userPreferences.updateChannel = channel;
      const dispatched = await run({ type: 'settings', params: { beta: 'false' } });
      expect(dispatched).toEqual([]);
      expect(mocks.notifyInfo).toHaveBeenCalledTimes(1);
    },
  );

  it('rejects a beta value other than true or false', async () => {
    const dispatched = await run({ type: 'settings', params: { beta: '0' } });
    expect(dispatched).toEqual([]);
    expect(mocks.notifyError).toHaveBeenCalledTimes(1);
  });

  it('routes a README link to the Labs installer', async () => {
    await run({ type: 'settings', params: { installView: 'acme/view' } });
    expect(mocks.navigateToRoute).toHaveBeenCalledWith(
      '/settings?tab=advanced&installView=acme%2Fview#install-view',
    );
  });

  it('opens Settings for a settings link without a channel', async () => {
    await run({ type: 'settings', params: { section: 'general' } });
    expect(mocks.navigateToRoute).toHaveBeenCalledWith('/settings');
  });

  it('opens Settings → Machines for the link "Switch to" queues on the host it shows', async () => {
    await run({ type: 'settings', params: { tab: 'devices' } });
    expect(mocks.navigateToRoute).toHaveBeenCalledWith('/settings?tab=devices');
  });

  it('opens plain Settings for any other tab', async () => {
    await run({ type: 'settings', params: { tab: 'advanced' } });
    expect(mocks.navigateToRoute).toHaveBeenCalledWith('/settings');
  });
});

describe('node links', () => {
  it('hands a held node link (pending id only) to the node flow', async () => {
    const dispatched = await run({
      type: 'node-link',
      params: { pendingId: 'p1', label: 'GPU rig', existingId: '' },
    });
    expect(dispatched).toEqual([
      nodeLinkReceived({ pendingId: 'p1', label: 'GPU rig', existingId: null }),
    ]);
  });

  it('hands a just-saved node found at window time to the node flow as added', async () => {
    const dispatched = await run({
      type: 'node-link',
      params: { connectionId: 'gpu-rig', added: 'true' },
    });
    expect(dispatched).toEqual([nodeConnectionOpened('gpu-rig', true)]);
  });
});

describe('queued notification clicks', () => {
  it('opens the workspace of a click queued while the renderer was starting', async () => {
    await run({ type: 'notification', params: { workspaceId: 'ws-1' } });
    expect(mocks.handleNotificationNavigate).toHaveBeenCalledExactlyOnceWith({
      workspaceId: 'ws-1',
    });
    expect(mocks.notifyError).not.toHaveBeenCalled();
  });

  it('opens the Assistant thread of a queued chief click', async () => {
    await run({
      type: 'notification',
      params: { workspaceId: 'chief', chief: 'true', agentId: 'agent-1' },
    });
    expect(mocks.handleNotificationNavigate).toHaveBeenCalledExactlyOnceWith({
      workspaceId: 'chief',
      chief: true,
      agentId: 'agent-1',
    });
  });
});

it('shows an error instead of silently dropping a link it cannot handle', async () => {
  await run({ type: 'open', params: {} });
  await run({ type: 'create', params: { title: 'only a title' } });
  expect(mocks.notifyError).toHaveBeenCalledTimes(2);
});

describe('pending queue draining', () => {
  const validationError = new Error(
    "Error invoking remote method 'deep-link:consume-pending': IpcValidationError: Invalid request for IPC channel 'deep-link:consume-pending': types.0: Invalid option",
  );

  const runDrain = () =>
    runSaga({ dispatch: () => {}, getState: () => appState }, drainPendingDeepLinks).toPromise();

  it('takes settings links first, then the rest once admitted, handling each in order', async () => {
    mocks.invoke
      .mockResolvedValueOnce({
        actions: [{ type: 'settings', params: { beta: 'true' } }],
        remaining: 2,
      })
      .mockResolvedValueOnce({
        actions: [{ type: 'open', params: { id: 'ws-1' } }, 'garbage'],
        remaining: 0,
      });
    mocks.list.mockResolvedValue({ ok: true, data: [workspace({ id: 'ws-1' })] });

    await expect(runDrain()).resolves.toBe(0);

    expect(mocks.invoke).toHaveBeenNthCalledWith(1, 'deep-link:consume-pending', {
      types: ['settings', 'node-link', 'node-invite'],
    });
    expect(mocks.invoke).toHaveBeenNthCalledWith(2, 'deep-link:consume-pending', {});
    expect(mocks.notifySuccess).toHaveBeenCalledTimes(1);
    expect(mocks.navigateToRoute).toHaveBeenCalledWith('/workspace/ws-1');
  });

  it('still drains the rest when main rejects the desktop-only request', async () => {
    mocks.invoke
      .mockRejectedValueOnce(validationError)
      .mockResolvedValueOnce({ actions: [{ type: 'open', params: { id: 'ws-1' } }], remaining: 0 });
    mocks.list.mockResolvedValue({ ok: true, data: [workspace({ id: 'ws-1' })] });

    await expect(runDrain()).resolves.toBe(0);

    expect(mocks.invoke).toHaveBeenLastCalledWith('deep-link:consume-pending', {});
    expect(mocks.navigateToRoute).toHaveBeenCalledWith('/workspace/ws-1');
  });

  it('waits for the next nudge when both reads fail', async () => {
    mocks.invoke
      .mockRejectedValueOnce(validationError)
      .mockRejectedValueOnce(new Error('ipc down'));

    await expect(runDrain()).resolves.toBe(0);

    expect(mocks.invoke).toHaveBeenCalledTimes(2);
    expect(mocks.navigateToRoute).not.toHaveBeenCalled();
  });

  it('keeps retrying when main rejects the request before admission', async () => {
    mocks.admission = null;
    mocks.invoke.mockRejectedValueOnce(validationError);

    await expect(runDrain()).resolves.toBe(1);

    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });

  it('handles settings links without daemon admission and leaves the rest queued in main', async () => {
    mocks.admission = null;
    mocks.invoke.mockResolvedValueOnce({
      actions: [{ type: 'settings', params: { beta: 'true' } }],
      remaining: 1,
    });

    await expect(runDrain()).resolves.toBe(1);

    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    expect(mocks.invoke).toHaveBeenCalledWith('deep-link:consume-pending', {
      types: ['settings', 'node-link', 'node-invite'],
    });
    expect(mocks.notifySuccess).toHaveBeenCalledTimes(1);
  });

  it('retries held links once the principal is admitted', async () => {
    const handlers = new Map<string, (payload: unknown) => void>();
    window.electronAPI = {
      ...window.electronAPI,
      on: vi.fn((channel: string, handler: (payload: unknown) => void) => {
        handlers.set(channel, handler);
        return `listener:${channel}`;
      }),
      offById: vi.fn(),
    };
    mocks.admission = null;
    mocks.invoke.mockImplementation(async (_channel: string, args: { types?: string[] }) =>
      args.types ? { actions: [], remaining: 1 } : { actions: [], remaining: 0 },
    );
    const channel = stdChannel();
    const task = runSaga(
      { channel, dispatch: (a) => channel.put(a as never), getState: () => appState },
      deepLinksSaga,
    );
    await settle();
    expect(mocks.invoke).toHaveBeenCalledTimes(1);

    mocks.admission = 'admitted';
    channel.put({ type: 'principal/received' });
    await settle();
    expect(mocks.invoke).toHaveBeenLastCalledWith('deep-link:consume-pending', {});

    task.cancel();
    await settle();
    delete (window as Partial<Window>).electronAPI;
  });

  it('drains on start, again on each nudge, and unsubscribes on cancel', async () => {
    const handlers = new Map<string, (payload: unknown) => void>();
    const offById = vi.fn();
    window.electronAPI = {
      ...window.electronAPI,
      on: vi.fn((channel: string, handler: (payload: unknown) => void) => {
        handlers.set(channel, handler);
        return `listener:${channel}`;
      }),
      offById,
    };
    mocks.invoke.mockResolvedValue({ actions: [], remaining: 0 });
    const task = runSaga({ dispatch: () => {}, getState: () => appState }, deepLinksSaga);
    await settle();
    expect(mocks.invoke).toHaveBeenCalledTimes(1);

    handlers.get('deep-link')?.({ pending: true });
    await settle();
    expect(mocks.invoke).toHaveBeenCalledTimes(2);

    task.cancel();
    await settle();
    expect(offById).toHaveBeenCalledWith('deep-link', 'listener:deep-link');
    delete (window as Partial<Window>).electronAPI;
  });
});
