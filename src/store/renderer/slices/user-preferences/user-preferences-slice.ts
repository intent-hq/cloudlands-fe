import {
  isDockShortcutId,
  type DockShortcutSettingsSnapshot,
  type DockShortcutIssue,
} from '$shared/dock-shortcut-settings';
import { createAction } from '@themislib/themis/utils/store/create-action';
import { createReducer } from '@themislib/themis/utils/store/create-reducer';
import { createBooleanPreference } from '@themislib/themis/utils/store/boolean-preference';
import { isIntentOsRenderer } from '$lib/utils/intent-os-renderer';
import { SYSTEM_LANGUAGE_PREFERENCE } from '$shared/i18n/locale-matcher';
import { isChatContentWidth, type ChatContentWidth } from '$shared/chat-content-width';
import type {
  GithubLinkDefaultAction,
  TerminalLinkDefaultAction,
} from '$shared/utils/link-helpers';
import type { UpdateChannel } from '$features/auto-update/types';
import type { AgentRulesEditorState, UserPreferencesStoreState } from './user-preferences-types';
import {
  shortcutDefault,
  isShortcutId,
  normalizeShortcut,
  sanitizeShortcutOverrides,
  type ShortcutId,
  type ShortcutOverrides,
} from '$lib/utils/shortcut-bindings';

export const SYSTEM_DEFAULT_FONT =
  "ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Monaco, Consolas, monospace";

export type FontStyle = 'sans' | 'monospace';
export type AgentFontStyle = FontStyle;
export type NoteFontStyle = FontStyle | 'serif';

export const FONT_STYLES: FontStyle[] = ['sans', 'monospace'];
const NOTE_FONT_STYLES: NoteFontStyle[] = ['sans', 'serif', 'monospace'];

export interface FontOption {
  value: string;
  label: string;
  fontFamily: string;
}

interface ActivityLogFiltersPreference {
  showFileChanges: boolean;
  showAgentActivity: boolean;
  showSystemEvents: boolean;
  showErrors: boolean;
  searchQuery: string;
  dateRange: string;
  actorFilter: string;
}

export interface ActivityLogPresetPreference {
  name: string;
  filters: ActivityLogFiltersPreference;
}

export type UserPreferencesState = {
  dockShortcuts?: DockShortcutSettingsSnapshot | null;
  dockShortcutPending?: boolean;
  dockShortcutCaptureToken?: string | null;
  dockShortcutError?: DockShortcutIssue | null;
  updateChannel: UpdateChannel;
  spellcheckEnabled: boolean;
  zoomFactor: number;
  showArchived: boolean;
  groupByRepo: boolean;
  hasCompletedProviderSetup: boolean;
  /** Whether reasoning (thinking) dropdowns are shown in chat transcripts. */
  showReasoningBlocks: boolean;
  chatAuroraEnabled: boolean;
  chatContentWidth: ChatContentWidth;
  /** Whether runs of consecutive tool calls and thinking steps collapse into one chat row. */
  collapseToolRuns: boolean;
  /** Whether a finished turn's work folds behind one "Worked for" row above its final reply. */
  collapseIntermediateOutput: boolean;
  showContextUsageInPromptBox: boolean;
  /** ⌘Enter (`chat.force-send`) steers a busy steerable agent instead of interrupting it. */
  forceSendSteers: boolean;
  shellTransparencyEnabled: boolean;
  /** Linux/Windows: hide the native menu bar until Alt is pressed. */
  menuBarAutoHide: boolean;
  /** Whether motion is reduced while the machine runs on battery. */
  reduceMotionOnBattery: boolean;
  /** Whether looping animations pause while the window is not focused. */
  pauseAnimationsWhenUnfocused: boolean;
  /** Whether the experimental Labs tab is visible in Settings. */
  labsSettingsVisible: boolean;
  /**
   * Multiplayer is always on; this is no longer a user preference. The field and its
   * actions remain only as an internal seam until the disabled-mode branches are removed.
   */
  labsMultiplayerEnabled: boolean;
  /** Offers plain-folder (git-optional) creation only; existing plain-folder workspaces keep working when off. */
  labsPlainFolderWorkspacesEnabled: boolean;
  labsTabGroupsEnabled: boolean;
  /** Labs: the Related sidebar section, Home Lineage view and "New workspace from this". */
  labsRelatedWorkspacesEnabled: boolean;
  /** Labs: Set up a new machine over SSH (desktop app only). */
  labsSshMachineSetupEnabled: boolean;
  /** Labs: the condensed conversation view, shown while Collapse intermediate output is on. */
  labsCondensedConversationEnabled: boolean;
  /**
   * Internal gate for the native review pull-request flow. Off for everyone, so PR creation
   * keeps the classic flow; not persisted and has no UI. Tests and previews turn it on.
   */
  nativeReviewEnabled: boolean;
  /** Saved preferences have been read from local storage at least once this session. */
  preferencesHydrated: boolean;
  agentFontStyle: AgentFontStyle;
  noteFontStyle: NoteFontStyle;
  codeFontFamily: string;
  systemFonts: string[];
  enabled: boolean;
  soundEnabled: boolean;
  soundOnlyWhenUnfocused: boolean;
  volume: number;
  /** Renderer-only write identity; hydration must preserve an unsettled local edit. */
  notificationVolumeEditId: number;
  pendingNotificationVolumeEditId: number | null;
  notificationVolumeHydrationEpoch: number;
  notificationVolumeConfirmedRevision: number;
  deferredNotificationVolume: { value: number; revision?: number } | null;
  activityLogPresets: ActivityLogPresetPreference[];
  /** BCP-47 locale tag of an available catalog, or "system" to follow the OS. */
  languagePreference: string;
  githubLinkDefaultAction: GithubLinkDefaultAction;
  terminalLinkDefaultAction: TerminalLinkDefaultAction;
  shortcutOverrides: ShortcutOverrides;
};

