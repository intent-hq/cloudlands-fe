import { appClient } from '$lib/client';
import { store as appStore } from '$store/renderer/store';
import {
  permuteBaseProfiles,
  type EnvEntryRead,
  type EnvEntryWrite,
  type ProviderDefaultConfig,
  type ProviderProfile,
  type ProviderProfileFieldError,
} from '$shared/provider-profiles';
import { providerCatalogLoaded } from '$store/renderer/slices/provider-catalog/provider-catalog-slice';
import { selectProviderCatalogEntries } from '$store/renderer/slices/provider-catalog/provider-catalog-selectors';
import { selectProviderProfilesRevision } from '$store/renderer/slices/provider-settings/provider-settings-selectors';
import {
  providerProfilesLoaded,
  providerSettingsSessionOpened,
} from '$store/renderer/slices/provider-settings/provider-settings-slice';
import { connectionStatusChanged } from '$store/renderer/slices/daemon-health/daemon-health-slice';
import { selectDaemonTransport } from '$store/renderer/slices/daemon-health/daemon-health-selectors';
import { providerProfilesSaga } from '$store/renderer/slices/provider-settings/sagas/provider-profiles-saga';

const RESERVED = new Set(['PATH', 'CODEX_PATH', 'CLAUDE_CODE_EXECUTABLE', 'CODEX_CONFIG', 'HOME']);

function maskEnv(env: EnvEntryWrite[], previous: EnvEntryRead[] = []): EnvEntryRead[] {
  return env.map((entry) => {
    if (entry.kind === 'keep') return previous.find((saved) => saved.key === entry.key)!;
    if (entry.kind === 'unset') return { key: entry.key, kind: 'unset' };
    return { key: entry.key, kind: 'set', value: entry.value === '' ? '' : '********' };
  });
}

function validate(name: string, env: EnvEntryWrite[], others: ProviderProfile[]) {
  const fieldErrors: ProviderProfileFieldError[] = [];
  const trimmed = name.trim();
  if (!trimmed) fieldErrors.push({ field: 'name', code: 'name-blank', message: 'blank' });
  if (trimmed.toLowerCase() === 'default')
    fieldErrors.push({ field: 'name', code: 'name-reserved', message: 'reserved' });
  if (others.some((profile) => profile.name.toLowerCase() === trimmed.toLowerCase()))
    fieldErrors.push({ field: 'name', code: 'name-duplicate', message: 'duplicate' });
  env.forEach((entry, index) => {
    if (RESERVED.has(entry.key.toUpperCase()))
      fieldErrors.push({
        field: `env[${index}].key`,
        code: 'env-key-reserved',
        message: `${entry.key} is managed by Intent at launch and can't be overridden.`,
      });
    else if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(entry.key))
      fieldErrors.push({ field: `env[${index}].key`, code: 'env-key-invalid', message: 'invalid' });
  });
  if (fieldErrors.length > 0)
    throw Object.assign(new Error('invalid'), {
      rpcCode: -32602,
      data: { code: 'invalid-params', fieldErrors },
    });
}

const previewProfiles: ProviderProfile[] = [
  {
    id: 'pwork00000001',
    providerRef: 'codex@pwork00000001',
    baseProviderId: 'codex',
    name: 'Work',
    env: [
      { key: 'CODEX_HOME', kind: 'set', value: '********' },
      { key: 'OPENAI_API_KEY', kind: 'unset' },
    ],
    settingsFingerprint: 'fp-work',
    createdAt: '2026-10-17T10:00:00Z',
    updatedAt: '2026-10-17T10:00:00Z',
  },
  {
    id: 'ppersonal0001',
    providerRef: 'codex@ppersonal0001',
    baseProviderId: 'codex',
    name: 'Personal',
    env: [{ key: 'CODEX_HOME', kind: 'set', value: '********' }],
    settingsFingerprint: 'fp-personal',
    createdAt: '2026-10-17T10:05:00Z',
    updatedAt: '2026-10-17T10:05:00Z',
  },
  {
    id: 'pproxy0000001',
    providerRef: 'claude-code@pproxy0000001',
    baseProviderId: 'claude-code',
    name: 'Proxy',
    env: [
      { key: 'ANTHROPIC_BASE_URL', kind: 'set', value: '********' },
      { key: 'ANTHROPIC_API_KEY', kind: 'set', value: '' },
    ],
    settingsFingerprint: 'fp-proxy',
    createdAt: '2026-10-17T10:10:00Z',
    updatedAt: '2026-10-17T10:10:00Z',
  },
];

