/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, fireEvent, waitFor, screen, within } from '@testing-library/svelte';
import { tick } from 'svelte';
import type { Note, Workspace } from '$shared/types';
import type { GuestSessionRecord } from '$shared/types/guest-sessions';
import { WorkspaceStatusEnum } from '$shared/types';
import type { LiveClient, WorkspaceBrowserClient } from '$shared/types/browser-clients';
import type { PanelTab } from '$store/renderer/slices/panel-layout/panel-layout-types';
import type { WorkspaceProgressAction } from '$store/renderer/slices/workspace/workspace-types';
import type { BrowserClientsState } from '$store/renderer/slices/browser-clients/browser-clients-types';
import {
  createLiveClientCollection,
  emptyWorkspaceBrowserClientsState,
  initialState as browserClientsInitialState,
} from '$store/renderer/slices/browser-clients/browser-clients-types';
import { warmImport } from '../../../../../test/warm-import';
import { m } from '$shared/paraglide/messages.js';

const mocks = vi.hoisted(() => {
  const storeState = {
    panelLayout: {
      byWorkspaceId: {
        'ws-1': { columnCount: 2, panels: {} } as {
          columnCount: number;
          panels: Record<string, unknown>;
          hiddenTabs?: unknown;
        },
      },
    },
    workspace: {
      pendingTitleMutations: {} as Record<string, { token: number }>,
    },
    browserClients: undefined as unknown,
    userPreferences: undefined as { labsMultiplayerEnabled?: boolean } | undefined,
  };
  const dispatch = vi.fn((action: { type: string; payload?: unknown[] }) => {
    if (
      action.type === 'workspace/beginWorkspaceTitleMutation' ||
      action.type === 'workspace/completeWorkspaceTitleMutation' ||
      action.type === 'workspace/failWorkspaceTitleMutation'
    ) {
      const [workspaceId, token] = action.payload ?? [];
      if (action.type === 'workspace/beginWorkspaceTitleMutation') {
        storeState.workspace.pendingTitleMutations[workspaceId as string] = {
          token: token as number,
        };
      } else {
        delete storeState.workspace.pendingTitleMutations[workspaceId as string];
      }
    }
    return action;
  });
  const update = vi.fn();
  const archive = vi.fn();
  const clipboardWrite = vi.fn();
  const toastSuccess = vi.fn();
  const toastError = vi.fn();
  const handleLink = vi.fn();
  const progressActions = [] as WorkspaceProgressAction[];
  const notes = [] as Note[];
  const taskState = {
    initialized: true,
    loading: false,
    progress: { total: 0, completed: 0, inProgress: 0 },
  };
  const workspaceEntity = {
    id: 'ws-1',
    title: 'Active Workspace',
    branch: 'feature/status',
    changesets: [],
    timeline: [],
    conversationInfo: [],
    status: 'active',
    createdAt: '2026-05-05T00:00:00.000Z',
    updatedAt: '2026-05-05T00:00:00.000Z',
    repositoryOwner: 'augment',
    repositoryName: 'intent',
  } as Workspace;
  const readable = <T>(value: T) => ({
    subscribe(run: (v: T) => void) {
      run(value);
      return () => {};
    },
  });
  const selectorSubscribers = new Set<() => void>();
  const selector = <T>(getter: () => T) =>
    Object.assign(
      () => ({
        subscribe(run: (v: T) => void) {
          const notify = () => run(getter());
          notify();
          selectorSubscribers.add(notify);
          return () => selectorSubscribers.delete(notify);
        },
      }),
      { select: getter },
    );
  const notifySelectors = () => selectorSubscribers.forEach((notify) => notify());
  const role = {
    hidesOwnerActions: false,
    context: 'backend-a:principal-a',
    canLeave: false,
    leaving: false,
    guestSession: null as GuestSessionRecord | null,
  };
  return {
    role,
    dispatch,
    update,
    archive,
    clipboardWrite,
    toastSuccess,
    toastError,
    handleLink,
    progressActions,
    notes,
    taskState,
    workspaceEntity,
    readable,
    selector,
    notifySelectors,
    storeState,
  };
});

vi.mock('$store/renderer/slices/principal/principal-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/principal/principal-selectors')
  >()),
  selectPrincipalActionContext: mocks.selector(() => mocks.role.context),
  selectHostRole: mocks.selector(() => (mocks.role.hidesOwnerActions ? 'guest' : 'owner')),
  selectWorkspaceLineageSupported: mocks.selector(() => false),
  selectWorkspaceCreationVisible: mocks.selector(() => false),
}));

vi.mock('$store/renderer/slices/sidebar-nav/sidebar-nav-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/sidebar-nav/sidebar-nav-selectors')
  >()),
  selectCanSetWorkspaceAutoArchive: mocks.selector(() => false),
  selectWorkspaceAutoArchiveDisabled: mocks.selector(() => false),
}));

vi.mock('$features/hardware-console/device/connection-status', () => ({
  microConnectedReadable: () => mocks.readable(false),
}));

vi.mock('$lib/components/patterns/notify', () => ({
  notify: { success: mocks.toastSuccess, error: mocks.toastError },
}));

vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');

  return createAppStoreMockModule({
    state: () => mocks.storeState,
    dispatch: mocks.dispatch,
  });
});

vi.mock(
  '$store/renderer/slices/guest-sessions/guest-sessions-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/guest-sessions/guest-sessions-selectors')
    >()),
    selectCanLeaveWorkspace: mocks.selector(() => mocks.role.canLeave),
    selectIsLeavingWorkspace: mocks.selector(() => mocks.role.leaving),
    selectWindowGuestSession: mocks.selector(() => mocks.role.guestSession),
  }),
);

vi.mock('$store/renderer/slices/guest-sessions/guest-sessions-slice', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/guest-sessions/guest-sessions-slice')
  >()),
  guestLeaveConfirmed: vi.fn((confirmation: unknown) => ({
    type: 'guestSessions/leaveConfirmed',
    payload: [confirmation],
  })),
  leaveGuestWorkspaceRequested: vi.fn((id: string, workspaceId: string) => ({
    type: 'guestSessions/leaveWorkspaceRequested',
    payload: [id, workspaceId],
  })),
}));

vi.mock('$store/renderer/slices/workspace/workspace-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/workspace/workspace-selectors')
  >()),
  selectCanSetWorkspacePrimaryClient: mocks.selector(() => !mocks.role.hidesOwnerActions),
  selectWorkspaceById: mocks.selector(() => mocks.workspaceEntity),
  selectWorkspaceActivePullRequest: mocks.selector(() => null),
  selectWorkspaceProgressActions: mocks.selector(() => mocks.progressActions),
  selectHidesOwnerWorkspaceActions: mocks.selector(() => mocks.role.hidesOwnerActions),
  selectCanShareWorkspace: mocks.selector(
    () =>
      mocks.storeState.userPreferences?.labsMultiplayerEnabled === true &&
      !mocks.role.hidesOwnerActions &&
      (mocks.workspaceEntity.canManage === true || mocks.workspaceEntity.myRole === 'owner'),
  ),
}));

vi.mock(
  '$store/renderer/slices/workspace-notes/workspace-notes-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace-notes/workspace-notes-selectors')
    >()),
    selectAllNotes: mocks.selector(() => mocks.notes),
  }),
);

vi.mock(
  '$store/renderer/slices/workspace-tasks/workspace-tasks-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace-tasks/workspace-tasks-selectors')
    >()),
    selectWorkspaceTaskProgress: mocks.selector(() => mocks.taskState.progress),
    selectWorkspaceTasksInitialized: mocks.selector(() => mocks.taskState.initialized),
    // Kept so the refetch regression test also fails under a loading-gated
    // implementation: flipping this must not affect the mounted progress bar.
    selectWorkspaceTasksLoading: mocks.selector(() => mocks.taskState.loading),
  }),
);

vi.mock(
  '$store/renderer/slices/note-read-tracking/note-read-tracking-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/note-read-tracking/note-read-tracking-selectors')
    >()),
    selectUnreadNoteIds: mocks.selector(() => []),
  }),
);

