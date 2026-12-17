import { store } from '../../store';
import { SYSTEM_DEFAULT_FONT, type FontOption } from './user-preferences-slice';
import { resolvePreferenceToLocale } from '$lib/i18n/locale';
import { m } from '$shared/paraglide/messages.js';

export const selectAgentRulesEditor = store.createSelector(
  (state) => state.userPreferences.agentRulesEditor,
);

export const selectAgentRulesHaveChanges = store.createSelector((state) => {
  const editor = selectAgentRulesEditor.select(state);
  return editor.content.trim() !== editor.originalContent.trim();
});

export const selectAgentFontStyle = store.createSelector((state) => {
  return state.userPreferences.agentFontStyle;
});

export const selectAgentFontStyleLabel = store.createSelector((state) => {
  switch (state.userPreferences.agentFontStyle) {
    case 'sans':
      return 'Sans-serif';
    case 'monospace':
      return 'Monospace';
    default:
      return 'Sans-serif';
  }
});

export const selectIsAgentMonospace = store.createSelector((state) => {
  return state.userPreferences.agentFontStyle === 'monospace';
});

export const selectUpdateChannel = store.createSelector((state) => {
  return state.userPreferences.updateChannel;
});

export const selectSpellcheckEnabled = store.createSelector((state) => {
  return state.userPreferences.spellcheckEnabled;
});

export const selectZoomFactor = store.createSelector((state) => {
  return state.userPreferences.zoomFactor;
});

export const selectShowArchived = store.createSelector((state) => {
  return state.userPreferences.showArchived;
});

export const selectGroupByRepo = store.createSelector((state) => {
  return state.userPreferences.groupByRepo;
});

export const selectHasCompletedProviderSetup = store.createSelector((state) => {
  return state.userPreferences.hasCompletedProviderSetup;
});

export const selectShowReasoningBlocks = store.createSelector((state) => {
  return state.userPreferences?.showReasoningBlocks ?? false;
});

export const selectChatAuroraEnabled = store.createSelector((state) => {
  return state.userPreferences?.chatAuroraEnabled ?? true;
});

export const selectChatContentWidth = store.createSelector((state) => {
  return state.userPreferences?.chatContentWidth ?? 'full';
});

/**
 * Settings → Appearance → Condensed conversation; the store starts with it on. A partial
 * test state without the field reads as the classic transcript.
 */
export const selectCondensedConversation = store.createSelector((state) => {
  return state.userPreferences?.condensedConversation === true;
});

/** Classic transcript only (test seam): group runs of tool calls into one row. */
export const selectCollapseToolRuns = store.createSelector((state) => {
  return state.userPreferences?.collapseToolRuns ?? true;
});

export const selectShowContextUsageInPromptBox = store.createSelector(
  (state) => state.userPreferences?.showContextUsageInPromptBox ?? false,
);

export const selectSteerByDefault = store.createSelector(
  (state) => state.userPreferences?.steerByDefault ?? true,
);

export const selectForceSendSteers = store.createSelector((state) => {
  return state.userPreferences?.forceSendSteers ?? false;
});

export const selectShellTransparencyEnabled = store.createSelector((state) => {
  return state.userPreferences?.shellTransparencyEnabled ?? true;
});

export const selectMenuBarAutoHide = store.createSelector((state) => {
  return state.userPreferences?.menuBarAutoHide ?? false;
});

export const selectReduceMotionOnBattery = store.createSelector((state) => {
  return state.userPreferences?.reduceMotionOnBattery ?? false;
});

export const selectPauseAnimationsWhenUnfocused = store.createSelector((state) => {
  return state.userPreferences?.pauseAnimationsWhenUnfocused ?? false;
});

export const selectLabsSettingsVisible = store.createSelector((state) => {
  return state.userPreferences?.labsSettingsVisible ?? false;
});

export const selectLabsMultiplayerEnabled = store.createSelector((state) => {
  return state.userPreferences?.labsMultiplayerEnabled ?? true;
});

export const selectUserPreferencesHydrated = store.createSelector((state) => {
  return state.userPreferences?.preferencesHydrated === true;
});

/** Native review PR flow; independent of Multiplayer and off unless a test or preview enables it. */
export const selectNativeReviewEnabled = store.createSelector((state) => {
  return state.userPreferences?.nativeReviewEnabled === true;
});

/**
 * Entry-point policy for creating NEW plain-folder workspaces only. Never use this to
 * gate behavior of existing plain-folder workspaces (read `Workspace.plainFolder`).
 */
export const selectLabsPlainFolderWorkspacesEnabled = store.createSelector((state) => {
  return state.userPreferences?.labsPlainFolderWorkspacesEnabled === true;
});

export const selectLabsTabGroupsEnabled = store.createSelector((state) => {
  return state.userPreferences?.labsTabGroupsEnabled === true;
});

