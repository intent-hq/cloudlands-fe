import { createAction } from '@themislib/themis/utils/store/create-action';
import { createReducer } from '@themislib/themis/utils/store/create-reducer';
import { normalizePath } from '$lib/utils/path-utils';
import type { SetupScriptsState } from './setup-scripts-types';

// ============================================================================
// Initial State
// ============================================================================

export const initialState: SetupScriptsState = {
  bannerStateHydrated: false,
  bannerDismissedByRepoPath: {},
  bannerDismissedLocallyByRepoPath: {},
  bannerDismissedByWorkspaceId: {},
};

export const setupScriptBannerStateCleared = createAction(
  'setupScripts/setupScriptBannerStateCleared',
);

export const setupScriptBannerHydrationStarted = createAction(
  'setupScripts/setupScriptBannerHydrationStarted',
);

export const setupScriptBannerHydrationSettled = createAction(
  'setupScripts/setupScriptBannerHydrationSettled',
);

export const hydrateSetupScriptBannerState = createAction<
  [dismissedByRepoPath: Record<string, true>]
>('setupScripts/hydrateSetupScriptBannerState');

export const dismissSetupScriptBannerForRepo = createAction<[repoPath: string]>(
  'setupScripts/dismissSetupScriptBannerForRepo',
);

export const setupScriptBannerDismissPersisted = createAction<[repoPath: string]>(
  'setupScripts/setupScriptBannerDismissPersisted',
);

export const dismissSetupScriptBannerForWorkspace = createAction<[workspaceId: string]>(
  'setupScripts/dismissSetupScriptBannerForWorkspace',
);

// ============================================================================
// Reducer
// ============================================================================

export const setupScriptsReducer = createReducer<SetupScriptsState>(initialState);

setupScriptsReducer.with(setupScriptBannerStateCleared, () => ({
  bannerStateHydrated: false,
  bannerDismissedByRepoPath: {},
  bannerDismissedLocallyByRepoPath: {},
  bannerDismissedByWorkspaceId: {},
}));

setupScriptsReducer.with(setupScriptBannerHydrationStarted, (state) => ({
  ...state,
  bannerStateHydrated: false,
}));

setupScriptsReducer.with(setupScriptBannerHydrationSettled, (state) => ({
  ...state,
  bannerStateHydrated: true,
}));

setupScriptsReducer.with(
  hydrateSetupScriptBannerState,
  (state, { payload: [dismissedByRepoPath] }) => ({
    ...state,
    bannerStateHydrated: true,
    bannerDismissedByRepoPath: { ...dismissedByRepoPath },
  }),
);

setupScriptsReducer.with(dismissSetupScriptBannerForRepo, (state, { payload: [repoPath] }) => {
  const trimmed = repoPath.trim();
  if (!trimmed) return state;
  const normalized = normalizePath(trimmed);
  if (!normalized) return state;
  if (state.bannerDismissedLocallyByRepoPath[normalized] === true) return state;
  return {
    ...state,
    bannerDismissedLocallyByRepoPath: {
      ...state.bannerDismissedLocallyByRepoPath,
      [normalized]: true,
    },
  };
});

setupScriptsReducer.with(setupScriptBannerDismissPersisted, (state, { payload: [repoPath] }) => {
  const trimmed = repoPath.trim();
  if (!trimmed) return state;
  const normalized = normalizePath(trimmed);
  if (!normalized) return state;
  const { [normalized]: _cleared, ...remainingLocal } = state.bannerDismissedLocallyByRepoPath;
  return {
    ...state,
    bannerDismissedByRepoPath: {
      ...state.bannerDismissedByRepoPath,
      [normalized]: true,
    },
    bannerDismissedLocallyByRepoPath: remainingLocal,
  };
});

setupScriptsReducer.with(
  dismissSetupScriptBannerForWorkspace,
  (state, { payload: [workspaceId] }) => {
    if (!workspaceId || state.bannerDismissedByWorkspaceId[workspaceId] === true) return state;
    return {
      ...state,
      bannerDismissedByWorkspaceId: {
        ...state.bannerDismissedByWorkspaceId,
        [workspaceId]: true,
      },
    };
  },
);
