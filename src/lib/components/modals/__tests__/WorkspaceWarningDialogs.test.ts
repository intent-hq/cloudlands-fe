/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { warmImport } from '../../../../test/warm-import';

const { dispatch, selectorState } = vi.hoisted(() => ({
  dispatch: vi.fn(),
  selectorState: {
    showDeleteWarning: false,
    runningAgentsForDelete: [] as string[],
    activeHookNamesForDelete: [] as string[],
    openPrsForDelete: [] as unknown[],
    localChangesForDelete: null,
    guestsForDelete: null,
    showArchiveWarning: false,
    runningAgentsForArchive: [] as string[],
    activeHookNamesForArchive: [] as string[],
    openPrsForArchive: [] as unknown[],
    guestsForArchive: null,
    showBulkArchiveConfirm: false,
    showBulkDeleteConfirm: false,
    showBulkRetireConfirm: false,
    pendingBulkWorkspaceIds: [] as string[],
    pendingBulkWorkspaces: [] as unknown[],
    pendingBulkGroupLabel: null as string | null,
    bulkActiveAgentCount: 0,
    bulkActiveHookCount: 0,
    bulkOpenPrCount: 0,
    bulkGuestCount: 0,
    bulkPreflightReady: false,
    showRetireConfirm: false,
    pendingRetireWorkspaceTitle: '',
  },
}));

vi.mock('$store/renderer/store', async () => ({
  store: (await import('$store/renderer/utils/test-helpers/selector-runtime')).withSelectorRuntime({
    dispatch,
  }),
}));
vi.mock('$lib/components/workspace/WorkspaceHoverCard.svelte', async () => ({
  default: (await import('../../layout/__tests__/mocks/MockWorkspaceHoverCard.svelte')).default,
}));
vi.mock(
  '$store/renderer/slices/workspace-operations/workspace-operations-selectors',
  async (importOriginal) => {
    const selector = (key: keyof typeof selectorState) => () => ({
      subscribe: (run: (value: unknown) => void) => {
        run(selectorState[key]);
        return () => {};
      },
    });
    return {
      ...(await importOriginal<
        typeof import('$store/renderer/slices/workspace-operations/workspace-operations-selectors')
      >()),
      selectShowDeleteWarning: selector('showDeleteWarning'),
      selectRunningAgentsForDelete: selector('runningAgentsForDelete'),
      selectActiveHookNamesForDelete: selector('activeHookNamesForDelete'),
      selectOpenPrsForDelete: selector('openPrsForDelete'),
      selectLocalChangesForDelete: selector('localChangesForDelete'),
      selectGuestsForDelete: selector('guestsForDelete'),
      selectShowArchiveWarning: selector('showArchiveWarning'),
      selectRunningAgentsForArchive: selector('runningAgentsForArchive'),
      selectActiveHookNamesForArchive: selector('activeHookNamesForArchive'),
      selectOpenPrsForArchive: selector('openPrsForArchive'),
      selectGuestsForArchive: selector('guestsForArchive'),
      selectShowBulkArchiveConfirm: selector('showBulkArchiveConfirm'),
      selectShowBulkDeleteConfirm: selector('showBulkDeleteConfirm'),
      selectShowBulkRetireConfirm: selector('showBulkRetireConfirm'),
      selectPendingBulkWorkspaceIds: selector('pendingBulkWorkspaceIds'),
      selectPendingBulkWorkspaces: selector('pendingBulkWorkspaces'),
      selectPendingBulkGroupLabel: selector('pendingBulkGroupLabel'),
      selectBulkActiveAgentCount: selector('bulkActiveAgentCount'),
      selectBulkActiveHookCount: selector('bulkActiveHookCount'),
      selectBulkOpenPrCount: selector('bulkOpenPrCount'),
      selectBulkGuestCount: selector('bulkGuestCount'),
      selectBulkPreflightReady: selector('bulkPreflightReady'),
      selectShowRetireConfirm: selector('showRetireConfirm'),
      selectPendingRetireWorkspaceTitle: selector('pendingRetireWorkspaceTitle'),
    };
  },
);

warmImport(() => import('../WorkspaceWarningDialogs.svelte'));