vi.mock(
  '$store/renderer/slices/workspace-agents/workspace-agents-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace-agents/workspace-agents-selectors')
    >()),
    selectAllWorkspaceAgents: mocks.selector(() => []),
  }),
);

vi.mock('$store/renderer/slices/presence/presence-selectors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/presence/presence-selectors')>()),
  selectWorkspacePresencePeople: mocks.selector(() => []),
  selectWorkspacePresenceFocusTargets: mocks.selector(() => ({})),
}));

vi.mock('$store/renderer/slices/git/git-selectors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/git/git-selectors')>()),
  selectAcceptChangesStatus: mocks.selector(() => null),
}));

vi.mock('$store/renderer/slices/workspace/workspace-slice', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/workspace/workspace-slice')>()),
  loadWorkspacesRequested: vi.fn(() => ({ type: 'workspace/loadWorkspacesRequested' })),
  removeWorkspaceEntity: Object.assign(
    vi.fn((id: string) => ({ type: 'workspace/removeWorkspaceEntity', payload: [id] })),
    { type: 'workspace/removeWorkspaceEntity' },
  ),
  beginWorkspaceTitleMutation: vi.fn(
    (id: string, token: number, optimisticTitle: string, previousTitle: string) => ({
      type: 'workspace/beginWorkspaceTitleMutation',
      payload: [id, token, optimisticTitle, previousTitle],
    }),
  ),
  completeWorkspaceTitleMutation: vi.fn((id: string, token: number, workspace: Workspace) => ({
    type: 'workspace/completeWorkspaceTitleMutation',
    payload: [id, token, workspace],
  })),
  failWorkspaceTitleMutation: vi.fn((id: string, token: number) => ({
    type: 'workspace/failWorkspaceTitleMutation',
    payload: [id, token],
  })),
  setWorkspaceEntity: vi.fn((workspace: Workspace) => ({
    type: 'workspace/setWorkspaceEntity',
    payload: [workspace],
  })),
}));

vi.mock('$store/renderer/slices/workspace-notes/workspace-notes-slice', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/workspace-notes/workspace-notes-slice')
  >()),
  fetchReadyTasks: vi.fn((...args: unknown[]) => ({
    type: 'workspaceNotes/fetchReadyTasks',
    payload: args,
  })),
  applyReadyTasks: vi.fn((...args: unknown[]) => ({
    type: 'workspaceNotes/applyReadyTasks',
    payload: args,
  })),
}));

vi.mock('$store/renderer/slices/ui-layout/ui-layout-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/ui-layout/ui-layout-selectors')
  >()),
  selectSidebarSide: mocks.selector(() => 'left'),
}));

vi.mock('$store/renderer/slices/ui-layout/ui-layout-slice', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/ui-layout/ui-layout-slice')>()),
  toggleSidebar: vi.fn(() => ({ type: 'uiLayout/toggleSidebar' })),
  toggleSidebarSide: vi.fn(() => ({ type: 'uiLayout/toggleSidebarSide' })),
}));

vi.mock(
  '$store/renderer/slices/workspace-transfer/workspace-transfer-slice',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace-transfer/workspace-transfer-slice')
    >()),
    openTransferModal: vi.fn((payload: { workspaceId: string; workspaceTitle: string }) => ({
      type: 'workspaceTransfer/openTransferModal',
      payload,
    })),
  }),
);

vi.mock(
  '$store/renderer/slices/workspace-operations/workspace-operations-slice',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace-operations/workspace-operations-slice')
    >()),
    requestDeleteWorkspace: vi.fn((id: string) => ({
      type: 'workspaceOperations/delete',
      payload: [id],
    })),
  }),
);

vi.mock('$store/renderer/slices/workspace/utils/workspace.client', () => ({
  workspaceClient: { update: mocks.update, archive: mocks.archive, unarchive: vi.fn() },
}));

vi.mock('$features/accept-changes/accept-changes.client', () => ({
  AcceptChangesClient: { getStatus: vi.fn().mockResolvedValue({}) },
}));

vi.mock('$lib/electron-bridge', () => ({
  listenSync: vi.fn(() => () => {}),
}));

vi.mock('$app/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$app/navigation')>()),
  goto: vi.fn(),
}));
vi.mock('$features/navigation/link-handler', () => ({ handleLink: mocks.handleLink }));
vi.mock('$lib/utils/client-logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  createLogger: vi.fn(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() })),
}));
vi.mock('$lib/utils/delete-warning-utils', () => ({
  hasRunningAgents: vi.fn(() => false),
  getRunningAgentNames: vi.fn(() => []),
}));
vi.mock('$lib/components/ui/button/button.svelte', async () => ({
  default: (await import('../../../terminal/__tests__/mocks/MockButton.svelte')).default,
}));
vi.mock('$lib/components/ui/dropdown-menu.svelte', async () => ({
  default: (await import('../../../ui/__tests__/mocks/dropdown-menu.svelte')).default,
}));
vi.mock('$features/workspace/components/WorkspaceActionsMenu.svelte', async () => ({
  default: (await import('./mocks/MockWorkspaceActionsMenu.svelte')).default,
}));
vi.mock('$lib/components/ui/tooltip/Tooltip.svelte', async () => ({
  default: (await import('./mocks/MockTooltip.svelte')).default,
}));
vi.mock('$lib/components/ui/tooltip', async () => ({
  TooltipRich: (await import('./mocks/MockTooltipRich.svelte')).default,
}));
vi.mock('$lib/components/icons/SidebarIcon.svelte', async () => ({
  default: (await import('./mocks/MockSimple.svelte')).default,
}));
vi.mock('$lib/components/modals/DeleteWarningDialog.svelte', async () => ({
  default: (await import('./mocks/MockSimple.svelte')).default,
}));
vi.mock('$lib/components/ui/HoverCard.svelte', async () => ({
  default: (await import('./mocks/MockTooltip.svelte')).default,
}));
vi.mock('$lib/components/workspace/TaskStatusIndicator.svelte', async () => ({
  default: (await import('./mocks/MockSimple.svelte')).default,
}));
vi.mock('$lib/components/tiptap/TaskAgentStatus.svelte', async () => ({
  default: (await import('./mocks/MockSimple.svelte')).default,
}));
vi.mock('../FlameGraph.svelte', async () => ({
  default: (await import('./mocks/MockFlameGraph.svelte')).default,
}));
vi.mock('svelte-fa', async () => ({
  default: (await import('./mocks/Fa.svelte')).default,
}));

async function renderProgressCard(overrides: Partial<Workspace> = {}) {
  mocks.workspaceEntity = {
    ...mocks.workspaceEntity,
    status: WorkspaceStatusEnum.Active,
    statusMessage: undefined,
    statusImageAssetId: undefined,
    myRole: undefined,
    ...overrides,
  } as Workspace;
  const WorkspaceProgressCard = (await import('../WorkspaceProgressCard.svelte')).default;
  return render(WorkspaceProgressCard, { props: { workspaceId: mocks.workspaceEntity.id } });
}

function makeNote(overrides: Partial<Note>): Note {
  return {
    id: 'note-1' as Note['id'],
    workspaceId: 'ws-1' as Note['workspaceId'],
    title: 'Note',
    content: '',
    contentType: 'markdown' as Note['contentType'],
    tags: [],
    isPinned: false,
    isArchived: false,
    visibility: 'private' as Note['visibility'],
    createdAt: '2026-05-05T00:00:00.000Z',
    updatedAt: '2026-05-05T00:00:00.000Z',
    ...overrides,
  };
}

// Pre-warm the component module graph so the cold dynamic import is not
// billed to the first test's timeout (intent-hq/monorepo#1464).
warmImport(() => import('../../../terminal/__tests__/mocks/MockButton.svelte'));
warmImport(() => import('./mocks/MockSimple.svelte'));
warmImport(() => import('./mocks/MockWorkspaceActionsMenu.svelte'));
warmImport(() => import('../../../ui/__tests__/mocks/dropdown-menu.svelte'));
warmImport(() => import('./mocks/MockFlameGraph.svelte'));
warmImport(() => import('./mocks/MockTooltip.svelte'));
warmImport(() => import('./mocks/Fa.svelte'));
warmImport(() => import('../WorkspaceProgressCard.svelte'));

