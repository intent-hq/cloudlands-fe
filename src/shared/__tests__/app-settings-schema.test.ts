import { describe, expect, it } from 'vitest';
import {
  findAppSettingDefinition,
  formatSettingValue,
  type AppSettingDefinition,
} from '../app-settings-schema';
import { THEME_PRESET_IDS, THEME_PRESET_MANIFEST } from '../theme-presets-manifest';
import { UPDATE_CHANNELS } from '../../features/auto-update/types';

describe('app settings schema', () => {
  it('has no GitLab Labs preference: GitLab is always on', () => {
    expect(findAppSettingDefinition('labs.gitlab')).toBeUndefined();
  });

  it('has no provider profiles Labs preference: profiles are always on', () => {
    expect(findAppSettingDefinition('labs.providerProfiles')).toBeUndefined();
  });

  it('has no remote agents Labs preference: remote agents are always on', () => {
    expect(findAppSettingDefinition('labs.remoteAgents')).toBeUndefined();
  });

  it('exposes plain-folder workspaces as a local, default-off Labs preference', () => {
    expect(findAppSettingDefinition('labs.plainFolderWorkspaces')).toMatchObject({
      category: 'labs',
      type: 'boolean',
      source: 'local-storage',
      storageKey: 'labs:plainFolderWorkspacesEnabled',
      defaultValue: false,
      apply: {
        kind: 'redux-action',
        action: 'userPreferences/setLabsPlainFolderWorkspacesEnabled',
      },
    });
  });

  it('defines the persisted Open In editor order setting', () => {
    expect(findAppSettingDefinition('openIn.editorOrder')).toMatchObject({
      type: 'array',
      source: 'local-storage',
      storageKey: 'settings:openInEditorsOrder',
      defaultValue: [],
      apply: { kind: 'local-storage-set', key: 'settings:openInEditorsOrder' },
    });
  });

  it('defines the persisted GitHub link default action choices', () => {
    expect(findAppSettingDefinition('githubLinks.defaultAction')).toMatchObject({
      type: 'enum',
      source: 'local-storage',
      storageKey: 'github-links:defaultAction',
      defaultValue: 'show-choices',
      enumValues: [
        'show-choices',
        'open-in-browser',
        'open-in-app',
        'copy-link',
        'start-workspace',
      ],
      apply: { kind: 'redux-action', action: 'userPreferences/setGithubLinkDefaultAction' },
    });
  });

  it('defines the persisted Linear link default action choices', () => {
    expect(findAppSettingDefinition('linearLinks.defaultAction')).toMatchObject({
      type: 'enum',
      source: 'local-storage',
      storageKey: 'linear-links:defaultAction',
      defaultValue: 'show-choices',
      enumValues: [
        'show-choices',
        'open-in-browser',
        'open-in-app',
        'copy-link',
        'start-workspace',
      ],
      apply: { kind: 'redux-action', action: 'userPreferences/setLinearLinkDefaultAction' },
    });
  });

  it('derives the update channel choices from UPDATE_CHANNELS (including disabled)', () => {
    const definition = findAppSettingDefinition('preferences.updateChannel');

    expect(definition?.type).toBe('enum');
    // Derived, not a parallel hardcoded list: every channel the service
    // accepts — including 'disabled' — is offered and carries a label.
    expect(definition?.enumValues).toEqual(UPDATE_CHANNELS);
    for (const channel of UPDATE_CHANNELS) {
      expect(definition?.enumLabels?.[channel]).toBeTruthy();
    }
    expect(definition?.enumLabels?.disabled).toBe('Disabled');
    expect(definition?.description).toContain('disabled');
  });

  it('defines persisted appearance preferences that default to enabled', () => {
    expect(findAppSettingDefinition('appearance.chatAurora')).toMatchObject({
      category: 'theme',
      type: 'boolean',
      source: 'local-storage',
      storageKey: 'chat:auroraEnabled',
      defaultValue: true,
      apply: { kind: 'redux-action', action: 'userPreferences/setChatAuroraEnabled' },
    });
    expect(findAppSettingDefinition('appearance.shellTransparency')).toMatchObject({
      category: 'theme',
      type: 'boolean',
      source: 'local-storage',
      storageKey: 'appearance:shellTransparencyEnabled',
      defaultValue: true,
      apply: { kind: 'redux-action', action: 'userPreferences/setShellTransparencyEnabled' },
    });
    expect(findAppSettingDefinition('appearance.reduceMotionOnBattery')).toMatchObject({
      category: 'theme',
      type: 'boolean',
      source: 'local-storage',
      storageKey: 'appearance:reduceMotionOnBattery',
      defaultValue: false,
      apply: { kind: 'redux-action', action: 'userPreferences/setReduceMotionOnBattery' },
    });
  });

  it('does not expose the retired Multiplayer toggle: Multiplayer is always on', () => {
    expect(findAppSettingDefinition('labs.multiplayer')).toBeUndefined();
  });

  it('exposes theme preset IDs as enum values', () => {
    const definition = findAppSettingDefinition('theme.activePresetId');

    expect(definition).toBeDefined();
    expect(definition?.type).toBe('enum');
    expect(definition?.defaultValue).toBeNull();
    expect(definition?.nullable).toBe(true);
    expect(definition?.nullLabel).toBe('Default');
    expect(definition?.enumValues).toEqual(THEME_PRESET_IDS);
  });

  it('describes available theme presets from the manifest', () => {
    const definition = findAppSettingDefinition('theme.activePresetId');

    for (const { id, label } of THEME_PRESET_MANIFEST) {
      expect(definition?.description).toContain(`${label} (${id})`);
    }
  });

  it('formats enum values with human-readable labels', () => {
    const definition = findAppSettingDefinition('theme.activePresetId');

    expect(formatSettingValue(definition as AppSettingDefinition, 'dracula')).toBe('Dracula');
    expect(formatSettingValue(definition as AppSettingDefinition, 'custom-id')).toBe('custom-id');
  });

  it('formats nullable empty values with the configured null label', () => {
    const definition = findAppSettingDefinition('theme.activePresetId');

    expect(formatSettingValue(definition as AppSettingDefinition, null)).toBe('Default');
  });

  it('formats non-nullable empty values with the default empty label', () => {
    const definition = findAppSettingDefinition('theme.preference');

    expect(formatSettingValue(definition as AppSettingDefinition, null)).toBe('(none)');
  });

  it('formats booleans, empty values, primitives, and object fallbacks', () => {
    const booleanDefinition = findAppSettingDefinition(
      'workspace.autoCommit',
    ) as AppSettingDefinition;
    const stringDefinition = findAppSettingDefinition('model.default') as AppSettingDefinition;
    const objectDefinition = findAppSettingDefinition('ui.layout') as AppSettingDefinition;

    expect(formatSettingValue(booleanDefinition, true)).toBe('On');
    expect(formatSettingValue(booleanDefinition, false)).toBe('Off');
    expect(formatSettingValue(stringDefinition, null)).toBe('(none)');
    expect(formatSettingValue(stringDefinition, '')).toBe('(none)');
    expect(formatSettingValue(stringDefinition, 'sonnet')).toBe('sonnet');
    expect(formatSettingValue(stringDefinition, 42)).toBe('42');
    expect(formatSettingValue(objectDefinition, { sidebarSide: 'left' })).toBe(
      '{"sidebarSide":"left"}',
    );
  });

  it('defines the archive settings as daemon-backed day counts', () => {
    expect(findAppSettingDefinition('workspace.autoArchiveIdleAfterDays')).toMatchObject({
      type: 'number',
      min: 0,
      source: 'daemon-settings',
      defaultValue: 0,
      apply: { kind: 'daemon-settings-update', path: 'workspace.autoArchiveIdleAfterDays' },
    });
    const purge = findAppSettingDefinition('workspace.purgeArchivedAfterDays');
    expect(purge).toMatchObject({
      type: 'number',
      min: 1,
      source: 'daemon-settings',
      defaultValue: null,
      nullable: true,
      nullLabel: 'Off',
      apply: { kind: 'daemon-settings-update', path: 'workspace.purgeArchivedAfterDays' },
    });
    expect(purge?.sensitive).toBeUndefined();
  });

  it('normalizes stringified daemon preview values for number settings', () => {
    const purge = findAppSettingDefinition(
      'workspace.purgeArchivedAfterDays',
    ) as AppSettingDefinition;
    const autoArchive = findAppSettingDefinition(
      'workspace.autoArchiveIdleAfterDays',
    ) as AppSettingDefinition;
    const stringDefinition = findAppSettingDefinition('model.default') as AppSettingDefinition;

    expect(formatSettingValue(purge, '14.0')).toBe('14');
    expect(formatSettingValue(purge, 'null')).toBe('Off');
    expect(formatSettingValue(purge, null)).toBe('Off');
    expect(formatSettingValue(autoArchive, '0')).toBe('0');
    expect(formatSettingValue(autoArchive, 'null')).toBe('null');
    expect(formatSettingValue(stringDefinition, '14.0')).toBe('14.0');
  });
});
