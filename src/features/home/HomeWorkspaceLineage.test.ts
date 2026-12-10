import { cleanup, fireEvent, render } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { store } from '$store/renderer/store';
import { WorkspaceStatusEnum, type Workspace } from '$shared/types';
import { WorkspaceId } from '$shared/types/branded-ids';
import { createMockWorkspace } from '../../test/factories/workspace.factory';
import HomeWorkspaceLineage from './HomeWorkspaceLineage.svelte';
import type { HomeDoubleClickOpener } from './home-workspace-opening';

beforeEach(() => store.init());
afterEach(cleanup);

function ws(id: string, parent?: string, day = 1): Workspace {
  return createMockWorkspace({
    id: WorkspaceId(id),
    title: `Workspace ${id}`,
    createdAt: `2026-11-0${day}T00:00:00Z`,
    ...(parent ? { parentWorkspaceId: parent } : {}),
  });
}

const workspaces = [ws('root'), ws('child', 'root', 2), ws('leaf', 'child', 3), ws('alone')];

function setup(matches: Workspace[] = workspaces) {
  const handlers = {
    onselect: vi.fn(),
    ontoggleselect: vi.fn(),
    onrangeselect: vi.fn(),
    onopen: vi.fn(),
    oncontextmenu: vi.fn(),
  };
  const doubleClick: HomeDoubleClickOpener = { arm: vi.fn() } as unknown as HomeDoubleClickOpener;
  const view = render(HomeWorkspaceLineage, {
    workspaces,
    matches,
    selectedIds: [],
    doubleClick,
    ...handlers,
  });
  const card = (name: string) => view.getByRole('button', { name: `Workspace ${name}` });
  return { view, card, handlers, doubleClick };
}

