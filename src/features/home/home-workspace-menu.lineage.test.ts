import { beforeEach, describe, expect, it, vi } from 'vitest';
import { store } from '$store/renderer/store';
import { setLabsRelatedWorkspacesEnabled } from '$store/renderer/slices/user-preferences/user-preferences-slice';
import { replaceWorkspaceList } from '$store/renderer/slices/workspace/workspace-slice';
import { WORKSPACE_PREFILL_KEY } from '$store/renderer/slices/deep-links/utils/deep-link-workspace';
import { admitLegacyPrincipal } from '../../test/fixtures/principal-state';
import { createMockWorkspace } from '../../test/factories/workspace.factory';
import { WorkspaceStatus, type Workspace } from '$shared/types';
import { WorkspaceId } from '$shared/types/branded-ids';
import {
  type SidebarMenuEntry,
  type SidebarMenuItem,
} from '$lib/components/ui/sidebar-context-menu/types';
import { createHomeWorkspaceMenu } from './home-workspace-menu';

const item = (entries: SidebarMenuEntry[], id: string) =>
  entries.find((entry) => 'id' in entry && entry.id === id) as SidebarMenuItem | undefined;
const onClose = vi.fn();

function menuFor(overrides: Partial<Workspace> = {}) {
  const target = createMockWorkspace({
    id: WorkspaceId('home-parent'),
    title: 'Parent work',
    myRole: 'owner',
    repositoryPath: '/repo',
    branch: 'feat/parent',
    ...overrides,
  });
  store.dispatch(replaceWorkspaceList([target]));
  return createHomeWorkspaceMenu(target, {
    pinned: false,
    microConnected: false,
    onOpen: vi.fn(),
    onClose,
    expandGroup: vi.fn(),
    getHomeElement: () => null,
  });
}

beforeEach(() => {
  store.init();
  vi.clearAllMocks();
  sessionStorage.clear();
});

describe('Home workspace menu: New workspace from this', () => {
  it('is hidden on a daemon without workspace lineage', () => {
    admitLegacyPrincipal();
    expect(item(menuFor(), 'new-workspace-from-this')).toBeUndefined();
  });

  it('opens New Workspace with the parent chip and repository, not the parent branch', () => {
    admitLegacyPrincipal('owner', { workspaceLineage: 1 });
    store.dispatch(setLabsRelatedWorkspacesEnabled(true));
    const action = item(menuFor(), 'new-workspace-from-this');
    expect(action).toBeDefined();
    action!.onClick();

    expect(onClose).toHaveBeenCalledOnce();
    expect(store.state.sidebarNav.showCreateModal).toBe(true);
    expect(JSON.parse(sessionStorage.getItem(WORKSPACE_PREFILL_KEY) ?? 'null')).toEqual({
      parentWorkspaceId: 'home-parent',
      parentWorkspaceTitle: 'Parent work',
      repoPath: '/repo',
    });
  });

  it('is offered on archived workspaces too (an archived parent stays a parent)', () => {
    admitLegacyPrincipal('owner', { workspaceLineage: 1 });
    store.dispatch(setLabsRelatedWorkspacesEnabled(true));
    expect(
      item(menuFor({ status: WorkspaceStatus.Archived }), 'new-workspace-from-this'),
    ).toBeDefined();
  });
});
