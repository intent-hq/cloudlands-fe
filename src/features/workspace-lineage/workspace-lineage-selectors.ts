import { getItems } from '@themislib/themis/utils/collections/collection-utils';
import { store } from '$store/renderer/store';
import {
  selectWorkspaceCreationVisible,
  selectWorkspaceLineageSupported,
} from '$store/renderer/slices/principal/principal-selectors';
import { selectWorkspaceById } from '$store/renderer/slices/workspace/workspace-selectors';
import { buildLineageRows, canStartFromWorkspace, type LineageRow } from './workspace-lineage';

const NO_ROWS: LineageRow[] = [];

/**
 * The Related tree for a workspace (parent, current, children, siblings) from the rows the store holds;
 * empty without the `workspaceLineage` capability or when the workspace has no relatives.
 * Rows deleted optimistically are left out like deleted ones.
 */
export const selectWorkspaceLineageRows = store.createSelector<[wsId: string], LineageRow[]>(
  (state, wsId) => {
    if (!wsId || !selectWorkspaceLineageSupported.select(state)) return NO_ROWS;
    const pending = state.workspace.pendingDeletions;
    const rows = buildLineageRows(
      wsId,
      getItems(state.workspace.workspaces).filter((workspace) => !pending[workspace.id]),
    );
    return rows.length ? rows : NO_ROWS;
  },
);

/** The Related section shows only for a workspace with a parent or children. */
export const selectWorkspaceHasLineage = store.createSelector<[wsId: string], boolean>(
  (state, wsId) => selectWorkspaceLineageRows.select(state, wsId).length > 0,
);

/** "New workspace from this" is offered for this workspace (lineage, creation allowed). */
export const selectCanStartWorkspaceFrom = store.createSelector<[wsId: string], boolean>(
  (state, wsId) =>
    selectWorkspaceLineageSupported.select(state) &&
    selectWorkspaceCreationVisible.select(state) &&
    canStartFromWorkspace(selectWorkspaceById.select(state, wsId)),
);

/**
 * The workspace names a parent the store does not hold. The parent may be purged (retired
 * rows load only on request) or deleted; loading retired rows tells the two apart.
 */
export const selectWorkspaceParentMissing = store.createSelector<[wsId: string], boolean>(
  (state, wsId) => {
    if (!wsId || !selectWorkspaceLineageSupported.select(state)) return false;
    const parentId = selectWorkspaceById.select(state, wsId)?.parentWorkspaceId;
    return !!parentId && !selectWorkspaceById.select(state, parentId);
  },
);
