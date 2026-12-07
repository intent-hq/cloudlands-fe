import { store } from '../../store';
import { selectWorkspaceById } from '../workspace/workspace-selectors';
import { setupScriptBannerTargetKey } from '$features/setup-scripts/banner-state';

export const selectIsSetupScriptBannerStateHydrated = store.createSelector(
  (state) => state.setupScripts.bannerStateHydrated,
);

export const selectIsSetupScriptBannerDismissed = store.createSelector(
  (state, workspaceId: string) => {
    if (state.setupScripts.bannerDismissedByWorkspaceId[workspaceId] === true) return true;
    const workspace = selectWorkspaceById.select(state, workspaceId);
    const targetKey = setupScriptBannerTargetKey(workspace);
    if (!targetKey) return false;
    return (
      state.setupScripts.bannerDismissedByRepoPath[targetKey] === true ||
      state.setupScripts.bannerDismissedLocallyByRepoPath[targetKey] === true
    );
  },
);
