import { afterEach, describe, expect, it, vi } from 'vitest';
import { faCopy, faTrash } from '@fortawesome/free-solid-svg-icons';
import { store } from '$store/renderer/store';
import type { Workspace } from '$shared/types';
import { WorkspaceStatusEnum } from '$shared/types';
import { m } from '$shared/paraglide/messages.js';
import {
  isSeparator,
  type SidebarMenuEntry,
  type SidebarMenuItem,
} from '$lib/components/ui/sidebar-context-menu/types';
import {
  labelWorkspace,
  workspaceLabelsState,
} from '../../../test/fixtures/workspace-labels-state';
import { openTransferModal } from '$store/renderer/slices/workspace-transfer/workspace-transfer-slice';
import { setWorkspaceAutoArchiveDisabled } from '$store/renderer/slices/sidebar-nav/sidebar-nav-slice';
import { createHomeWorkspaceMenu } from '$features/home/home-workspace-menu';
import { buildWorkspaceTabContextMenu } from '$lib/components/layout/workspace-tab-context-actions';
import {
  createWorkspaceLifecycleItems,
  createWorkspacePeopleItems,
  joinWorkspaceActionSections,
  joinWorkspaceMenuSections,
  toMenuActions,
} from './workspace-menu';

const ids = (entries: readonly SidebarMenuEntry[]) =>
  entries.map((entry) => (isSeparator(entry) ? '-' : 'id' in entry ? (entry.id ?? '') : ''));
const item = (id: string, extra: Partial<SidebarMenuItem> = {}): SidebarMenuItem => ({
  id,
  label: id,
  onClick: vi.fn(),
  ...extra,
});

let dispose: (() => void) | undefined;
function setup(target: Workspace, role: 'owner' | 'guest' = 'owner') {
  dispose = store.init(
    workspaceLabelsState({ workspaces: [target], role, autoArchiveOptOut: true }),
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  dispose?.();
  dispose = undefined;
});

describe('workspace menu sections', () => {
  it('lists sections in the shared order, whatever order the caller passes', () => {
    const entries = joinWorkspaceMenuSections({
      lifecycle: [item('archive')],
      people: [item('transfer')],
      open: [item('open')],
      organize: [],
      window: [item('toggle-sidebar')],
    });
    expect(ids(entries)).toEqual(['open', '-', 'transfer', '-', 'toggle-sidebar', '-', 'archive']);
  });

  it('adds no separator around empty or missing sections', () => {
    expect(ids(joinWorkspaceMenuSections({ organize: [], lifecycle: [item('delete')] }))).toEqual([
      'delete',
    ]);
    expect(joinWorkspaceMenuSections({})).toEqual([]);
  });

  it('starts each later action section with a divider', () => {
    const actions = joinWorkspaceActionSections({
      lifecycle: [{ id: 'archive', label: 'a', onClick: vi.fn(), dividerBefore: false }],
      people: [
        { id: 'share', label: 's', onClick: vi.fn() },
        { id: 'transfer', label: 't', onClick: vi.fn(), dividerBefore: true },
      ],
    });
    expect(actions.map((action) => [action.id, action.dividerBefore ?? false])).toEqual([
      ['share', false],
      ['transfer', false],
      ['archive', true],
    ]);
  });
});

describe('toMenuActions', () => {
  it('maps separators, destructive items, switches and submenus to dropdown actions', () => {
    const actions = toMenuActions([
      item('copy', { icon: faCopy }),
      { type: 'separator' },
      item('auto-archive', { checked: true, indicator: 'switch' }),
      item('key', {
        selection: 'single',
        submenu: [item('key-1', { checked: false, closeOnSelect: true })],
      }),
      item('delete', { icon: faTrash, destructive: true }),
    ]);
    expect(actions.map((action) => action.id)).toEqual(['copy', 'auto-archive', 'key', 'delete']);
    expect(actions[0]).toMatchObject({ icon: faCopy });
    expect(actions[0].dividerBefore).toBeFalsy();
    expect(actions[1]).toMatchObject({
      dividerBefore: true,
      checked: true,
      indicator: 'switch',
      closeOnSelect: false,
    });
    expect(actions[2]).toMatchObject({ selection: 'single' });
    expect(actions[2].submenu?.[0]).toMatchObject({ id: 'key-1', closeOnSelect: true });
    expect(actions[3]).toMatchObject({ variant: 'destructive' });
  });

  it('keeps the original click handler', () => {
    const onClick = vi.fn();
    toMenuActions([item('x', { onClick })])[0].onClick();
    expect(onClick).toHaveBeenCalledOnce();
  });
});

