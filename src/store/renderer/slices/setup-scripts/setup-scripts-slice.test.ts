import { describe, expect, it } from 'vitest';
import {
  dismissSetupScriptBannerForRepo,
  dismissSetupScriptBannerForWorkspace,
  hydrateSetupScriptBannerState,
  initialState,
  setupScriptBannerDismissPersisted,
  setupScriptBannerHydrationSettled,
  setupScriptBannerHydrationStarted,
  setupScriptBannerStateCleared,
  setupScriptsReducer,
} from './setup-scripts-slice';

describe('setupScriptsReducer banner dismissal state', () => {
  it('records per-repo dismissal locally with normalized path and moves it to daemon map when persisted', () => {
    const dismissed = setupScriptsReducer(
      initialState,
      dismissSetupScriptBannerForRepo('/Users/alice/repo-a/'),
    );

    expect(dismissed.bannerDismissedLocallyByRepoPath).toEqual({ '/Users/alice/repo-a': true });
    expect(dismissed.bannerDismissedByRepoPath).toEqual({});

    const persisted = setupScriptsReducer(
      dismissed,
      setupScriptBannerDismissPersisted('/Users/alice/repo-a'),
    );

    expect(persisted.bannerDismissedLocallyByRepoPath).toEqual({});
    expect(persisted.bannerDismissedByRepoPath).toEqual({ '/Users/alice/repo-a': true });
  });

  it('preserves pending local dismissal when an earlier settings:changed hydration arrives', () => {
    let state = setupScriptsReducer(
      initialState,
      dismissSetupScriptBannerForRepo('/Users/alice/repo-a'),
    );
    state = setupScriptsReducer(state, dismissSetupScriptBannerForRepo('/Users/alice/repo-b'));
    state = setupScriptsReducer(
      state,
      hydrateSetupScriptBannerState({ '/Users/alice/repo-a': true }),
    );

    expect(state.bannerStateHydrated).toBe(true);
    expect(state.bannerDismissedByRepoPath).toEqual({ '/Users/alice/repo-a': true });
    expect(state.bannerDismissedLocallyByRepoPath['/Users/alice/repo-b']).toBe(true);
  });

  it('tracks hydration lifecycle and clears all host-scoped dismissal state on host switch', () => {
    let state = setupScriptsReducer(initialState, setupScriptBannerHydrationStarted());
    expect(state.bannerStateHydrated).toBe(false);

    state = setupScriptsReducer(state, setupScriptBannerHydrationSettled());
    expect(state.bannerStateHydrated).toBe(true);

    state = setupScriptsReducer(
      state,
      hydrateSetupScriptBannerState({ '/Users/alice/repo-a': true }),
    );
    state = setupScriptsReducer(state, dismissSetupScriptBannerForWorkspace('ws-1'));

    const cleared = setupScriptsReducer(state, setupScriptBannerStateCleared());
    expect(cleared).toEqual(initialState);
  });

  it('supports session fallback dismissal by workspace id when no repo path exists', () => {
    const next = setupScriptsReducer(initialState, dismissSetupScriptBannerForWorkspace('ws-1'));
    expect(next.bannerDismissedByWorkspaceId).toEqual({ 'ws-1': true });
  });
});
