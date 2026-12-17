import type { AppSettingApplyPlan, AppSettingDefinition } from '$shared/app-settings-schema';
import { m } from '$shared/paraglide/messages.js';
import type { ProposalActionDetail, SettingsChangeProposal } from '$shared/types/proposal';
import {
  isGithubLinkDefaultAction,
  isLinearLinkDefaultAction,
  isTerminalLinkDefaultAction,
} from '$shared/utils/link-helpers';
import { splitLegacyCompoundId } from '$shared/utils/legacy-model-id';
import { isUpdateChannel } from '$features/auto-update/types';
import { appClient } from '$lib/client';
import { store as appStore } from '$store/renderer/store';
import { isQuickActionProviderSwitchBlocked } from '$store/renderer/slices/background-agent-settings/quick-action-provider-switch';
import {
  getActiveBackendId,
  namespaceBackendKey,
} from '$store/renderer/utils/backend-storage-namespace';
import type { ThemePreference } from '$store/renderer/slices/theme/theme-types';
import { selectProposalAppliedState } from '$store/renderer/slices/settings-proposal-history/settings-proposal-history-selectors';
import type {
  SerializableSettingValue,
  SettingsProposalReverseChange,
} from '$store/renderer/slices/settings-proposal-history/settings-proposal-history-types';
import {
  applyProposalRequested,
  undoProposalRequested,
} from '$store/renderer/slices/proposal-lifecycle/proposal-lifecycle-slice';
import {
  selectActiveThemePresetId,
  selectThemePreference,
} from '$store/renderer/slices/theme/theme-selectors';
import { selectSelectedModel } from '$store/renderer/slices/model/model-selectors';
import {
  selectActiveProviderId,
  selectSavedEnabledProviders,
} from '$store/renderer/slices/provider-settings/provider-settings-selectors';
import { selectProviderInUseReasons } from '$store/renderer/slices/provider-settings/provider-in-use-selectors';
import {
  selectMcpDisabledServers,
  selectMcpEnabled,
} from '$store/renderer/slices/mcp-settings/mcp-settings-selectors';
import {
  selectAgentFontStyle,
  selectChatAuroraEnabled,
  selectCondensedConversation,
  selectCodeFontFamily,
  selectGroupByRepo,
  selectGithubLinkDefaultAction,
  selectLinearLinkDefaultAction,
  selectTerminalLinkDefaultAction,
  selectHasCompletedProviderSetup,
  selectLabsPlainFolderWorkspacesEnabled,
  selectLabsTabGroupsEnabled,
  selectLabsRelatedWorkspacesEnabled,
  selectLabsSshMachineSetupEnabled,
  selectLanguagePreference,
  selectNotificationEnabled,
  selectNotificationVolume,
  selectNoteFontStyle,
  selectPauseAnimationsWhenUnfocused,
  selectShowArchived,
  selectSoundEnabled,
  selectSoundOnlyWhenUnfocused,
  selectSpellcheckEnabled,
  selectShellTransparencyEnabled,
  selectUpdateChannel,
} from '$store/renderer/slices/user-preferences/user-preferences-selectors';
import {
  selectBgDefaultReasoningEffort,
  selectBgTypeReasoningEffortOverrides,
  selectBgDefaultModel,
  selectBgTypeOverrides,
} from '$store/renderer/slices/background-agent-settings/background-agent-settings-selectors';
import {
  selectDiffIndicators,
  selectDiffSideBySide,
  selectFoldUnchanged,
  selectIsCollapsed,
  selectLineWrapping,
  selectSidebarSide,
  selectSpacesSidebarCollapsed,
  selectSpacesSidebarWidth,
  selectTabbedSidebarPinned,
} from '$store/renderer/slices/ui-layout/ui-layout-selectors';
import {
  selectHiddenEditorIds,
  selectEditorOrder,
  selectOpenAction,
} from '$store/renderer/slices/external-editors/external-editors-selectors';
import {
  clearThemeCustomization,
  requestThemePreferenceChange,
  selectThemePreset,
} from '$store/renderer/slices/theme/theme-slice';
import { selectModel } from '$store/renderer/slices/model/model-slice';
import {
  setActiveProvider,
  setProviderEnabled,
} from '$store/renderer/slices/provider-settings/provider-settings-slice';
import {
  setEnabled,
  setDisabledServers,
} from '$store/renderer/slices/mcp-settings/mcp-settings-slice';
import {
  setAgentFontStyle,
  setChatAuroraEnabled,
  setCondensedConversation,
  setCodeFontFamily,
  setGroupByRepo,
  setGithubLinkDefaultAction,
  setLinearLinkDefaultAction,
  setTerminalLinkDefaultAction,
  setHasCompletedProviderSetup,
  setLabsPlainFolderWorkspacesEnabled,
  setLabsTabGroupsEnabled,
  setLabsRelatedWorkspacesEnabled,
  setLabsSshMachineSetupEnabled,
  setLanguagePreference,
  setNotificationEnabled,
  setNoteFontStyle,
  setPauseAnimationsWhenUnfocused,
  setShowArchived,
  setSoundEnabled,
  setSoundOnlyWhenUnfocused,
  setSpellcheckEnabled,
  setShellTransparencyEnabled,
  setUpdateChannel,
  setVolume,
  type FontStyle,
  type NoteFontStyle,
} from '$store/renderer/slices/user-preferences/user-preferences-slice';
import {
  setDefaultReasoningEffort,
  setTypeReasoningEffortOverrides,
  setDefaultModel,
  setTypeOverride,
  type BackgroundAgentType,
} from '$store/renderer/slices/background-agent-settings/background-agent-settings-slice';
import {
  setCollapsed,
  setDiffIndicators,
  setDiffSideBySide,
  setFoldUnchanged,
  setLineWrapping,
  setSidebarSide,
  setSpacesSidebarCollapsed,
  setSpacesSidebarWidth,
  setTabbedSidebarPinned,
  type SidebarSide,
} from '$store/renderer/slices/ui-layout/ui-layout-slice';
import {
  normalizeEditorOrder,
  setHiddenEditorIds,
  setEditorOrder,
  setOpenAction,
} from '$store/renderer/slices/external-editors/external-editors-slice';
import { getProposalId } from './proposal-id';
import {
  resolveProposalSetting,
  type ResolvedProposalSetting,
} from './settings-proposal-definitions';