describe('WorkspaceProgressCard status message', () => {
  beforeEach(() => {
    mocks.dispatch.mockClear();
    mocks.update.mockReset();
    mocks.archive.mockReset();
    mocks.notes.length = 0;
    mocks.taskState.initialized = true;
    mocks.taskState.loading = false;
    mocks.taskState.progress = { total: 0, completed: 0, inProgress: 0 };
    mocks.update.mockResolvedValue({ ok: true, data: mocks.workspaceEntity });
    mocks.clipboardWrite.mockReset();
    mocks.toastSuccess.mockReset();
    mocks.toastError.mockReset();
    mocks.handleLink.mockReset();
    mocks.progressActions.length = 0;
    mocks.storeState.workspace.pendingTitleMutations = {};
    mocks.storeState.browserClients = browserClientsInitialState;
    mocks.storeState.userPreferences = undefined;
    mocks.role.hidesOwnerActions = false;
    mocks.role.canLeave = false;
    mocks.role.leaving = false;
    mocks.role.guestSession = null;
    delete mocks.workspaceEntity.canManage;
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: mocks.clipboardWrite },
      configurable: true,
    });
  });

  it('leases accept-status freshness only while the card is mounted', async () => {
    const view = await renderProgressCard();

    expect(mocks.dispatch).toHaveBeenCalledWith({
      type: 'git/acceptChangesConsumerMounted',
      payload: ['ws-1'],
    });
    view.unmount();
    expect(mocks.dispatch).toHaveBeenCalledWith({
      type: 'git/acceptChangesConsumerUnmounted',
      payload: ['ws-1'],
    });
  });

  it('routes archive through the workspace-operations saga instead of calling the RPC directly', async () => {
    const { requestArchiveWorkspace } =
      await import('$store/renderer/slices/workspace-operations/workspace-operations-slice');
    const { container } = await renderProgressCard();
    await fireEvent.click(container.querySelector('[data-workspace-actions-trigger]')!);

    await fireEvent.click(screen.getByRole('button', { name: 'Archive Workspace' }));
    await tick();

    expect(mocks.dispatch).toHaveBeenCalledWith(requestArchiveWorkspace('ws-1'));
    expect(mocks.archive).not.toHaveBeenCalled();
  });

  it('dispatches the transfer payload and dismisses the menu', async () => {
    const { container } = await renderProgressCard();
    await fireEvent.click(container.querySelector('[data-workspace-actions-trigger]')!);
    const transfer = screen.getByRole('button', { name: 'Transfer/Download…' });

    await fireEvent.click(transfer);

    expect(mocks.dispatch).toHaveBeenCalledWith({
      type: 'workspaceTransfer/openTransferModal',
      payload: { workspaceId: 'ws-1', workspaceTitle: 'Active Workspace' },
    });
    expect(
      container.querySelector('[data-workspace-actions-trigger]')?.getAttribute('aria-expanded'),
    ).toBe('false');
  });

  it('offers Share when current sharing authority admits a member with collaborator metadata (#6390)', async () => {
    mocks.storeState.userPreferences = { labsMultiplayerEnabled: true };
    mocks.workspaceEntity.myRole = 'collaborator';
    mocks.workspaceEntity.canManage = true;
    const { container } = await renderProgressCard();
    await fireEvent.click(container.querySelector('[data-workspace-actions-trigger]')!);
    await fireEvent.click(screen.getByRole('button', { name: 'Share…' }));
    expect(mocks.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'workspaceShare/openDialog' }),
    );
  });

  it('offers Share to the workspace owner and opens the share dialog once the Multiplayer lab is on', async () => {
    mocks.storeState.userPreferences = { labsMultiplayerEnabled: true };
    const { container } = await renderProgressCard({ myRole: 'owner' });
    await fireEvent.click(container.querySelector('[data-workspace-actions-trigger]')!);

    const share = screen.getByRole('button', { name: 'Share…' });

    await fireEvent.click(share);

    expect(mocks.dispatch).toHaveBeenCalledWith({
      type: 'workspaceShare/openDialog',
      payload: [{ workspaceId: 'ws-1', workspaceTitle: 'Active Workspace' }],
    });
    expect(
      container.querySelector('[data-workspace-actions-trigger]')?.getAttribute('aria-expanded'),
    ).toBe('false');
  });

  it.each([
    ['by default (no preference persisted)', undefined],
    ['while the Multiplayer lab is off', { labsMultiplayerEnabled: false }],
  ])('does not offer Share to the owner %s', async (_label, userPreferences) => {
    mocks.storeState.userPreferences = userPreferences;
    const { container } = await renderProgressCard({ myRole: 'owner' });
    await fireEvent.click(container.querySelector('[data-workspace-actions-trigger]')!);

    expect(screen.getByRole('button', { name: 'Transfer/Download…' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Share…' })).toBeNull();
    expect(mocks.dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'workspaceShare/openDialog' }),
    );
  });

  it.each([
    ['a collaborator', { myRole: 'collaborator' as const }],
    ['no reported role', { myRole: undefined }],
  ])('does not offer Share to %s even with the Multiplayer lab on', async (_label, overrides) => {
    mocks.storeState.userPreferences = { labsMultiplayerEnabled: true };
    const { container } = await renderProgressCard(overrides);
    await fireEvent.click(container.querySelector('[data-workspace-actions-trigger]')!);

    expect(screen.getByRole('button', { name: 'Transfer/Download…' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Share…' })).toBeNull();
  });

  it('does not offer Share while the owner-only actions are hidden, even when the row reports myRole owner (guest window / unsettled identity)', async () => {
    mocks.storeState.userPreferences = { labsMultiplayerEnabled: true };
    mocks.role.hidesOwnerActions = true;
    const { container } = await renderProgressCard({ myRole: 'owner' });
    await fireEvent.click(container.querySelector('[data-workspace-actions-trigger]')!);

    expect(screen.queryByRole('button', { name: 'Share…' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Transfer/Download…' })).toBeNull();
  });

  describe('Leave (guest window)', () => {
    const baseDispatch = mocks.dispatch.getMockImplementation()!;
    afterEach(() => {
      mocks.dispatch.mockImplementation(baseDispatch);
    });

    const GUEST_SESSION = {
      id: 'guest-1',
      label: 'studio.local',
      host: '10.0.0.7',
      hosts: ['10.0.0.7'],
      port: 8443,
      fingerprint: 'AB:CD',
      tcAddress: null,
      hostname: 'studio.local',
      principalId: 'principal-guest',
      login: 'octocat',
      tokenEncrypted: true,
      hostRole: 'guest',
      pairedAt: 100,
      workspaces: [{ id: 'ws-1', title: 'Active Workspace' }],
      updatedAt: 1,
    } as GuestSessionRecord;

    function asGuest() {
      mocks.storeState.userPreferences = { labsMultiplayerEnabled: true };
      mocks.role.hidesOwnerActions = true;
      mocks.role.canLeave = true;
      mocks.role.guestSession = GUEST_SESSION;
    }

    async function openLeaveDialog() {
      const view = await renderProgressCard({ myRole: 'collaborator' });
      await fireEvent.click(view.container.querySelector('[data-workspace-actions-trigger]')!);
      await fireEvent.click(screen.getByRole('button', { name: 'Leave…' }));
      return view;
    }

    async function confirmLeave() {
      const dialog = await screen.findByRole('dialog');
      expect(dialog.textContent).toContain('Leave this workspace?');
      expect(dialog.textContent).toContain('Active Workspace');
      await fireEvent.click(within(dialog).getByRole('button', { name: 'Leave', exact: true }));
    }

    const leaveRequested = {
      type: 'guestSessions/leaveWorkspaceRequested',
      payload: ['guest-1', 'ws-1'],
    };

    it('offers Leave in place of Share for a guest who can leave', async () => {
      asGuest();
      const { container } = await renderProgressCard({ myRole: 'collaborator' });
      await fireEvent.click(container.querySelector('[data-workspace-actions-trigger]')!);

      expect(screen.getByRole('button', { name: 'Leave…' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Share…' })).toBeNull();
    });

    it('does not offer Leave when the window cannot leave this workspace', async () => {
      mocks.role.hidesOwnerActions = true;
      const { container } = await renderProgressCard({ myRole: 'collaborator' });
      await fireEvent.click(container.querySelector('[data-workspace-actions-trigger]')!);

      expect(screen.queryByRole('button', { name: 'Leave…' })).toBeNull();
    });

    it('shows a disabled Leaving… item while a leave is in flight', async () => {
      asGuest();
      mocks.role.leaving = true;
      const { container } = await renderProgressCard({ myRole: 'collaborator' });
      await fireEvent.click(container.querySelector('[data-workspace-actions-trigger]')!);

      const leaving = screen.getByRole('button', { name: 'Leaving…' }) as HTMLButtonElement;
      expect(leaving.disabled).toBe(true);
    });

    it('asks for confirmation, then records it and leaves through the guest-sessions flow', async () => {
      asGuest();
      await openLeaveDialog();
      expect(mocks.dispatch).not.toHaveBeenCalledWith(leaveRequested);

      await confirmLeave();

      await waitFor(() => expect(mocks.dispatch).toHaveBeenCalledWith(leaveRequested));
      expect(mocks.dispatch).toHaveBeenCalledWith({
        type: 'guestSessions/leaveConfirmed',
        payload: [
          expect.objectContaining({
            id: 'guest-1',
            workspaceId: 'ws-1',
            context: 'backend-a:principal-a',
          }),
        ],
      });
      expect(mocks.toastError).not.toHaveBeenCalled();
    });

    it('sends nothing when the dialog is cancelled', async () => {
      asGuest();
      await openLeaveDialog();
      const dialog = await screen.findByRole('dialog');
      await fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

      expect(mocks.dispatch).not.toHaveBeenCalledWith(leaveRequested);
    });

    it('sends nothing when the identity changed while the dialog was open', async () => {
      asGuest();
      await openLeaveDialog();
      mocks.role.context = 'backend-a:principal-b';
      try {
        await confirmLeave();
      } finally {
        mocks.role.context = 'backend-a:principal-a';
      }

      expect(mocks.dispatch).not.toHaveBeenCalledWith(leaveRequested);
    });

    it('reports a failed leave, but stays quiet on a cancelled one', async () => {
      asGuest();
      const { GuestSessionOperationError } =
        await import('$store/renderer/slices/guest-sessions/guest-sessions-types');
      for (const [code, toasts] of [
        ['ipc', 1],
        ['cancelled', 0],
      ] as const) {
        mocks.toastError.mockReset();
        mocks.dispatch.mockImplementation(((action: { type: string }) =>
          action.type === leaveRequested.type
            ? Promise.reject(new GuestSessionOperationError(code))
            : action) as typeof mocks.dispatch);
        const view = await openLeaveDialog();
        await confirmLeave();
        await waitFor(() => expect(mocks.dispatch).toHaveBeenCalledWith(leaveRequested));
        await tick();
        expect(mocks.toastError).toHaveBeenCalledTimes(toasts);
        view.unmount();
        mocks.dispatch.mockClear();
      }
      expect(mocks.toastError).not.toHaveBeenCalledWith(expect.stringContaining('studio'));
    });

    it('explains a leave refused because access is inherited through host membership', async () => {
      asGuest();
      mocks.dispatch.mockImplementation(((action: { type: string }) =>
        action.type === leaveRequested.type
          ? Promise.resolve({
              id: 'guest-1',
              workspaceId: 'ws-1',
              left: false,
              refused: 'host-membership-required',
            })
          : action) as typeof mocks.dispatch);
      await openLeaveDialog();
      await confirmLeave();

      await waitFor(() =>
        expect(mocks.toastError).toHaveBeenCalledWith(m.collaboration_workspace_inherited_error()),
      );
    });
  });

  it('offers Transfer, Archive and Delete to the workspace owner', async () => {
    const { container } = await renderProgressCard({ myRole: 'owner' });
    await fireEvent.click(container.querySelector('[data-workspace-actions-trigger]')!);

    expect(screen.getByRole('button', { name: 'Transfer/Download…' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Archive Workspace' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Delete Workspace…' })).toBeTruthy();
  });

  it('hides Transfer, Archive and Delete from a collaborator while keeping the rest of the menu', async () => {
    mocks.role.hidesOwnerActions = true;
    const { container } = await renderProgressCard({ myRole: 'collaborator' });
    await fireEvent.click(container.querySelector('[data-workspace-actions-trigger]')!);

    expect(screen.queryByRole('button', { name: 'Transfer/Download…' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Archive Workspace' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete Workspace…' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Share…' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Leave' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Toggle Sidebar' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Move sidebar to right' })).toBeTruthy();
  });

  it('omits the transfer action when workspace data becomes unavailable', async () => {
    const { container } = await renderProgressCard();
    const loadedWorkspace = mocks.workspaceEntity;

    try {
      mocks.workspaceEntity = null as unknown as Workspace;
      mocks.notifySelectors();
      await tick();
      await fireEvent.click(container.querySelector('[data-workspace-actions-trigger]')!);

      expect(screen.queryByRole('button', { name: 'Transfer/Download…' })).toBeNull();
    } finally {
      mocks.workspaceEntity = loadedWorkspace;
      mocks.notifySelectors();
    }
  });

  it('renders title, metadata, progress, then status like the sidebar reference', async () => {
    mocks.taskState.progress = { total: 1, completed: 0, inProgress: 1 };
    mocks.notes.push(
      makeNote({
        id: 'spec' as Note['id'],
        title: 'Spec',
        content: '- [ ] [Task](intent://local/task/task-1)',
        isDefault: true,
      }),
      makeNote({
        id: 'task-1' as Note['id'],
        title: 'Task',
        parentId: 'spec' as Note['id'],
        metadata: { task: { status: 'in_progress' } },
      }),
    );
    await renderProgressCard({ statusMessage: 'Implementing the active sidebar fix.' });

    const repoButton = screen.getByRole('button', { name: 'augment/intent' });
    const titleButton = screen.getByRole('button', { name: 'Active Workspace' });
    const flameGraph = screen.getByTestId('mock-flame-graph');
    const statusButton = screen.getByRole('button', { name: 'Edit workspace status' });

    expect(statusButton.textContent).toContain('Implementing the active sidebar fix.');
    expect(
      titleButton.compareDocumentPosition(repoButton) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      repoButton.compareDocumentPosition(flameGraph) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      flameGraph.compareDocumentPosition(statusButton) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('keeps repository and branch together as secondary metadata', async () => {
    const { container } = await renderProgressCard({
      repositoryOwner: 'editorial-team',
      repositoryName: 'long-running-navigation-redesign',
      repositoryPath: '/repo/editorial-navigation',
      branch: 'feature/simplify-workspace-navigation-and-sidebar',
    });

    const repoButton = screen.getByRole('button', {
      name: 'editorial-team/long-running-navigation-redesign',
    });
    const metadata = repoButton.closest('[data-sidebar-repository-branch-metadata]');

    expect(metadata?.textContent).toContain('feature/simplify-workspace-navigation-and-sidebar');

    await fireEvent.click(repoButton);

    await waitFor(() =>
      expect(mocks.clipboardWrite).toHaveBeenCalledWith('/repo/editorial-navigation'),
    );
    expect(container.textContent).toContain('Copied');
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
  });

  it('surfaces a rejected title rename and exits title editing', async () => {
    mocks.update.mockResolvedValue({ ok: false, error: 'Rename rejected' });
    await renderProgressCard();
    await fireEvent.click(screen.getByRole('button', { name: 'Active Workspace' }));
    const titleInput = screen.getByRole('textbox');
    await fireEvent.input(titleInput, { target: { value: 'Rejected title' } });
    await fireEvent.keyDown(titleInput, { key: 'Enter' });

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith('Rename rejected'));
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('prefills the title editor and saves a changed title on Enter', async () => {
    await renderProgressCard();
    await fireEvent.click(screen.getByRole('button', { name: 'Active Workspace' }));
    const titleInput = screen.getByRole('textbox') as HTMLInputElement;
    expect(titleInput.value).toBe('Active Workspace');

    await fireEvent.input(titleInput, { target: { value: 'Renamed Workspace' } });
    await fireEvent.keyDown(titleInput, { key: 'Enter' });

    await waitFor(() =>
      expect(mocks.update).toHaveBeenCalledWith({ id: 'ws-1', title: 'Renamed Workspace' }),
    );
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('restores the title on Escape without saving', async () => {
    await renderProgressCard();
    await fireEvent.click(screen.getByRole('button', { name: 'Active Workspace' }));
    const titleInput = screen.getByRole('textbox');
    await fireEvent.input(titleInput, { target: { value: 'Discarded title' } });

    await fireEvent.keyDown(titleInput, { key: 'Escape' });

    expect(mocks.update).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Active Workspace' })).toBeTruthy();
  });

  it('saves a changed title on blur', async () => {
    await renderProgressCard();
    await fireEvent.click(screen.getByRole('button', { name: 'Active Workspace' }));
    const titleInput = screen.getByRole('textbox');
    await fireEvent.input(titleInput, { target: { value: 'Blurred Workspace' } });

    await fireEvent.blur(titleInput);

    await waitFor(() =>
      expect(mocks.update).toHaveBeenCalledWith({ id: 'ws-1', title: 'Blurred Workspace' }),
    );
  });

  it('does not apply inline JS sizing to the title editor', async () => {
    await renderProgressCard();
    await fireEvent.click(screen.getByRole('button', { name: 'Active Workspace' }));
    const titleInput = screen.getByRole('textbox') as HTMLInputElement;

    expect(titleInput.style.width).toBe('');

    await fireEvent.input(titleInput, { target: { value: 'A much longer workspace title' } });
    expect(titleInput.style.width).toBe('');
  });

  it('aligns the branch control, explains its context, and copies on click', async () => {
    const { container } = await renderProgressCard({
      branch: 'feature/status',
      baseRef: 'main',
      skipWorktree: false,
    });
    const branch = screen.getByRole('button', { name: 'feature/status' });
    const hoverCard = container.querySelector('[data-sidebar-branch-hover-card]');

    expect(container.querySelector('[data-sidebar-branch-icon]')).toBeNull();
    expect(hoverCard?.textContent).toContain('feature/status');
    expect(hoverCard?.textContent).toContain('Base main');
    expect(hoverCard?.textContent).toContain('main');
    expect(hoverCard?.textContent).not.toContain('Click to copy branch name');

    await fireEvent.click(branch);

    await waitFor(() => expect(mocks.clipboardWrite).toHaveBeenCalledWith('feature/status'));
    await waitFor(() => expect(hoverCard?.textContent).toContain('Copied'));
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
  });

  it('does not clamp or truncate the visible workspace status message', async () => {
    await renderProgressCard({
      statusMessage:
        'This is a longer workspace status that should remain fully visible to the user. It can wrap across lines without being clamped or truncated.',
    });

    const statusButton = screen.getByRole('button', { name: 'Edit workspace status' });

    expect(statusButton.textContent).toContain('It can wrap across lines');
  });

  it('keeps the workspace status wrapping while it is being edited', async () => {
    await renderProgressCard({
      statusMessage: 'This longer workspace status wraps across multiple lines while editing.',
    });

    await fireEvent.click(screen.getByRole('button', { name: 'Edit workspace status' }));
    const editor = await screen.findByLabelText('Workspace status');

    expect(editor.tagName).toBe('TEXTAREA');
    expect(editor.getAttribute('rows')).toBe('1');
  });

  it('hides the status row when the active sidebar status is empty', async () => {
    await renderProgressCard({ statusMessage: undefined });

    expect(screen.queryByRole('button', { name: 'Add workspace status' })).toBeNull();
  });

  it('hides the status row when the active sidebar status is whitespace', async () => {
    await renderProgressCard({ statusMessage: '   ' });

    expect(screen.queryByRole('button', { name: 'Add workspace status' })).toBeNull();
  });

  it('does not render the View PR action under the status (the Changes launcher owns PR access)', async () => {
    mocks.progressActions.push({
      id: 'view-pr',
      label: 'View PR',
      iconKey: 'code-branch',
      tooltip: 'Open the pull request.',
      url: 'https://github.com/intent-hq/monorepo/pull/42',
    });
    const { container } = await renderProgressCard({
      statusMessage: 'A workspace description that used to be followed by the pull request action.',
    });

    expect(screen.getByRole('button', { name: 'Edit workspace status' })).toBeTruthy();
    expect(container.querySelector('[data-workspace-view-pr]')).toBeNull();
    expect(screen.queryByRole('button', { name: 'View PR' })).toBeNull();
    expect(mocks.handleLink).not.toHaveBeenCalled();
  });

  it('hides empty task progress once canonical tasks are initialized', async () => {
    const { container } = await renderProgressCard();

    expect(container.querySelector('[data-workspace-task-progress]')).toBeNull();
  });

  it('reserves task progress as loading before canonical tasks initialize', async () => {
    mocks.taskState.initialized = false;
    const { container } = await renderProgressCard();

    expect(container.querySelector('[data-workspace-task-progress]')).toBeTruthy();
    expect(screen.getByTestId('mock-flame-graph').dataset.loading).toBe('true');
  });

  it('uses daemon aggregate progress without initializing individual task rows', async () => {
    mocks.taskState.initialized = false;
    mocks.taskState.progress = { total: 2, completed: 1, inProgress: 1 };
    await renderProgressCard({ taskStats: { total: 2, completed: 1, inProgress: 1 } });
    expect(screen.getByTestId('mock-flame-graph').dataset.loading).toBe('false');
  });

  it('keeps the progress bar mounted across task refetches after initialization', async () => {
    mocks.taskState.progress = { total: 2, completed: 1, inProgress: 1 };
    const { container } = await renderProgressCard();

    const flameGraph = screen.getByTestId('mock-flame-graph');
    const progressBar = screen.getByTestId('mock-flame-progress');
    expect(flameGraph.dataset.loading).toBe('false');

    // Simulate an event-driven refetch after initialization: the slice's
    // loading flag flips false -> true (fetch in flight) -> false (settled).
    // The bar must never swap to its loading placeholder mid-refetch — that
    // remount is what replayed the entrance wipe.
    mocks.taskState.loading = true;
    mocks.notifySelectors();
    await tick();
    expect(screen.getByTestId('mock-flame-graph').dataset.loading).toBe('false');
    expect(container.querySelector('[data-testid="mock-flame-placeholder"]')).toBeNull();
    expect(screen.getByTestId('mock-flame-progress')).toBe(progressBar);

    // The refetch settles with an updated rollup; same elements, new data.
    mocks.taskState.loading = false;
    mocks.taskState.progress = { total: 2, completed: 2, inProgress: 0 };
    mocks.notifySelectors();
    await waitFor(() => {
      expect(screen.getByTestId('mock-flame-progress').dataset.progress).toBe('1');
    });
    expect(screen.getByTestId('mock-flame-graph')).toBe(flameGraph);
    expect(screen.getByTestId('mock-flame-progress')).toBe(progressBar);
  });

  it('saves status edits on Enter and dispatches the updated workspace', async () => {
    const updatedWorkspace = { ...mocks.workspaceEntity, statusMessage: 'Ready for review.' };
    mocks.update.mockResolvedValue({ ok: true, data: updatedWorkspace });

    await renderProgressCard({ statusMessage: 'Drafting status.' });
    await fireEvent.click(screen.getByRole('button', { name: 'Edit workspace status' }));
    const input = await screen.findByLabelText('Workspace status');

    await fireEvent.input(input, { target: { value: 'Ready for review.' } });
    await fireEvent.keyDown(input, { key: 'Enter' });

    // Enter saves without inserting a newline.
    expect((input as HTMLTextAreaElement).value).toBe('Ready for review.');
    await waitFor(() =>
      expect(mocks.update).toHaveBeenCalledWith({ id: 'ws-1', statusMessage: 'Ready for review.' }),
    );
    expect(mocks.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'workspace/setWorkspaceEntity' }),
    );
  });

  it('renders the status editor as a wrapping textarea', async () => {
    await renderProgressCard({ statusMessage: 'Drafting status.' });
    await fireEvent.click(screen.getByRole('button', { name: 'Edit workspace status' }));
    const input = await screen.findByLabelText('Workspace status');

    expect(input.tagName).toBe('TEXTAREA');
  });

  it('saves status edits on blur', async () => {
    const updatedWorkspace = { ...mocks.workspaceEntity, statusMessage: 'Saved on blur.' };
    mocks.update.mockResolvedValue({ ok: true, data: updatedWorkspace });
    await renderProgressCard({ statusMessage: 'Drafting status.' });
    await fireEvent.click(screen.getByRole('button', { name: 'Edit workspace status' }));
    const input = await screen.findByLabelText('Workspace status');
    await fireEvent.input(input, { target: { value: 'Saved on blur.' } });

    await fireEvent.blur(input);

    await waitFor(() =>
      expect(mocks.update).toHaveBeenCalledWith({ id: 'ws-1', statusMessage: 'Saved on blur.' }),
    );
  });

  it('does not save and allows a newline on Shift+Enter', async () => {
    await renderProgressCard({ statusMessage: 'First line.' });
    await fireEvent.click(screen.getByRole('button', { name: 'Edit workspace status' }));
    const input = (await screen.findByLabelText('Workspace status')) as HTMLTextAreaElement;

    const notPrevented = await fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    // Shift+Enter is left to the textarea's default newline insertion.
    expect(notPrevented).toBe(true);
    await fireEvent.input(input, { target: { value: 'First line.\nSecond line.' } });

    expect(mocks.update).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Workspace status')).toBeTruthy();
    expect(input.value).toBe('First line.\nSecond line.');
  });

  it('cancels status edits on Escape without saving', async () => {
    await renderProgressCard({ statusMessage: 'Keep this status.' });
    await fireEvent.click(screen.getByRole('button', { name: 'Edit workspace status' }));
    const input = await screen.findByLabelText('Workspace status');

    await fireEvent.input(input, { target: { value: 'Do not save this.' } });
    await fireEvent.keyDown(input, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByLabelText('Workspace status')).toBeNull());
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('does not render generated workflow copy below the progress bar', async () => {
    mocks.notes.push(
      makeNote({
        id: 'spec' as Note['id'],
        title: 'Spec',
        content:
          '- [x] [Done](intent://local/task/task-1)\n- [ ] [Remaining](intent://local/task/task-2)',
        isDefault: true,
      }),
      makeNote({
        id: 'task-1' as Note['id'],
        title: 'Done',
        parentId: 'spec' as Note['id'],
        metadata: { task: { status: 'complete' } },
      }),
      makeNote({
        id: 'task-2' as Note['id'],
        title: 'Remaining',
        parentId: 'spec' as Note['id'],
        metadata: { task: { status: 'not_started' } },
      }),
    );

    await renderProgressCard({ statusMessage: 'Focused on active sidebar polish.' });

    expect(screen.queryByText(/Things are progressing nicely/)).toBeNull();
    expect(screen.queryByText(/We're 50% through the work/)).toBeNull();
  });
});

describe('WorkspaceProgressCard primary browser client', () => {
  const OWN = 'client-own';
  const OTHER = 'client-other';
  const THIS_APP = { name: 'This app' };

  function liveClient(clientId: string, name: string): LiveClient {
    return {
      clientId,
      name,
      hostname: name,
      capabilities: { browserExec: true },
      connections: 1,
      transports: ['ws'],
      connectedAt: '2026-05-05T00:00:00.000Z',
    } as LiveClient;
  }

  function seedBrowserClients(
    clients: LiveClient[],
    browserClient: WorkspaceBrowserClient | null,
  ): void {
    mocks.storeState.browserClients = {
      ownClientId: OWN,
      ownClientIdConfirmed: true,
      liveClients: createLiveClientCollection(clients),
      liveClientsLoaded: true,
      byWorkspaceId: {
        'ws-1': {
          ...emptyWorkspaceBrowserClientsState,
          browserClient,
          liveClients: createLiveClientCollection(clients),
          liveClientsLoaded: true,
        },
      },
    } satisfies BrowserClientsState;
  }

  const browserTab: PanelTab = {
    id: 'tab-web',
    type: 'browser',
    title: 'Web',
    closable: true,
    ownerAgentId: 'agent-1',
  };

  function seedPanelTabs(tabs: PanelTab[]): void {
    mocks.storeState.panelLayout.byWorkspaceId['ws-1'].panels = {
      main: { id: 'main', tabs, activeTabId: tabs[0]?.id ?? null },
    };
  }

  const offlineDot = (container: HTMLElement) =>
    container.querySelector('[data-workspace-primary-client-offline]');

  // The card publishes its workspace id to the selector argument store from
  // an effect after mount; the store mock reads readable args once, so
  // re-emit to let the driving-client selector observe the mounted id.
  async function renderDrivingCard() {
    const view = await renderProgressCard();
    await tick();
    const { store } = await import('$store/renderer/store');
    (store as unknown as { emitState: () => void }).emitState();
    await tick();
    return view;
  }

  async function emitStoreState() {
    const { store } = await import('$store/renderer/store');
    (store as unknown as { emitState: () => void }).emitState();
    await tick();
  }

  /** Open the card menu and return the primary-client row. */
  async function openPrimaryClientMenu(container: HTMLElement): Promise<HTMLElement> {
    await fireEvent.click(container.querySelector('[data-workspace-actions-trigger]')!);
    return screen.getByRole('button', { name: 'Primary client' });
  }

  async function closeMenu() {
    await fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  }

  beforeEach(() => {
    mocks.dispatch.mockClear();
    mocks.role.hidesOwnerActions = false;
    mocks.role.context = 'backend-a:principal-a';
    mocks.storeState.browserClients = browserClientsInitialState;
    seedPanelTabs([browserTab]);
  });

  it('keeps recovery available when this app is the only eligible client', async () => {
    seedBrowserClients([liveClient(OWN, 'laptop')], {
      source: 'default',
      resolved: { clientId: OWN, name: 'laptop' },
    });
    const { container } = await renderDrivingCard();

    const row = await openPrimaryClientMenu(container);
    expect(row.dataset.detail).toBe('This app');
    const thisApp = screen.getByRole('button', THIS_APP) as HTMLButtonElement;
    expect(thisApp.getAttribute('data-checked')).toBe('true');
    expect(thisApp.disabled).toBe(false);
  });

  it('allows explicitly pinning this app when it only drives by default', async () => {
    seedBrowserClients([liveClient(OWN, 'laptop'), liveClient(OTHER, 'desktop')], {
      source: 'default',
      resolved: { clientId: OWN, name: 'laptop' },
    });
    const { container } = await renderDrivingCard();

    const row = await openPrimaryClientMenu(container);
    expect(row.dataset.detail).toBe('This app');
    expect((screen.getByRole('button', THIS_APP) as HTMLButtonElement).disabled).toBe(false);
  });

  const SET_PRIMARY_DIALOG = { name: /set this client as primary/i };
  const CONFIRM_SET_PRIMARY = { name: 'Set as Primary' };

  async function openSetPrimaryDialog(container: HTMLElement): Promise<HTMLElement> {
    await openPrimaryClientMenu(container);
    await fireEvent.click(screen.getByRole('button', THIS_APP));
    return await waitFor(() => screen.getByRole('dialog', SET_PRIMARY_DIALOG));
  }

  it('offers confirmed recovery for unresolved default routing with offline claimed tabs', async () => {
    seedBrowserClients([liveClient(OWN, 'laptop')], { source: 'default', resolved: null });
    seedPanelTabs([{ ...browserTab, ownerAgentId: 'agent-1', hostClientId: OTHER }]);
    const { container } = await renderDrivingCard();
    const row = await openPrimaryClientMenu(container);
    expect(row.dataset.detail).toBeUndefined();
    expect(screen.getByRole('button', THIS_APP).getAttribute('data-checked')).toBe('false');
    await closeMenu();
    const dialog = await openSetPrimaryDialog(container);
    expect(dialog.textContent).toContain('agent-owned tabs');
    expect(dialog.textContent).not.toContain('currently driven by');
    expect(mocks.dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'browserClients/setWorkspaceBrowserClientRequested' }),
    );
    await fireEvent.click(screen.getByRole('button', CONFIRM_SET_PRIMARY));
    expect(mocks.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'browserClients/setWorkspaceBrowserClientRequested',
        payload: ['ws-1', OWN],
      }),
    );
  });

  it('flags an unpinned route to a disconnected tab host as offline and explains the fix', async () => {
    seedBrowserClients([liveClient(OWN, 'laptop')], {
      source: 'default',
      resolved: null,
      target: { clientId: OTHER, via: 'tabs' },
    });
    seedPanelTabs([{ ...browserTab, ownerAgentId: 'agent-1', hostClientId: OTHER }]);
    const { container } = await renderDrivingCard();

    expect(offlineDot(container)).not.toBeNull();
    const row = await openPrimaryClientMenu(container);
    expect(row.dataset.detail).toBe('Offline');
    expect(row.dataset.detailTone).toBe('danger');
    expect(row.dataset.note).toBe(m.workspace_drivingClient_offlineTabHost_description());
    const thisApp = screen.getByRole('button', THIS_APP) as HTMLButtonElement;
    expect(thisApp.getAttribute('data-checked')).toBe('false');
    expect(thisApp.disabled).toBe(false);
  });

  it('keeps the generic offline note when this app cannot take over the tab host', async () => {
    mocks.role.hidesOwnerActions = true;
    seedBrowserClients([liveClient(OWN, 'laptop')], {
      source: 'default',
      resolved: null,
      target: { clientId: OTHER, via: 'tabs' },
    });
    const { container } = await renderDrivingCard();
    const row = await openPrimaryClientMenu(container);
    expect(row.dataset.detail).toBe('Offline');
    expect(row.dataset.note).toBe(m.workspace_drivingClient_offline_description());
  });

  it('names the other primary client, even without browser tabs, and asks before switching', async () => {
    seedBrowserClients([liveClient(OWN, 'laptop'), liveClient(OTHER, 'desktop')], {
      source: 'default',
      resolved: { clientId: OTHER, name: 'desktop' },
    });
    seedPanelTabs([]);
    const { container } = await renderDrivingCard();

    const row = await openPrimaryClientMenu(container);
    expect(row.dataset.detail).toBe('desktop');
    expect(screen.getByRole('button', { name: 'desktop' }).getAttribute('data-checked')).toBe(
      'true',
    );
    expect(screen.getByRole('button', THIS_APP).getAttribute('data-checked')).toBe('false');
    await closeMenu();

    const dialog = await openSetPrimaryDialog(container);

    expect(dialog.textContent).toContain('desktop');
    expect(mocks.dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'browserClients/setWorkspaceBrowserClientRequested' }),
    );
  });

  it('pins this app only once the confirmation is accepted', async () => {
    seedBrowserClients([liveClient(OWN, 'laptop'), liveClient(OTHER, 'desktop')], {
      source: 'default',
      resolved: { clientId: OTHER, name: 'desktop' },
    });
    const { container } = await renderDrivingCard();

    await openSetPrimaryDialog(container);
    await fireEvent.click(screen.getByRole('button', CONFIRM_SET_PRIMARY));

    expect(mocks.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'browserClients/setWorkspaceBrowserClientRequested',
        payload: ['ws-1', OWN],
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole('dialog', SET_PRIMARY_DIALOG)).toBeNull();
    });
  });

  it('sends nothing when the confirmation is cancelled', async () => {
    seedBrowserClients([liveClient(OWN, 'laptop'), liveClient(OTHER, 'desktop')], {
      source: 'default',
      resolved: { clientId: OTHER, name: 'desktop' },
    });
    const { container } = await renderDrivingCard();

    await openSetPrimaryDialog(container);
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog', SET_PRIMARY_DIALOG)).toBeNull();
    });
    expect(mocks.dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'browserClients/setWorkspaceBrowserClientRequested' }),
    );
  });

  it('flags an offline pinned client on the menu, even without browser tabs, and still offers the switch', async () => {
    seedBrowserClients([liveClient(OWN, 'laptop')], {
      source: 'workspace',
      clientId: OTHER,
      resolved: null,
    });
    seedPanelTabs([]);
    const { container } = await renderDrivingCard();

    expect(offlineDot(container)).not.toBeNull();
    const row = await openPrimaryClientMenu(container);
    expect(row.dataset.detail).toBe('Offline');
    expect(row.dataset.detailTone).toBe('danger');
    expect(row.dataset.note).toBe(m.workspace_drivingClient_offline_description());
    expect((screen.getByRole('button', THIS_APP) as HTMLButtonElement).disabled).toBe(false);
  });

  it('clears the offline warning on reconnect without changing the primary client', async () => {
    seedBrowserClients([liveClient(OWN, 'laptop')], {
      source: 'workspace',
      clientId: OTHER,
      resolved: null,
    });
    const { container } = await renderDrivingCard();
    expect(offlineDot(container)).not.toBeNull();

    seedBrowserClients([liveClient(OWN, 'laptop'), liveClient(OTHER, 'desktop')], {
      source: 'workspace',
      clientId: OTHER,
      resolved: { clientId: OTHER, name: 'desktop' },
    });
    await emitStoreState();
    expect(offlineDot(container)).toBeNull();
    expect(mocks.dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'browserClients/setWorkspaceBrowserClientRequested' }),
    );
  });

  it('keeps the offline warning until a confirmed primary switch is reported by the daemon', async () => {
    seedBrowserClients([liveClient(OWN, 'laptop')], {
      source: 'workspace',
      clientId: OTHER,
      resolved: null,
    });
    const { container } = await renderDrivingCard();
    await openSetPrimaryDialog(container);
    expect(mocks.dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'browserClients/setWorkspaceBrowserClientRequested' }),
    );
    await fireEvent.click(screen.getByRole('button', CONFIRM_SET_PRIMARY));
    expect(mocks.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'browserClients/setWorkspaceBrowserClientRequested',
        payload: ['ws-1', OWN],
      }),
    );
    expect(offlineDot(container)).not.toBeNull();

    seedBrowserClients([liveClient(OWN, 'laptop')], {
      source: 'workspace',
      clientId: OWN,
      resolved: { clientId: OWN, name: 'laptop' },
    });
    await emitStoreState();
    expect(offlineDot(container)).toBeNull();
    const row = await openPrimaryClientMenu(container);
    expect(row.dataset.detail).toBe('This app');
    const thisApp = screen.getByRole('button', THIS_APP) as HTMLButtonElement;
    expect(thisApp.disabled).toBe(true);
    expect(thisApp.getAttribute('data-checked')).toBe('true');
  });

  it('shows the friendly machine name in the confirmation modal when the pinned primary is offline', async () => {
    const offlineUuid = 'aaccc21a-ec23-43b2-8aeb-68d812f9faa9';
    seedBrowserClients([liveClient(OWN, 'laptop')], {
      source: 'workspace',
      clientId: offlineUuid,
      name: 'Intent Desktop',
      hostname: 'studio.local',
      prettyHostname: "Clement's Mac Studio",
      resolved: null,
    });
    const { container } = await renderDrivingCard();
    const dialog = await openSetPrimaryDialog(container);
    expect(dialog.textContent).toContain("Clement's Mac Studio");
    expect(dialog.textContent).not.toContain('aaccc21a');
  });

  it('shows the friendly machine name in the confirmation modal for an offline routed tab host', async () => {
    const offlineUuid = 'aaccc21a-ec23-43b2-8aeb-68d812f9faa9';
    seedBrowserClients([liveClient(OWN, 'laptop')], {
      source: 'default',
      resolved: null,
      target: {
        clientId: offlineUuid,
        via: 'tabs',
        hostname: 'studio.local',
      },
    });
    const { container } = await renderDrivingCard();
    const dialog = await openSetPrimaryDialog(container);
    expect(dialog.textContent).toContain('studio.local');
    expect(dialog.textContent).not.toContain('aaccc21a');
  });

  it('omits raw client UUIDs from the confirmation modal when an offline primary has no friendly name', async () => {
    const offlineUuid = 'aaccc21a-ec23-43b2-8aeb-68d812f9faa9';
    seedBrowserClients([liveClient(OWN, 'laptop')], {
      source: 'workspace',
      clientId: offlineUuid,
      resolved: null,
    });
    const { container } = await renderDrivingCard();
    const dialog = await openSetPrimaryDialog(container);
    expect(dialog.textContent).toContain(
      m.workspace_drivingClient_setPrimaryDialog_unresolved_description(),
    );
    expect(dialog.textContent).not.toContain('aaccc21a');
  });

  it('disables recovery while this app does not yet know its own client id', async () => {
    seedBrowserClients([liveClient(OWN, 'laptop'), liveClient(OTHER, 'desktop')], {
      source: 'default',
      resolved: { clientId: OTHER, name: 'desktop' },
    });
    (mocks.storeState.browserClients as BrowserClientsState).ownClientId = null;
    const { container } = await renderDrivingCard();

    const row = await openPrimaryClientMenu(container);
    expect(row.dataset.detail).toBe('desktop');
    expect((screen.getByRole('button', THIS_APP) as HTMLButtonElement).disabled).toBe(true);
  });

  it('keeps recovery available with no tabs and no resolved client', async () => {
    seedBrowserClients([liveClient(OWN, 'laptop')], { source: 'default', resolved: null });
    seedPanelTabs([]);
    const { container } = await renderDrivingCard();
    await openSetPrimaryDialog(container);
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(mocks.dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'browserClients/setWorkspaceBrowserClientRequested' }),
    );
  });

  it('shows an explicit current primary as checked and disabled', async () => {
    seedBrowserClients([liveClient(OWN, 'laptop')], {
      source: 'workspace',
      clientId: OWN,
      resolved: { clientId: OWN },
    });
    const { container } = await renderDrivingCard();
    await openPrimaryClientMenu(container);
    const thisApp = screen.getByRole('button', THIS_APP) as HTMLButtonElement;
    expect(thisApp.disabled).toBe(true);
    expect(thisApp.getAttribute('data-checked')).toBe('true');
    await fireEvent.click(thisApp);
    expect(screen.queryByRole('dialog', SET_PRIMARY_DIALOG)).toBeNull();
  });

  it.each(['missing', 'incapable', 'denied', 'suffix-only'] as const)(
    'disables recovery when current desktop is %s',
    async (reason) => {
      const own = liveClient(OWN, 'laptop');
      if (reason === 'incapable') own.capabilities.browserExec = false;
      if (reason === 'suffix-only') own.clientId = 'other-principal:' + OWN;
      seedBrowserClients(reason === 'missing' ? [liveClient(OTHER, 'desktop')] : [own], {
        source: 'default',
        resolved: null,
      });
      mocks.role.hidesOwnerActions = reason === 'denied';
      const { container } = await renderDrivingCard();
      await openPrimaryClientMenu(container);
      const action = screen.getByRole('button', THIS_APP);
      expect((action as HTMLButtonElement).disabled).toBe(true);
      // Only lasting blocks explain themselves; an unlisted identity stays quiet.
      expect(Boolean(action.dataset.disabledReason)).toBe(
        reason === 'incapable' || reason === 'denied',
      );
      await fireEvent.click(action);
      expect(mocks.dispatch).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: 'browserClients/setWorkspaceBrowserClientRequested' }),
      );
    },
  );

  it('dispatches the exact canonical current-backend identity after confirmation', async () => {
    const canonical = 'principal:device:raw-client';
    seedBrowserClients([liveClient(canonical, 'laptop')], { source: 'default', resolved: null });
    (mocks.storeState.browserClients as BrowserClientsState).ownClientId = canonical;
    const { container } = await renderDrivingCard();
    await openSetPrimaryDialog(container);
    await fireEvent.click(screen.getByRole('button', CONFIRM_SET_PRIMARY));
    expect(mocks.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'browserClients/setWorkspaceBrowserClientRequested',
        payload: ['ws-1', canonical],
      }),
    );
  });

  it.each(['identity', 'context', 'permission', 'disconnect'] as const)(
    'does not confirm after the %s changes',
    async (change) => {
      seedBrowserClients([liveClient(OWN, 'laptop')], { source: 'default', resolved: null });
      const { container } = await renderDrivingCard();
      await openSetPrimaryDialog(container);
      if (change === 'identity') {
        seedBrowserClients([liveClient(OTHER, 'other')], { source: 'default', resolved: null });
        (mocks.storeState.browserClients as BrowserClientsState).ownClientId = OTHER;
      }
      if (change === 'context') mocks.role.context = 'backend-b:principal-b';
      if (change === 'permission') mocks.role.hidesOwnerActions = true;
      if (change === 'disconnect') seedBrowserClients([], { source: 'default', resolved: null });
      mocks.notifySelectors();
      await emitStoreState();
      await fireEvent.click(screen.getByRole('button', CONFIRM_SET_PRIMARY));
      expect(mocks.dispatch).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: 'browserClients/setWorkspaceBrowserClientRequested' }),
      );
    },
  );
});

