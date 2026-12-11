import { getItems } from '@themislib/themis/utils/collections/collection-utils';
import { store } from '../../store';
import { emptyLiveFileEditsWorkspaceState } from './live-file-edits-slice';
import type { LiveFileEditEntry } from './live-file-edits-types';

export const selectLiveFileEditEntries = store.createSelector<
  [workspaceId: string],
  LiveFileEditEntry[]
>((state, workspaceId) => {
  const ws = state.liveFileEdits?.byWorkspaceId[workspaceId] ?? emptyLiveFileEditsWorkspaceState;
  return getItems(ws.entries);
});

export const selectLiveFileEditCountsByPath = store.createSelector<
  [workspaceId: string],
  Record<string, number>
>((state, workspaceId) => {
  return (state.liveFileEdits?.byWorkspaceId[workspaceId] ?? emptyLiveFileEditsWorkspaceState)
    .editCountsByPath;
});

export const selectLiveFileEditLatestSequence = store.createSelector<[workspaceId: string], number>(
  (state, workspaceId) => {
    return (state.liveFileEdits?.byWorkspaceId[workspaceId] ?? emptyLiveFileEditsWorkspaceState)
      .nextSequence;
  },
);