type SettingsChangePayload = { path: string; value: unknown; apply?: AppSettingApplyPlan };

type PreparedSettingsChange = SettingsChangePayload & {
  rollback: SettingsProposalReverseChange | null;
};

function getPayload(proposal: SettingsChangeProposal): { changes: SettingsChangePayload[] } {
  return proposal.payload;
}

function parseEditedValue(
  detail: ProposalActionDetail,
  change: SettingsChangePayload,
  definition: AppSettingDefinition | undefined,
): unknown {
  const edited = detail.editedFields[change.path];
  if (edited === undefined) return change.value;
  if (definition?.nullable === true && edited === '') return null;
  if (!definition || definition.type === 'string' || definition.type === 'enum') return edited;
  if (definition.type === 'boolean') return edited === true || edited === 'true';
  if (definition.type === 'number') {
    const parsed = Number(edited);
    return Number.isFinite(parsed) ? parsed : change.value;
  }
  try {
    return JSON.parse(String(edited));
  } catch {
    return change.value;
  }
}

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function deepGet(value: unknown, path: string | undefined): unknown {
  if (!path) return value;
  return path.split('.').reduce<unknown>((current, key) => {
    if (!current || typeof current !== 'object') return undefined;
    return (current as Record<string, unknown>)[key];
  }, value);
}

