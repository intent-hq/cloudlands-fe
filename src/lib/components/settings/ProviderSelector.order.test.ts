/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/svelte';
import { PROVIDERS_CHANNELS } from '$shared/ipc/channels';
import { m } from '$shared/paraglide/messages.js';
import { warmImport } from '../../../test/warm-import';
import { setProviderOrder } from '$store/renderer/slices/provider-settings/provider-settings-slice';

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  invoke: vi.fn(),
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
  notify: { error: vi.fn(), success: vi.fn() },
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

async function buildState(
  options: {
    enabledIds?: string[];
    providerOrder?: string[];
    providerOrderSupported?: boolean;
    activeProviderId?: string;
  } = {},
) {
  const {
    enabledIds = ['claude-code', 'codex', 'opencode'],
    providerOrder = [],
    providerOrderSupported = true,
    activeProviderId = 'codex',
  } = options;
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
  const { MOCK_PROVIDER_CATALOG } = await import('../../../test/fixtures/provider-catalog.fixture');
  const { initialState: daemonHealthInitialState } =
    await import('$store/renderer/slices/daemon-health/daemon-health-slice');
  const { withHostEnabledProviders } =
    await import('../../../test/fixtures/host-enabled-providers');

  const enabledMap = Object.fromEntries(enabledIds.map((id) => [id, true]));
  return withHostEnabledProviders(
    {
      daemonHealth: { ...daemonHealthInitialState },
      providerCatalog: providerCatalogReducer(
        providerCatalogInitialState,
        providerCatalogLoaded(MOCK_PROVIDER_CATALOG),
      ),
      providerSettings: {
        ...providerSettingsInitialState,
        enabledProviders: enabledMap,
        nonDisableableProviderIds: [],
        providerOrder: {
          ...providerSettingsInitialState.providerOrder,
          supported: providerOrderSupported,
          confirmed: providerOrder,
        },
      },
      model: { ...modelInitialState, defaultProviderId: activeProviderId, providerModels: {} },
      specialists: { ...specialistsInitialState },
      featureCodes: { activeFeatures: [], initialized: true },
      githubAuth: { isAuthenticated: false },
      agentAvailability: {
        ...availabilityInitialState,
        providerStatusMap: {
          auggie: { available: true, authenticated: true },
          'claude-code': { available: true, authenticated: true },
          codex: { available: true, authenticated: true },
          opencode: { available: true, authenticated: true },
          grok: { available: true, authenticated: true },
        },
        providerLoadingMap: {
          auggie: false,
          'claude-code': false,
          codex: false,
          opencode: false,
          grok: false,
        },
        hiddenProviders: ['mock', 'cortex', 'pi', 'droid'],
        providerUserInfoLoadingMap: {},
        hasCheckedOnce: true,
        watchedTerminalIds: [],
        npxStatus: null,
      },
    },
    enabledIds,
  );
}

warmImport(() => import('../workspace/sidebar/__tests__/mocks/MockSimple.svelte'));
warmImport(() => import('./ProviderSelector.svelte'));

const enabledRows = () => {
  const region = screen.getByRole('region', {
    name: m.settings_providers_groupEnabled_label(),
  });
  return within(region)
    .getAllByTestId('provider-row')
    .map((row) => row.getAttribute('data-provider-id'));
};

const grip = (name: string) =>
  screen.getByRole('button', {
    name: m.settings_providers_reorder_ariaLabel({ name }),
  });

