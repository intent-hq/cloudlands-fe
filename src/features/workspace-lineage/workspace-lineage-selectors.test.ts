import { beforeEach, describe, expect, it } from 'vitest';
import { store } from '$store/renderer/store';
import { setLabsRelatedWorkspacesEnabled } from '$store/renderer/slices/user-preferences/user-preferences-slice';
import {
  replaceWorkspaceList,
  setWorkspaceEntity,
} from '$store/renderer/slices/workspace/workspace-slice';
import { WorkspaceStatus, type Workspace } from '$shared/types';
import { WorkspaceId } from '$shared/types/branded-ids';
import { admitLegacyPrincipal } from '../../test/fixtures/principal-state';
import { createMockWorkspace } from '../../test/factories/workspace.factory';
import {
  selectWorkspaceLineageRows,
  selectWorkspaceParentMissing,
} from './workspace-lineage-selectors';
import { shouldLoadRetiredRelatives } from './workspace-lineage';

const ws = (id: string, overrides: Partial<Workspace> = {}) =>
  createMockWorkspace({ id: WorkspaceId(id), title: id, ...overrides });

describe('shouldLoadRetiredRelatives', () => {
  it.each([
    [false, true, true, false],
    [false, true, false, false],
    [false, false, true, false],
    [true, true, false, true],
    [true, false, true, true],
    [true, false, false, false],
  ])(
    'surface active %s, Related shown %s, parent missing %s: loads %s',
    (surfaceActive, relatedShown, parentMissing, loads) => {
      expect(shouldLoadRetiredRelatives({ surfaceActive, relatedShown, parentMissing })).toBe(
        loads,
      );
    },
  );
});

describe('a workspace whose only relative is a purged parent', () => {
  beforeEach(() => {
    store.init();
    admitLegacyPrincipal('owner', { workspaceLineage: 1 });
    store.dispatch(setLabsRelatedWorkspacesEnabled(true));
    // The live list leaves retired rows out, so the parent row is not loaded yet.
    store.dispatch(replaceWorkspaceList([ws('child', { parentWorkspaceId: 'purged-parent' })]));
  });

  it('asks for the parent before Related can show', () => {
    expect(selectWorkspaceLineageRows.select(store.state, 'child')).toEqual([]);
    expect(selectWorkspaceParentMissing.select(store.state, 'child')).toBe(true);
    expect(
      shouldLoadRetiredRelatives({
        surfaceActive: true,
        relatedShown: false,
        parentMissing: selectWorkspaceParentMissing.select(store.state, 'child'),
      }),
    ).toBe(true);
  });

  it('shows Related with the purged parent once the retired rows load', () => {
    store.dispatch(setWorkspaceEntity(ws('purged-parent', { status: WorkspaceStatus.Retired })));

    expect(selectWorkspaceParentMissing.select(store.state, 'child')).toBe(false);
    expect(
      selectWorkspaceLineageRows
        .select(store.state, 'child')
        .map((row) => [row.workspace.id, row.role]),
    ).toEqual([
      ['purged-parent', 'parent'],
      ['child', 'current'],
    ]);
  });

  it('asks for nothing without the lineage capability or without a parent', () => {
    store.dispatch(replaceWorkspaceList([ws('root')]));
    expect(selectWorkspaceParentMissing.select(store.state, 'root')).toBe(false);

    store.init();
    admitLegacyPrincipal();
    store.dispatch(replaceWorkspaceList([ws('child', { parentWorkspaceId: 'purged-parent' })]));
    expect(selectWorkspaceParentMissing.select(store.state, 'child')).toBe(false);
  });
});