describe('WorkspaceWarningDialogs bulk confirmations', () => {
  beforeEach(() => {
    dispatch.mockClear();
    selectorState.showBulkArchiveConfirm = false;
    selectorState.showBulkDeleteConfirm = false;
    selectorState.pendingBulkWorkspaceIds = [];
    selectorState.pendingBulkWorkspaces = [];
    selectorState.pendingBulkGroupLabel = null;
    selectorState.bulkActiveAgentCount = 0;
    selectorState.bulkActiveHookCount = 0;
    selectorState.bulkOpenPrCount = 0;
    selectorState.bulkGuestCount = 0;
    selectorState.bulkPreflightReady = false;
  });
  afterEach(cleanup);

  it.each(['archive', 'delete'] as const)(
    'warns about a guests-only group for %s',
    async (kind) => {
      selectorState.showBulkArchiveConfirm = kind === 'archive';
      selectorState.showBulkDeleteConfirm = kind === 'delete';
      selectorState.bulkGuestCount = 3;
      selectorState.bulkPreflightReady = true;
      selectorState.pendingBulkGroupLabel = 'Shared';
      selectorState.pendingBulkWorkspaces = [
        { id: 'ws-1', title: 'Shared workspace', status: 'Active' },
      ];
      const WorkspaceWarningDialogs = (await import('../WorkspaceWarningDialogs.svelte')).default;
      render(WorkspaceWarningDialogs);

      const dialog = screen.getByRole('dialog');
      expect(within(dialog).getByText(/3 guests will be removed/)).toBeTruthy();
      expect(within(dialog).queryByText(/invite them again/) !== null).toBe(kind === 'archive');
      expect(within(dialog).queryByText(/will be stopped|will be cancelled/)).toBeNull();
      await fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      expect(
        dispatch.mock.calls.some(
          ([action]) =>
            action.type ===
            `workspaceOperations/${kind === 'archive' ? 'confirmBulkArchive' : 'confirmBulkDelete'}`,
        ),
      ).toBe(false);
    },
  );

  it('renders the pending archive count and dispatches the confirm action', async () => {
    selectorState.showBulkArchiveConfirm = true;
    selectorState.pendingBulkWorkspaceIds = ['ws-1', 'ws-2'];
    selectorState.pendingBulkWorkspaces = [
      { id: 'ws-1', title: 'First workspace', branch: 'main', status: 'Active' },
      { id: 'ws-2', title: 'Second workspace', branch: 'feature/two', status: 'Active' },
    ];
    selectorState.pendingBulkGroupLabel = 'Idle';
    selectorState.bulkPreflightReady = true;
    const WorkspaceWarningDialogs = (await import('../WorkspaceWarningDialogs.svelte')).default;

    render(WorkspaceWarningDialogs);

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/^2 /)).toBeTruthy();
    expect(within(dialog).getByText('First workspace')).toBeTruthy();
    expect(within(dialog).getByText('Second workspace')).toBeTruthy();
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Archive all' }));
    expect(
      dispatch.mock.calls.some(
        ([action]) => action.type === 'workspaceOperations/confirmBulkArchive',
      ),
    ).toBe(true);
  });

  it('renders the current delete targets and dispatches only after preflight resolves', async () => {
    selectorState.showBulkDeleteConfirm = true;
    selectorState.pendingBulkWorkspaceIds = ['ws-1', 'ws-2', 'ws-3'];
    selectorState.pendingBulkWorkspaces = [
      { id: 'ws-1', title: 'First workspace', branch: 'main', status: 'Active' },
      { id: 'ws-2', title: 'Second workspace', branch: 'feature/two', status: 'Active' },
      { id: 'ws-3', title: 'Third workspace', branch: 'old', status: 'Archived' },
    ];
    selectorState.pendingBulkGroupLabel = 'Completed';
    selectorState.bulkOpenPrCount = 2;
    selectorState.bulkPreflightReady = true;
    const WorkspaceWarningDialogs = (await import('../WorkspaceWarningDialogs.svelte')).default;

    render(WorkspaceWarningDialogs);

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/^3 /)).toBeTruthy();
    expect(within(dialog).getByText('First workspace')).toBeTruthy();
    expect(within(dialog).getByText('Second workspace')).toBeTruthy();
    expect(within(dialog).getByText('Third workspace')).toBeTruthy();
    expect(within(dialog).getByText('2 pull requests are still open')).toBeTruthy();
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Delete all' }));
    expect(
      dispatch.mock.calls.some(
        ([action]) => action.type === 'workspaceOperations/confirmBulkDelete',
      ),
    ).toBe(true);
  });

  it('disables Delete all while the current snapshot preflight is pending', async () => {
    selectorState.showBulkDeleteConfirm = true;
    selectorState.pendingBulkWorkspaceIds = ['ws-1'];
    selectorState.pendingBulkWorkspaces = [
      { id: 'ws-1', title: 'First workspace', branch: 'main', status: 'Active' },
    ];
    selectorState.pendingBulkGroupLabel = 'Active';
    const WorkspaceWarningDialogs = (await import('../WorkspaceWarningDialogs.svelte')).default;

    render(WorkspaceWarningDialogs);

    const confirm = screen.getByRole('button', { name: 'Delete all' });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    expect(confirm.getAttribute('aria-busy')).toBe('true');
  });

  it('does not dispatch bulk delete when Enter activates the initial focused action', async () => {
    selectorState.showBulkDeleteConfirm = true;
    selectorState.pendingBulkWorkspaceIds = ['ws-1'];
    selectorState.pendingBulkWorkspaces = [
      { id: 'ws-1', title: 'First workspace', branch: 'main', status: 'Active' },
    ];
    selectorState.pendingBulkGroupLabel = 'Active';
    selectorState.bulkPreflightReady = true;
    const WorkspaceWarningDialogs = (await import('../WorkspaceWarningDialogs.svelte')).default;

    render(WorkspaceWarningDialogs);

    const cancel = screen.getByRole('button', { name: 'Cancel' });
    await waitFor(() => expect(document.activeElement).toBe(cancel));
    await fireEvent.keyDown(cancel, { key: 'Enter', code: 'Enter' });
    await fireEvent.click(cancel);

    expect(
      dispatch.mock.calls.some(
        ([action]) => action.type === 'workspaceOperations/confirmBulkDelete',
      ),
    ).toBe(false);
  });

  it('counts only targets that still render after the snapshot loses an entity', async () => {
    selectorState.showBulkDeleteConfirm = true;
    selectorState.pendingBulkWorkspaceIds = ['ws-1', 'ws-removed'];
    selectorState.pendingBulkWorkspaces = [
      { id: 'ws-1', title: 'Remaining workspace', branch: 'main', status: 'Active' },
    ];
    selectorState.pendingBulkGroupLabel = 'Active';
    selectorState.bulkPreflightReady = true;
    const WorkspaceWarningDialogs = (await import('../WorkspaceWarningDialogs.svelte')).default;

    render(WorkspaceWarningDialogs);

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/^1 /)).toBeTruthy();
    expect(within(dialog).queryByText(/^2 /)).toBeNull();
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(1);
  });
});