describe('createWorkspacePeopleItems', () => {
  it('offers Share then Transfer/Download to an owner', () => {
    const target = labelWorkspace('people-owner');
    setup(target);
    const entries = createWorkspacePeopleItems(target, { onClose: vi.fn() });
    expect(ids(entries)).toEqual(['share', 'transfer']);
    expect(entries[1].label).toBe(m.workspace_card_transfer_label());
  });

  it('offers no transfer for a plain folder or a purged workspace', () => {
    const folder = labelWorkspace('people-folder', { plainFolder: true });
    const retired = labelWorkspace('people-retired', { status: WorkspaceStatusEnum.Retired });
    for (const target of [folder, retired]) {
      setup(target);
      expect(ids(createWorkspacePeopleItems(target, { onClose: vi.fn() }))).not.toContain(
        'transfer',
      );
      dispose?.();
    }
  });

  it('offers nothing to a guest', () => {
    const target = labelWorkspace('people-guest');
    setup(target, 'guest');
    expect(createWorkspacePeopleItems(target, { onClose: vi.fn() })).toEqual([]);
  });

  it('opens the transfer modal and closes the menu', () => {
    const target = labelWorkspace('people-click');
    setup(target);
    const onClose = vi.fn();
    const dispatch = vi.spyOn(store, 'dispatch').mockImplementation(() => undefined as never);
    createWorkspacePeopleItems(target, { onClose })
      .find((entry) => entry.id === 'transfer')!
      .onClick();
    expect(onClose).toHaveBeenCalledOnce();
    expect(dispatch).toHaveBeenCalledWith(
      openTransferModal({ workspaceId: target.id, workspaceTitle: target.title }),
    );
  });
});

describe('createWorkspaceLifecycleItems', () => {
  it('offers Auto-archive, Archive Workspace and Delete on an active workspace', () => {
    const target = labelWorkspace('life-active');
    setup(target);
    const entries = createWorkspaceLifecycleItems(target, { onClose: vi.fn() });
    expect(ids(entries)).toEqual(['auto-archive', 'archive', 'delete']);
    expect(entries[1].label).toBe(m.ui_workspaceActions_archiveSpace_label());
    expect(entries[2]).toMatchObject({ destructive: true });
  });

  it('offers Unarchive and Purge on an archived workspace', () => {
    const target = labelWorkspace('life-archived', {
      status: WorkspaceStatusEnum.Archived,
      archived: true,
    });
    setup(target);
    const entries = createWorkspaceLifecycleItems(target, { onClose: vi.fn() });
    expect(ids(entries)).toEqual(['auto-archive', 'archive', 'purge', 'delete']);
    expect(entries[1].label).toBe(m.ui_workspaceActions_unarchiveSpace_label());
  });

  it('presents a purged workspace as archived, with no Purge', () => {
    const target = labelWorkspace('life-retired', { status: WorkspaceStatusEnum.Retired });
    setup(target);
    const entries = createWorkspaceLifecycleItems(target, { onClose: vi.fn() });
    expect(ids(entries)).toEqual(['auto-archive', 'archive', 'delete']);
    expect(entries[1].label).toBe(m.ui_workspaceActions_unarchiveSpace_label());
  });

  it('offers nothing to a guest', () => {
    const target = labelWorkspace('life-guest');
    setup(target, 'guest');
    expect(createWorkspaceLifecycleItems(target, { onClose: vi.fn() })).toEqual([]);
  });

  it('uses caller handlers when given, and closes the menu first', () => {
    const target = labelWorkspace('life-handlers', {
      status: WorkspaceStatusEnum.Archived,
      archived: true,
    });
    setup(target);
    const calls: string[] = [];
    const entries = createWorkspaceLifecycleItems(target, {
      onClose: () => calls.push('close'),
      onUnarchive: () => calls.push('unarchive'),
      onDelete: () => calls.push('delete'),
    });
    entries.find((entry) => entry.id === 'archive')!.onClick();
    entries.find((entry) => entry.id === 'delete')!.onClick();
    expect(calls).toEqual(['close', 'unarchive', 'close', 'delete']);
  });

  it('keeps the menu open when Auto-archive is switched', () => {
    const target = labelWorkspace('life-switch');
    setup(target);
    const onClose = vi.fn();
    const autoArchive = createWorkspaceLifecycleItems(target, { onClose })[0];
    expect(autoArchive).toMatchObject({ indicator: 'switch', checked: true });
    const dispatch = vi.spyOn(store, 'dispatch').mockImplementation(() => undefined as never);
    autoArchive.onClick();
    expect(onClose).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith(setWorkspaceAutoArchiveDisabled(target.id, true));
  });
});

describe('shared order across workspace menus', () => {
  it('lists the shared items of the Home and tab menus in the same order', () => {
    const target = labelWorkspace('shared-order');
    setup(target);
    const home = ids(
      createHomeWorkspaceMenu(target, {
        pinned: false,
        microConnected: false,
        onOpen: vi.fn(),
        onClose: vi.fn(),
        expandGroup: vi.fn(),
        getHomeElement: () => null,
      }),
    ).filter((id) => id !== '-');
    const tab = ids(
      buildWorkspaceTabContextMenu({
        order: [target.id],
        workspaceId: target.id,
        onClose: vi.fn(),
        onCloseTabs: vi.fn(),
      }),
    ).filter((id) => id !== '-');
    const shared = home.filter((id) => tab.includes(id));
    expect(shared).toEqual(['share', 'transfer', 'auto-archive', 'archive', 'delete']);
    expect(tab.filter((id) => home.includes(id))).toEqual(shared);
    expect(tab.slice(0, 3)).toEqual(['close', 'close-others', 'close-right']);
  });
});