function parseLocalStorageValue(
  raw: string | null | undefined,
  definition: AppSettingDefinition,
): unknown {
  if (raw === null || raw === undefined) return undefined;
  if (definition.type === 'boolean') {
    if (raw === 'true') return true;
    if (raw === 'false') return false;
  }
  if (definition.type === 'number') {
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  if (definition.valuePath || ['object', 'array', 'status', 'readonly'].includes(definition.type)) {
    try {
      return JSON.parse(raw);
    } catch {
      return undefined;
    }
  }
  return raw;
}

function toSerializableSettingValue(value: unknown): SerializableSettingValue {
  if (value === undefined) return null;
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }
  try {
    return JSON.parse(JSON.stringify(value)) as SerializableSettingValue;
  } catch {
    return String(value);
  }
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : String(error || m.chat_settingsProposalActions_unknownError_fallback());
}

async function readDaemonSettingValue(definition: AppSettingDefinition): Promise<unknown> {
  if (!definition.storageKey) return definition.defaultValue;
  const entry = await appClient.settings.get(definition.storageKey);
  return deepGet(entry?.value, definition.valuePath) ?? definition.defaultValue;
}

/**
 * localStorage keys that hold per-backend state: the local sidecar keeps the
 * bare legacy key, remote backends get the `backend:<id>:` prefix (matching
 * the persistence sagas). Reading or rolling back a proposal on a remote
 * backend must not touch the local machine's value.
 */
const BACKEND_SCOPED_STORAGE_KEYS = new Set([
  'workspaces-active-provider',
  'workspace-list:completedProviderSetup',
]);

function resolveLocalStorageKey(key: string): string {
  if (!BACKEND_SCOPED_STORAGE_KEYS.has(key)) return key;
  return namespaceBackendKey(key, getActiveBackendId(appStore.state));
}

function readLocalStorageValue(definition: AppSettingDefinition): unknown {
  if (typeof window === 'undefined' || !definition.storageKey) return definition.defaultValue;
  const parsed = parseLocalStorageValue(
    window.localStorage.getItem(resolveLocalStorageKey(definition.storageKey)),
    definition,
  );
  return deepGet(parsed, definition.valuePath) ?? definition.defaultValue;
}

async function writeDaemonSetting(
  path: string,
  valuePath: string | undefined,
  value: unknown,
): Promise<void> {
  if (!valuePath && value === null) {
    // `null` is the unset value: the daemon rejects an explicit null for keys
    // with a default (absent-means-auto keys such as agents.memoryBudgetMb
    // read null) and for string/object keys, so unset by removing the key.
    if (!(await appClient.settings.reset(path))) {
      throw new Error(`Could not clear setting "${path}"`);
    }
    return;
  }
  if (!valuePath) {
    await appClient.settings.update([{ path, value }]);
    return;
  }
  const entry = await appClient.settings.get(path);
  const current = objectValue(entry?.value);
  const merged: Record<string, unknown> = { ...current, [valuePath]: value };
  await appClient.settings.update([{ path, value: merged }]);
}

function writeLocalStorageValue(key: string, value: unknown): void {
  if (typeof window === 'undefined') return;
  const storageKey = resolveLocalStorageKey(key);
  if (value === null || value === undefined) {
    window.localStorage.removeItem(storageKey);
    return;
  }
  window.localStorage.setItem(storageKey, JSON.stringify(value));
}

