import { THEME_PRESET_IDS, THEME_PRESET_MANIFEST } from './theme-presets-manifest';
import { locales } from './paraglide/runtime.js';
import { SYSTEM_LANGUAGE_PREFERENCE } from './i18n/locale-matcher';
import {
  GITHUB_LINK_DEFAULT_ACTIONS,
  LINEAR_LINK_DEFAULT_ACTIONS,
  TERMINAL_LINK_DEFAULT_ACTIONS,
} from './utils/link-helpers';
import { UPDATE_CHANNELS } from '../features/auto-update/types';

type AppSettingValueType =
  'string' | 'boolean' | 'number' | 'object' | 'array' | 'enum' | 'status' | 'readonly';

type AppSettingSource =
  /**
   * Deprecated tombstone. No APP_SETTING_DEFINITIONS entry uses this any more;
   * the union member is retained only so the audit-only facade in
   * `features/mcp/main/mcp/ws-app-settings-api.ts` still type-checks its dead
   * `definition.source === 'electron-store'` branch. Retire the tombstone
   * together with that facade (B6).
   */
  | 'electron-store'
  | 'local-storage'
  /** Daemon settings catalog (PROTOCOL §5.12) — read via `appClient.settings.get`. */
  | 'daemon-settings'
  | 'augment-settings'
  | 'redux'
  | 'static';

export type AppSettingApplyPlan =
  | { kind: 'redux-action'; action: string }
  /**
   * Write through the daemon settings catalog (PROTOCOL §5.12). `path` is the
   * daemon setting path; when `valuePath` is set the write is a read-merge-
   * write on the object at `path` (used for sub-keys of `providers.paths`).
   */
  | { kind: 'daemon-settings-update'; path: string; valuePath?: string }
  /** Write to renderer `localStorage` under `key` (FE-only prefs). */
  | { kind: 'local-storage-set'; key: string }
  | { kind: 'user-mcp-settings'; key: 'mcpServers' }
  | { kind: 'read-only' };

export interface AppSettingDefinition {
  path: string;
  label: string;
  description: string;
  category: string;
  type: AppSettingValueType;
  source: AppSettingSource;
  defaultValue?: unknown;
  nullable?: boolean;
  nullLabel?: string;
  enumValues?: readonly string[];
  enumLabels?: Readonly<Record<string, string>>;
  min?: number;
  max?: number;
  storageKey?: string;
  storeName?: string;
  valuePath?: string;
  apply: AppSettingApplyPlan;
  sensitive?: boolean;
}

export interface AppSettingChange {
  path: string;
  value: unknown;
  reason?: string;
}

const THEME_PRESET_OPTIONS_DESCRIPTION = THEME_PRESET_MANIFEST.map(
  ({ id, label }) => `${label} (${id})`,
).join(', ');

const THEME_PRESET_ENUM_LABELS = Object.fromEntries(
  THEME_PRESET_MANIFEST.map(({ id, label }) => [id, label]),
);

function compactJsonSnippet(value: unknown): string {
  try {
    const json = JSON.stringify(value);
    if (!json) return String(value);
    return json.length > 120 ? `${json.slice(0, 117)}…` : json;
  } catch {
    return String(value);
  }
}

export function formatSettingValue(definition: AppSettingDefinition, value: unknown): string {
  if (value === null || value === undefined || value === '')
    return definition.nullLabel ?? '(none)';
  // Daemon proposal previews stringify the current value: an absent nullable
  // setting arrives as "null" and a TOML number as e.g. "14.0".
  if (definition.nullable === true && value === 'null') return definition.nullLabel ?? '(none)';
  if (definition.type === 'number' && typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return String(parsed);
  }
  if (definition.type === 'enum' && typeof value === 'string') {
    return definition.enumLabels?.[value] ?? value;
  }
  if (typeof value === 'boolean') return value ? 'On' : 'Off';
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  return compactJsonSnippet(value);
}

