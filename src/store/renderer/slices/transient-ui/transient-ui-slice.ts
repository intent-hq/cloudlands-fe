import { createAction } from '@themislib/themis/utils/store/create-action';
import { createReducer } from '@themislib/themis/utils/store/create-reducer';
import { createWorkspaceScopedHelpers } from '../../utils/workspace-scoped';
import { workspaceUnmounted } from '../workspace-lifecycle/workspace-lifecycle-slice';
import {
  createCollection,
  removeItem,
  upsertItem,
  type Collection,
} from '@themislib/themis/utils/collections/collection-utils';
import type { ComposerContextItem, PendingComposerImage } from './transient-ui-types';

export type SidebarTabId = 'notes' | 'changes' | 'files' | 'agents' | 'terminals' | 'browser';
export type NoteViewMode = 'editor' | 'raw' | 'preview';

export interface TransientUiWorkspaceState {
  chatDrafts: Record<string, string>;
  composerContextByAgentId: Record<string, Collection<ComposerContextItem, 'id'>>;
  pendingComposerImages: Collection<PendingComposerImage, 'id'>;
  noteViewModeByNoteId: Partial<Record<string, Exclude<NoteViewMode, 'editor'>>>;
  sidebarActiveTab: SidebarTabId;
  viewedFiles: Record<string, string>;
  timestamp: number;
}

export interface TransientUiState {
  byWorkspaceId: Record<string, TransientUiWorkspaceState>;
}

function createEmptyWorkspaceTransientUiState(): TransientUiWorkspaceState {
  return {
    chatDrafts: {},
    composerContextByAgentId: {},
    pendingComposerImages: createCollection<PendingComposerImage, 'id'>('id'),
    noteViewModeByNoteId: {},
    sidebarActiveTab: 'notes',
    viewedFiles: {},
    timestamp: 0,
  };
}

export const emptyWorkspaceTransientUiState = createEmptyWorkspaceTransientUiState();
export const initialState: TransientUiState = { byWorkspaceId: {} };

const { getWorkspaceState, setWorkspaceState, clearWorkspaceState } = createWorkspaceScopedHelpers(
  emptyWorkspaceTransientUiState,
);

const updateWorkspaceState = (
  state: TransientUiState,
  workspaceId: string,
  updater: (workspaceState: TransientUiWorkspaceState) => TransientUiWorkspaceState,
) => {
  const workspaceState = getWorkspaceState(state, workspaceId);
  const nextWorkspaceState = updater(workspaceState);
  if (nextWorkspaceState === workspaceState) return state;
  return setWorkspaceState(state, workspaceId, nextWorkspaceState);
};
export const setViewedFiles = createAction<
  [workspaceId: string, viewedFiles: Record<string, string>]
>('transientUi/setViewedFiles');
export const setSidebarActiveTab = createAction<[workspaceId: string, tab: SidebarTabId]>(
  'transientUi/setSidebarActiveTab',
);
export const setNoteViewMode = createAction<
  [workspaceId: string, noteId: string, mode: NoteViewMode]
>('transientUi/setNoteViewMode');
export const setChatDraft = createAction<[workspaceId: string, agentId: string, draft: string]>(
  'transientUi/setChatDraft',
);
export const clearChatDraft = createAction<[workspaceId: string, agentId: string]>(
  'transientUi/clearChatDraft',
);
export const setComposerContextItems = createAction<
  [workspaceId: string, agentId: string, items: ComposerContextItem[]]
>('transientUi/setComposerContextItems');
export const composerImageRequested = createAction<
  [workspaceId: string, image: PendingComposerImage]
>('transientUi/composerImageRequested');
export const composerImageConsumed = createAction<[workspaceId: string, imageId: string]>(
  'transientUi/composerImageConsumed',
);

export const transientUiReducer = createReducer<TransientUiState>(initialState);
transientUiReducer.with(
  setComposerContextItems,
  (state, { payload: [workspaceId, agentId, items] }) =>
    updateWorkspaceState(state, workspaceId, (workspaceState) => {
      const current = workspaceState.composerContextByAgentId[agentId];
      if (!current && items.length === 0) return workspaceState;
      const composerContextByAgentId = { ...workspaceState.composerContextByAgentId };
      if (items.length === 0) delete composerContextByAgentId[agentId];
      else
        composerContextByAgentId[agentId] = createCollection<ComposerContextItem, 'id'>(
          'id',
          items,
        );
      return { ...workspaceState, composerContextByAgentId };
    }),
);
transientUiReducer.with(composerImageRequested, (state, { payload: [workspaceId, image] }) =>
  updateWorkspaceState(state, workspaceId, (workspaceState) => ({
    ...workspaceState,
    pendingComposerImages: upsertItem(workspaceState.pendingComposerImages, image),
  })),
);
transientUiReducer.with(composerImageConsumed, (state, { payload: [workspaceId, imageId] }) =>
  updateWorkspaceState(state, workspaceId, (workspaceState) => ({
    ...workspaceState,
    pendingComposerImages: removeItem(workspaceState.pendingComposerImages, imageId),
  })),
);
transientUiReducer.with(setViewedFiles, (state, { payload: [workspaceId, viewedFiles] }) =>
  updateWorkspaceState(state, workspaceId, (workspaceState) => ({
    ...workspaceState,
    viewedFiles,
  })),
);
transientUiReducer.with(setSidebarActiveTab, (state, { payload: [workspaceId, tab] }) =>
  updateWorkspaceState(state, workspaceId, (workspaceState) => ({
    ...workspaceState,
    sidebarActiveTab: tab,
  })),
);
transientUiReducer.with(setNoteViewMode, (state, { payload: [workspaceId, noteId, mode] }) =>
  updateWorkspaceState(state, workspaceId, (workspaceState) => {
    const noteViewModeByNoteId = { ...workspaceState.noteViewModeByNoteId };
    if (mode === 'editor') {
      delete noteViewModeByNoteId[noteId];
    } else {
      noteViewModeByNoteId[noteId] = mode;
    }
    return { ...workspaceState, noteViewModeByNoteId };
  }),
);
transientUiReducer.with(setChatDraft, (state, { payload: [workspaceId, agentId, draft] }) =>
  updateWorkspaceState(state, workspaceId, (workspaceState) => {
    const currentDraft = workspaceState.chatDrafts[agentId] ?? '';
    if (currentDraft === draft) return workspaceState;
    const chatDrafts = { ...workspaceState.chatDrafts };
    if (draft) {
      chatDrafts[agentId] = draft;
    } else {
      delete chatDrafts[agentId];
    }
    return { ...workspaceState, chatDrafts };
  }),
);
transientUiReducer.with(clearChatDraft, (state, { payload: [workspaceId, agentId] }) =>
  updateWorkspaceState(state, workspaceId, (workspaceState) => {
    if (!(agentId in workspaceState.chatDrafts)) return workspaceState;
    const chatDrafts = { ...workspaceState.chatDrafts };
    delete chatDrafts[agentId];
    return { ...workspaceState, chatDrafts };
  }),
);
transientUiReducer.with(workspaceUnmounted, (state, { payload: [wsId] }) =>
  clearWorkspaceState(state, wsId),
);