describe('ProviderSelector enabled provider ordering', () => {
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

  it('hides reorder handles when providers.order is unsupported or fewer than two providers are enabled', async () => {
    const ProviderSelector = (await import('./ProviderSelector.svelte')).default;

    mocks.state.current = await buildState({ providerOrderSupported: false });
    const { unmount } = render(ProviderSelector);
    expect(
      screen.queryByRole('button', {
        name: m.settings_providers_reorder_ariaLabel({ name: 'OpenAI Codex' }),
      }),
    ).toBeNull();
    unmount();

    mocks.state.current = await buildState({
      enabledIds: ['codex'],
      providerOrderSupported: true,
    });
    render(ProviderSelector);
    expect(
      screen.queryByRole('button', {
        name: m.settings_providers_reorder_ariaLabel({ name: 'OpenAI Codex' }),
      }),
    ).toBeNull();
  });

  it('shows reorder handles only in the Enabled section and renders saved providerOrder', async () => {
    mocks.state.current = await buildState({
      enabledIds: ['claude-code', 'codex', 'opencode'],
      providerOrder: ['opencode', 'claude-code', 'codex'],
      activeProviderId: 'codex',
    });
    const ProviderSelector = (await import('./ProviderSelector.svelte')).default;
    render(ProviderSelector);

    expect(enabledRows()).toEqual(['opencode', 'claude-code', 'codex']);
    expect(grip('OpenCode')).toBeTruthy();
    expect(grip('Anthropic Claude Code')).toBeTruthy();
    expect(grip('OpenAI Codex')).toBeTruthy();

    // Discovered providers (e.g. Grok) must not have reorder handles.
    const discoveredRegion = screen.getByRole('region', {
      name: m.settings_providers_groupDiscovered_label(),
    });
    expect(
      within(discoveredRegion).queryByRole('button', {
        name: /Reorder/i,
      }),
    ).toBeNull();
  });

  it('reorders enabled providers with ArrowUp/ArrowDown and announces the new position', async () => {
    mocks.state.current = await buildState({
      enabledIds: ['claude-code', 'codex', 'opencode'],
      providerOrder: ['codex', 'claude-code', 'opencode'],
    });
    const ProviderSelector = (await import('./ProviderSelector.svelte')).default;
    render(ProviderSelector);

    await fireEvent.keyDown(grip('OpenAI Codex'), { key: 'ArrowDown' });
    expect(mocks.dispatch).toHaveBeenCalledWith(
      setProviderOrder(['claude-code', 'codex', 'opencode']),
    );
    expect(
      screen.getByText(
        m.settings_providers_reorderAnnouncement({ name: 'OpenAI Codex', position: 2 }),
      ),
    ).toBeTruthy();

    // Moving past the start is a no-op.
    mocks.dispatch.mockClear();
    await fireEvent.keyDown(grip('OpenAI Codex'), { key: 'ArrowUp' });
    expect(mocks.dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: setProviderOrder.type }),
    );
  });

  it('reorders enabled providers by dragging one row onto another', async () => {
    mocks.state.current = await buildState({
      enabledIds: ['claude-code', 'codex', 'opencode'],
      providerOrder: ['codex', 'claude-code', 'opencode'],
    });
    const ProviderSelector = (await import('./ProviderSelector.svelte')).default;
    render(ProviderSelector);

    const enabledRegion = screen.getByRole('region', {
      name: m.settings_providers_groupEnabled_label(),
    });
    const codexRow = within(enabledRegion)
      .getAllByTestId('provider-row')
      .find((row) => row.getAttribute('data-provider-id') === 'codex')!;
    vi.spyOn(codexRow, 'getBoundingClientRect').mockReturnValue({
      top: 0,
      height: 60,
      left: 0,
      width: 400,
    } as DOMRect);

    await fireEvent.dragStart(grip('OpenCode'));
    await fireEvent.dragOver(codexRow, { clientY: 10 });
    await fireEvent.drop(codexRow, { clientY: 10 });

    expect(mocks.dispatch).toHaveBeenCalledWith(
      setProviderOrder(['opencode', 'codex', 'claude-code']),
    );
  });

  it('ignores drops when no provider drag was initiated (nested profile drag isolation)', async () => {
    mocks.state.current = await buildState({
      enabledIds: ['claude-code', 'codex', 'opencode'],
      providerOrder: ['codex', 'claude-code', 'opencode'],
    });
    const ProviderSelector = (await import('./ProviderSelector.svelte')).default;
    render(ProviderSelector);

    const enabledRegion = screen.getByRole('region', {
      name: m.settings_providers_groupEnabled_label(),
    });
    const codexRow = within(enabledRegion)
      .getAllByTestId('provider-row')
      .find((row) => row.getAttribute('data-provider-id') === 'codex')!;

    await fireEvent.dragOver(codexRow, { clientY: 10 });
    await fireEvent.drop(codexRow, { clientY: 10 });

    expect(mocks.dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: setProviderOrder.type }),
    );
  });
});
