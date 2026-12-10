/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/svelte';
import { PROVIDERS_CHANNELS } from '$shared/ipc/channels';
import { m } from '$shared/paraglide/messages.js';
import { warmImport } from '../../../test/warm-import';

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  invoke: vi.fn(),
  toastError: vi.fn(),
  state: { current: {} as unknown },
}));

vi.mock('$lib/electron-bridge', () => ({
  invoke: mocks.invoke,
  shell: { open: vi.fn() },
}));

vi.mock('$lib/client', () => ({
  appClient: { settings: { get: vi.fn().mockResolvedValue({ value: {} }) } },
}));

vi.mock('$lib/components/patterns/notify', () => ({
  notify: { error: mocks.toastError, success: vi.fn() },
}));

vi.mock('./ProviderPathConfig.svelte', async () => ({
  default: (await import('../workspace/sidebar/__tests__/mocks/MockSimple.svelte')).default,
}));

vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');
  return createAppStoreMockModule({
    state: () => mocks.state.current,
    dispatch: mocks.dispatch,
  });
});

const dshSignedOut = { available: true, authenticated: false, version: '0.2.2-rc.5' };

async function buildState(extra?: { entry: object; status: object; id: string }) {
  const { initialState: specialistsInitialState } =
    await import('$store/renderer/slices/specialists/specialists-slice');
  const { initialState: modelInitialState } =
    await import('$store/renderer/slices/model/model-slice');
  const { initialState: providerSettingsInitialState } =
    await import('$store/renderer/slices/provider-settings/provider-settings-slice');
  const { initialState: availabilityInitialState } =
    await import('$store/renderer/slices/agent-availability/agent-availability-slice');
  const {
    initialState: providerCatalogInitialState,
    providerCatalogLoaded,
    providerCatalogReducer,
  } = await import('$store/renderer/slices/provider-catalog/provider-catalog-slice');
  const { MOCK_CURSOR_PROVIDER, MOCK_DSH_PROVIDER, MOCK_PROVIDER_CATALOG } =
    await import('../../../test/fixtures/provider-catalog.fixture');
  const { initialState: daemonHealthInitialState } =
    await import('$store/renderer/slices/daemon-health/daemon-health-slice');
  const baseProviders = MOCK_PROVIDER_CATALOG.providers.map((provider) =>
    extra && provider.id === extra.id ? { ...provider, ...extra.entry } : provider,
  );
  const extraInCatalog = extra && baseProviders.some((provider) => provider.id === extra.id);
  return {
    daemonHealth: { ...daemonHealthInitialState },
    providerCatalog: providerCatalogReducer(
      providerCatalogInitialState,
      providerCatalogLoaded({
        providers: [
          ...baseProviders,
          { ...MOCK_DSH_PROVIDER, supportsProfiles: true },
          ...(extra && !extraInCatalog ? [{ ...MOCK_CURSOR_PROVIDER, ...extra.entry }] : []),
        ],
      }),
    ),
    providerSettings: {
      ...providerSettingsInitialState,
      enabledProviders: { codex: true },
      nonDisableableProviderIds: [],
    },
    model: { ...modelInitialState, defaultProviderId: 'codex', providerModels: {} },
    specialists: { ...specialistsInitialState },
    featureCodes: { activeFeatures: [], initialized: true },
    githubAuth: { isAuthenticated: false },
    agentAvailability: {
      ...availabilityInitialState,
      providerStatusMap: {
        codex: { available: true, authenticated: true },
        dsh: dshSignedOut,
        ...(extra ? { [extra.id]: extra.status } : {}),
      },
      providerLoadingMap: { codex: false, dsh: false, ...(extra ? { [extra.id]: false } : {}) },
      providerUserInfoLoadingMap: {},
      hasCheckedOnce: true,
      watchedTerminalIds: [],
      npxStatus: null,
    },
  };
}

warmImport(() => import('../workspace/sidebar/__tests__/mocks/MockSimple.svelte'));
warmImport(() => import('./ProviderSelector.svelte'));

describe('ProviderSelector DeepSeek Harness row', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.invoke.mockImplementation(async (channel: string) => {
      if (channel === PROVIDERS_CHANNELS.GET_PATHS) {
        return { success: true, data: { paths: {}, secondaryPaths: {} } };
      }
      return { success: true, data: {} };
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('offers Set API key, Add profile and Environment variables instead of Log in', async () => {
    mocks.state.current = await buildState();
    const ProviderSelector = (await import('./ProviderSelector.svelte')).default;
    const result = render(ProviderSelector);
    const trigger = await waitFor(() =>
      result.getByRole('button', { name: 'Provider actions for DeepSeek Harness' }),
    );
    await fireEvent.click(trigger);
    const menu = await waitFor(() => result.getByRole('menu'));
    for (const label of [
      m.settings_providers_setApiKey_label(),
      m.settings_providerProfiles_add_label(),
      m.settings_providerDefault_menu_label(),
    ]) {
      expect(within(menu).getByRole('menuitem', { name: label })).toBeTruthy();
    }
    expect(within(menu).queryByRole('menuitem', { name: m.settings_providers_logIn() })).toBeNull();
  });

  it('offers Set API key next to Log in for a signed-out Cursor', async () => {
    mocks.state.current = await buildState({
      id: 'cursor',
      entry: { supportsProfiles: true },
      status: { available: true, authenticated: false },
    });
    const ProviderSelector = (await import('./ProviderSelector.svelte')).default;
    const result = render(ProviderSelector);
    const trigger = await waitFor(() =>
      result.getByRole('button', { name: 'Provider actions for Cursor' }),
    );
    await fireEvent.click(trigger);
    const menu = await waitFor(() => result.getByRole('menu'));
    for (const label of [
      m.settings_providers_setApiKey_label(),
      m.settings_providerProfiles_add_label(),
      m.settings_providers_logIn(),
    ]) {
      expect(within(menu).getByRole('menuitem', { name: label })).toBeTruthy();
    }
  });

  it('offers Set API key next to Log in for a signed-out Antigravity', async () => {
    mocks.state.current = await buildState({
      id: 'antigravity',
      entry: { supportsProfiles: true },
      status: { available: true, authenticated: false },
    });
    const ProviderSelector = (await import('./ProviderSelector.svelte')).default;
    const result = render(ProviderSelector);
    const trigger = await waitFor(() =>
      result.getByRole('button', { name: 'Provider actions for Google Antigravity' }),
    );
    await fireEvent.click(trigger);
    const menu = await waitFor(() => result.getByRole('menu'));
    for (const label of [
      m.settings_providers_setApiKey_label(),
      m.settings_providerProfiles_add_label(),
      m.settings_providers_logIn(),
    ]) {
      expect(within(menu).getByRole('menuitem', { name: label })).toBeTruthy();
    }
  });
});