type FontSettingsState = Pick<
  UserPreferencesState,
  'agentFontStyle' | 'noteFontStyle' | 'codeFontFamily' | 'systemFonts'
>;

type NotificationSettingsState = Pick<
  UserPreferencesState,
  'enabled' | 'soundEnabled' | 'soundOnlyWhenUnfocused' | 'volume'
>;

const fontSettingsInitialState: FontSettingsState = {
  agentFontStyle: 'sans',
  noteFontStyle: 'sans',
  codeFontFamily: 'system-default',
  systemFonts: [],
};

const notificationSettingsInitialState: NotificationSettingsState = {
  enabled: true,
  soundEnabled: true,
  soundOnlyWhenUnfocused: true,
  volume: 0.5,
};

const emptyAgentRulesEditor: AgentRulesEditorState = {
  active: false,
  generation: 0,
  content: '',
  originalContent: '',
  persistedContent: '',
  loading: true,
  errorMessage: null,
  saveStatus: 'idle',
  writeInFlight: false,
};

export const initialState: UserPreferencesStoreState = {
  agentRulesEditor: emptyAgentRulesEditor,
  updateChannel: 'stable',
  spellcheckEnabled: false,
  zoomFactor: 1.0,
  showArchived: false,
  groupByRepo: true,
  hasCompletedProviderSetup: false,
  providerSetupHydratedBackendId: null,
  showReasoningBlocks: false,
  chatAuroraEnabled: true,
  chatContentWidth: 'full',
  collapseToolRuns: true,
  collapseIntermediateOutput: false,
  showContextUsageInPromptBox: false,
  forceSendSteers: false,
  shellTransparencyEnabled: true,
  // Unsaved, on for Intent OS (main mirrors the same default).
  menuBarAutoHide: isIntentOsRenderer(),
  reduceMotionOnBattery: false,
  pauseAnimationsWhenUnfocused: false,
  labsSettingsVisible: false,
  labsMultiplayerEnabled: true,
  labsPlainFolderWorkspacesEnabled: false,
  labsTabGroupsEnabled: false,
  labsRelatedWorkspacesEnabled: false,
  labsSshMachineSetupEnabled: false,
  labsCondensedConversationEnabled: false,
  nativeReviewEnabled: false,
  preferencesHydrated: false,
  ...fontSettingsInitialState,
  ...notificationSettingsInitialState,
  notificationVolumeEditId: 0,
  pendingNotificationVolumeEditId: null,
  notificationVolumeHydrationEpoch: 0,
  notificationVolumeConfirmedRevision: -1,
  deferredNotificationVolume: null,
  activityLogPresets: [],
  languagePreference: SYSTEM_LANGUAGE_PREFERENCE,
  githubLinkDefaultAction: 'show-choices',
  terminalLinkDefaultAction: 'open-in-browser',
  shortcutOverrides: {},
};

export const setUpdateChannel = createAction<[channel: UpdateChannel]>(
  'userPreferences/setUpdateChannel',
);

export const agentRulesEditorOpened = createAction('userPreferences/agentRulesEditorOpened');
export const agentRulesEditorClosed = createAction('userPreferences/agentRulesEditorClosed');
export const agentRulesContentChanged = createAction<[content: string]>(
  'userPreferences/agentRulesContentChanged',
);
export const undoAgentRulesChanges = createAction('userPreferences/undoAgentRulesChanges');
export const saveAgentRules = createAction('userPreferences/saveAgentRules');
export const agentRulesLoaded = createAction<[generation: number, content: string]>(
  'userPreferences/agentRulesLoaded',
);

