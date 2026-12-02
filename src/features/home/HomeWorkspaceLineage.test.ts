import { cleanup, fireEvent, render } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { store } from '$store/renderer/store';
import type { Workspace } from '$shared/types';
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

  it('keeps the ancestors of a match as context', () => {
    const { view } = setup([workspaces[2]]);
    const context = [...view.container.querySelectorAll('[data-home-lineage-context]')].map(
      (node) => node.getAttribute('data-home-lineage-card'),
    );
    expect(context).toEqual(['root', 'child']);
  });

  it('shows an empty state when no lineage workspace matches', () => {
    const { view } = setup([workspaces[3]]);
    expect(view.container.querySelector('[data-home-lineage]')).toBeNull();
    expect(view.queryAllByRole('button')).toHaveLength(0);
  });
});
