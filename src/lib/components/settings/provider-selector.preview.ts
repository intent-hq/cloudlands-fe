// Success actions restore visible values; loaded/check flags and epochs may remain.
// Newly introduced availability keys settle to unavailable because no remove action exists.
import { setupProviderFastModePreview } from '../../../test/provider-fast-mode-preview';
import { setupProviderProfilesPreview } from '../../../test/provider-profiles-preview';
import { setupRemoteReadyPreview } from '../../../test/remote-ready-preview';
import type { ComponentProps } from 'svelte';
import { definePreview } from '$lib/component-catalog/preview-definition';
import { store as appStore } from '$store/renderer/store';
import { setupProviderSelectorPreviewHandlers } from '../../../test/catalog-preview-ipc';
import type {
  ProviderAvailabilityResult,
  ProviderStatus,
} from '$shared/types/provider-availability';
import { m } from '$shared/paraglide/messages.js';
import { hydrateDefaultProvider } from '$store/renderer/slices/model/model-slice';
import {
  selectEffectiveDefaultProviderId,
  selectProviderCatalogEntries,
} from '$store/renderer/slices/provider-catalog/provider-catalog-selectors';
import { providerCatalogLoaded } from '$store/renderer/slices/provider-catalog/provider-catalog-slice';
import {
  selectProviderStatusMap,
  selectProviderLoadingMap,
} from '$store/renderer/slices/agent-availability/agent-availability-selectors';
import {
  checkSingleProviderSuccess,
  checkAllProvidersComplete,
  setAllProvidersLoading,
} from '$store/renderer/slices/agent-availability/agent-availability-slice';
import { selectSavedEnabledProviders } from '$store/renderer/slices/provider-settings/provider-settings-selectors';
import { setHostEnabledProviders } from '../../../test/fixtures/host-enabled-providers';
import {
  loadEnabledProvidersFromStorage,
  providerOrderSupportReceived,
} from '$store/renderer/slices/provider-settings/provider-settings-slice';
import ProviderSelector from './ProviderSelector.svelte';
import { getItems } from '@themislib/themis/utils/collections/collection-utils';
import { setFileSpecialists } from '$store/renderer/slices/specialists/specialists-slice';
import {
  MOCK_CURSOR_PROVIDER,
  MOCK_DSH_PROVIDER,
} from '../../../test/fixtures/provider-catalog.fixture';
import { admitLegacyPrincipal } from '../../../test/fixtures/principal-state';

export const previewProviders = [
  {
    id: 'codex',
    supportsFastMode: true,
    displayName: 'Codex',
    shortName: 'Codex',
    command: 'codex',
    canBeDisabled: true,
    visible: true,
  },
  {
    id: 'claude-code',
    supportsFastMode: true,
    displayName: 'Claude Code',
    shortName: 'Claude',
    command: 'claude',
    canBeDisabled: true,
    visible: true,
  },
  {
    id: 'opencode',
    displayName: 'OpenCode',
    shortName: 'OpenCode',
    command: 'opencode',
    canBeDisabled: true,
    visible: true,
  },
];

/** Raw daemon `--version` lines; the row shows only the version number. */
const PREVIEW_CLI_VERSIONS: Record<string, string> = {
  codex: 'codex-cli 0.165.0',
  'claude-code': '2.1.303 (Claude Code)',
  opencode: '1.18.18',
};

export function setupPreviewProviders() {
  // The host's list decides what is on (PROTOCOL §5.12); binding it first may
  // reset the slices seeded below.
  const hostEnabled = appStore.state.hostExecution.enabledProviderIds ?? null;
  setHostEnabledProviders(['codex', 'claude-code']);
  const defaultProvider = selectEffectiveDefaultProviderId.select(appStore.state);
  const catalog = selectProviderCatalogEntries.select(appStore.state);
  const statuses = selectProviderStatusMap.select(appStore.state);
  const loading = selectProviderLoadingMap.select(appStore.state);
  const saved = selectSavedEnabledProviders.select(appStore.state);
  const providerOrderSupported = appStore.state.providerSettings.providerOrder.supported;
  appStore.dispatch(providerCatalogLoaded({ providers: previewProviders }));
  appStore.dispatch(hydrateDefaultProvider('codex'));
  appStore.dispatch(
    loadEnabledProvidersFromStorage({ codex: true, 'claude-code': true, opencode: false }),
  );
  appStore.dispatch(providerOrderSupportReceived(true));
  for (const { id } of previewProviders) {
    appStore.dispatch(
      checkSingleProviderSuccess(id, {
        available: id !== 'opencode',
        authenticated: id !== 'opencode',
        version: PREVIEW_CLI_VERSIONS[id],
      }),
    );
  }
  appStore.dispatch(checkAllProvidersComplete());
  return () => {
    appStore.dispatch(providerCatalogLoaded({ providers: catalog }));
    appStore.dispatch(hydrateDefaultProvider(defaultProvider));
    appStore.dispatch(loadEnabledProvidersFromStorage(saved));
    appStore.dispatch(providerOrderSupportReceived(providerOrderSupported));
    setHostEnabledProviders(hostEnabled);
    for (const { id } of previewProviders) {
      appStore.dispatch(checkSingleProviderSuccess(id, statuses[id] ?? { available: false }));
    }
    appStore.dispatch(setAllProvidersLoading(loading));
  };
}

