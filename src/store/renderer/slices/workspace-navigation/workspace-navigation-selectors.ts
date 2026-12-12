import { store } from '../../store';
import {
  createWorkspaceNavigationState,
  type WorkspaceNavigationMainPanelState,
  type WorkspaceNavigationNavigationState,
  type WorkspaceNavigationWorkspaceState,
} from './workspace-navigation-slice';

const defaultNavigationStatesByWsId = new Map<string, WorkspaceNavigationWorkspaceState>();

function getDefaultWorkspaceNavigationState(wsId: string): WorkspaceNavigationWorkspaceState {
  let cached = defaultNavigationStatesByWsId.get(wsId);
  if (!cached) {
    if (defaultNavigationStatesByWsId.size >= 64) {
      defaultNavigationStatesByWsId.clear();
    }
    cached = createWorkspaceNavigationState(wsId);
    defaultNavigationStatesByWsId.set(wsId, cached);
  }
  return cached;
}

export const selectWorkspaceNavigationState = store.createSelector<
  [wsId: string],
  WorkspaceNavigationWorkspaceState
>((state, wsId) => {
  return state.workspaceNavigation.byWorkspaceId[wsId] ?? getDefaultWorkspaceNavigationState(wsId);
});

export const selectWorkspaceNavigationMainPanel = store.createSelector<
  [wsId: string],
  WorkspaceNavigationMainPanelState
>((state, wsId) => {
  return selectWorkspaceNavigationState.select(state, wsId).mainPanel;
});

export const selectWorkspaceNavigationHistory = store.createSelector<
  [wsId: string],
  WorkspaceNavigationNavigationState
>((state, wsId) => {
  return selectWorkspaceNavigationState.select(state, wsId).navigation;
});
