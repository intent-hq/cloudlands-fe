import { runSaga, stdChannel } from 'redux-saga';
import { withLegacyPrincipal } from '../../../../../test/fixtures/principal-state';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  resetOnboarding,
  setOnboardingFullFlowRequested,
  goToStep,
} from '../../onboarding/onboarding-slice';
import { SYSTEM_CHANNELS } from '$shared/ipc/channels';

const mocks = vi.hoisted(() => ({
  getJSON: vi.fn(),
  setJSON: vi.fn(),
  removeItem: vi.fn(),
  applyLanguagePreference: vi.fn(),
  isElectron: vi.fn(() => true),
}));
vi.mock('$lib/utils/safe-storage', () => ({
  safeLocalStorage: {
    getJSON: mocks.getJSON,
    getItemWithStatus: vi.fn(() => ({ value: null, hadError: false })),
    setJSON: mocks.setJSON,
    getItem: vi.fn(),
    setItem: vi.fn(),
    removeItem: mocks.removeItem,
    keysWithPrefix: vi.fn(),
  },
}));
vi.mock('$lib/i18n/locale', () => ({
  applyLanguagePreference: mocks.applyLanguagePreference,
  getActiveLocale: () => 'en',
  resolvePreferenceToLocale: vi.fn(),
}));
vi.mock('$lib/electron-bridge', () => ({ isElectron: mocks.isElectron }));
// This persistence suite owns a reducer/runSaga state, not the initialized app singleton.
// Native dock shortcut settings are an independent root child with their own IPC/lease owner.
vi.mock('./dock-shortcut-settings-saga', () => ({
  dockShortcutSettingsSaga: function* () {},
}));

import {
  cycleNoteFontStyle,
  deleteActivityLogPreset,
  hydrateActivityLogPresets,
  hydrateShortcutOverrides,
  initialState,
  saveActivityLogPreset,
  setAgentFontStyle,
  setChatAuroraEnabled,
  setChatContentWidth,
  setCollapseToolRuns,
  setCollapseIntermediateOutput,
  setForceSendSteers,
  setCodeFontFamily,
  setGroupByRepo,
  setGithubLinkDefaultAction,
  setHasCompletedProviderSetup,
  providerSetupHydrated,
  setLabsMultiplayerEnabled,
  userPreferencesHydrated,
  setLabsRemoteAgentsEnabled,
  setLabsPlainFolderWorkspacesEnabled,
  setLabsTabGroupsEnabled,
  setLabsSshMachineSetupEnabled,
  toggleLabsRemoteAgents,
  toggleLabsPlainFolderWorkspaces,
  setLabsSettingsVisible,
  setLanguagePreference,
  setNoteFontStyle,
  setPauseAnimationsWhenUnfocused,
  setReduceMotionOnBattery,
  setShowArchived,
  setShowReasoningBlocks,
  setShellTransparencyEnabled,
  setMenuBarAutoHide,
  setShortcutOverride,
  setSpellcheckEnabled,
  setSystemFonts,
  toggleGroupByRepo,
  toggleHasCompletedProviderSetup,
  toggleChatAurora,
  toggleCollapseToolRuns,
  toggleLabsMultiplayer,
  toggleLabsSettingsVisibility,
  togglePauseAnimationsWhenUnfocused,
  toggleReduceMotionOnBattery,
  toggleShowArchived,
  toggleShowReasoningBlocks,
  toggleShellTransparency,
  toggleSpellcheck,
  userPreferencesReducer,
} from '../user-preferences-slice';
import { connectionsListReceived } from '../../connections/connections-slice';
import {
  hydrateUserPreferencesWorker,
  loadSystemFontsWorker,
  persistLanguagePreferenceWorker,
  userPreferencesPersistenceSaga,
} from './user-preferences-persistence-saga';

const preset = {
  name: 'Errors',
  filters: {
    showFileChanges: true,
    showAgentActivity: false,
    showSystemEvents: true,
    showErrors: true,
    searchQuery: 'error',
    dateRange: 'today',
    actorFilter: '',
  },
};

const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

// The preferences root forks admission-aware rules; these tests keep one owner admission.
function preferenceContext(readState: () => object) {
  const getState = () => withLegacyPrincipal(readState());
  return {
    getState,
    context: {
      reduxStore: { getState, subscribe: () => () => {} },
      reportRuntimeError: (error: unknown) => {
        throw error;
      },
    },
  };
}

function startPreferenceStore() {
  const channel = stdChannel();
  let userPreferences = initialState;
  const dispatch = (action: unknown) => {
    userPreferences = userPreferencesReducer(userPreferences, action as never);
    channel.put(action as never);
    return action;
  };
  const task = runSaga(
    { channel, dispatch, ...preferenceContext(() => ({ userPreferences })) },
    userPreferencesPersistenceSaga,
  );
  return {
    dispatch,
    getUserPreferences: () => userPreferences,
    stop: async () => {
      task.cancel();
      await task.toPromise();
    },
  };
}