async function readCurrentSettingValue(
  resolved: Exclude<ResolvedProposalSetting, { kind: 'unknown' }>,
): Promise<unknown> {
  const { definition } = resolved;
  // A generic daemon setting rolls back to exactly what the daemon reported,
  // including `null` (unset) — never the advertised default.
  if (resolved.kind === 'daemon') return resolved.entry.value ?? null;
  const state = appStore.state;
  switch (definition.path) {
    case 'preferences.updateChannel':
      return selectUpdateChannel.select(state);
    case 'preferences.spellcheckEnabled':
      return selectSpellcheckEnabled.select(state);
    case 'appearance.chatAurora':
      return selectChatAuroraEnabled.select(state);
    case 'appearance.condensedConversation':
      return selectCondensedConversation.select(state);
    case 'appearance.shellTransparency':
      return selectShellTransparencyEnabled.select(state);
    case 'appearance.pauseAnimationsWhenUnfocused':
      return selectPauseAnimationsWhenUnfocused.select(state);
    case 'labs.plainFolderWorkspaces':
      return selectLabsPlainFolderWorkspacesEnabled.select(state);
    case 'labs.tabGroups':
      return selectLabsTabGroupsEnabled.select(state);
    case 'labs.relatedWorkspaces':
      return selectLabsRelatedWorkspacesEnabled.select(state);
    case 'labs.sshMachineSetup':
      return selectLabsSshMachineSetupEnabled.select(state);
    case 'workspaceList.showArchived':
      return selectShowArchived.select(state);
    case 'workspaceList.groupByRepo':
      return selectGroupByRepo.select(state);
    case 'providers.completedSetup':
      return selectHasCompletedProviderSetup.select(state);
    case 'preferences.language':
      return selectLanguagePreference.select(state);
    case 'theme.preference':
      return selectThemePreference.select(state);
    case 'theme.activePresetId':
      return selectActiveThemePresetId.select(state);
    case 'model.default':
      return selectSelectedModel.select(state);
    case 'model.defaultProvider':
      return selectActiveProviderId.select(state);
    case 'providers.enabled':
      return selectSavedEnabledProviders.select(state);
    case 'notifications.enabled':
      return selectNotificationEnabled.select(state);
    case 'notifications.soundEnabled':
      return selectSoundEnabled.select(state);
    case 'notifications.soundOnlyWhenUnfocused':
      return selectSoundOnlyWhenUnfocused.select(state);
    case 'notifications.volume':
      return selectNotificationVolume.select(state);
    case 'quickActions.defaultReasoningEffort':
      return selectBgDefaultReasoningEffort.select(state);
    case 'quickActions.typeReasoningEffortOverrides':
      return selectBgTypeReasoningEffortOverrides.select(state);
    case 'quickActions.defaultModel':
      return selectBgDefaultModel.select(state);
    case 'quickActions.typeOverrides':
      return selectBgTypeOverrides.select(state);
    case 'fonts.agent':
      return selectAgentFontStyle.select(state);
    case 'fonts.notes':
      return selectNoteFontStyle.select(state);
    case 'fonts.code':
      return selectCodeFontFamily.select(state);
    case 'ui.editor':
      return {
        lineWrapping: selectLineWrapping.select(state),
        foldUnchanged: selectFoldUnchanged.select(state),
        diffSideBySide: selectDiffSideBySide.select(state),
        diffIndicators: selectDiffIndicators.select(state),
      };
    case 'ui.layout':
      return {
        spacesSidebarWidth: selectSpacesSidebarWidth.select(state),
        spacesSidebarCollapsed: selectSpacesSidebarCollapsed.select(state),
        tabbedSidebarPinned: selectTabbedSidebarPinned.select(state),
        sidebarSide: selectSidebarSide.select(state),
      };
    case 'ui.workspaceLeftPanel.collapsed':
      return selectIsCollapsed.select(state);
    case 'openIn.defaultAction':
      return selectOpenAction.select(state);
    case 'openIn.editorOrder':
      return selectEditorOrder.select(state);
    case 'githubLinks.defaultAction':
      return selectGithubLinkDefaultAction.select(state);
    case 'linearLinks.defaultAction':
      return selectLinearLinkDefaultAction.select(state);
    case 'terminalLinks.defaultAction':
      return selectTerminalLinkDefaultAction.select(state);
    case 'openIn.hiddenEditors':
      return selectHiddenEditorIds.select(state);
    case 'mcp.enableUserServers':
      return selectMcpEnabled.select(state);
    case 'mcp.disabledServers':
      return Object.keys(selectMcpDisabledServers.select(state));
    default:
      if (resolved.kind === 'app-daemon' && resolved.entry) {
        return deepGet(resolved.entry.value, definition.valuePath) ?? definition.defaultValue;
      }
      if (definition.source === 'daemon-settings') return readDaemonSettingValue(definition);
      if (definition.source === 'local-storage') return readLocalStorageValue(definition);
      return definition.defaultValue;
  }
}