describe('HomeWorkspaceLineage', () => {
  it('draws only workspaces in a lineage', () => {
    const { view } = setup();
    const ids = [...view.container.querySelectorAll('[data-home-lineage-card]')].map((node) =>
      node.getAttribute('data-home-lineage-card'),
    );
    expect(ids).toEqual(['root', 'child', 'leaf']);
  });

  it('selects, toggles and extends the selection like Board cards', async () => {
    const { card, handlers, doubleClick } = setup();
    await fireEvent.click(card('child'));
    expect(handlers.onselect).toHaveBeenCalledWith('child');
    expect(doubleClick.arm).toHaveBeenCalled();
    await fireEvent.click(card('leaf'), { metaKey: true, ctrlKey: true });
    expect(handlers.ontoggleselect).toHaveBeenCalledWith('leaf');
    await fireEvent.click(card('root'), { shiftKey: true });
    expect(handlers.onrangeselect).toHaveBeenCalledWith('root');
    await fireEvent.contextMenu(card('root'));
    expect(handlers.oncontextmenu).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: 'root' }),
    );
  });

  it('selects a faded context card like any card', async () => {
    const { view, card, handlers } = setup([workspaces[2]]);
    const root = view.container.querySelector('[data-home-lineage-card="root"]');
    expect(root?.hasAttribute('data-home-lineage-context')).toBe(true);
    await fireEvent.click(card('root'));
    expect(handlers.onselect).toHaveBeenCalledWith('root');
  });

  it('moves a focus scroll of the canvas into the pan and resets the scroll', async () => {
    const { view } = setup();
    const canvas = view.container.querySelector<HTMLElement>('[data-home-lineage]')!;
    const world = view.container.querySelector<HTMLElement>('[data-home-lineage-world]')!;
    canvas.scrollLeft = 100;
    canvas.scrollTop = 30;
    await fireEvent.scroll(canvas);
    expect(canvas.scrollLeft).toBe(0);
    expect(canvas.scrollTop).toBe(0);
    expect(world.style.transform).toBe('translate(-76px, -6px)');
  });

  it('keeps the ancestors and descendants of a match as context', () => {
    const { view } = setup([workspaces[1]]);
    const context = [...view.container.querySelectorAll('[data-home-lineage-context]')].map(
      (node) => node.getAttribute('data-home-lineage-card'),
    );
    expect(context).toEqual(['root', 'leaf']);
  });

  it('shows an empty state when no lineage workspace matches', () => {
    const { view } = setup([workspaces[3]]);
    expect(view.container.querySelector('[data-home-lineage]')).toBeNull();
    expect(view.queryAllByRole('button')).toHaveLength(0);
  });

  it('renders tucked lifecycle footers for archived and purged lineage cards', async () => {
    const mixed = [
      ws('root'),
      createMockWorkspace({
        id: WorkspaceId('archived-child'),
        title: 'Archived child',
        parentWorkspaceId: 'root',
        status: WorkspaceStatusEnum.Archived,
        archived: true,
        createdAt: '2026-11-02T00:00:00Z',
      }),
      createMockWorkspace({
        id: WorkspaceId('purged-leaf'),
        title: 'Purged leaf',
        parentWorkspaceId: 'archived-child',
        status: WorkspaceStatusEnum.Retired,
        archived: true,
        retiredAt: '2026-11-04T00:00:00Z',
        createdAt: '2026-11-03T00:00:00Z',
      }),
    ];
    const onselect = vi.fn();
    const view = render(HomeWorkspaceLineage, {
      workspaces: mixed,
      matches: mixed,
      pinnedIds: ['purged-leaf'],
      selectedIds: [],
      doubleClick: { arm: vi.fn() } as unknown as HomeDoubleClickOpener,
      onselect,
      ontoggleselect: vi.fn(),
      onrangeselect: vi.fn(),
      onopen: vi.fn(),
      oncontextmenu: vi.fn(),
    });

    const activeCard = view.container.querySelector('[data-home-workspace="root"]')!;
    const archivedCard = view.container.querySelector('[data-home-workspace="archived-child"]')!;
    const purgedCard = view.container.querySelector('[data-home-workspace="purged-leaf"]')!;

    expect(activeCard.querySelector('[data-home-card-lifecycle-footer]')).toBeNull();
    expect(activeCard.getAttribute('aria-describedby')).toBeNull();

    const archivedFooter = archivedCard.querySelector(
      '[data-home-card-lifecycle-footer="archived"]',
    );
    expect(archivedFooter?.textContent).toBe('Archived');
    expect(archivedCard.querySelector('[data-home-workspace-purged]')).toBeNull();
    expect(archivedCard.getAttribute('aria-describedby')).toBe(
      'home-card-lifecycle-archived-child',
    );
    expect(archivedCard.querySelector('#home-card-lifecycle-archived-child')?.textContent).toBe(
      'Archived',
    );

    const purgedFooter = purgedCard.querySelector('[data-home-card-lifecycle-footer="purged"]');
    expect(purgedFooter?.textContent).toBe('Archived · Purged');
    expect(purgedCard.querySelector('[data-home-workspace-purged]')).toBe(purgedFooter);
    expect(purgedCard.getAttribute('aria-describedby')).toBe(
      'home-board-pinned-purged-leaf home-card-lifecycle-purged-leaf',
    );
    expect(purgedCard.querySelector('#home-card-lifecycle-purged-leaf')?.textContent).toBe(
      'Archived · Purged',
    );

    await fireEvent.click(purgedFooter!);
    expect(onselect).toHaveBeenCalledWith('purged-leaf');
  });

  it('shows non-matching archived and purged descendants as faded selectable context', async () => {
    const mixed = [
      ws('root'),
      createMockWorkspace({
        id: WorkspaceId('archived-child'),
        title: 'Archived child',
        parentWorkspaceId: 'root',
        status: WorkspaceStatusEnum.Archived,
        archived: true,
        createdAt: '2026-11-02T00:00:00Z',
      }),
      createMockWorkspace({
        id: WorkspaceId('purged-leaf'),
        title: 'Purged leaf',
        parentWorkspaceId: 'archived-child',
        status: WorkspaceStatusEnum.Retired,
        archived: true,
        retiredAt: '2026-11-04T00:00:00Z',
        createdAt: '2026-11-03T00:00:00Z',
      }),
    ];
    const onselect = vi.fn();
    const view = render(HomeWorkspaceLineage, {
      workspaces: mixed,
      matches: [mixed[0]],
      selectedIds: [],
      doubleClick: { arm: vi.fn() } as unknown as HomeDoubleClickOpener,
      onselect,
      ontoggleselect: vi.fn(),
      onrangeselect: vi.fn(),
      onopen: vi.fn(),
      oncontextmenu: vi.fn(),
    });

    const contextIds = [...view.container.querySelectorAll('[data-home-lineage-context]')].map(
      (node) => node.getAttribute('data-home-lineage-card'),
    );
    expect(contextIds).toEqual(['archived-child', 'purged-leaf']);
    expect(
      view.container
        .querySelector('[data-home-workspace="archived-child"]')
        ?.querySelector('[data-home-card-lifecycle-footer="archived"]')?.textContent,
    ).toBe('Archived');
    expect(
      view.container
        .querySelector('[data-home-workspace="purged-leaf"]')
        ?.querySelector('[data-home-card-lifecycle-footer="purged"]')?.textContent,
    ).toBe('Archived · Purged');

    await fireEvent.click(view.getByRole('button', { name: 'Archived child' }));
    expect(onselect).toHaveBeenCalledWith('archived-child');
  });
});