/** External `settings:changed` hydration for an open, clean global instructions editor. */
export const hydrateAgentRules = createAction<[content: string]>(
  'userPreferences/hydrateAgentRules',
);
export const agentRulesSaveStarted = createAction<[generation: number]>(
  'userPreferences/agentRulesSaveStarted',
);
export const agentRulesSaved = createAction<[generation: number, content: string]>(
  'userPreferences/agentRulesSaved',
);
export const agentRulesFailed = createAction<[generation: number, message: string]>(
  'userPreferences/agentRulesFailed',
);
export const agentRulesErrorCleared = createAction<[generation: number]>(
  'userPreferences/agentRulesErrorCleared',
);
export const agentRulesSaveStatusCleared = createAction<[generation: number]>(
  'userPreferences/agentRulesSaveStatusCleared',
);

const spellcheckPreference = createBooleanPreference<UserPreferencesStoreState>({
  sliceName: 'userPreferences',
  field: 'spellcheckEnabled',
  setActionName: 'setSpellcheckEnabled',
  toggleActionName: 'toggleSpellcheck',
});

export const setSpellcheckEnabled = spellcheckPreference.setAction;

export const toggleSpellcheck = spellcheckPreference.toggleAction;

export const setZoomFactor = createAction<[factor: number]>('userPreferences/setZoomFactor');

export const setAgentFontStyle = createAction<[style: AgentFontStyle]>(
  'fontSettings/setAgentFontStyle',
);

export const setNoteFontStyle = createAction<[style: NoteFontStyle]>(
  'fontSettings/setNoteFontStyle',
);

export const cycleNoteFontStyle = createAction('fontSettings/cycleNoteFontStyle');

export const setCodeFontFamily = createAction<[fontFamily: string]>(
  'fontSettings/setCodeFontFamily',
);

export const setSystemFonts = createAction<[fonts: string[]]>('fontSettings/setSystemFonts');

export const setNotificationEnabled = createAction<[value: boolean]>(
  'notificationSettings/setNotificationEnabled',
);

export const setSoundEnabled = createAction<[value: boolean]>(
  'notificationSettings/setSoundEnabled',
);

export const setSoundOnlyWhenUnfocused = createAction<[value: boolean]>(
  'notificationSettings/setSoundOnlyWhenUnfocused',
);

export const setVolume = createAction<[value: number]>('notificationSettings/setVolume');

/** Daemon snapshot/event hydration; never triggers notification persistence. */
export const hydrateNotificationVolume = createAction<[value: number, revision?: number]>(
  'notificationSettings/hydrateVolume',
);

export const notificationVolumeHydrationStarted = createAction(
  'notificationSettings/volumeHydrationStarted',
);

export const notificationVolumeWriteSettled = createAction<
  [editId: number, hydrationEpoch: number, revision?: number]
>('notificationSettings/volumeWriteSettled');

export const resetNotificationSettings = createAction(
  'notificationSettings/resetNotificationSettings',
);

export const hydrateActivityLogPresets = createAction<[presets: ActivityLogPresetPreference[]]>(
  'userPreferences/hydrateActivityLogPresets',
);

export const saveActivityLogPreset = createAction<[preset: ActivityLogPresetPreference]>(
  'userPreferences/saveActivityLogPreset',
);

export const deleteActivityLogPreset = createAction<[index: number]>(
  'userPreferences/deleteActivityLogPreset',
);

export const setLanguagePreference = createAction<[preference: string]>(
  'userPreferences/setLanguagePreference',
);

export const setGithubLinkDefaultAction = createAction<[action: GithubLinkDefaultAction]>(
  'userPreferences/setGithubLinkDefaultAction',
);

export const setTerminalLinkDefaultAction = createAction<[action: TerminalLinkDefaultAction]>(
  'userPreferences/setTerminalLinkDefaultAction',
);

export const dockShortcutSettingsReceived = createAction<[snapshot: DockShortcutSettingsSnapshot]>(
  'userPreferences/dockShortcutSettingsReceived',
);
export const dockShortcutPendingSet = createAction<[pending: boolean]>(
  'userPreferences/dockShortcutPendingSet',
);
export const dockShortcutCaptureRequested = createAction<[active: boolean]>(
  'userPreferences/dockShortcutCaptureRequested',
);
export const dockShortcutCaptureTokenSet = createAction<[token: string | null]>(
  'userPreferences/dockShortcutCaptureTokenSet',
);
export const dockShortcutErrorSet = createAction<[issue: DockShortcutIssue | null]>(
  'userPreferences/dockShortcutErrorSet',
);
export const hydrateShortcutOverrides = createAction<[overrides: unknown]>(
  'userPreferences/hydrateShortcutOverrides',
);

export const setShortcutOverride = createAction<[id: ShortcutId, shortcut: string]>(
  'userPreferences/setShortcutOverride',
);

export const resetShortcutOverride = createAction<[id: ShortcutId]>(
  'userPreferences/resetShortcutOverride',
);

export const resetAllShortcutOverrides = createAction('userPreferences/resetAllShortcutOverrides');

const showArchivedPreference = createBooleanPreference<UserPreferencesStoreState>({
  sliceName: 'userPreferences',
  field: 'showArchived',
  setActionName: 'setShowArchived',
  toggleActionName: 'toggleShowArchived',
});