function setupProviderSelector() {
  const restoreProviders = setupPreviewProviders();
  const unavailable = { available: false };
  const availability: ProviderAvailabilityResult = {
    hasAnyProvider: true,
    hiddenProviders: [],
    providers: {
      codex: { available: true, authenticated: true },
      claudeCode: { available: true, authenticated: true },
      auggie: unavailable,
      cortex: unavailable,
      mock: unavailable,
      opencode: unavailable,
      pi: unavailable,
      droid: unavailable,
      grok: unavailable,
      unsloth: unavailable,
    },
  };
  const restoreHandlers = setupProviderSelectorPreviewHandlers(availability);
  return () => {
    restoreHandlers();
    restoreProviders();
  };
}

export function setupProviderDisablePreview(
  status: 'signed-out' | 'pending' | 'unavailable' = 'signed-out',
  auggieEnabled = true,
) {
  const restoreProviders = setupProviderSelector();
  const specialists = getItems(appStore.state.specialists.fileSpecialists);
  const auggie = {
    id: 'auggie',
    displayName: 'Augment Auggie',
    shortName: 'Auggie',
    command: 'auggie',
    canBeDisabled: true,
    visible: true,
    loginCommandHint: 'auggie login',
    loginDocsUrl: 'https://docs.augmentcode.com/cli/overview',
  };
  appStore.dispatch(providerCatalogLoaded({ providers: [...previewProviders, auggie] }));
  appStore.dispatch(
    loadEnabledProvidersFromStorage({ codex: true, 'claude-code': true, auggie: auggieEnabled }),
  );
  setHostEnabledProviders(['codex', 'claude-code', ...(auggieEnabled ? ['auggie'] : [])]);
  if (status !== 'pending')
    appStore.dispatch(
      checkSingleProviderSuccess('auggie', {
        available: status !== 'unavailable',
        authenticated: false,
      }),
    );
  appStore.dispatch(
    setFileSpecialists([
      {
        id: 'pinned-provider',
        name: 'Pinned specialist',
        description: '',
        codingAgent: 'auggie',
        model: '',
        behaviorPrompt: '',
        filePath: '/fixture/specialists/pinned.md',
        source: 'user',
      },
    ]),
  );
  return () => {
    appStore.dispatch(setFileSpecialists(specialists));
    restoreProviders();
  };
}

const CURSOR_PREVIEW_VERSION = '2026.11.05-86047df';
const GROK_HOST_REASON =
  'cursor-agent runs the Grok agent host (grok-agent 1.4.2), not the Cursor CLI. Run "cursor-agent update --channel cursor" to switch back, or set providers.paths.cursor to the Cursor install under ~/.local/share/cursor-agent/versions/.';

/** cursor-agent on the Grok agent host, as the provider status seeder maps it. */
export const CURSOR_UNSUPPORTED_PREVIEW_STATUS: ProviderStatus = {
  available: false,
  version: 'grok-agent 1.4.2',
  unavailableReason: GROK_HOST_REASON,
  warning: m.settings_providers_cursorUnsupported_warning({ reason: GROK_HOST_REASON }),
};

/** Mocked Cursor status, shaped like the provider status seeder's discovery mapping. */
function cursorPreviewStatus(
  status: 'signed-in' | 'signed-out' | 'not-installed' | 'unsupported',
): ProviderStatus {
  switch (status) {
    case 'not-installed':
      return { available: false };
    case 'unsupported':
      return CURSOR_UNSUPPORTED_PREVIEW_STATUS;
    default:
      return {
        available: true,
        authenticated: status === 'signed-in',
        version: CURSOR_PREVIEW_VERSION,
      };
  }
}