describe('userPreferencesPersistenceSaga', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isElectron.mockReturnValue(true);
    mocks.getJSON.mockReturnValue(undefined);
    mocks.setJSON.mockReturnValue(undefined);
    vi.mocked(window.electronAPI.invoke).mockReset();
    vi.mocked(window.electronAPI.invoke).mockResolvedValue({
      success: false,
      error: 'not available',
    });
  });

  it.each([
    [undefined, true],
    [false, false],
    [true, true],
    ['false', true],
    [null, true],
  ])('hydrates transcript choice %j as collapsed=%j', async (saved, expected) => {
    mocks.getJSON.mockImplementation((key: string) =>
      key === 'chat:collapseToolRuns' ? saved : undefined,
    );
    const store = startPreferenceStore();
    await settle();
    expect(store.getUserPreferences().collapseToolRuns).toBe(expected);
    await store.stop();
  });

  it('persists transcript changes in both directions under the existing key', async () => {
    const store = startPreferenceStore();
    await settle();
    mocks.setJSON.mockClear();

    store.dispatch(setCollapseToolRuns(false));
    await settle();
    store.dispatch(setCollapseToolRuns(true));
    await settle();

    expect(mocks.setJSON.mock.calls).toEqual([
      ['chat:collapseToolRuns', false],
      ['chat:collapseToolRuns', true],
    ]);
    await store.stop();
  });

  it('loads system fonts at startup through the exact IPC request', async () => {
    const fonts = ['Helvetica Neue', 'JetBrains Mono', 'Cascadia Code'];
    vi.mocked(window.electronAPI.invoke).mockResolvedValue({ success: true, data: fonts });
    const dispatch = vi.fn();
    const task = runSaga(
      { dispatch, ...preferenceContext(() => ({ userPreferences: initialState })) },
      userPreferencesPersistenceSaga,
    );
    await settle();

    expect(vi.mocked(window.electronAPI.invoke).mock.calls).toEqual([
      [SYSTEM_CHANNELS.LIST_FONTS, undefined],
    ]);
    expect(dispatch.mock.calls).toContainEqual([setSystemFonts(fonts)]);
    expect(dispatch.mock.calls).toContainEqual([providerSetupHydrated('local', false)]);
    task.cancel();
    await task.toPromise();
  });

  it('skips system font IPC outside Electron', async () => {
    mocks.isElectron.mockReturnValue(false);
    const dispatch = vi.fn();
    await runSaga({ dispatch, getState: () => ({}) }, loadSystemFontsWorker).toPromise();

    expect(vi.mocked(window.electronAPI.invoke).mock.calls).toEqual([]);
    expect(dispatch.mock.calls).toEqual([]);
  });

  it('keeps failed system font loading paths non-fatal', async () => {
    const dispatch = vi.fn();
    vi.mocked(window.electronAPI.invoke).mockResolvedValueOnce({ success: false, error: 'closed' });
    await runSaga({ dispatch, getState: () => ({}) }, loadSystemFontsWorker).toPromise();

    vi.mocked(window.electronAPI.invoke).mockResolvedValueOnce({
      success: true,
      data: ['Mono', 42],
    });
    await runSaga({ dispatch, getState: () => ({}) }, loadSystemFontsWorker).toPromise();

    vi.mocked(window.electronAPI.invoke).mockRejectedValueOnce(new Error('closed'));
    await runSaga({ dispatch, getState: () => ({}) }, loadSystemFontsWorker).toPromise();

    expect(vi.mocked(window.electronAPI.invoke).mock.calls).toEqual([
      [SYSTEM_CHANNELS.LIST_FONTS, undefined],
      [SYSTEM_CHANNELS.LIST_FONTS, undefined],
      [SYSTEM_CHANNELS.LIST_FONTS, undefined],
    ]);
    expect(dispatch.mock.calls).toEqual([]);
  });

  it('hydrates every valid legacy storage shape exactly once', async () => {
    const stored: Record<string, unknown> = {
      'note-spellcheck-settings': { enabled: true },
      'workspace-list:showArchived': true,
      'workspace-list:groupByRepo': false,
      'workspace-list:completedProviderSetup': true,
      'chat:showReasoningBlocks': true,
      'chat:auroraEnabled': false,
      'chat:contentWidth': '800',
      'chat:collapseToolRuns': false,
      'chat:collapseIntermediateOutput': true,
      'chat:forceSendSteers': true,
      'appearance:shellTransparencyEnabled': false,
      'appearance:menuBarAutoHide': true,
      'appearance:reduceMotionOnBattery': false,
      'appearance:pauseAnimationsWhenUnfocused': true,
      'labs:settingsVisible': true,
      'labs:remoteAgentsEnabled': true,
      'labs:plainFolderWorkspacesEnabled': true,
      'labs:tabGroupsEnabled': true,
      'labs:sshMachineSetupEnabled': true,
      'agent-font-settings': { fontStyle: 'monospace' },
      'note-font-settings': { fontStyle: 'sans' },
      'code-font-settings': { fontFamily: 'Monaco' },
      activityLogPresets: [preset],
      'language-preference': 'de',
      'github-links:defaultAction': 'copy-link',
    };
    mocks.getJSON.mockImplementation((key: string) => stored[key]);
    const dispatch = vi.fn();
    await runSaga({ dispatch, getState: () => ({}) }, hydrateUserPreferencesWorker).toPromise();

    expect(mocks.getJSON.mock.calls).toEqual([
      ...Object.keys(stored).map((key) => [key]),
      ['keyboard-shortcut-overrides'],
    ]);
    expect(dispatch.mock.calls).toEqual([
      [setSpellcheckEnabled(true)],
      [setShowArchived(true)],
      [setGroupByRepo(false)],
      [setHasCompletedProviderSetup(true)],
      [providerSetupHydrated('local', true)],
      [setShowReasoningBlocks(true)],
      [setChatAuroraEnabled(false)],
      [setChatContentWidth('800')],
      [setCollapseToolRuns(false)],
      [setCollapseIntermediateOutput(true)],
      [setForceSendSteers(true)],
      [setShellTransparencyEnabled(false)],
      [setMenuBarAutoHide(true)],
      [setReduceMotionOnBattery(false)],
      [setPauseAnimationsWhenUnfocused(true)],
      [setLabsSettingsVisible(true)],
      [setLabsRemoteAgentsEnabled(true)],
      [setLabsPlainFolderWorkspacesEnabled(true)],
      [setLabsTabGroupsEnabled(true)],
      [setLabsSshMachineSetupEnabled(true)],
      [setAgentFontStyle('monospace')],
      [setNoteFontStyle('sans')],
      [setCodeFontFamily('Monaco')],
      [hydrateActivityLogPresets([preset])],
      [setLanguagePreference('de')],
      [setGithubLinkDefaultAction('copy-link')],
      [userPreferencesHydrated()],
    ]);
    expect(mocks.applyLanguagePreference.mock.calls).toEqual([]);
  });

  it.each([true, false])(
    'hydrates a persisted chat:collapseToolRuns = %s over the on default',
    async (stored) => {
      mocks.getJSON.mockImplementation((key: string) =>
        key === 'chat:collapseToolRuns' ? stored : undefined,
      );
      const dispatch = vi.fn();
      await runSaga({ dispatch, getState: () => ({}) }, hydrateUserPreferencesWorker).toPromise();

      expect(dispatch.mock.calls).toEqual([
        [providerSetupHydrated('local', false)],
        [setCollapseToolRuns(stored)],
        [userPreferencesHydrated()],
      ]);
    },
  );

  it.each([true, false])(
    'hydrates a persisted appearance:reduceMotionOnBattery = %s over the default',
    async (stored) => {
      mocks.getJSON.mockImplementation((key: string) =>
        key === 'appearance:reduceMotionOnBattery' ? stored : undefined,
      );
      const dispatch = vi.fn();
      await runSaga({ dispatch, getState: () => ({}) }, hydrateUserPreferencesWorker).toPromise();

      expect(dispatch.mock.calls).toEqual([
        [providerSetupHydrated('local', false)],
        [setReduceMotionOnBattery(stored)],
        [userPreferencesHydrated()],
      ]);
      const hydrated = dispatch.mock.calls.reduce(
        (state, [action]) => userPreferencesReducer(state, action),
        initialState,
      );
      expect(hydrated.reduceMotionOnBattery).toBe(stored);
    },
  );

  it.each([true, false])(
    'ignores (and keeps for older builds) a retired labs:multiplayerEnabled = %s: Multiplayer is always on',
    async (stored) => {
      mocks.getJSON.mockImplementation((key: string) =>
        key === 'labs:multiplayerEnabled' ? stored : undefined,
      );
      const dispatch = vi.fn();
      await runSaga({ dispatch, getState: () => ({}) }, hydrateUserPreferencesWorker).toPromise();

      expect(mocks.getJSON.mock.calls.map(([key]) => key)).not.toContain('labs:multiplayerEnabled');
      expect(mocks.removeItem).not.toHaveBeenCalled();
      expect(dispatch.mock.calls).toEqual([
        [providerSetupHydrated('local', false)],
        [userPreferencesHydrated()],
      ]);
      const hydrated = dispatch.mock.calls.reduce(
        (state, [action]) => userPreferencesReducer(state, action),
        initialState,
      );
      expect(hydrated.labsMultiplayerEnabled).toBe(true);
    },
  );

  it.each([true, false])(
    'ignores (and keeps for older builds) a retired labs:gitlabEnabled = %s: GitLab is always on',
    async (stored) => {
      mocks.getJSON.mockImplementation((key: string) =>
        key === 'labs:gitlabEnabled' ? stored : undefined,
      );
      const dispatch = vi.fn();
      await runSaga({ dispatch, getState: () => ({}) }, hydrateUserPreferencesWorker).toPromise();
      expect(mocks.getJSON.mock.calls.map(([key]) => key)).not.toContain('labs:gitlabEnabled');
      expect(mocks.removeItem).not.toHaveBeenCalled();
      expect(dispatch.mock.calls).toEqual([
        [providerSetupHydrated('local', false)],
        [userPreferencesHydrated()],
      ]);
    },
  );

  it.each([undefined, null, 'true', 'false', 1, 0, {}, []])(
    'keeps the RemoteAgents lab off for missing or invalid storage: %j',
    async (stored) => {
      mocks.getJSON.mockImplementation((key: string) =>
        key === 'labs:remoteAgentsEnabled' ? stored : undefined,
      );
      const run = startPreferenceStore();
      await settle();
      expect(run.getUserPreferences().labsRemoteAgentsEnabled).toBe(false);
      expect(
        mocks.setJSON.mock.calls.filter(([key]) => key === 'labs:remoteAgentsEnabled'),
      ).toEqual([]);
      await run.stop();
    },
  );

  it.each([true, false])(
    'persists RemoteAgents %s across onboarding reruns and restart',
    async (enabled) => {
      const storage: Record<string, unknown> = {};
      mocks.getJSON.mockImplementation((key: string) => storage[key]);
      mocks.setJSON.mockImplementation((key: string, value: unknown) => {
        storage[key] = value;
      });
      const first = startPreferenceStore();
      await settle();
      first.dispatch(setLabsRemoteAgentsEnabled(!enabled));
      first.dispatch(toggleLabsRemoteAgents());
      first.dispatch(setOnboardingFullFlowRequested(true));
      first.dispatch(resetOnboarding());
      first.dispatch(goToStep('forge'));
      await settle();
      expect(first.getUserPreferences().labsRemoteAgentsEnabled).toBe(enabled);
      expect(storage['labs:remoteAgentsEnabled']).toBe(enabled);
      expect(first.getUserPreferences().labsMultiplayerEnabled).toBe(true);
      await first.stop();
      const restarted = startPreferenceStore();
      await settle();
      expect(restarted.getUserPreferences().labsRemoteAgentsEnabled).toBe(enabled);
      restarted.dispatch(resetOnboarding());
      expect(restarted.getUserPreferences().labsRemoteAgentsEnabled).toBe(enabled);
      await restarted.stop();
    },
  );

  it.each([undefined, null, 'true', 1, {}])(
    'keeps the plain-folder lab off for missing or invalid storage: %j',
    async (stored) => {
      mocks.getJSON.mockImplementation((key: string) =>
        key === 'labs:plainFolderWorkspacesEnabled' ? stored : undefined,
      );
      const run = startPreferenceStore();
      await settle();
      expect(run.getUserPreferences().labsPlainFolderWorkspacesEnabled).toBe(false);
      await run.stop();
    },
  );

  it.each([true, false])('persists the plain-folder lab %s across restart', async (enabled) => {
    const storage: Record<string, unknown> = {};
    mocks.getJSON.mockImplementation((key: string) => storage[key]);
    mocks.setJSON.mockImplementation((key: string, value: unknown) => {
      storage[key] = value;
    });
    const first = startPreferenceStore();
    await settle();
    first.dispatch(setLabsPlainFolderWorkspacesEnabled(!enabled));
    first.dispatch(toggleLabsPlainFolderWorkspaces());
    await settle();
    expect(storage['labs:plainFolderWorkspacesEnabled']).toBe(enabled);
    await first.stop();
    const restarted = startPreferenceStore();
    await settle();
    expect(restarted.getUserPreferences().labsPlainFolderWorkspacesEnabled).toBe(enabled);
    await restarted.stop();
  });

  it('ignores a leftover Provider profiles lab value and never writes it', async () => {
    mocks.getJSON.mockImplementation((key: string) =>
      key === 'labs:providerProfilesEnabled' ? false : undefined,
    );
    const run = startPreferenceStore();
    await settle();
    expect(mocks.getJSON.mock.calls.map(([key]) => key)).not.toContain(
      'labs:providerProfilesEnabled',
    );
    expect(run.getUserPreferences()).not.toHaveProperty('labsProviderProfilesEnabled');
    run.dispatch(resetOnboarding());
    await settle();
    expect(
      mocks.setJSON.mock.calls.filter(([key]) => key === 'labs:providerProfilesEnabled'),
    ).toEqual([]);
    await run.stop();
  });

  it('keeps RemoteAgents off until delayed preference hydration finishes without resetting it on rerun', async () => {
    let finish!: (enabled: boolean) => void;
    mocks.getJSON.mockImplementation((key: string) =>
      key === 'labs:remoteAgentsEnabled'
        ? new Promise<boolean>((resolve) => {
            finish = resolve;
          })
        : undefined,
    );
    const run = startPreferenceStore();
    expect(run.getUserPreferences().labsRemoteAgentsEnabled).toBe(false);
    run.dispatch(resetOnboarding());
    finish(true);
    await settle();
    expect(run.getUserPreferences().labsRemoteAgentsEnabled).toBe(true);
    run.dispatch(setOnboardingFullFlowRequested(true));
    run.dispatch(resetOnboarding());
    expect(run.getUserPreferences().labsRemoteAgentsEnabled).toBe(true);
    await run.stop();
  });

  it.each([true, false])('hydrates Labs visibility saved as %s', async (visible) => {
    mocks.getJSON.mockImplementation((key: string) =>
      key === 'labs:settingsVisible' ? visible : undefined,
    );
    const store = startPreferenceStore();
    await settle();
    expect(store.getUserPreferences().labsSettingsVisible).toBe(visible);
    await store.stop();
  });

  it.each([undefined, null, 'true', 'false', 1, [], {}])(
    'keeps Labs hidden when saved visibility is missing or invalid: %j',
    async (stored) => {
      mocks.getJSON.mockImplementation((key: string) =>
        key === 'labs:settingsVisible' ? stored : undefined,
      );
      const store = startPreferenceStore();
      await settle();
      expect(store.getUserPreferences().labsSettingsVisible).toBe(false);
      await store.stop();
    },
  );

  it('restores both visibility choices across launches without changing experiments', async () => {
    const stored: Record<string, unknown> = {
      'labs:remoteAgentsEnabled': true,
    };
    mocks.getJSON.mockImplementation((key: string) => stored[key]);
    mocks.setJSON.mockImplementation((key: string, value: unknown) => {
      stored[key] = value;
    });

    const first = startPreferenceStore();
    await settle();
    first.dispatch(setLabsSettingsVisible(true));
    await settle();
    expect(stored['labs:settingsVisible']).toBe(true);
    await first.stop();

    const second = startPreferenceStore();
    await settle();
    expect(second.getUserPreferences().labsSettingsVisible).toBe(true);
    expect(second.getUserPreferences().labsMultiplayerEnabled).toBe(true);
    expect(second.getUserPreferences().labsRemoteAgentsEnabled).toBe(true);
    second.dispatch(toggleLabsSettingsVisibility());
    await settle();
    expect(stored['labs:settingsVisible']).toBe(false);
    await second.stop();

    const third = startPreferenceStore();
    await settle();
    expect(third.getUserPreferences().labsSettingsVisible).toBe(false);
    expect(third.getUserPreferences().labsMultiplayerEnabled).toBe(true);
    expect(third.getUserPreferences().labsRemoteAgentsEnabled).toBe(true);
    expect(stored['labs:remoteAgentsEnabled']).toBe(true);
    await third.stop();
  });

  it('persists an agent font action and restores it in a fresh store', async () => {
    const stored: Record<string, unknown> = {};
    mocks.getJSON.mockImplementation((key: string) => stored[key]);
    mocks.setJSON.mockImplementation((key: string, value: unknown) => {
      stored[key] = value;
    });
    const first = startPreferenceStore();
    await settle();

    first.dispatch(setAgentFontStyle('monospace'));
    await settle();
    expect(stored['agent-font-settings']).toEqual({ fontStyle: 'monospace' });
    await first.stop();

    const fresh = startPreferenceStore();
    await settle();
    expect(fresh.getUserPreferences().agentFontStyle).toBe('monospace');
    await fresh.stop();
  });

  it('persists a note font cycle and restores serif in a fresh store', async () => {
    const stored: Record<string, unknown> = {};
    mocks.getJSON.mockImplementation((key: string) => stored[key]);
    mocks.setJSON.mockImplementation((key: string, value: unknown) => {
      stored[key] = value;
    });
    const first = startPreferenceStore();
    await settle();

    first.dispatch(cycleNoteFontStyle());
    await settle();
    expect(first.getUserPreferences().noteFontStyle).toBe('serif');
    expect(stored['note-font-settings']).toEqual({ fontStyle: 'serif' });
    await first.stop();

    const fresh = startPreferenceStore();
    await settle();
    expect(fresh.getUserPreferences().noteFontStyle).toBe('serif');
    await fresh.stop();
  });

  it('persists a code font action and restores it in a fresh store', async () => {
    const stored: Record<string, unknown> = {};
    mocks.getJSON.mockImplementation((key: string) => stored[key]);
    mocks.setJSON.mockImplementation((key: string, value: unknown) => {
      stored[key] = value;
    });
    const first = startPreferenceStore();
    await settle();

    first.dispatch(setCodeFontFamily('JetBrains Mono'));
    await settle();
    expect(stored['code-font-settings']).toEqual({ fontFamily: 'JetBrains Mono' });
    await first.stop();

    const fresh = startPreferenceStore();
    await settle();
    expect(fresh.getUserPreferences().codeFontFamily).toBe('JetBrains Mono');
    await fresh.stop();
  });

  it('ignores missing and malformed stored values', async () => {
    mocks.getJSON.mockImplementation((key: string) => {
      if (key === 'note-spellcheck-settings') return { enabled: 'yes' };
      if (key === 'agent-font-settings') return { fontStyle: 'serif' };
      if (key === 'activityLogPresets') return [{ name: 1, filters: null }];
      if (key === 'language-preference') return ' ';
      if (key === 'github-links:defaultAction') return 'launch-missiles';
      return undefined;
    });
    const dispatch = vi.fn();
    await runSaga({ dispatch, getState: () => ({}) }, hydrateUserPreferencesWorker).toPromise();

    expect(dispatch.mock.calls).toEqual([
      [providerSetupHydrated('local', false)],
      [userPreferencesHydrated()],
    ]);
  });

  it('hydrates and persists shortcut overrides through the preference storage', async () => {
    mocks.getJSON.mockImplementation((key: string) =>
      key === 'keyboard-shortcut-overrides'
        ? { 'global.settings': 'mod+shift+,', invalid: 'mod+x' }
        : undefined,
    );
    const dispatch = vi.fn();
    await runSaga({ dispatch, getState: () => ({}) }, hydrateUserPreferencesWorker).toPromise();
    expect(dispatch.mock.calls).toContainEqual([
      hydrateShortcutOverrides({ 'global.settings': 'mod+shift+,', invalid: 'mod+x' }),
    ]);

    const channel = stdChannel();
    const state = {
      userPreferences: { shortcutOverrides: { 'global.settings': 'mod+shift+,' } },
    };
    const task = runSaga(
      { channel, dispatch: vi.fn(), ...preferenceContext(() => state) },
      userPreferencesPersistenceSaga,
    );
    await settle();
    mocks.setJSON.mockClear();
    channel.put(setShortcutOverride('global.settings', 'mod+shift+,'));
    await settle();
    expect(mocks.setJSON.mock.calls).toEqual([
      ['keyboard-shortcut-overrides', { 'global.settings': 'mod+shift+,' }],
    ]);
    task.cancel();
    await task.toPromise();
  });

  it.each(['full', '800'] as const)('restores and persists chat width %s', async (width) => {
    mocks.getJSON.mockImplementation((key: string) =>
      key === 'chat:contentWidth' ? width : undefined,
    );
    const fixture = startPreferenceStore();
    await settle();
    expect(fixture.getUserPreferences().chatContentWidth).toBe(width);
    mocks.setJSON.mockClear();
    fixture.dispatch(setChatContentWidth('800'));
    fixture.dispatch(setChatContentWidth('full'));
    await settle();
    expect(mocks.setJSON.mock.calls).toEqual([
      ['chat:contentWidth', '800'],
      ['chat:contentWidth', 'full'],
    ]);
    await fixture.stop();
  });

  it.each([undefined, null, 800, '0', '-800', '640', '750', '960', '1200', '800px', {}, false])(
    'leaves chat full width when storage contains %j',
    async (value) => {
      mocks.getJSON.mockImplementation((key: string) =>
        key === 'chat:contentWidth' ? value : undefined,
      );
      const fixture = startPreferenceStore();
      await settle();
      expect(fixture.getUserPreferences().chatContentWidth).toBe('full');
      expect(mocks.setJSON.mock.calls).not.toContainEqual(['chat:contentWidth', value]);
      await fixture.stop();
    },
  );

  it('persists every audited trigger using exact legacy keys and post-state values', async () => {
    const state = {
      userPreferences: {
        spellcheckEnabled: true,
        showArchived: true,
        groupByRepo: false,
        hasCompletedProviderSetup: true,
        showReasoningBlocks: true,
        chatAuroraEnabled: false,
        collapseToolRuns: true,
        shellTransparencyEnabled: false,
        reduceMotionOnBattery: false,
        pauseAnimationsWhenUnfocused: true,
        labsMultiplayerEnabled: true,
        agentFontStyle: 'monospace',
        noteFontStyle: 'sans',
        codeFontFamily: 'Monaco',
        activityLogPresets: [preset],
        languagePreference: 'de',
        githubLinkDefaultAction: 'start-workspace',
      },
    };
    const channel = stdChannel();
    const task = runSaga(
      { channel, dispatch: vi.fn(), ...preferenceContext(() => state) },
      userPreferencesPersistenceSaga,
    );
    await settle();
    mocks.setJSON.mockClear();
    vi.mocked(window.electronAPI.invoke).mockClear();

    const actions = [
      setSpellcheckEnabled(true),
      toggleSpellcheck(),
      setShowArchived(true),
      toggleShowArchived(),
      setGroupByRepo(false),
      toggleGroupByRepo(),
      setHasCompletedProviderSetup(true),
      toggleHasCompletedProviderSetup(),
      setShowReasoningBlocks(true),
      toggleShowReasoningBlocks(),
      setChatAuroraEnabled(false),
      toggleChatAurora(),
      setCollapseToolRuns(true),
      toggleCollapseToolRuns(),
      setShellTransparencyEnabled(false),
      toggleShellTransparency(),
      setReduceMotionOnBattery(false),
      toggleReduceMotionOnBattery(),
      setPauseAnimationsWhenUnfocused(true),
      togglePauseAnimationsWhenUnfocused(),
      setLabsMultiplayerEnabled(false),
      toggleLabsMultiplayer(),
      setAgentFontStyle('monospace'),
      setNoteFontStyle('sans'),
      cycleNoteFontStyle(),
      setCodeFontFamily('Monaco'),
      saveActivityLogPreset(preset),
      deleteActivityLogPreset(0),
      setLanguagePreference('de'),
      setGithubLinkDefaultAction('start-workspace'),
    ];
    for (const action of actions) {
      channel.put(action);
      await settle();
    }

    expect(mocks.setJSON.mock.calls).toEqual([
      ['note-spellcheck-settings', { enabled: true }],
      ['note-spellcheck-settings', { enabled: true }],
      ['workspace-list:showArchived', true],
      ['workspace-list:showArchived', true],
      ['workspace-list:groupByRepo', false],
      ['workspace-list:groupByRepo', false],
      ['workspace-list:completedProviderSetup', true],
      ['workspace-list:completedProviderSetup', true],
      ['chat:showReasoningBlocks', true],
      ['chat:showReasoningBlocks', true],
      ['chat:auroraEnabled', false],
      ['chat:auroraEnabled', false],
      ['chat:collapseToolRuns', true],
      ['chat:collapseToolRuns', true],
      ['appearance:shellTransparencyEnabled', false],
      ['appearance:shellTransparencyEnabled', false],
      ['appearance:reduceMotionOnBattery', false],
      ['appearance:reduceMotionOnBattery', false],
      ['appearance:pauseAnimationsWhenUnfocused', true],
      ['appearance:pauseAnimationsWhenUnfocused', true],
      ['agent-font-settings', { fontStyle: 'monospace' }],
      ['note-font-settings', { fontStyle: 'sans' }],
      ['note-font-settings', { fontStyle: 'sans' }],
      ['code-font-settings', { fontFamily: 'Monaco' }],
      ['activityLogPresets', [preset]],
      ['activityLogPresets', [preset]],
      ['language-preference', 'de'],
      ['github-links:defaultAction', 'start-workspace'],
    ]);
    expect(mocks.applyLanguagePreference.mock.calls).toEqual([['de']]);
    expect(vi.mocked(window.electronAPI.invoke).mock.calls).toEqual([
      ['app:set-language-preference', { preference: 'de' }],
    ]);
    task.cancel();
    await task.toPromise();
  });
  it('applies rapid locale changes immediately but serializes and coalesces main-process writes', async () => {
    let release!: () => void;
    const invoke = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
          }),
      )
      .mockResolvedValue(undefined);
    const { dispatch, stop } = startPreferenceStore();
    window.electronAPI.invoke = invoke;
    dispatch(setLanguagePreference('de'));
    dispatch(setLanguagePreference('fr'));
    dispatch(setLanguagePreference('ja'));
    await settle();
    expect(mocks.applyLanguagePreference.mock.calls).toEqual([['de'], ['fr'], ['ja']]);
    expect(mocks.setJSON.mock.calls).toEqual([
      ['language-preference', 'de'],
      ['language-preference', 'fr'],
      ['language-preference', 'ja'],
    ]);
    expect(invoke.mock.calls).toEqual([['app:set-language-preference', { preference: 'de' }]]);
    release();
    await settle();
    expect(invoke.mock.calls).toEqual([
      ['app:set-language-preference', { preference: 'de' }],
      ['app:set-language-preference', { preference: 'ja' }],
    ]);
    await stop();
  });

  it('skips main-process language IPC outside Electron', async () => {
    mocks.isElectron.mockReturnValue(false);
    await runSaga(
      {
        dispatch: vi.fn(),
        getState: () => ({ userPreferences: { languagePreference: 'system' } }),
      },
      persistLanguagePreferenceWorker,
      setLanguagePreference('system'),
    ).toPromise();

    expect(mocks.applyLanguagePreference.mock.calls).toEqual([['system']]);
    expect(mocks.setJSON.mock.calls).toEqual([['language-preference', 'system']]);
    expect(vi.mocked(window.electronAPI.invoke).mock.calls).toEqual([]);
  });

  it('cancels an active main-process language IPC call without late work', async () => {
    let resolve!: () => void;
    vi.mocked(window.electronAPI.invoke).mockReturnValue(
      new Promise<void>((done) => {
        resolve = done;
      }),
    );
    const task = runSaga(
      {
        dispatch: vi.fn(),
        getState: () => ({ userPreferences: { languagePreference: 'de' } }),
      },
      persistLanguagePreferenceWorker,
      setLanguagePreference('de'),
    );
    await settle();

    expect(vi.mocked(window.electronAPI.invoke).mock.calls).toEqual([
      ['app:set-language-preference', { preference: 'de' }],
    ]);
    task.cancel();
    resolve();
    await task.toPromise();
    await settle();

    expect(task.isCancelled()).toBe(true);
    expect(mocks.setJSON.mock.calls).toEqual([['language-preference', 'de']]);
    expect(vi.mocked(window.electronAPI.invoke).mock.calls).toEqual([
      ['app:set-language-preference', { preference: 'de' }],
    ]);
  });

  it('ignores unrelated actions and keeps storage and IPC failures non-fatal', async () => {
    mocks.setJSON.mockImplementation(() => {
      throw new Error('quota');
    });
    vi.mocked(window.electronAPI.invoke).mockRejectedValue(new Error('closed'));
    const channel = stdChannel();
    const state = {
      userPreferences: {
        spellcheckEnabled: true,
        showArchived: false,
        groupByRepo: true,
        hasCompletedProviderSetup: false,
        agentFontStyle: 'sans',
        noteFontStyle: 'sans',
        codeFontFamily: 'system-default',
        activityLogPresets: [],
        languagePreference: 'system',
      },
    };
    const task = runSaga(
      { channel, dispatch: vi.fn(), ...preferenceContext(() => state) },
      userPreferencesPersistenceSaga,
    );
    await settle();
    mocks.setJSON.mockClear();
    channel.put({ type: 'unrelated/action' });
    channel.put(setSpellcheckEnabled(true));
    channel.put(setLanguagePreference('system'));
    await settle();

    expect(mocks.setJSON.mock.calls).toEqual([
      ['note-spellcheck-settings', { enabled: true }],
      ['language-preference', 'system'],
    ]);
    task.cancel();
    await task.toPromise();
  });

  it('cancels pending hydration without late dispatches', async () => {
    let resolve!: (value: unknown) => void;
    mocks.getJSON.mockReturnValue(new Promise((done) => (resolve = done)));
    const dispatch = vi.fn();
    const task = runSaga(
      { dispatch, ...preferenceContext(() => ({ userPreferences: initialState })) },
      userPreferencesPersistenceSaga,
    );
    task.cancel();
    resolve({ enabled: true });
    await task.toPromise();
    await settle();

    expect(dispatch.mock.calls).toEqual([]);
  });

  describe('backend-scoped completedProviderSetup key', () => {
    const stateFor = (activeId: string, hasCompletedProviderSetup = true) => ({
      connections: { activeId, windowBackendId: activeId },
      userPreferences: { hasCompletedProviderSetup },
    });

    it('hydrates and persists the flag under the bare key on the local backend', async () => {
      mocks.getJSON.mockImplementation((key: string) =>
        key === 'workspace-list:completedProviderSetup' ? true : undefined,
      );
      const dispatch = vi.fn();
      await runSaga(
        { dispatch, getState: () => stateFor('local') },
        hydrateUserPreferencesWorker,
      ).toPromise();
      expect(dispatch.mock.calls).toContainEqual([setHasCompletedProviderSetup(true)]);

      const channel = stdChannel();
      const task = runSaga(
        { channel, dispatch: vi.fn(), ...preferenceContext(() => stateFor('local')) },
        userPreferencesPersistenceSaga,
      );
      await settle();
      mocks.setJSON.mockClear();
      channel.put(setHasCompletedProviderSetup(true));
      await settle();
      expect(mocks.setJSON.mock.calls).toEqual([['workspace-list:completedProviderSetup', true]]);
      task.cancel();
      await task.toPromise();
    });

    it('hydrates and persists the flag under the namespaced key on a remote backend', async () => {
      const remoteKey = 'backend:remote-1:workspace-list:completedProviderSetup';
      mocks.getJSON.mockImplementation((key: string) => (key === remoteKey ? true : undefined));
      const dispatch = vi.fn();
      await runSaga(
        { dispatch, getState: () => stateFor('remote-1') },
        hydrateUserPreferencesWorker,
      ).toPromise();
      expect(dispatch.mock.calls).toContainEqual([setHasCompletedProviderSetup(true)]);
      expect(mocks.getJSON.mock.calls).toContainEqual([remoteKey]);
      expect(mocks.getJSON.mock.calls).not.toContainEqual([
        'workspace-list:completedProviderSetup',
      ]);

      const channel = stdChannel();
      const task = runSaga(
        { channel, dispatch: vi.fn(), ...preferenceContext(() => stateFor('remote-1')) },
        userPreferencesPersistenceSaga,
      );
      await settle();
      mocks.setJSON.mockClear();
      channel.put(setHasCompletedProviderSetup(true));
      await settle();
      expect(mocks.setJSON.mock.calls).toEqual([[remoteKey, true]]);
      task.cancel();
      await task.toPromise();
    });

    it('ignores the local bare key when hydrating a remote backend (fresh remote stays unset)', async () => {
      mocks.getJSON.mockImplementation((key: string) =>
        key === 'workspace-list:completedProviderSetup' ? true : undefined,
      );
      const dispatch = vi.fn();
      await runSaga(
        { dispatch, getState: () => stateFor('remote-1') },
        hydrateUserPreferencesWorker,
      ).toPromise();

      expect(dispatch.mock.calls).not.toContainEqual([setHasCompletedProviderSetup(true)]);
    });

    it('does not apply an old host completion read after switching hosts', async () => {
      let finishRead!: (value: boolean) => void;
      const pending = new Promise<boolean>((resolve) => {
        finishRead = resolve;
      });
      mocks.getJSON.mockImplementation((key: string) =>
        key === 'workspace-list:completedProviderSetup' ? pending : undefined,
      );
      let activeId = 'local';
      const dispatch = vi.fn();
      const task = runSaga(
        { dispatch, getState: () => stateFor(activeId) },
        hydrateUserPreferencesWorker,
      );
      await settle();
      activeId = 'remote-1';
      finishRead(true);
      await task.toPromise();
      expect(dispatch.mock.calls).not.toContainEqual([setHasCompletedProviderSetup(true)]);
      expect(dispatch.mock.calls).not.toContainEqual([providerSetupHydrated('local', true)]);
    });

    it('re-hydrates the flag from the scoped key when the active backend changes', async () => {
      const stored: Record<string, unknown> = {
        'workspace-list:completedProviderSetup': true,
      };
      mocks.getJSON.mockImplementation((key: string) => stored[key]);
      let activeId = 'local';
      const channel = stdChannel();
      const dispatch = vi.fn();
      const task = runSaga(
        { channel, dispatch, ...preferenceContext(() => stateFor(activeId)) },
        userPreferencesPersistenceSaga,
      );
      await settle();
      dispatch.mockClear();

      activeId = 'remote-1';
      channel.put(
        connectionsListReceived({
          connections: [],
          activeId: 'remote-1',
          windowBackendId: 'remote-1',
        } as never),
      );
      await settle();
      // Fresh remote: no scoped value stored, so the flag resets to false.
      expect(dispatch.mock.calls).toContainEqual([setHasCompletedProviderSetup(false)]);
      expect(dispatch.mock.calls).toContainEqual([providerSetupHydrated('remote-1', false)]);

      dispatch.mockClear();
      stored['backend:remote-2:workspace-list:completedProviderSetup'] = true;
      activeId = 'remote-2';
      channel.put(
        connectionsListReceived({
          connections: [],
          activeId: 'remote-2',
          windowBackendId: 'remote-2',
        } as never),
      );
      await settle();
      expect(dispatch.mock.calls).toContainEqual([setHasCompletedProviderSetup(true)]);
      expect(dispatch.mock.calls).toContainEqual([providerSetupHydrated('remote-2', true)]);

      // Same backend id again: no re-hydration dispatch.
      dispatch.mockClear();
      channel.put(
        connectionsListReceived({
          connections: [],
          activeId: 'remote-2',
          windowBackendId: 'remote-2',
        } as never),
      );
      await settle();
      expect(dispatch.mock.calls).toEqual([]);
      task.cancel();
      await task.toPromise();
    });
  });

  it("follows another host view's change without saving it back", async () => {
    const run = startPreferenceStore();
    await settle();
    mocks.setJSON.mockClear();
    mocks.getJSON.mockImplementation((key: string) =>
      key === 'chat:collapseToolRuns' ? false : undefined,
    );
    window.dispatchEvent(new StorageEvent('storage', { key: 'workspace-list:showArchived' }));
    expect(run.getUserPreferences().collapseToolRuns).toBe(true);
    window.dispatchEvent(new StorageEvent('storage', { key: 'chat:collapseToolRuns' }));
    await settle();

    expect(run.getUserPreferences().collapseToolRuns).toBe(false);
    expect(mocks.setJSON.mock.calls).toEqual([]);
    await run.stop();
  });

  it('follows provider setup saved by another view of the same host only', async () => {
    const run = startPreferenceStore();
    await settle();
    mocks.getJSON.mockReturnValue(true);
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: 'backend:remote-1:workspace-list:completedProviderSetup',
      }),
    );
    await settle();
    expect(run.getUserPreferences().hasCompletedProviderSetup).toBe(false);

    window.dispatchEvent(
      new StorageEvent('storage', { key: 'workspace-list:completedProviderSetup' }),
    );
    await settle();
    expect(run.getUserPreferences().hasCompletedProviderSetup).toBe(true);
    await run.stop();
  });
});