export const setShowArchived = showArchivedPreference.setAction;

export const toggleShowArchived = showArchivedPreference.toggleAction;

const groupByRepoPreference = createBooleanPreference<UserPreferencesStoreState>({
  sliceName: 'userPreferences',
  field: 'groupByRepo',
  setActionName: 'setGroupByRepo',
  toggleActionName: 'toggleGroupByRepo',
});

export const setGroupByRepo = groupByRepoPreference.setAction;

export const toggleGroupByRepo = groupByRepoPreference.toggleAction;

const hasCompletedProviderSetupPreference = createBooleanPreference<UserPreferencesStoreState>({
  sliceName: 'userPreferences',
  field: 'hasCompletedProviderSetup',
  setActionName: 'setHasCompletedProviderSetup',
  toggleActionName: 'toggleHasCompletedProviderSetup',
});

export const userPreferencesHydrated = createAction('userPreferences/hydrated');

export const providerSetupHydrated = createAction<[backendId: string, completed: boolean]>(
  'userPreferences/providerSetupHydrated',
);

export const setHasCompletedProviderSetup = hasCompletedProviderSetupPreference.setAction;

export const toggleHasCompletedProviderSetup = hasCompletedProviderSetupPreference.toggleAction;

const showReasoningBlocksPreference = createBooleanPreference<UserPreferencesStoreState>({
  sliceName: 'userPreferences',
  field: 'showReasoningBlocks',
  setActionName: 'setShowReasoningBlocks',
  toggleActionName: 'toggleShowReasoningBlocks',
});

export const setShowReasoningBlocks = showReasoningBlocksPreference.setAction;

export const toggleShowReasoningBlocks = showReasoningBlocksPreference.toggleAction;

const chatAuroraPreference = createBooleanPreference<UserPreferencesStoreState>({
  sliceName: 'userPreferences',
  field: 'chatAuroraEnabled',
  setActionName: 'setChatAuroraEnabled',
  toggleActionName: 'toggleChatAurora',
});

export const setChatAuroraEnabled = chatAuroraPreference.setAction;

export const toggleChatAurora = chatAuroraPreference.toggleAction;

export const setChatContentWidth = createAction<[width: ChatContentWidth]>(
  'userPreferences/setChatContentWidth',
);

export const setShowContextUsageInPromptBox = createAction<[enabled: boolean]>(
  'userPreferences/setShowContextUsageInPromptBox',
);

const collapseToolRunsPreference = createBooleanPreference<UserPreferencesStoreState>({
  sliceName: 'userPreferences',
  field: 'collapseToolRuns',
  setActionName: 'setCollapseToolRuns',
  toggleActionName: 'toggleCollapseToolRuns',
});

export const setCollapseToolRuns = collapseToolRunsPreference.setAction;

export const toggleCollapseToolRuns = collapseToolRunsPreference.toggleAction;

const collapseIntermediateOutputPreference = createBooleanPreference<UserPreferencesStoreState>({
  sliceName: 'userPreferences',
  field: 'collapseIntermediateOutput',
  setActionName: 'setCollapseIntermediateOutput',
  toggleActionName: 'toggleCollapseIntermediateOutput',
});

export const setCollapseIntermediateOutput = collapseIntermediateOutputPreference.setAction;

export const toggleCollapseIntermediateOutput = collapseIntermediateOutputPreference.toggleAction;

const forceSendSteersPreference = createBooleanPreference<UserPreferencesStoreState>({
  sliceName: 'userPreferences',
  field: 'forceSendSteers',
  setActionName: 'setForceSendSteers',
  toggleActionName: 'toggleForceSendSteers',
});

export const setForceSendSteers = forceSendSteersPreference.setAction;

export const toggleForceSendSteers = forceSendSteersPreference.toggleAction;

const shellTransparencyPreference = createBooleanPreference<UserPreferencesStoreState>({
  sliceName: 'userPreferences',
  field: 'shellTransparencyEnabled',
  setActionName: 'setShellTransparencyEnabled',
  toggleActionName: 'toggleShellTransparency',
});

export const setShellTransparencyEnabled = shellTransparencyPreference.setAction;

export const toggleShellTransparency = shellTransparencyPreference.toggleAction;

const menuBarAutoHidePreference = createBooleanPreference<UserPreferencesStoreState>({
  sliceName: 'userPreferences',
  field: 'menuBarAutoHide',
  setActionName: 'setMenuBarAutoHide',
  toggleActionName: 'toggleMenuBarAutoHide',
});

export const setMenuBarAutoHide = menuBarAutoHidePreference.setAction;

export const toggleMenuBarAutoHide = menuBarAutoHidePreference.toggleAction;