/** Mocked Cursor catalog row; off unless `enabled`, like other opt-in providers. */
export function setupCursorProviderPreview(
  status: 'signed-in' | 'signed-out' | 'not-installed' | 'unsupported',
  { enabled = false }: { enabled?: boolean } = {},
) {
  const restoreProviders = setupProviderSelector();
  const previousStatus = selectProviderStatusMap.select(appStore.state).cursor;
  appStore.dispatch(
    providerCatalogLoaded({ providers: [...previewProviders, MOCK_CURSOR_PROVIDER] }),
  );
  appStore.dispatch(
    loadEnabledProvidersFromStorage({
      codex: true,
      'claude-code': true,
      opencode: false,
      cursor: enabled,
    }),
  );
  setHostEnabledProviders(['codex', 'claude-code', ...(enabled ? ['cursor'] : [])]);
  appStore.dispatch(checkSingleProviderSuccess('cursor', cursorPreviewStatus(status)));
  return () => {
    appStore.dispatch(checkSingleProviderSuccess('cursor', previousStatus ?? { available: false }));
    restoreProviders();
  };
}

const DSH_UPLOAD_REASON =
  "Intent can't turn off session-log upload in this DeepSeek Harness version, so it does not start DSH agents.";

/** Mocked DeepSeek Harness status, shaped like the provider status seeder's discovery mapping. */
function dshPreviewStatus(
  status: 'signed-in' | 'signed-out' | 'not-installed' | 'unsupported',
): ProviderStatus {
  switch (status) {
    case 'not-installed':
      return { available: false };
    case 'unsupported':
      return {
        available: false,
        version: '0.3.0',
        unavailableReason: DSH_UPLOAD_REASON,
        warning: m.settings_providers_dshUnsupported_warning({ reason: DSH_UPLOAD_REASON }),
      };
    default:
      return { available: true, authenticated: status === 'signed-in', version: '0.2.2-rc.5' };
  }
}

/** Mocked DeepSeek Harness catalog row; off unless `enabled`, like other opt-in providers. */
function setupDshProviderPreview(
  status: 'signed-in' | 'signed-out' | 'not-installed' | 'unsupported',
  { enabled = false }: { enabled?: boolean } = {},
) {
  const restoreProviders = setupProviderSelector();
  const previousStatus = selectProviderStatusMap.select(appStore.state).dsh;
  appStore.dispatch(providerCatalogLoaded({ providers: [...previewProviders, MOCK_DSH_PROVIDER] }));
  appStore.dispatch(
    loadEnabledProvidersFromStorage({
      codex: true,
      'claude-code': true,
      opencode: false,
      dsh: enabled,
    }),
  );
  setHostEnabledProviders(['codex', 'claude-code', ...(enabled ? ['dsh'] : [])]);
  appStore.dispatch(checkSingleProviderSuccess('dsh', dshPreviewStatus(status)));
  return () => {
    appStore.dispatch(checkSingleProviderSuccess('dsh', previousStatus ?? { available: false }));
    restoreProviders();
  };
}