/** Extra row for the backups preview: a second Claude Code account marked backup. */
const backupPreviewProfiles: ProviderProfile[] = [
  {
    id: 'pspare0000001',
    providerRef: 'claude-code@pspare0000001',
    baseProviderId: 'claude-code',
    name: 'Spare account',
    env: [{ key: 'CLAUDE_CONFIG_DIR', kind: 'set', value: '********' }],
    settingsFingerprint: 'fp-spare',
    createdAt: '2026-10-17T10:15:00Z',
    updatedAt: '2026-10-17T10:15:00Z',
  },
];
const BACKUP_PROFILE_IDS = new Set(['ppersonal0001', 'pspare0000001']);

/** A remote-choice read: account folders and empty envs can't be marked; the rest follow `marked`. */
function remoteRead<
  T extends {
    env: EnvEntryRead[];
    remoteCompatible?: boolean;
    remoteIncompatibility?: { reason: string; keys: string[] };
  },
>(saved: T, marked: boolean): T {
  const config: T = { ...saved };
  delete config.remoteIncompatibility;
  const folders = config.env
    .filter((entry) => entry.kind === 'set' && /^(CLAUDE_CONFIG_DIR|CODEX_HOME)$/i.test(entry.key))
    .map((entry) => entry.key);
  if (folders.length > 0)
    return {
      ...config,
      remoteCompatible: false,
      remoteIncompatibility: { reason: 'account-folder', keys: folders },
    };
  if (!config.env.some((entry) => entry.kind === 'set'))
    return {
      ...config,
      remoteCompatible: false,
      remoteIncompatibility: { reason: 'no-env', keys: [] },
    };
  if (marked) return { ...config, remoteCompatible: true };
  return {
    ...config,
    remoteCompatible: false,
    remoteIncompatibility: { reason: 'not-marked', keys: [] },
  };
}

const PREVIEW_AUTH: Record<string, boolean | undefined> = {
  'codex@pwork00000001': true,
  'codex@ppersonal0001': false,
};

/**
 * Run the production profiles saga against an isolated in-memory daemon:
 * masked reads, documented validation codes, and activation summaries.
 * `withBackups` adds a second Claude Code account and marks backup profiles;
 * `defaultNames` renames base providers' Default configurations. `remote`
 * makes the daemon store the remote choice: the listed profiles and base
 * providers' Defaults are marked; `withoutProfiles` leaves only the Defaults.
 */