const reduceMotionOnBatteryPreference = createBooleanPreference<UserPreferencesStoreState>({
  sliceName: 'userPreferences',
  field: 'reduceMotionOnBattery',
  setActionName: 'setReduceMotionOnBattery',
  toggleActionName: 'toggleReduceMotionOnBattery',
});

export const setReduceMotionOnBattery = reduceMotionOnBatteryPreference.setAction;

export const toggleReduceMotionOnBattery = reduceMotionOnBatteryPreference.toggleAction;

const pauseAnimationsWhenUnfocusedPreference = createBooleanPreference<UserPreferencesStoreState>({
  sliceName: 'userPreferences',
  field: 'pauseAnimationsWhenUnfocused',
  setActionName: 'setPauseAnimationsWhenUnfocused',
  toggleActionName: 'togglePauseAnimationsWhenUnfocused',
});

export const setPauseAnimationsWhenUnfocused = pauseAnimationsWhenUnfocusedPreference.setAction;

export const togglePauseAnimationsWhenUnfocused =
  pauseAnimationsWhenUnfocusedPreference.toggleAction;

const labsSettingsVisibilityPreference = createBooleanPreference<UserPreferencesStoreState>({
  sliceName: 'userPreferences',
  field: 'labsSettingsVisible',
  setActionName: 'setLabsSettingsVisible',
  toggleActionName: 'toggleLabsSettingsVisibility',
});

export const setLabsSettingsVisible = labsSettingsVisibilityPreference.setAction;

export const toggleLabsSettingsVisibility = labsSettingsVisibilityPreference.toggleAction;

const labsMultiplayerPreference = createBooleanPreference<UserPreferencesStoreState>({
  sliceName: 'userPreferences',
  field: 'labsMultiplayerEnabled',
  setActionName: 'setLabsMultiplayerEnabled',
  toggleActionName: 'toggleLabsMultiplayer',
});

export const setLabsMultiplayerEnabled = labsMultiplayerPreference.setAction;

export const toggleLabsMultiplayer = labsMultiplayerPreference.toggleAction;

const labsPlainFolderWorkspacesPreference = createBooleanPreference<UserPreferencesStoreState>({
  sliceName: 'userPreferences',
  field: 'labsPlainFolderWorkspacesEnabled',
  setActionName: 'setLabsPlainFolderWorkspacesEnabled',
  toggleActionName: 'toggleLabsPlainFolderWorkspaces',
});

export const setLabsPlainFolderWorkspacesEnabled = labsPlainFolderWorkspacesPreference.setAction;

export const toggleLabsPlainFolderWorkspaces = labsPlainFolderWorkspacesPreference.toggleAction;

const labsTabGroupsPreference = createBooleanPreference<UserPreferencesStoreState>({
  sliceName: 'userPreferences',
  field: 'labsTabGroupsEnabled',
  setActionName: 'setLabsTabGroupsEnabled',
  toggleActionName: 'toggleLabsTabGroups',
});

export const setLabsTabGroupsEnabled = labsTabGroupsPreference.setAction;

export const toggleLabsTabGroups = labsTabGroupsPreference.toggleAction;

const labsRelatedWorkspacesPreference = createBooleanPreference<UserPreferencesStoreState>({
  sliceName: 'userPreferences',
  field: 'labsRelatedWorkspacesEnabled',
  setActionName: 'setLabsRelatedWorkspacesEnabled',
  toggleActionName: 'toggleLabsRelatedWorkspaces',
});

export const setLabsRelatedWorkspacesEnabled = labsRelatedWorkspacesPreference.setAction;

export const toggleLabsRelatedWorkspaces = labsRelatedWorkspacesPreference.toggleAction;

const labsSshMachineSetupPreference = createBooleanPreference<UserPreferencesStoreState>({
  sliceName: 'userPreferences',
  field: 'labsSshMachineSetupEnabled',
  setActionName: 'setLabsSshMachineSetupEnabled',
  toggleActionName: 'toggleLabsSshMachineSetup',
});

export const setLabsSshMachineSetupEnabled = labsSshMachineSetupPreference.setAction;

export const toggleLabsSshMachineSetup = labsSshMachineSetupPreference.toggleAction;

const labsCondensedConversationPreference = createBooleanPreference<UserPreferencesStoreState>({
  sliceName: 'userPreferences',
  field: 'labsCondensedConversationEnabled',
  setActionName: 'setLabsCondensedConversationEnabled',
  toggleActionName: 'toggleLabsCondensedConversation',
});

export const setLabsCondensedConversationEnabled = labsCondensedConversationPreference.setAction;

export const toggleLabsCondensedConversation = labsCondensedConversationPreference.toggleAction;

const nativeReviewPreference = createBooleanPreference<UserPreferencesStoreState>({
  sliceName: 'userPreferences',
  field: 'nativeReviewEnabled',
  setActionName: 'setNativeReviewEnabled',
  toggleActionName: 'toggleNativeReview',
});

export const setNativeReviewEnabled = nativeReviewPreference.setAction;