export const preview = definePreview<ComponentProps<typeof ProviderSelector>>({
  id: 'provider-selector',
  title: 'Provider selector',
  defaultState: 'mixed',
  states: {
    'disable-in-use': { props: {}, setup: () => setupProviderDisablePreview() },
    'auggie-not-installed': {
      props: {},
      setup: () => setupProviderDisablePreview('unavailable', false),
    },
    mixed: { props: {}, setup: setupProviderSelector },
    'cursor-signed-in': { props: {}, setup: () => setupCursorProviderPreview('signed-in') },
    'cursor-signed-out': { props: {}, setup: () => setupCursorProviderPreview('signed-out') },
    'cursor-not-installed': {
      props: {},
      setup: () => setupCursorProviderPreview('not-installed'),
    },
    // cursor-agent on the Grok agent host: the daemon's reason replaces Install.
    'cursor-unsupported': { props: {}, setup: () => setupCursorProviderPreview('unsupported') },
    // Enabled by the user: the row moves to Enabled and offers Disable.
    'cursor-enabled': {
      props: {},
      setup: () => setupCursorProviderPreview('signed-in', { enabled: true }),
    },
    'dsh-signed-in': { props: {}, setup: () => setupDshProviderPreview('signed-in') },
    'dsh-signed-out': { props: {}, setup: () => setupDshProviderPreview('signed-out') },
    'dsh-not-installed': { props: {}, setup: () => setupDshProviderPreview('not-installed') },
    // A DSH whose upload Intent cannot turn off: the daemon's reason replaces Install.
    'dsh-unsupported': { props: {}, setup: () => setupDshProviderPreview('unsupported') },
    'dsh-enabled': {
      props: {},
      setup: () => setupDshProviderPreview('signed-in', { enabled: true }),
    },
    // An orchestrator runs no CLI: only enable/disable and profiles, no status.
    orchestrator: {
      props: {},
      setup: () => {
        const restoreProviders = setupProviderSelector();
        const restoreProfiles = setupProviderProfilesPreview({ appOwned: false });
        admitLegacyPrincipal('owner', {}, 'orchestrator');
        setHostEnabledProviders(['codex', 'claude-code']);
        return () => {
          admitLegacyPrincipal('owner');
          restoreProfiles();
          restoreProviders();
        };
      },
    },
    profiles: {
      props: {},
      setup: () => {
        const restoreProviders = setupProviderSelector();
        const restoreProfiles = setupProviderProfilesPreview({ appOwned: true });
        return () => {
          restoreProfiles();
          restoreProviders();
        };
      },
    },
    // Backup profiles: reorder with drag or arrow keys on the handle; backups carry a badge.
    'profiles-backup': {
      props: {},
      setup: () => {
        const restoreProviders = setupProviderSelector();
        const restoreProfiles = setupProviderProfilesPreview({
          appOwned: true,
          withBackups: true,
        });
        return () => {
          restoreProfiles();
          restoreProviders();
        };
      },
    },
    // The Default configuration renamed: its pinned first row shows the name plus a Default pill.
    'profiles-renamed-default': {
      props: {},
      setup: () => {
        const restoreProviders = setupProviderSelector();
        const restoreProfiles = setupProviderProfilesPreview({
          appOwned: true,
          withBackups: true,
          defaultNames: { codex: 'Main account' },
        });
        return () => {
          restoreProfiles();
          restoreProviders();
        };
      },
    },
    'profiles-remote': {
      props: {},
      setup: () => {
        const restoreProviders = setupProviderSelector();
        const restoreProfiles = setupProviderProfilesPreview({ appOwned: false });
        return () => {
          restoreProfiles();
          restoreProviders();
        };
      },
    },
    // Remote Ready pills: on the marked profile and the marked Default row.
    'remote-ready': {
      props: {},
      setup: () => {
        const restoreProviders = setupProviderSelector();
        const restoreRemote = setupRemoteReadyPreview();
        const restoreProfiles = setupProviderProfilesPreview({
          appOwned: true,
          remote: { markedProfileIds: ['pproxy0000001'], markedDefaults: ['claude-code'] },
        });
        return () => {
          restoreProfiles();
          restoreRemote();
          restoreProviders();
        };
      },
    },
    // Only the Default, marked: the pill sits on the provider row after the CLI version.
    'remote-ready-default-only': {
      props: {},
      setup: () => {
        const restoreProviders = setupProviderSelector();
        const restoreRemote = setupRemoteReadyPreview();
        const restoreProfiles = setupProviderProfilesPreview({
          appOwned: true,
          withoutProfiles: true,
          remote: { markedProfileIds: [], markedDefaults: ['claude-code'] },
        });
        return () => {
          restoreProfiles();
          restoreRemote();
          restoreProviders();
        };
      },
    },
    // Each named profile has its own Fast mode / service tier (off unless set).
    'profiles-fast-mode': {
      props: {},
      setup: () => {
        const restoreProviders = setupProviderSelector();
        const restoreProfiles = setupProviderProfilesPreview({ appOwned: true });
        const restoreFastMode = setupProviderFastModePreview(true, false, undefined, {
          codex: true,
          'claude-code': false,
          'claude-code@pproxy0000001': true,
        });
        return () => {
          restoreFastMode();
          restoreProfiles();
          restoreProviders();
        };
      },
    },
    // Claude signed out with Fast mode and the Default's remote toggle: the full ⋯ menu.
    'claude-signed-out': {
      props: {},
      setup: () => {
        const restoreProviders = setupProviderSelector();
        const restoreRemote = setupRemoteReadyPreview();
        const restoreProfiles = setupProviderProfilesPreview({
          appOwned: true,
          withoutProfiles: true,
          remote: { markedProfileIds: [], markedDefaults: [] },
        });
        const restoreFastMode = setupProviderFastModePreview();
        appStore.dispatch(
          providerCatalogLoaded({
            providers: previewProviders.map((provider) =>
              provider.id === 'claude-code'
                ? {
                    ...provider,
                    supportsProfiles: true,
                    loginCommandHint: 'claude auth login',
                    loginDocsUrl: 'https://code.claude.com/docs/en/quickstart',
                  }
                : provider,
            ),
          }),
        );
        appStore.dispatch(
          checkSingleProviderSuccess('claude-code', {
            available: true,
            authenticated: false,
            version: PREVIEW_CLI_VERSIONS['claude-code'],
          }),
        );
        return () => {
          restoreFastMode();
          restoreProfiles();
          restoreRemote();
          restoreProviders();
        };
      },
    },
    'fast-mode': {
      props: {},
      setup: () => {
        const restoreProviders = setupProviderSelector();
        const restoreFastMode = setupProviderFastModePreview();
        return () => {
          restoreFastMode();
          restoreProviders();
        };
      },
    },
  },
});

export default ProviderSelector;