export function setupProviderProfilesPreview({
  appOwned = true,
  runningProcesses = 1,
  withBackups = false,
  defaultNames = {},
  remote,
  withoutProfiles = false,
}: {
  appOwned?: boolean;
  runningProcesses?: number;
  withBackups?: boolean;
  defaultNames?: Record<string, string>;
  remote?: { markedProfileIds: string[]; markedDefaults: string[] };
  withoutProfiles?: boolean;
} = {}) {
  const providers = appClient.providers;
  const original = {
    listProfiles: providers.listProfiles,
    createProfile: providers.createProfile,
    updateProfile: providers.updateProfile,
    deleteProfile: providers.deleteProfile,
    reorderProfiles: providers.reorderProfiles,
    updateDefault: providers.updateDefault,
  };
  const catalog = selectProviderCatalogEntries.select(appStore.state);
  const transport = selectDaemonTransport.select(appStore.state);
  let profiles: ProviderProfile[] = withBackups
    ? [...previewProfiles, ...backupPreviewProfiles].map((profile) => ({
        ...profile,
        backup: BACKUP_PROFILE_IDS.has(profile.id),
      }))
    : previewProfiles.map((profile) => ({ ...profile, backup: false }));
  if (withoutProfiles) profiles = [];
  if (remote)
    profiles = profiles.map((profile) =>
      remoteRead(profile, remote.markedProfileIds.includes(profile.id)),
    );
  // Results older than the shown list are ignored, so continue from it.
  let revision = selectProviderProfilesRevision.select(appStore.state) + 1;

  let defaults: ProviderDefaultConfig[] = ['codex', 'claude-code'].map((baseProviderId) => {
    const marked = remote?.markedDefaults.includes(baseProviderId) === true;
    const env: EnvEntryRead[] = marked
      ? [
          {
            key: baseProviderId === 'codex' ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY',
            kind: 'set',
            value: '********',
          },
        ]
      : [];
    const base: ProviderDefaultConfig = {
      baseProviderId,
      providerRef: baseProviderId,
      name: defaultNames[baseProviderId] ?? 'Default',
      env,
    };
    if (!remote) return base;
    const evaluated = remoteRead(base, marked);
    return {
      ...evaluated,
      remoteLaunch: evaluated.remoteCompatible ? 'send' : 'machine-sign-in',
    };
  });

  providers.listProfiles = async () => ({ profiles, revision, defaults });
  providers.updateDefault = async ({ baseProviderId, name, env, remoteCompatible }) => {
    const current = defaults.find((d) => d.baseProviderId === baseProviderId)!;
    let defaultConfig: ProviderDefaultConfig = {
      ...current,
      name: name === undefined ? current.name : name.trim() || 'Default',
      env: env ? maskEnv(env, current.env) : current.env,
    };
    if (remote) {
      const nextMarked = remoteCompatible ?? defaultConfig.remoteCompatible === true;
      const evaluated = remoteRead(defaultConfig, nextMarked);
      defaultConfig = {
        ...evaluated,
        remoteLaunch: evaluated.remoteCompatible ? 'send' : 'machine-sign-in',
      };
    }
    defaults = defaults.map((d) => (d.baseProviderId === baseProviderId ? defaultConfig : d));
    return {
      defaultConfig,
      revision: ++revision,
      activation: { envChanged: false, runningProcesses: 0 },
    };
  };
  providers.createProfile = async ({
    baseProviderId,
    name,
    env = [],
    backup,
    remoteCompatible,
  }) => {
    validate(
      name,
      env,
      profiles.filter((profile) => profile.baseProviderId === baseProviderId),
    );
    const id = `pnew${String(++revision).padStart(9, '0')}`;
    const profile: ProviderProfile = {
      id,
      providerRef: `${baseProviderId}@${id}`,
      baseProviderId,
      name: name.trim(),
      env: maskEnv(env),
      settingsFingerprint: `fp-${id}`,
      createdAt: '2026-10-17T11:00:00Z',
      updatedAt: '2026-10-17T11:00:00Z',
      backup: backup === true,
      ...(remote ? remoteRead({ env: maskEnv(env) }, remoteCompatible === true) : {}),
    };
    profiles = [...profiles, profile];
    return { profile, revision };
  };
  providers.updateProfile = async ({ profileId, name, env, backup, remoteCompatible }) => {
    const current = profiles.find((profile) => profile.id === profileId);
    if (!current)
      throw Object.assign(new Error('not found'), { rpcCode: -32602, data: { code: 'not-found' } });
    validate(
      name ?? current.name,
      env ?? [],
      profiles.filter((p) => p.baseProviderId === current.baseProviderId && p.id !== profileId),
    );
    const envChanged = env !== undefined && env.some((entry) => entry.kind !== 'keep');
    let profile: ProviderProfile = {
      ...current,
      name: (name ?? current.name).trim(),
      env: env ? maskEnv(env, current.env) : current.env,
      settingsFingerprint: envChanged
        ? `${current.settingsFingerprint}+`
        : current.settingsFingerprint,
      ...(backup !== undefined ? { backup } : {}),
    };
    if (remote && remoteCompatible !== undefined) profile = remoteRead(profile, remoteCompatible);
    profiles = profiles.map((p) => (p.id === profileId ? profile : p));
    return {
      profile,
      revision: ++revision,
      activation: { envChanged, runningProcesses: envChanged ? runningProcesses : 0 },
    };
  };
  providers.deleteProfile = async (profileId) => {
    profiles = profiles.filter((profile) => profile.id !== profileId);
    return { profileId, revision: ++revision };
  };
  providers.reorderProfiles = async ({ baseProviderId, profileIds }) => {
    const next = permuteBaseProfiles(profiles, baseProviderId, profileIds);
    if (!next)
      throw Object.assign(new Error('invalid'), {
        rpcCode: -32602,
        data: {
          code: 'invalid-params',
          fieldErrors: [{ field: 'profileIds', code: 'profile-order-incomplete', message: 'x' }],
        },
      });
    profiles = next;
    return {
      profiles: profiles.filter((profile) => profile.baseProviderId === baseProviderId),
      revision: ++revision,
    };
  };

  appStore.dispatch(
    providerCatalogLoaded({
      providers: catalog.map((entry) => ({
        ...entry,
        supportsProfiles: ['codex', 'claude-code', 'grok', 'auggie', 'cursor', 'droid'].includes(
          entry.id,
        ),
      })),
    }),
  );
  appStore.dispatch(
    connectionStatusChanged('connected', {
      mode: appOwned ? 'sidecar-uds' : 'external-ws',
      target: 'preview',
    }),
  );
  appStore.dispatch(providerSettingsSessionOpened('profiles-preview'));
  appStore.dispatch(providerProfilesLoaded(profiles, revision, defaults));
  const stop = appStore.runSaga(function* previewProfilesSaga() {
    yield* providerProfilesSaga({
      authStatus: async (providerRef: string) => ({
        authenticated: PREVIEW_AUTH[providerRef],
      }),
    });
  });
  return () => {
    stop();
    Object.assign(providers, original);
    appStore.dispatch(providerCatalogLoaded({ providers: catalog }));
    appStore.dispatch(providerProfilesLoaded([], revision + 1));
    if (transport) appStore.dispatch(connectionStatusChanged('connected', transport));
  };
}