function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'light' || value === 'dark' || value === 'system';
}

function isFontStyle(value: unknown): value is FontStyle {
  return value === 'sans' || value === 'monospace';
}

function isNoteFontStyle(value: unknown): value is NoteFontStyle {
  return value === 'sans' || value === 'serif' || value === 'monospace';
}

function dispatchReduxAction(path: string, value: unknown): boolean {
  switch (path) {
    case 'preferences.updateChannel': {
      // Dispatch only: the update-channel persistence saga owns the
      // SET_CHANNEL write (persist + feed switch) — a direct setChannel here
      // would duplicate it.
      if (!isUpdateChannel(value)) return false;
      appStore.dispatch(setUpdateChannel(value));
      return true;
    }
    case 'preferences.spellcheckEnabled':
      appStore.dispatch(setSpellcheckEnabled(Boolean(value)));
      return true;
    case 'appearance.chatAurora':
      appStore.dispatch(setChatAuroraEnabled(Boolean(value)));
      return true;
    case 'appearance.condensedConversation':
      if (typeof value !== 'boolean') return false;
      appStore.dispatch(setCondensedConversation(value));
      return true;
    case 'appearance.shellTransparency':
      appStore.dispatch(setShellTransparencyEnabled(Boolean(value)));
      return true;
    case 'appearance.pauseAnimationsWhenUnfocused':
      if (typeof value !== 'boolean') return false;
      appStore.dispatch(setPauseAnimationsWhenUnfocused(value));
      return true;
    case 'labs.plainFolderWorkspaces':
      if (typeof value !== 'boolean') return false;
      appStore.dispatch(setLabsPlainFolderWorkspacesEnabled(value));
      return true;
    case 'labs.tabGroups':
      if (typeof value !== 'boolean') return false;
      appStore.dispatch(setLabsTabGroupsEnabled(value));
      return true;
    case 'labs.relatedWorkspaces':
      if (typeof value !== 'boolean') return false;
      appStore.dispatch(setLabsRelatedWorkspacesEnabled(value));
      return true;
    case 'labs.sshMachineSetup':
      if (typeof value !== 'boolean') return false;
      appStore.dispatch(setLabsSshMachineSetupEnabled(value));
      return true;
    case 'workspaceList.showArchived':
      appStore.dispatch(setShowArchived(Boolean(value)));
      return true;
    case 'workspaceList.groupByRepo':
      appStore.dispatch(setGroupByRepo(Boolean(value)));
      return true;
    case 'providers.completedSetup':
      appStore.dispatch(setHasCompletedProviderSetup(Boolean(value)));
      return true;
    case 'preferences.language':
      appStore.dispatch(setLanguagePreference(String(value ?? '')));
      return true;
    case 'theme.preference':
      if (!isThemePreference(value)) return false;
      appStore.dispatch(requestThemePreferenceChange(value));
      return true;
    case 'theme.activePresetId':
      // `null` is the schema's "Default" value (nullable/nullLabel): clear the
      // customization exactly like the Settings UI's Default choice instead of
      // reporting success without dispatching.
      if (value === null) {
        appStore.dispatch(clearThemeCustomization());
        return true;
      }
      appStore.dispatch(selectThemePreset(String(value)));
      return true;
    case 'model.default':
      assertSettingProviderSwitchAllowed(path, value);
      appStore.dispatch(selectModel(String(value ?? '')));
      return true;
    case 'model.defaultProvider':
      assertSettingProviderSwitchAllowed(path, value);
      appStore.dispatch(setActiveProvider(String(value ?? '')));
      return true;
    case 'providers.enabled': {
      // Same in-use guard as the Settings UI: agent-driven proposals must not
      // disable a provider pinned by the default model or a specialist,
      // recreating the stale-provider state the UI guard prevents.
      const inUseReasons = selectProviderInUseReasons.select(appStore.state);
      for (const [providerId, enabled] of Object.entries(objectValue(value))) {
        if (!enabled && inUseReasons[providerId]) continue;
        appStore.dispatch(setProviderEnabled({ providerId, enabled: Boolean(enabled) }));
      }
      return true;
    }
    case 'notifications.enabled':
      appStore.dispatch(setNotificationEnabled(Boolean(value)));
      return true;
    case 'notifications.soundEnabled':
      appStore.dispatch(setSoundEnabled(Boolean(value)));
      return true;
    case 'notifications.soundOnlyWhenUnfocused':
      appStore.dispatch(setSoundOnlyWhenUnfocused(Boolean(value)));
      return true;
    case 'notifications.volume': {
      const parsed = Number(value);
      if (!Number.isFinite(parsed)) return false;
      appStore.dispatch(setVolume(parsed));
      return true;
    }
    case 'quickActions.defaultReasoningEffort':
      appStore.dispatch(setDefaultReasoningEffort(String(value ?? '')));
      return true;
    case 'quickActions.typeReasoningEffortOverrides':
      appStore.dispatch(
        setTypeReasoningEffortOverrides(
          Object.fromEntries(
            Object.entries(objectValue(value)).map(([type, effort]) => [
              type,
              String(effort ?? ''),
            ]),
          ),
        ),
      );
      return true;
    case 'quickActions.defaultModel':
      appStore.dispatch(setDefaultModel(String(value ?? '')));
      return true;
    case 'quickActions.typeOverrides':
      for (const [type, model] of Object.entries(objectValue(value))) {
        appStore.dispatch(
          setTypeOverride({ type: type as BackgroundAgentType, model: String(model ?? '') }),
        );
      }
      return true;
    case 'fonts.agent':
      if (!isFontStyle(value)) return false;
      appStore.dispatch(setAgentFontStyle(value));
      return true;
    case 'fonts.notes':
      if (!isNoteFontStyle(value)) return false;
      appStore.dispatch(setNoteFontStyle(value));
      return true;
    case 'fonts.code':
      appStore.dispatch(setCodeFontFamily(String(value ?? '')));
      return true;
    case 'ui.editor': {
      const settings = objectValue(value);
      if ('lineWrapping' in settings)
        appStore.dispatch(setLineWrapping(Boolean(settings.lineWrapping)));
      if ('foldUnchanged' in settings)
        appStore.dispatch(setFoldUnchanged(Boolean(settings.foldUnchanged)));
      if ('diffSideBySide' in settings)
        appStore.dispatch(setDiffSideBySide(Boolean(settings.diffSideBySide)));
      if ('diffIndicators' in settings)
        appStore.dispatch(setDiffIndicators(Boolean(settings.diffIndicators)));
      return true;
    }
    case 'ui.layout': {
      const settings = objectValue(value);
      if (
        typeof settings.spacesSidebarWidth === 'number' &&
        Number.isFinite(settings.spacesSidebarWidth)
      )
        appStore.dispatch(setSpacesSidebarWidth(settings.spacesSidebarWidth));
      if ('spacesSidebarCollapsed' in settings)
        appStore.dispatch(setSpacesSidebarCollapsed(Boolean(settings.spacesSidebarCollapsed)));
      if ('tabbedSidebarPinned' in settings)
        appStore.dispatch(setTabbedSidebarPinned(Boolean(settings.tabbedSidebarPinned)));
      if (settings.sidebarSide === 'left' || settings.sidebarSide === 'right')
        appStore.dispatch(setSidebarSide(settings.sidebarSide as SidebarSide));
      return true;
    }
    case 'ui.workspaceLeftPanel.collapsed':
      appStore.dispatch(setCollapsed(Boolean(value)));
      return true;
    case 'openIn.defaultAction':
      appStore.dispatch(setOpenAction(String(value ?? '')));
      return true;
    case 'githubLinks.defaultAction':
      if (!isGithubLinkDefaultAction(value)) return false;
      appStore.dispatch(setGithubLinkDefaultAction(value));
      return true;
    case 'linearLinks.defaultAction':
      if (!isLinearLinkDefaultAction(value)) return false;
      appStore.dispatch(setLinearLinkDefaultAction(value));
      return true;
    case 'terminalLinks.defaultAction':
      if (!isTerminalLinkDefaultAction(value)) return false;
      appStore.dispatch(setTerminalLinkDefaultAction(value));
      return true;
    default:
      return false;
  }
}

