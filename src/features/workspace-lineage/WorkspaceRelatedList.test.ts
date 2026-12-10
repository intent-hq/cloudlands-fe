import { cleanup, fireEvent, render } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceStatus, type Workspace } from '$shared/types';
import { WorkspaceId } from '$shared/types/branded-ids';
import { createMockWorkspace } from '../../test/factories/workspace.factory';
import WorkspaceRelatedList from './WorkspaceRelatedList.svelte';
import { buildLineageRows } from './workspace-lineage';

afterEach(cleanup);

function ws(id: string, title: string, overrides: Partial<Workspace> = {}): Workspace {
  return createMockWorkspace({ id: WorkspaceId(id), title, ...overrides });
}

const rows = buildLineageRows('current', [
  ws('parent', 'Plan lineage', { status: WorkspaceStatus.Archived }),
  ws('current', 'Lineage frontend', { parentWorkspaceId: 'parent' }),
  ws('child', 'Related section', { parentWorkspaceId: 'current' }),
  ws('purged', 'Old spike', { parentWorkspaceId: 'current', status: WorkspaceStatus.Retired }),
]);

describe('WorkspaceRelatedList', () => {
  it('opens a relative on click; the current workspace is selected and opens nothing', async () => {
    const onOpen = vi.fn();
    const view = render(WorkspaceRelatedList, { rows, onOpen });
    const option = (name: RegExp) => view.getByRole('option', { name });

    await fireEvent.click(option(/Related section/));
    expect(onOpen).toHaveBeenCalledWith('child');
    await fireEvent.click(option(/Plan lineage/));
    expect(onOpen).toHaveBeenLastCalledWith('parent');

    const current = option(/Lineage frontend/);
    expect(current.getAttribute('aria-selected')).toBe('true');
    await fireEvent.click(current);
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  it('indents the current workspace under its parent and children under it', () => {
    const view = render(WorkspaceRelatedList, { rows, onOpen: vi.fn() });
    const depths = [...view.container.querySelectorAll('[data-related-workspace]')].map((row) => [
      row.getAttribute('data-related-workspace'),
      row.getAttribute('data-related-depth'),
    ]);
    expect(depths).toEqual([
      ['parent', '0'],
      ['current', '1'],
      ['child', '2'],
      ['purged', '2'],
    ]);
  });

  it('marks archived and purged relatives with their pills', () => {
    const view = render(WorkspaceRelatedList, { rows, onOpen: vi.fn() });
    const row = (id: string) => view.container.querySelector(`[data-related-workspace="${id}"]`);
    expect(row('parent')?.querySelector('[data-related-workspace-archived]')).toBeTruthy();
    expect(row('purged')?.querySelector('[data-home-workspace-purged]')).toBeTruthy();
    expect(row('child')?.querySelector('[data-related-workspace-archived]')).toBeNull();
  });

  it('filters by title, keeping the ancestors of a match, with an empty state', async () => {
    const view = render(WorkspaceRelatedList, { rows, onOpen: vi.fn(), searchQuery: 'spike' });
    const ids = () =>
      [...view.container.querySelectorAll('[data-related-workspace]')].map((row) =>
        row.getAttribute('data-related-workspace'),
      );
    expect(ids()).toEqual(['parent', 'current', 'purged']);

    await view.rerender({ rows, onOpen: vi.fn(), searchQuery: 'billing' });
    expect(ids()).toEqual([]);
    expect(view.container.querySelector('[data-related-workspaces-empty]')).toBeTruthy();
  });

  it('lists siblings by creation time; a sibling opens and an archived one keeps its pill', async () => {
    const onOpen = vi.fn();
    const family = buildLineageRows('current', [
      ws('parent', 'Plan lineage'),
      ws('current', 'Lineage frontend', {
        parentWorkspaceId: 'parent',
        createdAt: '2026-11-01T00:00:00Z',
      }),
      ws('child', 'Related section', { parentWorkspaceId: 'current' }),
      ws('sib', 'Daemon lineage', {
        parentWorkspaceId: 'parent',
        createdAt: '2026-11-02T00:00:00Z',
      }),
      ws('old-sib', 'Mockup', {
        parentWorkspaceId: 'parent',
        status: WorkspaceStatus.Archived,
        createdAt: '2026-11-03T00:00:00Z',
      }),
    ]);
    const view = render(WorkspaceRelatedList, { rows: family, onOpen });
    const shown = [...view.container.querySelectorAll('[data-related-workspace]')].map((row) => [
      row.getAttribute('data-related-workspace'),
      row.getAttribute('data-related-role'),
      row.getAttribute('data-related-depth'),
    ]);
    expect(shown.map(([id]) => id)).toEqual(['parent', 'current', 'child', 'sib', 'old-sib']);
    expect(shown.slice(3).every(([, role, depth]) => role === 'sibling' && depth === '1')).toBe(
      true,
    );
    const oldSib = view.container.querySelector('[data-related-workspace="old-sib"]');
    expect(oldSib?.querySelector('[data-related-workspace-archived]')).toBeTruthy();

    await fireEvent.click(view.getByRole('option', { name: /Daemon lineage/ }));
    expect(onOpen).toHaveBeenCalledWith('sib');
  });

  it('shows the current workspace between older and newer siblings, its children under it', () => {
    const at = (day: number) => ({ createdAt: `2026-11-0${day}T00:00:00Z` });
    const family = buildLineageRows('current', [
      ws('parent', 'Plan lineage', at(1)),
      ws('newer', 'Docs pass', { parentWorkspaceId: 'parent', ...at(5) }),
      ws('child', 'Related section', { parentWorkspaceId: 'current', ...at(4) }),
      ws('current', 'Lineage frontend', { parentWorkspaceId: 'parent', ...at(3) }),
      ws('older', 'Daemon lineage', { parentWorkspaceId: 'parent', ...at(2) }),
    ]);
    const view = render(WorkspaceRelatedList, { rows: family, onOpen: vi.fn() });
    const shown = [...view.container.querySelectorAll('[data-related-workspace]')].map((row) => [
      row.getAttribute('data-related-workspace'),
      row.getAttribute('data-related-role'),
      row.getAttribute('data-related-connectors'),
    ]);
    expect(shown).toEqual([
      ['parent', 'parent', null],
      ['older', 'sibling', 'tee'],
      ['current', 'current', 'tee'],
      ['child', 'child', 'pipe elbow'],
      ['newer', 'sibling', 'elbow'],
    ]);
    expect(
      view.getByRole('option', { name: /Lineage frontend/ }).getAttribute('aria-selected'),
    ).toBe('true');
  });
});