const APP_SETTING_DEFINITIONS: readonly AppSettingDefinition[] = [
  {
    path: 'preferences.updateChannel',
    label: 'Update channel',
    description:
      'Release channel for app updates: stable, beta, or alpha — or disabled to turn updates off.',
    category: 'preferences',
    type: 'enum',
    enumValues: UPDATE_CHANNELS,
    enumLabels: { stable: 'Stable', beta: 'Beta', alpha: 'Alpha', disabled: 'Disabled' },
    source: 'redux',
    defaultValue: 'stable',
    apply: { kind: 'redux-action', action: 'userPreferences/setUpdateChannel' },
  },
  {
    path: 'preferences.spellcheckEnabled',
    label: 'Notes spellcheck',
    description: 'Whether spellcheck is enabled in note editors.',
    category: 'preferences',
    type: 'boolean',
    source: 'local-storage',
    storageKey: 'note-spellcheck-settings',
    valuePath: 'enabled',
    defaultValue: false,
    apply: { kind: 'redux-action', action: 'userPreferences/setSpellcheckEnabled' },
  },
  {
    path: 'workspaceList.showArchived',
    label: 'Show archived workspaces',
    description: 'Whether archived workspaces are shown in workspace lists.',
    category: 'workspace',
    type: 'boolean',
    source: 'local-storage',
    storageKey: 'workspace-list:showArchived',
    defaultValue: false,
    apply: { kind: 'redux-action', action: 'userPreferences/setShowArchived' },
  },
  {
    path: 'workspaceList.groupByRepo',
    label: 'Group workspaces by repo',
    description: 'Whether workspace lists group workspaces by repository.',
    category: 'workspace',
    type: 'boolean',
    source: 'local-storage',
    storageKey: 'workspace-list:groupByRepo',
    defaultValue: true,
    apply: { kind: 'redux-action', action: 'userPreferences/setGroupByRepo' },
  },
  {
    path: 'providers.completedSetup',
    label: 'Provider setup completed',
    description: 'Whether the provider setup checklist has been completed.',
    category: 'accounts',
    type: 'boolean',
    source: 'local-storage',
    storageKey: 'workspace-list:completedProviderSetup',
    defaultValue: false,
    apply: { kind: 'redux-action', action: 'userPreferences/setHasCompletedProviderSetup' },
  },
  {
    path: 'preferences.language',
    label: 'Language',
    description:
      'Display language for the app UI. "system" follows the OS locale; otherwise a BCP-47 tag of an available message catalog.',
    category: 'preferences',
    type: 'enum',
    // Catalog-driven: options come from the compiled Paraglide catalogs, so
    // new locales added to messages/ appear here automatically.
    enumValues: [SYSTEM_LANGUAGE_PREFERENCE, ...locales],
    enumLabels: { [SYSTEM_LANGUAGE_PREFERENCE]: 'System' },
    source: 'local-storage',
    storageKey: 'language-preference',
    defaultValue: SYSTEM_LANGUAGE_PREFERENCE,
    apply: { kind: 'redux-action', action: 'userPreferences/setLanguagePreference' },
  },
  {
    path: 'theme.preference',
    label: 'Theme preference',
    description: 'Light, dark, or system theme preference.',
    category: 'theme',
    type: 'enum',
    enumValues: ['light', 'dark', 'system'],
    enumLabels: { light: 'Light', dark: 'Dark', system: 'System' },
    source: 'local-storage',
    storageKey: 'theme',
    defaultValue: 'system',
    apply: { kind: 'redux-action', action: 'theme/requestThemePreferenceChange' },
  },
  {
    path: 'appearance.chatAurora',
    label: 'Chat aurora',
    description: 'Whether the aurora effect is shown while chat responses are streaming.',
    category: 'theme',
    type: 'boolean',
    source: 'local-storage',
    storageKey: 'chat:auroraEnabled',
    defaultValue: true,
    apply: { kind: 'redux-action', action: 'userPreferences/setChatAuroraEnabled' },
  },
  {
    path: 'appearance.condensedConversation',
    label: 'Condensed conversation',
    description:
      'Whether chat shows each request as a prompt, a Worked for row and its answer. Off shows the classic transcript with every step.',
    category: 'theme',
    type: 'boolean',
    source: 'local-storage',
    storageKey: 'chat:condensedConversation',
    defaultValue: true,
    apply: { kind: 'redux-action', action: 'userPreferences/setCondensedConversation' },
  },
  {
    path: 'appearance.shellTransparency',
    label: 'Shell transparency',
    description: 'Whether the app shell uses translucent backgrounds.',
    category: 'theme',
    type: 'boolean',
    source: 'local-storage',
    storageKey: 'appearance:shellTransparencyEnabled',
    defaultValue: true,
    apply: { kind: 'redux-action', action: 'userPreferences/setShellTransparencyEnabled' },
  },
  {
    path: 'appearance.reduceMotionOnBattery',
    label: 'Reduce motion on battery',
    description: 'Whether animations are reduced while the machine runs on battery power.',
    category: 'theme',
    type: 'boolean',
    source: 'local-storage',
    storageKey: 'appearance:reduceMotionOnBattery',
    defaultValue: false,
    apply: { kind: 'redux-action', action: 'userPreferences/setReduceMotionOnBattery' },
  },
  {
    path: 'appearance.pauseAnimationsWhenUnfocused',
    label: 'Pause animations when not in focus',
    description: 'Whether looping animations pause while the app window is not focused.',
    category: 'theme',
    type: 'boolean',
    source: 'local-storage',
    storageKey: 'appearance:pauseAnimationsWhenUnfocused',
    defaultValue: false,
    apply: { kind: 'redux-action', action: 'userPreferences/setPauseAnimationsWhenUnfocused' },
  },
  {
    path: 'labs.plainFolderWorkspaces',
    label: 'Plain-folder workspaces (Labs)',
    description:
      'Offer an Initialize as git repository toggle when creating a workspace, so new workspaces can be plain folders without git. Existing plain-folder workspaces keep working when disabled.',
    category: 'labs',
    type: 'boolean',
    source: 'local-storage',
    storageKey: 'labs:plainFolderWorkspacesEnabled',
    defaultValue: false,
    apply: {
      kind: 'redux-action',
      action: 'userPreferences/setLabsPlainFolderWorkspacesEnabled',
    },
  },
  {
    path: 'labs.tabGroups',
    label: 'Tab groups (Labs)',
    description:
      'Group workspace tabs into named, colored groups that collapse when not in use. Groups you made are kept but hidden while disabled.',
    category: 'labs',
    type: 'boolean',
    source: 'local-storage',
    storageKey: 'labs:tabGroupsEnabled',
    defaultValue: false,
    apply: { kind: 'redux-action', action: 'userPreferences/setLabsTabGroupsEnabled' },
  },
  {
    path: 'labs.relatedWorkspaces',
    label: 'Related workspaces (Labs)',
    description:
      'Show a Related section in the workspace sidebar for workspaces with a parent or children, the Lineage view on Home, and New workspace from this. Parent links are kept while disabled.',
    category: 'labs',
    type: 'boolean',
    source: 'local-storage',
    storageKey: 'labs:relatedWorkspacesEnabled',
    defaultValue: false,
    apply: { kind: 'redux-action', action: 'userPreferences/setLabsRelatedWorkspacesEnabled' },
  },
  {
    path: 'labs.sshMachineSetup',
    label: 'SSH machine setup (Labs)',
    description:
      'In Settings → Machines → Add machine → Set up a new machine, offer to install Intent on a Linux computer or Mac for you over SSH. Off: you run the install command yourself. Desktop app only.',
    category: 'labs',
    type: 'boolean',
    source: 'local-storage',
    storageKey: 'labs:sshMachineSetupEnabled',
    defaultValue: false,
    apply: { kind: 'redux-action', action: 'userPreferences/setLabsSshMachineSetupEnabled' },
  },
  {
    path: 'theme.activePresetId',
    label: 'Theme preset',
    description: `Active built-in color theme preset ID. Available presets: ${THEME_PRESET_OPTIONS_DESCRIPTION}.`,
    category: 'theme',
    type: 'enum',
    enumValues: THEME_PRESET_IDS,
    enumLabels: THEME_PRESET_ENUM_LABELS,
    source: 'local-storage',
    storageKey: 'theme-preset-id',
    defaultValue: null,
    nullable: true,
    nullLabel: 'Default',
    apply: { kind: 'redux-action', action: 'theme/selectThemePreset' },
  },
  {
    path: 'model.default',
    label: 'Default model',
    description: 'Default model used by the model picker for new chats.',
    category: 'agents',
    type: 'string',
    source: 'local-storage',
    storageKey: 'workspaces-selected-model',
    defaultValue: '',
    apply: { kind: 'redux-action', action: 'model/selectModel' },
  },
  {
    path: 'model.providerDefaults',
    label: 'Per-provider default models',
    description: 'Remembered selected model for each coding-agent provider.',
    category: 'agents',
    type: 'object',
    source: 'local-storage',
    storageKey: 'workspaces-provider-models',
    defaultValue: {},
    apply: { kind: 'read-only' },
  },
  {
    path: 'model.defaultReasoningEffort',
    label: 'Default reasoning effort',
    description:
      'Reasoning-effort level applied to new agents that resolve their model from the default-model setting. Empty means unset (the model default).',
    category: 'agents',
    type: 'string',
    source: 'daemon-settings',
    storageKey: 'model.defaultReasoningEffort',
    defaultValue: '',
    apply: { kind: 'daemon-settings-update', path: 'model.defaultReasoningEffort' },
  },
  {
    path: 'model.pickerCollapsedGroups',
    label: 'Collapsed model picker groups',
    description: 'Model picker groups the user has collapsed.',
    category: 'agents',
    type: 'array',
    source: 'local-storage',
    storageKey: 'model-picker-collapsed-groups',
    defaultValue: [],
    apply: { kind: 'read-only' },
  },
  {
    path: 'specialists.default',
    label: 'Default specialist',
    description:
      'Daemon setting: specialist applied when none is chosen (e.g. running a task note). Empty means unset (falls back to implementor).',
    category: 'agents',
    type: 'string',
    source: 'daemon-settings',
    storageKey: 'specialists.default',
    defaultValue: '',
    apply: { kind: 'daemon-settings-update', path: 'specialists.default' },
  },
  {
    path: 'workspaceInitializer.lastSpecialist',
    label: 'Last workspace initializer specialist',
    description: 'Last submitted workspace initializer specialist selection.',
    category: 'agents',
    type: 'object',
    source: 'local-storage',
    storageKey: 'workspace-initializer-last-agent',
    defaultValue: null,
    apply: { kind: 'read-only' },
  },
  {
    // Provider leg of the default model triple. Replaces the deprecated
    // `providers.active` key (unread by the daemon).
    path: 'model.defaultProvider',
    label: 'Default provider',
    description: 'Default provider/coding agent for new work.',
    category: 'agents',
    type: 'string',
    source: 'daemon-settings',
    storageKey: 'model.defaultProvider',
    defaultValue: 'auggie',
    apply: { kind: 'redux-action', action: 'providerSettings/setActiveProvider' },
  },
  {
    path: 'providers.enabled',
    label: 'Enabled coding agents',
    description: 'Per-provider enabled/disabled settings.',
    category: 'accounts',
    type: 'object',
    source: 'local-storage',
    storageKey: 'additional-agents-settings',
    defaultValue: {},
    apply: { kind: 'redux-action', action: 'providerSettings/setProviderEnabled' },
  },
  {
    path: 'providers.paths.auggie',
    label: 'Auggie CLI path',
    description: 'Override path for the Auggie provider executable.',
    category: 'accounts',
    type: 'string',
    source: 'daemon-settings',
    storageKey: 'context.auggiePath',
    defaultValue: '',
    // Security-relevant (an executable, credential or data location): the
    // daemon refuses chat changes too, so a card cannot change it.
    apply: { kind: 'read-only' },
  },
  {
    path: 'providers.paths.claude-code',
    label: 'Claude Code CLI path',
    description: 'Override path for the Claude Code provider executable.',
    category: 'accounts',
    type: 'string',
    source: 'daemon-settings',
    storageKey: 'providers.paths',
    valuePath: 'claude-code',
    defaultValue: '',
    // Security-relevant (an executable, credential or data location): the
    // daemon refuses chat changes too, so a card cannot change it.
    apply: { kind: 'read-only' },
  },
  {
    path: 'providers.paths.codex',
    label: 'Codex CLI path',
    description: 'Override path for the Codex provider executable.',
    category: 'accounts',
    type: 'string',
    source: 'daemon-settings',
    storageKey: 'providers.paths',
    valuePath: 'codex',
    defaultValue: '',
    // Security-relevant (an executable, credential or data location): the
    // daemon refuses chat changes too, so a card cannot change it.
    apply: { kind: 'read-only' },
  },
  {
    path: 'workspace.branchPrefix',
    label: 'Branch prefix',
    description: 'Prefix added to newly-created workspace branches.',
    category: 'workspace',
    type: 'string',
    source: 'daemon-settings',
    storageKey: 'workspace.branchPrefix',
    defaultValue: '',
    apply: { kind: 'daemon-settings-update', path: 'workspace.branchPrefix' },
  },
  {
    path: 'workspace.worktreesLocation',
    label: 'Worktrees location',
    description: 'Custom parent directory for workspace worktrees.',
    category: 'workspace',
    type: 'string',
    source: 'daemon-settings',
    storageKey: 'workspace.worktreesLocation',
    defaultValue: '',
    // Security-relevant (an executable, credential or data location): the
    // daemon refuses chat changes too, so a card cannot change it.
    apply: { kind: 'read-only' },
  },
  {
    path: 'workspace.sshKeyPath',
    label: 'SSH key path',
    description: 'Optional SSH private key path used by Git operations.',
    category: 'workspace',
    type: 'string',
    source: 'daemon-settings',
    storageKey: 'workspace.sshKeyPath',
    defaultValue: '',
    sensitive: true,
    // Security-relevant (an executable, credential or data location): the
    // daemon refuses chat changes too, so a card cannot change it.
    apply: { kind: 'read-only' },
  },
  {
    path: 'workspace.defaultShell',
    label: 'Default shell',
    description: 'Default shell used for terminals.',
    category: 'workspace',
    type: 'string',
    source: 'daemon-settings',
    storageKey: 'workspace.defaultShell',
    defaultValue: 'auto',
    // Security-relevant (an executable, credential or data location): the
    // daemon refuses chat changes too, so a card cannot change it.
    apply: { kind: 'read-only' },
  },
  {
    // PROTOCOL §5.12: absent means 0 (off); turning it off is an explicit 0,
    // never null.
    path: 'workspace.autoArchiveIdleAfterDays',
    label: 'Auto-archive idle workspaces (days)',
    description:
      'Archive workspaces after this many days without activity. 0 turns automatic archiving off.',
    category: 'workspace',
    type: 'number',
    min: 0,
    source: 'daemon-settings',
    storageKey: 'workspace.autoArchiveIdleAfterDays',
    defaultValue: 0,
    apply: { kind: 'daemon-settings-update', path: 'workspace.autoArchiveIdleAfterDays' },
  },
  {
    // PROTOCOL §5.12: absent (null) means off; zero is rejected.
    path: 'workspace.purgeArchivedAfterDays',
    label: 'Purge archived workspace folders (days)',
    description:
      'Delete the folders of workspaces archived longer than this many days; notes, conversations and branches are kept. Empty turns automatic purging off.',
    category: 'workspace',
    type: 'number',
    min: 1,
    source: 'daemon-settings',
    storageKey: 'workspace.purgeArchivedAfterDays',
    defaultValue: null,
    nullable: true,
    nullLabel: 'Off',
    apply: { kind: 'daemon-settings-update', path: 'workspace.purgeArchivedAfterDays' },
  },
  {
    path: 'workspace.autoCommit',
    label: 'Auto-commit',
    description: 'Global default for workspace auto-commit behavior.',
    category: 'workspace',
    type: 'boolean',
    source: 'daemon-settings',
    storageKey: 'git.autoCommit',
    defaultValue: true,
    apply: { kind: 'daemon-settings-update', path: 'git.autoCommit' },
  },
  {
    path: 'notifications.enabled',
    label: 'Notifications enabled',
    description: 'Whether app notifications are enabled.',
    category: 'notifications',
    type: 'boolean',
    source: 'daemon-settings',
    storageKey: 'notifications.enabled',
    defaultValue: true,
    apply: { kind: 'redux-action', action: 'notificationSettings/setNotificationEnabled' },
  },
  {
    path: 'notifications.soundEnabled',
    label: 'Notification sounds',
    description: 'Whether notification sounds are enabled.',
    category: 'notifications',
    type: 'boolean',
    source: 'daemon-settings',
    storageKey: 'notifications.soundEnabled',
    defaultValue: true,
    apply: { kind: 'redux-action', action: 'notificationSettings/setSoundEnabled' },
  },
  {
    path: 'notifications.soundOnlyWhenUnfocused',
    label: 'Sound only when unfocused',
    description: 'Only play notification sounds when the app is unfocused.',
    category: 'notifications',
    type: 'boolean',
    source: 'daemon-settings',
    storageKey: 'notifications.soundOnlyWhenUnfocused',
    defaultValue: true,
    apply: { kind: 'redux-action', action: 'notificationSettings/setSoundOnlyWhenUnfocused' },
  },
  {
    path: 'notifications.volume',
    label: 'Notification volume',
    description: 'Notification sound volume from 0 to 1.',
    category: 'notifications',
    type: 'number',
    min: 0,
    max: 1,
    source: 'daemon-settings',
    storageKey: 'notifications.volume',
    defaultValue: 0.5,
    apply: { kind: 'redux-action', action: 'notificationSettings/setVolume' },
  },
  {
    path: 'mcp.enableUserServers',
    label: 'User MCP servers enabled',
    description: 'Whether custom user MCP servers from ~/.augment/settings.json are enabled.',
    category: 'mcp',
    type: 'boolean',
    source: 'daemon-settings',
    storageKey: 'mcp.enableUserServers',
    defaultValue: true,
    apply: { kind: 'daemon-settings-update', path: 'mcp.enableUserServers' },
  },
  {
    path: 'mcp.disabledServers',
    label: 'Disabled MCP servers',
    description: 'Global list of disabled MCP server names.',
    category: 'mcp',
    type: 'array',
    source: 'daemon-settings',
    storageKey: 'mcp.disabledServers',
    defaultValue: [],
    apply: { kind: 'daemon-settings-update', path: 'mcp.disabledServers' },
  },
  {
    path: 'mcp.servers',
    label: 'MCP servers',
    description: 'Configured MCP servers from ~/.augment/settings.json.',
    category: 'mcp',
    type: 'object',
    source: 'augment-settings',
    storageKey: 'mcpServers',
    defaultValue: {},
    sensitive: true,
    apply: { kind: 'user-mcp-settings', key: 'mcpServers' },
  },
  {
    path: 'quickActions.defaultModel',
    label: 'Legacy quick action model',
    description:
      'Legacy fallback model for quick actions without their own model. Settings does not show it; the first quick action edit there copies it into each action and clears it. Never applied to agent sessions.',
    category: 'agents',
    type: 'string',
    source: 'local-storage',
    storageKey: 'workspaces-background-agent-settings',
    valuePath: 'defaultModel',
    defaultValue: '',
    apply: { kind: 'redux-action', action: 'backgroundAgentSettings/setDefaultModel' },
  },
  {
    path: 'quickActions.typeOverrides',
    label: 'Quick action models',
    description:
      'Model per quick action (commit, pr). Empty falls back to quickActions.defaultModel, then the provider default.',
    category: 'agents',
    type: 'object',
    source: 'local-storage',
    storageKey: 'workspaces-background-agent-settings',
    valuePath: 'typeOverrides',
    defaultValue: { commit: '', pr: '', review: '', fast: '' },
    apply: { kind: 'redux-action', action: 'backgroundAgentSettings/setTypeOverride' },
  },
  {
    path: 'quickActions.defaultReasoningEffort',
    label: 'Default quick action effort',
    description: 'Reasoning effort for quick actions. Empty inherits the provider default.',
    category: 'agents',
    type: 'string',
    source: 'local-storage',
    storageKey: 'workspaces-background-agent-settings',
    valuePath: 'defaultReasoningEffort',
    defaultValue: '',
    apply: { kind: 'redux-action', action: 'backgroundAgentSettings/setDefaultReasoningEffort' },
  },
  {
    path: 'quickActions.typeReasoningEffortOverrides',
    label: 'Quick action effort overrides',
    description: 'Per-action reasoning effort, independent of the model override.',
    category: 'agents',
    type: 'object',
    source: 'local-storage',
    storageKey: 'workspaces-background-agent-settings',
    valuePath: 'typeReasoningEffortOverrides',
    defaultValue: {},
    apply: {
      kind: 'redux-action',
      action: 'backgroundAgentSettings/setTypeReasoningEffortOverrides',
    },
  },
  {
    path: 'quickActions.providerSettings',
    label: 'Per-provider quick action settings',
    description: 'Cached quick action settings by provider ID.',
    category: 'agents',
    type: 'object',
    source: 'local-storage',
    storageKey: 'workspaces-bg-agent-settings-per-provider',
    defaultValue: {},
    apply: { kind: 'read-only' },
  },
  {
    path: 'fonts.agent',
    label: 'Agent font',
    description: 'Font style for agent messages.',
    category: 'fonts',
    type: 'enum',
    enumValues: ['sans', 'monospace'],
    source: 'local-storage',
    storageKey: 'agent-font-settings',
    valuePath: 'fontStyle',
    defaultValue: 'sans',
    apply: { kind: 'redux-action', action: 'fontSettings/setAgentFontStyle' },
  },
  {
    path: 'fonts.notes',
    label: 'Notes font',
    description: 'Font style for notes.',
    category: 'fonts',
    type: 'enum',
    enumValues: ['sans', 'serif', 'monospace'],
    source: 'local-storage',
    storageKey: 'note-font-settings',
    valuePath: 'fontStyle',
    defaultValue: 'sans',
    apply: { kind: 'redux-action', action: 'fontSettings/setNoteFontStyle' },
  },
  {
    path: 'fonts.code',
    label: 'Code font',
    description: 'Font family for code editors.',
    category: 'fonts',
    type: 'string',
    source: 'local-storage',
    storageKey: 'code-font-settings',
    valuePath: 'fontFamily',
    defaultValue: 'system-default',
    apply: { kind: 'redux-action', action: 'fontSettings/setCodeFontFamily' },
  },
  {
    path: 'ui.editor',
    label: 'Editor view options',
    description: 'Code/diff editor wrapping, folding, side-by-side diff, and indicators.',
    category: 'per-feature',
    type: 'object',
    source: 'local-storage',
    storageKey: 'editor-settings',
    defaultValue: {
      lineWrapping: true,
      foldUnchanged: true,
      diffSideBySide: true,
      diffIndicators: true,
    },
    apply: { kind: 'redux-action', action: 'uiLayout/editorSettings' },
  },
  {
    path: 'ui.layout',
    label: 'Layout settings',
    description: 'Spaces sidebar width/collapse, tab pinning, and sidebar side.',
    category: 'per-feature',
    type: 'object',
    source: 'local-storage',
    storageKey: 'layout-settings',
    defaultValue: {
      spacesSidebarWidth: 200,
      spacesSidebarCollapsed: false,
      tabbedSidebarPinned: true,
      sidebarSide: 'left',
    },
    apply: { kind: 'redux-action', action: 'uiLayout/layoutSettings' },
  },
  {
    path: 'ui.workspaceLeftPanel.collapsed',
    label: 'Workspace left panel collapsed',
    description: 'Collapsed state for the workspace left panel.',
    category: 'per-feature',
    type: 'boolean',
    source: 'local-storage',
    storageKey: 'workspace-left-panel-collapsed',
    defaultValue: false,
    apply: { kind: 'redux-action', action: 'uiLayout/setCollapsed' },
  },
  {
    path: 'ui.workspaceLeftPanel.widthPercent',
    label: 'Workspace left panel width',
    description: 'Persisted workspace left panel width as a percent of window width.',
    category: 'per-feature',
    type: 'number',
    source: 'local-storage',
    storageKey: 'workspace-left-panel-width',
    defaultValue: null,
    apply: { kind: 'read-only' },
  },
  {
    path: 'ui.workspaceLeftPanel.expandedWidthPercent',
    label: 'Workspace left panel expanded width',
    description: 'Persisted expanded workspace left panel width as a percent of window width.',
    category: 'per-feature',
    type: 'number',
    source: 'local-storage',
    storageKey: 'workspace-left-panel-expanded-width',
    defaultValue: null,
    apply: { kind: 'read-only' },
  },
  {
    path: 'ui.bottomDock',
    label: 'Bottom dock settings',
    description: 'Bottom dock view mode, terminal selection, and height.',
    category: 'per-feature',
    type: 'object',
    source: 'local-storage',
    storageKey: 'bottom-dock-state',
    defaultValue: { viewMode: 'agents', activeTerminalId: null, height: 400 },
    apply: { kind: 'read-only' },
  },
  {
    path: 'ui.workspaceSidebarPanels',
    label: 'Workspace sidebar panels',
    description: 'Collapsed and height settings for workspace sidebar panels.',
    category: 'per-feature',
    type: 'object',
    source: 'local-storage',
    storageKey: 'vscode-resizable-panels',
    defaultValue: { collapsed: {}, heights: {} },
    apply: { kind: 'read-only' },
  },
  {
    path: 'openIn.defaultAction',
    label: 'Open In default action',
    description: 'Default action for Open In controls.',
    category: 'per-feature',
    type: 'string',
    source: 'local-storage',
    storageKey: 'open-combo-button-last-action',
    defaultValue: 'vscode',
    apply: { kind: 'redux-action', action: 'externalEditors/setOpenAction' },
  },
  {
    path: 'openIn.editorOrder',
    label: 'Open In editor order',
    description: 'Preferred order for editors shown in Open In controls.',
    category: 'per-feature',
    type: 'array',
    source: 'local-storage',
    storageKey: 'settings:openInEditorsOrder',
    defaultValue: [],
    apply: { kind: 'local-storage-set', key: 'settings:openInEditorsOrder' },
  },
  {
    path: 'githubLinks.defaultAction',
    label: 'GitHub link default action',
    description: 'Default action for plain clicks on GitHub issue and pull request links.',
    category: 'per-feature',
    type: 'enum',
    enumValues: GITHUB_LINK_DEFAULT_ACTIONS,
    enumLabels: {
      'show-choices': 'Show choices',
      'open-in-browser': 'Open in browser',
      'open-in-app': 'Open in app',
      'copy-link': 'Copy link',
      'start-workspace': 'Start workspace',
    },
    source: 'local-storage',
    storageKey: 'github-links:defaultAction',
    defaultValue: 'show-choices',
    apply: { kind: 'redux-action', action: 'userPreferences/setGithubLinkDefaultAction' },
  },
  {
    path: 'linearLinks.defaultAction',
    label: 'Linear link default action',
    description: 'Default action for plain clicks on Linear issue links.',
    category: 'per-feature',
    type: 'enum',
    enumValues: LINEAR_LINK_DEFAULT_ACTIONS,
    enumLabels: {
      'show-choices': 'Show choices',
      'open-in-browser': 'Open in browser',
      'open-in-app': 'Open in app',
      'copy-link': 'Copy link',
      'start-workspace': 'Start workspace',
    },
    source: 'local-storage',
    storageKey: 'linear-links:defaultAction',
    defaultValue: 'show-choices',
    apply: { kind: 'redux-action', action: 'userPreferences/setLinearLinkDefaultAction' },
  },
  {
    path: 'terminalLinks.defaultAction',
    label: 'Terminal link default action',
    description:
      'Default action for plain clicks on web links in terminals. Right-click always shows choices.',
    category: 'per-feature',
    type: 'enum',
    enumValues: TERMINAL_LINK_DEFAULT_ACTIONS,
    enumLabels: {
      'show-choices': 'Show choices',
      'open-in-browser': 'Open in browser',
      'open-in-app': 'Open in app',
      'copy-link': 'Copy link',
    },
    source: 'local-storage',
    storageKey: 'terminal-links:defaultAction',
    defaultValue: 'open-in-browser',
    apply: { kind: 'redux-action', action: 'userPreferences/setTerminalLinkDefaultAction' },
  },
  {
    path: 'openIn.hiddenEditors',
    label: 'Hidden Open In editors',
    description: 'Editor IDs hidden from Open In menus.',
    category: 'per-feature',
    type: 'array',
    source: 'local-storage',
    storageKey: 'legacy-settings:hiddenOpenInEditors',
    defaultValue: [],
    apply: { kind: 'local-storage-set', key: 'legacy-settings:hiddenOpenInEditors' },
  },
  {
    path: 'rtk.enabled',
    label: 'RTK enabled',
    description: 'Whether RTK helper behavior is enabled.',
    category: 'per-feature',
    type: 'boolean',
    source: 'daemon-settings',
    storageKey: 'rtk.enabled',
    defaultValue: false,
    apply: { kind: 'daemon-settings-update', path: 'rtk.enabled' },
  },
  {
    path: 'linear.issueFilter',
    label: 'Linear issue filter',
    description: 'Saved Linear issue filter used by integrations.',
    category: 'accounts',
    type: 'object',
    source: 'local-storage',
    storageKey: 'legacy-settings:linearIssueFilter',
    defaultValue: null,
    apply: { kind: 'local-storage-set', key: 'legacy-settings:linearIssueFilter' },
  },
  {
    path: 'accounts.sentry',
    label: 'Sentry account',
    description: 'Persisted Sentry account status. API tokens are never exposed.',
    category: 'accounts',
    type: 'status',
    source: 'daemon-settings',
    storageKey: 'accounts.sentry',
    defaultValue: null,
    sensitive: true,
    apply: { kind: 'read-only' },
  },
  {
    path: 'activityLog.presets',
    label: 'Activity log presets',
    description: 'Saved activity log filter presets.',
    category: 'per-feature',
    type: 'array',
    source: 'local-storage',
    storageKey: 'activityLogPresets',
    defaultValue: [],
    apply: { kind: 'read-only' },
  },
  {
    path: 'keybindings.shortcuts',
    label: 'Keyboard shortcuts',
    description: 'Built-in keyboard shortcut catalog. Custom keybindings are not persisted yet.',
    category: 'keybindings',
    type: 'readonly',
    source: 'static',
    defaultValue: 'Built-in shortcuts are available in the shortcuts cheat sheet.',
    apply: { kind: 'read-only' },
  },
] as const;

/** @internal Test seam: scripts/check-labs-settings-toggles.test.ts compares its parse with this list. */
export function listAppSettingDefinitions(): readonly AppSettingDefinition[] {
  return APP_SETTING_DEFINITIONS;
}

export function findAppSettingDefinition(path: string): AppSettingDefinition | undefined {
  return APP_SETTING_DEFINITIONS.find((definition) => definition.path === path);
}