describe('WorkspaceProgressCard plain-folder workspaces', () => {
  beforeEach(() => {
    mocks.dispatch.mockClear();
    mocks.notes.length = 0;
    mocks.progressActions.length = 0;
    mocks.progressActions.push({
      id: 'merge-pr',
      label: 'Merge PR',
      iconKey: 'code-pull-request',
      url: 'https://github.com/augment/intent/pull/7',
    });
    mocks.storeState.browserClients = browserClientsInitialState;
    mocks.storeState.userPreferences = undefined;
    mocks.role.hidesOwnerActions = false;
  });

  it('hides the branch, git workflow action, Transfer and the Plain folder pill', async () => {
    const { container } = await renderProgressCard({
      plainFolder: true,
      branch: '',
      baseRef: undefined,
      repositoryOwner: undefined,
      repositoryName: undefined,
      repositoryPath: '/Users/me/Documents/Notes',
    });

    expect(container.querySelector('[data-sidebar-branch-control]')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Merge PR' })).toBeNull();
    expect(container.querySelector('[data-plain-folder-label]')).toBeNull();
    expect(screen.queryByText('Plain folder')).toBeNull();
    expect(screen.getByRole('button', { name: 'Notes' })).toBeTruthy();

    await fireEvent.click(container.querySelector('[data-workspace-actions-trigger]')!);
    expect(screen.queryByRole('button', { name: 'Transfer/Download…' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Archive Workspace' })).toBeTruthy();
  });

  it('keeps the branch, git workflow action and Transfer for a git workspace', async () => {
    const { container } = await renderProgressCard({
      plainFolder: undefined,
      branch: 'feature/status',
      repositoryOwner: 'augment',
      repositoryName: 'intent',
      repositoryPath: undefined,
    });

    expect(container.querySelector('[data-sidebar-branch-control]')?.textContent).toContain(
      'feature/status',
    );
    expect(screen.getByRole('button', { name: 'Merge PR' })).toBeTruthy();
    expect(container.querySelector('[data-plain-folder-label]')).toBeNull();

    await fireEvent.click(container.querySelector('[data-workspace-actions-trigger]')!);
    expect(screen.getByRole('button', { name: 'Transfer/Download…' })).toBeTruthy();
  });
});