export const selectLabsRelatedWorkspacesEnabled = store.createSelector((state) => {
  return state.userPreferences?.labsRelatedWorkspacesEnabled === true;
});

/** Labs: Set up a new machine over SSH. Off hides only the SSH install method. */
export const selectLabsSshMachineSetupEnabled = store.createSelector((state) => {
  return state.userPreferences?.labsSshMachineSetupEnabled === true;
});

export const selectCounterScale = store.createSelector((state) => {
  return 1 / state.userPreferences.zoomFactor;
});

export const selectNoteFontStyle = store.createSelector((state) => {
  return state.userPreferences.noteFontStyle;
});

export const selectNoteFontStyleLabel = store.createSelector((state) => {
  switch (state.userPreferences.noteFontStyle) {
    case 'sans':
      return 'Sans-serif';
    case 'serif':
      return 'Serif';
    case 'monospace':
      return 'Monospace';
    default:
      return 'Sans-serif';
  }
});

export const selectIsNoteMonospace = store.createSelector((state) => {
  return state.userPreferences.noteFontStyle === 'monospace';
});

export const selectCodeFontFamily = store.createSelector((state) => {
  return state.userPreferences.codeFontFamily;
});

export const selectCodeFontFamilyCSS = store.createSelector((state) => {
  const { codeFontFamily } = state.userPreferences;
  if (codeFontFamily === 'system-default') {
    return SYSTEM_DEFAULT_FONT;
  }
  return `'${codeFontFamily}', monospace`;
});

export const selectCodeFontFamilyLabel = store.createSelector((state) => {
  const { codeFontFamily } = state.userPreferences;
  if (codeFontFamily === 'system-default') {
    return m.settings_fonts_systemDefault_label();
  }
  return codeFontFamily;
});

const codeFontOptionsByFonts = new WeakMap<string[], FontOption[]>();

export const selectCodeFontOptions = store.createSelector((state) => {
  const { systemFonts } = state.userPreferences;
  let cached = codeFontOptionsByFonts.get(systemFonts);
  if (!cached) {
    const options: FontOption[] = [
      {
        value: 'system-default',
        get label() {
          return m.settings_fonts_systemDefault_label();
        },
        fontFamily: SYSTEM_DEFAULT_FONT,
      },
    ];

    for (const font of systemFonts) {
      options.push({
        value: font,
        label: font,
        fontFamily: `'${font}', monospace`,
      });
    }

    cached = options;
    codeFontOptionsByFonts.set(systemFonts, cached);
  }

  return cached;
});

export const selectNotificationEnabled = store.createSelector((state) => {
  return state.userPreferences.enabled;
});

export const selectSoundEnabled = store.createSelector((state) => {
  return state.userPreferences.soundEnabled;
});

export const selectSoundOnlyWhenUnfocused = store.createSelector((state) => {
  return state.userPreferences.soundOnlyWhenUnfocused;
});

export const selectNotificationVolume = store.createSelector((state) => {
  return state.userPreferences.volume;
});

export const selectNotificationVolumeWrite = store.createSelector((state) => {
  return {
    editId: state.userPreferences.pendingNotificationVolumeEditId,
    hydrationEpoch: state.userPreferences.notificationVolumeHydrationEpoch,
  };
});

export const selectActivityLogPresets = store.createSelector((state) => {
  return state.userPreferences.activityLogPresets;
});

export const selectLanguagePreference = store.createSelector((state) => {
  return state.userPreferences.languagePreference;
});

export const selectGithubLinkDefaultAction = store.createSelector((state) => {
  return state.userPreferences?.githubLinkDefaultAction ?? 'show-choices';
});

export const selectLinearLinkDefaultAction = store.createSelector((state) => {
  return state.userPreferences?.linearLinkDefaultAction ?? 'show-choices';
});

export const selectTerminalLinkDefaultAction = store.createSelector((state) => {
  return state.userPreferences?.terminalLinkDefaultAction ?? 'open-in-browser';
});

export const selectShortcutOverrides = store.createSelector((state) => {
  return state.userPreferences.shortcutOverrides;
});

/** The concrete catalog locale the preference resolves to (explicit → system → en). */
export const selectResolvedLocale = store.createSelector((state) => {
  return resolvePreferenceToLocale(state.userPreferences.languagePreference);
});

export const selectDockShortcutSettings = store.createSelector(
  (state) => state.userPreferences.dockShortcuts ?? null,
);
export const selectDockShortcutPending = store.createSelector(
  (state) => state.userPreferences.dockShortcutPending ?? false,
);
export const selectDockShortcutCaptureToken = store.createSelector(
  (state) => state.userPreferences.dockShortcutCaptureToken ?? null,
);
export const selectDockShortcutError = store.createSelector(
  (state) => state.userPreferences.dockShortcutError ?? null,
);