async function applyPersistedSetting(
  path: string,
  value: unknown,
  apply: AppSettingApplyPlan | undefined,
): Promise<void> {
  // Returning silently here would let the transaction (and the proposal
  // lifecycle) record the change as applied without writing anything, so
  // unsupported changes must fail loudly instead.
  if (!apply) {
    throw new Error(m.chat_settingsProposalActions_unknownSetting_error({ path }));
  }
  if (apply.kind === 'read-only') {
    throw new Error(m.chat_settingsProposalActions_readOnlySetting_error({ path }));
  }
  if (dispatchReduxAction(path, value)) return;
  if (apply.kind === 'redux-action') {
    // A redux-action plan has no fallback below: reaching here means the
    // value failed validation (or the path has no dispatch case), so fail the
    // transaction instead of recording the proposal as applied.
    throw new Error(`Invalid value for setting "${path}": ${JSON.stringify(value)}`);
  }
  if (apply.kind === 'daemon-settings-update') {
    await writeDaemonSetting(apply.path, apply.valuePath, value);
    if (path === 'mcp.enableUserServers') appStore.dispatch(setEnabled(Boolean(value)));
    if (path === 'mcp.disabledServers' && Array.isArray(value)) {
      appStore.dispatch(
        setDisabledServers(Object.fromEntries(value.map((name) => [String(name), true]))),
      );
    }
    return;
  }
  if (apply.kind === 'local-storage-set') {
    if (path === 'openIn.editorOrder') {
      if (!Array.isArray(value)) {
        throw new Error(`Invalid value for setting "${path}": ${JSON.stringify(value)}`);
      }
      const normalizedOrder = normalizeEditorOrder(value);
      writeLocalStorageValue(apply.key, normalizedOrder);
      appStore.dispatch(setEditorOrder(normalizedOrder));
      return;
    }
    writeLocalStorageValue(apply.key, value);
    if (path === 'openIn.hiddenEditors' && Array.isArray(value)) {
      appStore.dispatch(setHiddenEditorIds(value.map(String)));
    }
    return;
  }
  // Remaining plan kinds (`user-mcp-settings`) have no writer on the proposal
  // path, so they must fail rather than fall through as applied.
  throw new Error(m.chat_settingsProposalActions_unsupportedPlan_error({ path, kind: apply.kind }));
}