export const userPreferencesReducer = createReducer<UserPreferencesStoreState>(initialState);
userPreferencesReducer.with(agentRulesEditorOpened, (state) => ({
  ...state,
  agentRulesEditor: {
    ...emptyAgentRulesEditor,
    active: true,
    generation: state.agentRulesEditor.generation + 1,
  },
}));
userPreferencesReducer.with(agentRulesEditorClosed, (state) =>
  !state.agentRulesEditor.active
    ? state
    : {
        ...state,
        agentRulesEditor: {
          ...state.agentRulesEditor,
          active: false,
          loading: false,
          saveStatus: 'idle',
          writeInFlight: false,
        },
      },
);
userPreferencesReducer.with(agentRulesContentChanged, (state, { payload: [content] }) =>
  !state.agentRulesEditor.active || state.agentRulesEditor.content === content
    ? state
    : { ...state, agentRulesEditor: { ...state.agentRulesEditor, content, saveStatus: 'idle' } },
);
userPreferencesReducer.with(undoAgentRulesChanges, (state) => {
  const editor = state.agentRulesEditor;
  return !editor.active || editor.content === editor.originalContent
    ? state
    : {
        ...state,
        agentRulesEditor: { ...editor, content: editor.originalContent, saveStatus: 'idle' },
      };
});
userPreferencesReducer.with(agentRulesLoaded, (state, { payload: [generation, content] }) =>
  !state.agentRulesEditor.active || state.agentRulesEditor.generation !== generation
    ? state
    : {
        ...state,
        agentRulesEditor: {
          ...state.agentRulesEditor,
          content,
          originalContent: content,
          persistedContent: content.trim(),
          loading: false,
          writeInFlight: false,
        },
      },
);
userPreferencesReducer.with(hydrateAgentRules, (state, { payload: [content] }) => {
  const editor = state.agentRulesEditor;
  if (
    !editor.active ||
    editor.loading ||
    editor.writeInFlight ||
    editor.content.trim() !== editor.persistedContent ||
    editor.content === content
  ) {
    return state;
  }
  return {
    ...state,
    agentRulesEditor: {
      ...editor,
      content,
      originalContent: content,
      persistedContent: content.trim(),
    },
  };
});
userPreferencesReducer.with(agentRulesSaveStarted, (state, { payload: [generation] }) =>
  !state.agentRulesEditor.active || state.agentRulesEditor.generation !== generation
    ? state
    : {
        ...state,
        agentRulesEditor: {
          ...state.agentRulesEditor,
          saveStatus: 'saving',
          writeInFlight: true,
          errorMessage: null,
        },
      },
);
userPreferencesReducer.with(agentRulesSaved, (state, { payload: [generation, content] }) => {
  if (!state.agentRulesEditor.active || state.agentRulesEditor.generation !== generation) {
    return state;
  }
  const matched = state.agentRulesEditor.content.trim() === content;
  return {
    ...state,
    agentRulesEditor: {
      ...state.agentRulesEditor,
      persistedContent: content,
      saveStatus: matched ? 'saved' : 'saving',
      writeInFlight: !matched,
    },
  };
});
userPreferencesReducer.with(agentRulesFailed, (state, { payload: [generation, message] }) =>
  !state.agentRulesEditor.active || state.agentRulesEditor.generation !== generation
    ? state
    : {
        ...state,
        agentRulesEditor: {
          ...state.agentRulesEditor,
          loading: false,
          saveStatus: 'idle',
          writeInFlight: false,
          errorMessage: message,
        },
      },
);
userPreferencesReducer.with(agentRulesErrorCleared, (state, { payload: [generation] }) =>
  state.agentRulesEditor.generation !== generation || state.agentRulesEditor.errorMessage === null
    ? state
    : { ...state, agentRulesEditor: { ...state.agentRulesEditor, errorMessage: null } },
);
userPreferencesReducer.with(agentRulesSaveStatusCleared, (state, { payload: [generation] }) =>
  state.agentRulesEditor.generation !== generation || state.agentRulesEditor.saveStatus === 'idle'
    ? state
    : { ...state, agentRulesEditor: { ...state.agentRulesEditor, saveStatus: 'idle' } },
);
spellcheckPreference.register(userPreferencesReducer);
showArchivedPreference.register(userPreferencesReducer);
groupByRepoPreference.register(userPreferencesReducer);
hasCompletedProviderSetupPreference.register(userPreferencesReducer);
userPreferencesReducer.with(userPreferencesHydrated, (state) => ({
  ...state,
  preferencesHydrated: true,
}));
userPreferencesReducer.with(
  providerSetupHydrated,
  (state, { payload: [backendId, completed] }) => ({
    ...state,
    hasCompletedProviderSetup: completed,
    providerSetupHydratedBackendId: backendId,
  }),
);
showReasoningBlocksPreference.register(userPreferencesReducer);
chatAuroraPreference.register(userPreferencesReducer);
userPreferencesReducer.with(setChatContentWidth, (state, { payload: [width] }) =>
  !isChatContentWidth(width) || state.chatContentWidth === width
    ? state
    : { ...state, chatContentWidth: width },
);
collapseToolRunsPreference.register(userPreferencesReducer);
collapseIntermediateOutputPreference.register(userPreferencesReducer);
userPreferencesReducer.with(setShowContextUsageInPromptBox, (state, { payload: [enabled] }) =>
  state.showContextUsageInPromptBox === enabled
    ? state
    : { ...state, showContextUsageInPromptBox: enabled },
);
forceSendSteersPreference.register(userPreferencesReducer);
shellTransparencyPreference.register(userPreferencesReducer);
menuBarAutoHidePreference.register(userPreferencesReducer);
reduceMotionOnBatteryPreference.register(userPreferencesReducer);
pauseAnimationsWhenUnfocusedPreference.register(userPreferencesReducer);
labsSettingsVisibilityPreference.register(userPreferencesReducer);
labsMultiplayerPreference.register(userPreferencesReducer);
labsPlainFolderWorkspacesPreference.register(userPreferencesReducer);
labsTabGroupsPreference.register(userPreferencesReducer);
labsRelatedWorkspacesPreference.register(userPreferencesReducer);
labsSshMachineSetupPreference.register(userPreferencesReducer);
labsCondensedConversationPreference.register(userPreferencesReducer);
nativeReviewPreference.register(userPreferencesReducer);
userPreferencesReducer.with(setUpdateChannel, (state, { payload: [channel] }) => ({
  ...state,
  updateChannel: channel,
}));
userPreferencesReducer.with(setZoomFactor, (state, { payload: [factor] }) => {
  if (!Number.isFinite(factor) || factor <= 0) return state;
  if (factor === state.zoomFactor) return state;
  return { ...state, zoomFactor: factor };
});
userPreferencesReducer.with(setAgentFontStyle, (state, { payload: [style] }) => ({
  ...state,
  agentFontStyle: style,
}));
userPreferencesReducer.with(setNoteFontStyle, (state, { payload: [style] }) => ({
  ...state,
  noteFontStyle: style,
}));
userPreferencesReducer.with(cycleNoteFontStyle, (state) => ({
  ...state,
  noteFontStyle:
    NOTE_FONT_STYLES[(NOTE_FONT_STYLES.indexOf(state.noteFontStyle) + 1) % NOTE_FONT_STYLES.length],
}));
userPreferencesReducer.with(setCodeFontFamily, (state, { payload: [fontFamily] }) => ({
  ...state,
  codeFontFamily: fontFamily,
}));
userPreferencesReducer.with(setSystemFonts, (state, { payload: [fonts] }) => ({
  ...state,
  systemFonts: fonts,
}));
userPreferencesReducer.with(setNotificationEnabled, (state, { payload: [value] }) => ({
  ...state,
  enabled: value,
}));
userPreferencesReducer.with(setSoundEnabled, (state, { payload: [value] }) => ({
  ...state,
  soundEnabled: value,
}));
userPreferencesReducer.with(setSoundOnlyWhenUnfocused, (state, { payload: [value] }) => ({
  ...state,
  soundOnlyWhenUnfocused: value,
}));
userPreferencesReducer.with(setVolume, (state, { payload: [value] }) => ({
  ...state,
  volume: Math.max(0, Math.min(1, value)),
  notificationVolumeEditId: state.notificationVolumeEditId + 1,
  pendingNotificationVolumeEditId: state.notificationVolumeEditId + 1,
  deferredNotificationVolume: null,
}));
userPreferencesReducer.with(notificationVolumeHydrationStarted, (state) => ({
  ...state,
  // Revisions restart with the backend; a late write from the prior connection
  // must not set a revision floor for the new snapshot/event stream.
  notificationVolumeHydrationEpoch: state.notificationVolumeHydrationEpoch + 1,
  notificationVolumeConfirmedRevision: -1,
  deferredNotificationVolume: null,
}));
userPreferencesReducer.with(hydrateNotificationVolume, (state, { payload: [value, revision] }) => {
  if (revision !== undefined && revision < state.notificationVolumeConfirmedRevision) return state;
  const volume = Math.max(0, Math.min(1, value));
  if (state.pendingNotificationVolumeEditId !== null) {
    return { ...state, deferredNotificationVolume: { value: volume, revision } };
  }
  return { ...state, volume };
});
userPreferencesReducer.with(
  notificationVolumeWriteSettled,
  (state, { payload: [editId, hydrationEpoch, revision] }) => {
    if (state.pendingNotificationVolumeEditId !== editId) return state;
    const sameEpoch = hydrationEpoch === state.notificationVolumeHydrationEpoch;
    const deferred = state.deferredNotificationVolume;
    // Failure leaves the daemon value authoritative. On success only a newer
    // daemon revision can supersede the edit; legacy daemons use arrival order.
    const acceptDeferred =
      deferred &&
      (!sameEpoch ||
        revision === undefined ||
        revision === 0 ||
        (deferred.revision !== undefined && deferred.revision > revision));
    return {
      ...state,
      volume: acceptDeferred ? deferred.value : state.volume,
      pendingNotificationVolumeEditId: null,
      deferredNotificationVolume: null,
      notificationVolumeConfirmedRevision:
        sameEpoch && revision !== undefined
          ? Math.max(state.notificationVolumeConfirmedRevision, revision)
          : state.notificationVolumeConfirmedRevision,
    };
  },
);
userPreferencesReducer.with(resetNotificationSettings, (state) => ({
  ...state,
  ...notificationSettingsInitialState,
  notificationVolumeEditId: state.notificationVolumeEditId + 1,
  pendingNotificationVolumeEditId: state.notificationVolumeEditId + 1,
  deferredNotificationVolume: null,
}));
userPreferencesReducer.with(hydrateActivityLogPresets, (state, { payload: [presets] }) => ({
  ...state,
  activityLogPresets: presets,
}));
userPreferencesReducer.with(saveActivityLogPreset, (state, { payload: [preset] }) => ({
  ...state,
  activityLogPresets: [...state.activityLogPresets, preset],
}));
userPreferencesReducer.with(deleteActivityLogPreset, (state, { payload: [index] }) => ({
  ...state,
  activityLogPresets: state.activityLogPresets.filter((_, i) => i !== index),
}));
userPreferencesReducer.with(setLanguagePreference, (state, { payload: [preference] }) => ({
  ...state,
  languagePreference: preference,
}));
userPreferencesReducer.with(setGithubLinkDefaultAction, (state, { payload: [action] }) => ({
  ...state,
  githubLinkDefaultAction: action,
}));
userPreferencesReducer.with(setTerminalLinkDefaultAction, (state, { payload: [action] }) => ({
  ...state,
  terminalLinkDefaultAction: action,
}));
userPreferencesReducer.with(hydrateShortcutOverrides, (state, { payload: [overrides] }) => ({
  ...state,
  shortcutOverrides: {
    ...Object.fromEntries(
      Object.entries(state.shortcutOverrides).filter(([id]) => isDockShortcutId(id)),
    ),
    ...Object.fromEntries(
      Object.entries(sanitizeShortcutOverrides(overrides)).filter(([id]) => !isDockShortcutId(id)),
    ),
  },
}));
userPreferencesReducer.with(setShortcutOverride, (state, { payload: [id, shortcut] }) => {
  if (isDockShortcutId(id)) return state;
  if (!isShortcutId(id)) return state;
  const normalized = normalizeShortcut(shortcut);
  if (!normalized) return state;
  const shortcutOverrides = { ...state.shortcutOverrides };
  if (normalized === shortcutDefault(id)) delete shortcutOverrides[id];
  else shortcutOverrides[id] = normalized;
  return { ...state, shortcutOverrides };
});
userPreferencesReducer.with(resetShortcutOverride, (state, { payload: [id] }) => {
  if (isDockShortcutId(id)) return state;
  if (!(id in state.shortcutOverrides)) return state;
  const shortcutOverrides = { ...state.shortcutOverrides };
  delete shortcutOverrides[id];
  return { ...state, shortcutOverrides };
});
userPreferencesReducer.with(resetAllShortcutOverrides, (state) => {
  if (Object.keys(state.shortcutOverrides).length === 0) return state;
  return {
    ...state,
    shortcutOverrides: Object.fromEntries(
      Object.entries(state.shortcutOverrides).filter(([id]) => isDockShortcutId(id)),
    ),
  };
});

userPreferencesReducer.with(dockShortcutSettingsReceived, (state, { payload: [snapshot] }) => {
  // Invokes can resolve after a newer authoritative change event from another window.
  if (state.dockShortcuts && snapshot.revision < state.dockShortcuts.revision) return state;
  return {
    ...state,
    dockShortcuts: snapshot,
    dockShortcutCaptureToken: snapshot.capturing ? state.dockShortcutCaptureToken : null,
    shortcutOverrides: {
      ...Object.fromEntries(
        Object.entries(state.shortcutOverrides).filter(([id]) => !isDockShortcutId(id)),
      ),
      ...snapshot.overrides,
    },
  };
});
userPreferencesReducer.with(
  dockShortcutPendingSet,
  (state, { payload: [dockShortcutPending] }) => ({ ...state, dockShortcutPending }),
);
userPreferencesReducer.with(
  dockShortcutCaptureTokenSet,
  (state, { payload: [dockShortcutCaptureToken] }) => ({ ...state, dockShortcutCaptureToken }),
);
userPreferencesReducer.with(dockShortcutErrorSet, (state, { payload: [dockShortcutError] }) => ({
  ...state,
  dockShortcutError,
}));