type ParseChangeValue = (
  change: SettingsChangePayload,
  definition: AppSettingDefinition | undefined,
) => unknown;

async function prepareSettingsChange(
  change: SettingsChangePayload,
  parseValue: ParseChangeValue,
): Promise<PreparedSettingsChange> {
  const resolved = await resolveProposalSetting(change.path);
  // A payload-supplied plan only applies to paths neither the schema nor the
  // daemon knows (legacy reverse changes); a known path always uses its own
  // definition so a proposal cannot smuggle a plan past the read-only,
  // not-proposable or unsupported guards.
  if (resolved.kind === 'unknown') {
    return { ...change, value: parseValue(change, undefined), rollback: null };
  }
  const { definition } = resolved;
  const apply = definition.apply;
  const currentValue = await readCurrentSettingValue(resolved);
  return {
    ...change,
    value: parseValue(change, definition),
    apply,
    rollback: {
      path: change.path,
      value: toSerializableSettingValue(currentValue),
      apply,
    },
  };
}

async function rollbackSettingsChanges(applied: PreparedSettingsChange[]): Promise<string[]> {
  const failures: string[] = [];
  for (const change of [...applied].reverse()) {
    if (!change.rollback) continue;
    try {
      await applyPersistedSetting(
        change.rollback.path,
        change.rollback.value,
        change.rollback.apply,
      );
    } catch (error) {
      failures.push(`${change.rollback.path}: ${getErrorMessage(error)}`);
    }
  }
  return failures;
}

function assertSettingProviderSwitchAllowed(path: string, value: unknown): void {
  const provider =
    path === 'model.defaultProvider'
      ? String(value ?? '')
      : path === 'model.default'
        ? splitLegacyCompoundId(String(value ?? '')).providerId
        : undefined;
  if (!provider) return;
  if (isQuickActionProviderSwitchBlocked(appStore.state.backgroundAgentSettings, provider)) {
    throw new Error(m.settings_backgroundAgent_legacySwitch_error({ provider }));
  }
}

async function applySettingsTransaction(
  changes: SettingsChangePayload[],
  failurePrefix: string,
  parseValue: ParseChangeValue = (change) => change.value,
): Promise<SettingsProposalReverseChange[]> {
  const prepared: PreparedSettingsChange[] = [];
  const applied: PreparedSettingsChange[] = [];
  try {
    // Resolve every change before the first mutation, so a refused setting
    // fails the whole proposal without writing anything.
    for (const change of changes) {
      prepared.push(await prepareSettingsChange(change, parseValue));
    }
    // Check all provider switches before the first mutation, irrespective of
    // proposal order. Recheck at dispatch in case an awaited change altered state.
    for (const change of prepared) {
      assertSettingProviderSwitchAllowed(change.path, change.value);
    }
    for (const change of prepared) {
      await applyPersistedSetting(change.path, change.value, change.apply);
      applied.push(change);
    }
  } catch (error) {
    const rollbackFailures = await rollbackSettingsChanges(applied);
    const message = `${failurePrefix}: ${getErrorMessage(error)}`;
    if (rollbackFailures.length > 0) {
      throw new Error(`${message}; rollback failed for ${rollbackFailures.join(', ')}`);
    }
    throw new Error(message);
  }

  return prepared
    .map((change) => change.rollback)
    .filter((change): change is SettingsProposalReverseChange => change !== null);
}

export function applySettingsProposal(detail: ProposalActionDetail): boolean {
  if (detail.proposal.kind !== 'settings-change') return false;
  const proposalId = getProposalId(detail.proposal);
  appStore.dispatch(applyProposalRequested({ proposalId, kind: 'settings-change', detail }));
  return true;
}

export async function applySettingsProposalWork(
  detail: ProposalActionDetail,
): Promise<{ reverseChanges: SettingsProposalReverseChange[] }> {
  if (detail.proposal.kind !== 'settings-change') {
    throw new Error('applySettingsProposalWork requires a settings-change proposal');
  }
  const changes = getPayload(detail.proposal).changes;
  // Drop any payload-supplied apply plan: incoming proposals must resolve
  // their plan from the schema (unknown paths then fail loudly), so proposal
  // data cannot direct writes at arbitrary persistence targets. Stored
  // reverse changes keep their plan via undoSettingsProposalChanges.
  const reverseChanges = await applySettingsTransaction(
    changes.map((change) => ({ path: change.path, value: change.value })),
    m.chat_settingsProposalActions_applyFailed_label(),
    (change, definition) => parseEditedValue(detail, change, definition),
  );
  return {
    reverseChanges,
  };
}

async function undoSettingsProposalChanges(
  reverseChanges: SettingsProposalReverseChange[],
): Promise<void> {
  await applySettingsTransaction(reverseChanges, m.chat_settingsProposalActions_undoFailed_label());
}

export async function undoSettingsProposalWork(
  reverseChanges: SettingsProposalReverseChange[],
): Promise<void> {
  await undoSettingsProposalChanges(reverseChanges);
}

export function undoSettingsProposal(proposalId: string): boolean {
  const store = appStore;
  const appliedState = selectProposalAppliedState.select(appStore.state, proposalId);
  if (!appliedState) return false;
  store.dispatch(undoProposalRequested({ proposalId, kind: 'settings-change' }));
  return true;
}
