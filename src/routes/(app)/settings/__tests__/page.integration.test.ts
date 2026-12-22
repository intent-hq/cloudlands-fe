import { admitLegacyPrincipal } from '../../../../test/fixtures/principal-state';
/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { SvelteURL } from 'svelte/reactivity';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { appClient } from '$lib/client';
import { SPECIALISTS } from '$lib/constants/specialists';
import type { ReduxStoreContext } from '$store/renderer/types';
import { initAppStore, store as appStore } from '$store/renderer/store';
import { selectActiveProviderId } from '$store/renderer/slices/provider-settings/provider-settings-selectors';
import {
  hydrateDefaultProvider,
  loadProviderModelsFromStorage,
} from '$store/renderer/slices/model/model-slice';
import { selectGitHubAuthError } from '$store/renderer/slices/github-auth/github-auth-selectors';
import { guestSessionsListUnavailable } from '$store/renderer/slices/guest-sessions/guest-sessions-slice';
import { setGitHubAuthError } from '$store/renderer/slices/github-auth/github-auth-slice';
import { selectBundledSpecialists } from '$store/renderer/slices/specialists/specialists-selectors';
import {
  setBundledSpecialists,
  setFileSpecialists,
} from '$store/renderer/slices/specialists/specialists-slice';
import { selectSelectedModel } from '$store/renderer/slices/model/model-selectors';
import { selectMcpError } from '$store/renderer/slices/mcp-settings/mcp-settings-selectors';
import { setError as setMcpError } from '$store/renderer/slices/mcp-settings/mcp-settings-slice';
import { selectThemeError } from '$store/renderer/slices/theme/theme-selectors';
import { setThemeError } from '$store/renderer/slices/theme/theme-slice';
import {
  selectCodeFontFamily,
  selectNotificationEnabled,
} from '$store/renderer/slices/user-preferences/user-preferences-selectors';
import {
  setCodeFontFamily,
  setNotificationEnabled,
} from '$store/renderer/slices/user-preferences/user-preferences-slice';
import {
  selectInstalledEditors,
  selectInstalledEditorsLoading,
} from '$store/renderer/slices/external-editors/external-editors-selectors';
import {
  fetchEditorsSuccess,
  setLoading as setExternalEditorsLoading,
} from '$store/renderer/slices/external-editors/external-editors-slice';
import { selectAutoUpdateError } from '$store/renderer/slices/auto-update/auto-update-selectors';
import {
  installUpdate,
  simulateSetState,
} from '$store/renderer/slices/auto-update/auto-update-slice';
import { resolveHashToTarget } from '$shared/app-ui-targets';
import { IPC_CHANNELS } from '$shared/ipc-registry';
import { mockInvoke, registerMockIpcHandler, resetMockIpcRouter } from '$shared/ipc-mock-router';
import {
  REQUIRED_SETTINGS_STATES,
  SETTINGS_CAPTURE_FIXTURES,
  SETTINGS_PROTOCOL_FIXTURES,
  SETTINGS_STATE_FIXTURE_CONTEXT,
  SETTINGS_TABS,
  createSettingsFixtureUpdate,
  type SettingsCaptureFixture,
  type SettingsFixtureState,
  type SettingsOwnerSnapshot,
  type SettingsStateFixtureContext,
} from './settings-page.fixtures';

const STORE_CONTEXT = 'redux-store-context';

const mocks = vi.hoisted(() => ({
  page: { url: new URL('http://localhost/settings#default-model') },
  previousPath: '/',
  navigateBack: vi.fn(),
}));

vi.mock('$app/state', () => ({ page: mocks.page }));
vi.mock('$lib/utils/workspace-navigation', () => ({
  getSettingsPreviousPath: () => mocks.previousPath,
  navigateBackFromSettings: mocks.navigateBack,
}));
vi.mock('svelte-fa', async () => ({
  default: (await import('$lib/components/workspace/sidebar/__tests__/mocks/Fa.svelte')).default,
}));

vi.mock('$lib/components/settings/ProviderSelector.svelte', async () => ({
  default: (await import('./mocks/SettingsStateFixture.svelte')).default,
}));
vi.mock('$lib/components/settings/AIBehaviorEditor.svelte', async () => ({
  default: (await import('./mocks/SettingsStateFixture.svelte')).default,
}));
vi.mock('$lib/components/settings/ConnectionsSettings.svelte', async () => ({
  default: (await import('./mocks/SettingsStateFixture.svelte')).default,
}));
vi.mock('$lib/components/settings/VoiceSettings.svelte', async () => ({
  default: (await import('./mocks/SettingsStateFixture.svelte')).default,
}));
vi.mock('$lib/components/settings/DevicesSettings.svelte', async () => ({
  default: (await import('./mocks/SettingsStateFixture.svelte')).default,
}));
vi.mock('$features/settings/MobileSettings.svelte', async () => ({
  default: (await import('./mocks/SettingsStateFixture.svelte')).default,
}));
vi.mock('$lib/components/settings/GitWorkspaceSettings.svelte', async () => ({
  default: (await import('./mocks/GitWorkspaceSettingsFixture.svelte')).default,
}));
vi.mock('$lib/components/settings/LanguageSettings.svelte', async () => ({
  default: (await import('./mocks/SettingsStateFixture.svelte')).default,
}));
vi.mock('$lib/components/settings/OpenInAppsSettings.svelte', async () => ({
  default: (await import('$lib/components/chat/__tests__/mocks/SlotOnly.svelte')).default,
}));
vi.mock('$lib/components/settings/McpServersSettings.svelte', async () => ({
  default: (await import('$lib/components/chat/__tests__/mocks/SlotOnly.svelte')).default,
}));
vi.mock('$lib/components/settings/BackgroundAgentSettings.svelte', async () => ({
  default: (await import('./mocks/SettingsStateFixture.svelte')).default,
}));
vi.mock('$lib/components/settings/ColorThemeSettings.svelte', async () => ({
  default: (await import('./mocks/SettingsStateFixture.svelte')).default,
}));
vi.mock('$lib/components/settings/NotificationSettings.svelte', async () => ({
  default: (await import('./mocks/NotificationSettingsFixture.svelte')).default,
}));
vi.mock('$lib/components/settings/RtkSettings.svelte', async () => ({
  default: (await import('$lib/components/chat/__tests__/mocks/SlotOnly.svelte')).default,
}));
vi.mock('$lib/components/settings/AgentBackendSettings.svelte', async () => ({
  default: (await import('$lib/components/chat/__tests__/mocks/SlotOnly.svelte')).default,
}));
// Performance-tab fixture carrier.
vi.mock('$features/settings/sections/AnimationsSettingsSection.svelte', async () => ({
  default: (await import('./mocks/SettingsStateFixture.svelte')).default,
}));

import SettingsPage from '../+page.svelte';

let storeContext: ReduxStoreContext | undefined;
const originalInvoke = window.electronAPI!.invoke;
type SettingsCatalog = Awaited<ReturnType<typeof appClient.settings.list>>;
let settingsCatalogResponse: SettingsCatalog;

beforeAll(() => {
  storeContext = initAppStore(appStore);
});

beforeEach(() => {
  resetMockIpcRouter();
  vi.clearAllMocks();
  mocks.previousPath = '/';
  window.electronAPI!.invoke = vi.fn((channel: string, ...args: unknown[]) =>
    mockInvoke(channel, ...args),
  );
  settingsCatalogResponse = [...SETTINGS_PROTOCOL_FIXTURES.list.response.settings];
  registerMockIpcHandler(IPC_CHANNELS.BACKEND.REQUEST, (payload) => {
    if (JSON.stringify(payload) === JSON.stringify(SETTINGS_PROTOCOL_FIXTURES.list.request)) {
      return { ok: true, result: { settings: settingsCatalogResponse } };
    }
    const update = payload as ReturnType<typeof createSettingsFixtureUpdate>['request'];
    expect(update.method).toBe('settings.update');
    return { ok: true, result: { applied: update.params.changes } };
  });
  registerMockIpcHandler(IPC_CHANNELS.BACKEND.GET_STATUS, () => ({ status: 'connected' }));
  (globalThis as typeof globalThis & { __APP_VERSION__: string }).__APP_VERSION__ = '2.0.10';
  window.history.pushState({}, '', '/settings#default-model');
  mocks.page.url = new SvelteURL(window.location.href);
  (
    window.localStorage.getItem as unknown as { mockReturnValue(value: string | null): void }
  ).mockReturnValue(null);
  Object.defineProperty(Element.prototype, 'scrollTo', { value: vi.fn(), configurable: true });
  appStore.dispatch(simulateSetState({ status: 'idle' }));
  // No sagas run here: settle the window's guest/owner identity as an owner
  // (multiplayer w4) so the administrator-only tabs are rendered.
  appStore.dispatch(guestSessionsListUnavailable());
  admitLegacyPrincipal();
});

afterEach(() => {
  cleanup();
  window.electronAPI!.invoke = originalInvoke;
  resetMockIpcRouter();
  vi.useRealTimers();
});

afterAll(() => {
  storeContext?.dispose();
  storeContext = undefined;
});

function createFixtureContext(
  fixture: SettingsCaptureFixture,
  catalog: SettingsCatalog,
): SettingsStateFixtureContext {
  const routerValue = String(
    catalog.find(({ path }) => path === 'model.defaultProvider')?.value ?? 'missing',
  );
  const snapshot = (value: string): SettingsOwnerSnapshot => ({
    state: value as SettingsFixtureState,
    value,
  });
  const editor = (id: string) => ({
    id,
    name: id,
    shortLabel: id,
    appName: `${id}.app`,
    category: 'ide' as const,
    handlerType: 'generic' as const,
    priority: 1,
    installed: true,
  });
  let readOwner: () => SettingsOwnerSnapshot;
  let writeOwner: (value: SettingsFixtureState) => void;

  switch (fixture.stateOwner) {
    case 'Redux providerSettings':
      writeOwner = (value) => appStore.dispatch(hydrateDefaultProvider(value));
      readOwner = () => snapshot(selectActiveProviderId.select(appStore.state));
      break;
    case 'Redux auth':
      writeOwner = (value) => appStore.dispatch(setGitHubAuthError(value));
      readOwner = () => snapshot(selectGitHubAuthError.select(appStore.state) ?? 'success');
      break;
    case 'Redux specialists':
      writeOwner = (value) =>
        appStore.dispatch(
          setBundledSpecialists(value === 'empty' ? [] : [{ ...SPECIALISTS[0], id: value }]),
        );
      readOwner = () => {
        const specialist = selectBundledSpecialists.select(appStore.state)[0];
        return snapshot(specialist?.id ?? 'empty');
      };
      break;
    case 'Redux model':
      writeOwner = (value) => appStore.dispatch(loadProviderModelsFromStorage({ codex: value }));
      readOwner = () =>
        snapshot(selectSelectedModel.select(appStore.state, 'codex').replace(/^codex:/, ''));
      break;
    case 'Redux notifications':
      writeOwner = (value) => appStore.dispatch(setNotificationEnabled(value === 'success'));
      readOwner = () =>
        snapshot(selectNotificationEnabled.select(appStore.state) ? 'success' : 'disabled');
      break;
    case 'Redux MCP':
      writeOwner = (value) => appStore.dispatch(setMcpError(value));
      readOwner = () => snapshot(selectMcpError.select(appStore.state) ?? 'success');
      break;
    case 'Redux theme':
      writeOwner = (value) => appStore.dispatch(setThemeError(value));
      readOwner = () => snapshot(selectThemeError.select(appStore.state) ?? 'success');
      break;
    case 'Redux userPreferences':
      writeOwner = (value) => appStore.dispatch(setCodeFontFamily(value));
      readOwner = () => snapshot(selectCodeFontFamily.select(appStore.state));
      break;
    case 'Redux externalEditors':
      writeOwner = (value) => {
        appStore.dispatch(
          fetchEditorsSuccess(value === 'empty' || value === 'loading' ? [] : [editor(value)], 123),
        );
        appStore.dispatch(setExternalEditorsLoading(value === 'loading'));
      };
      readOwner = () => {
        if (selectInstalledEditorsLoading.select(appStore.state)) return snapshot('loading');
        const installedEditor = selectInstalledEditors.select(appStore.state)[0];
        return snapshot(installedEditor?.id ?? 'empty');
      };
      break;
    case 'Redux autoUpdate':
      writeOwner = (value) => appStore.dispatch(simulateSetState({ error: value }));
      readOwner = () => snapshot(selectAutoUpdateError.select(appStore.state) ?? 'success');
      break;
    case 'daemon settings': {
      const owner = snapshot(routerValue);
      return {
        fixture,
        catalogSize: catalog.length,
        ownerSource: 'router',
        owner,
        transition: async () => {
          const update = createSettingsFixtureUpdate('success');
          const [applied] = await appClient.settings.update([...update.request.params.changes]);
          return snapshot(String(applied.value));
        },
      };
    }
    case 'local availability': {
      let availability = snapshot(fixture.state);
      return {
        fixture,
        catalogSize: catalog.length,
        ownerSource: 'local',
        owner: availability,
        transition: async () => {
          availability = snapshot('success');
          return availability;
        },
      };
    }
    case 'local draft': {
      let draft = snapshot(fixture.state);
      return {
        fixture,
        catalogSize: catalog.length,
        ownerSource: 'local',
        owner: draft,
        transition: async () => {
          draft = snapshot('success');
          return draft;
        },
      };
    }
    case 'local pairing': {
      let pairing = snapshot(fixture.state);
      return {
        fixture,
        catalogSize: catalog.length,
        ownerSource: 'local',
        owner: pairing,
        transition: async () => {
          pairing = snapshot('success');
          return pairing;
        },
      };
    }
  }

  writeOwner(fixture.state);
  return {
    fixture,
    catalogSize: catalog.length,
    ownerSource: 'redux',
    owner: readOwner(),
    transition: async () => {
      writeOwner('success');
      return readOwner();
    },
  };
}

function renderSettings(
  url: string,
  fixtureId?: string,
  catalog: SettingsCatalog = [...SETTINGS_PROTOCOL_FIXTURES.list.response.settings],
) {
  window.history.pushState({}, '', url);
  mocks.page.url.href = window.location.href;
  const requestedTab = mocks.page.url.searchParams.get('tab');
  const fixture = fixtureId
    ? SETTINGS_CAPTURE_FIXTURES.find(({ id }) => id === fixtureId)
    : SETTINGS_CAPTURE_FIXTURES.find(({ tab }) => tab === requestedTab);
  const activeFixture = fixture ?? SETTINGS_CAPTURE_FIXTURES[0];
  const fixtureContext = createFixtureContext(activeFixture, catalog);
  return render(SettingsPage, {
    context: new Map([
      [STORE_CONTEXT, storeContext],
      [SETTINGS_STATE_FIXTURE_CONTEXT, fixtureContext],
    ]),
  });
}

async function exerciseFixtureSaveMode(saveMode: string, fixture: HTMLElement) {
  const fixtureScreen = within(fixture);
  if (saveMode === 'immediate') {
    await fireEvent.click(fixtureScreen.getByRole('button', { name: 'Apply immediately' }));
  } else if (saveMode === 'autosave') {
    await fireEvent.input(fixtureScreen.getByRole('textbox', { name: 'Autosave value' }), {
      target: { value: 'saved draft' },
    });
  } else if (saveMode === 'blur-or-enter') {
    const input = fixtureScreen.getByRole('textbox', { name: 'Blur or Enter value' });
    await fireEvent.input(input, { target: { value: 'saved on blur' } });
    await fireEvent.blur(input);
  } else if (saveMode === 'explicit') {
    await fireEvent.click(fixtureScreen.getByRole('button', { name: 'Save changes' }));
  } else {
    await fireEvent.click(fixtureScreen.getByRole('button', { name: 'Review save' }));
    await fireEvent.click(fixtureScreen.getByRole('button', { name: 'Confirm fixture save' }));
  }
  await waitFor(() =>
    expect(fixtureScreen.getByTestId('fixture-save-state').textContent).toContain('saved:success'),
  );
}

describe('settings state and save-mode fixtures', () => {
  it('pins state ownership, save modes, and the required interaction-state matrix', () => {
    const states = new Set(SETTINGS_TABS.flatMap((tab) => [...tab.states]));
    const declaredOwners = new Set(SETTINGS_TABS.flatMap((tab) => [...tab.stateOwners]));
    const capturedOwners = new Set(SETTINGS_CAPTURE_FIXTURES.map(({ stateOwner }) => stateOwner));
    const declaredSaveModes = new Set(SETTINGS_TABS.flatMap((tab) => [...tab.saveModes]));
    const capturedSaveModes = new Set(SETTINGS_CAPTURE_FIXTURES.map(({ saveMode }) => saveMode));
    for (const state of REQUIRED_SETTINGS_STATES) expect(states.has(state)).toBe(true);
    expect(capturedOwners).toEqual(declaredOwners);
    expect(capturedSaveModes).toEqual(declaredSaveModes);
    for (const tab of SETTINGS_TABS) {
      expect(tab.stateOwners.length).toBeGreaterThan(0);
      expect(tab.saveModes.length).toBeGreaterThan(0);
    }
  });

  it.each(SETTINGS_CAPTURE_FIXTURES)(
    'exercises the $id state and save mode',
    async ({ id, url, tab, state, stateOwner, saveMode }) => {
      if (stateOwner === 'daemon settings') {
        settingsCatalogResponse = settingsCatalogResponse.map((setting) =>
          setting.path === 'model.defaultProvider' ? { ...setting, value: state } : setting,
        );
      }

      const catalog = await appClient.settings.list();

      renderSettings(url, id, catalog);

      const activeTab = document.querySelector(`[data-settings-tab="${tab}"]`)!;
      await waitFor(() => expect(activeTab.getAttribute('aria-current')).toBe('page'));

      const renderedState = screen.getAllByTestId('settings-state-fixture')[0];
      const fixtureScreen = within(renderedState);
      expect(renderedState.dataset.tab).toBe(tab);
      expect(renderedState.dataset.state).toBe(state);
      expect(renderedState.dataset.stateOwner).toBe(stateOwner);
      expect(renderedState.dataset.ownerSource).toBe(
        stateOwner.startsWith('Redux')
          ? 'redux'
          : stateOwner.startsWith('local ')
            ? 'local'
            : 'router',
      );
      expect(renderedState.dataset.ownerValue).toBe(state);
      expect(renderedState.dataset.saveMode).toBe(saveMode);
      await waitFor(() => expect(renderedState.dataset.catalogSize).toBe('2'));

      if (state === 'loading' || state === 'success')
        expect(fixtureScreen.getByRole('status')).toBeTruthy();
      if (state === 'empty') {
        await fireEvent.click(fixtureScreen.getByRole('button', { name: /Add .* item/ }));
        await waitFor(() =>
          expect(fixtureScreen.getByTestId('fixture-action-state').textContent).toContain(
            'add:success',
          ),
        );
      }
      if (state === 'validation') {
        expect(fixtureScreen.getByRole('alert')).toBeTruthy();
        expect(
          fixtureScreen
            .getByRole('textbox', { name: 'Fixture value' })
            .getAttribute('aria-invalid'),
        ).toBe('true');
      }
      if (state === 'error') {
        await fireEvent.click(fixtureScreen.getByRole('button', { name: 'Retry' }));
        await waitFor(() =>
          expect(fixtureScreen.getByTestId('fixture-action-state').textContent).toContain(
            'retry:success',
          ),
        );
      }
      if (state === 'disabled') {
        expect(
          (fixtureScreen.getByRole('button', { name: 'Unavailable setting' }) as HTMLButtonElement)
            .disabled,
        ).toBe(true);
      }
      if (state === 'confirmation') {
        expect(fixtureScreen.getByRole('dialog', { name: 'Confirm settings change' })).toBeTruthy();
        await fireEvent.click(fixtureScreen.getByRole('button', { name: 'Confirm state change' }));
        await waitFor(() =>
          expect(fixtureScreen.getByTestId('fixture-action-state').textContent).toContain(
            'confirm:success',
          ),
        );
      }

      await exerciseFixtureSaveMode(saveMode, renderedState);
      expect(renderedState.dataset.state).toBe('success');
      expect(renderedState.dataset.ownerValue).toBe('success');

      if (stateOwner === 'daemon settings') {
        expect(window.electronAPI!.invoke).toHaveBeenCalledWith(
          IPC_CHANNELS.BACKEND.REQUEST,
          createSettingsFixtureUpdate('success').request,
        );
      }

      await waitFor(() =>
        expect(window.electronAPI!.invoke).toHaveBeenCalledWith(
          IPC_CHANNELS.BACKEND.REQUEST,
          SETTINGS_PROTOCOL_FIXTURES.list.request,
        ),
      );
    },
  );
});

describe('settings tab route and focus behavior', () => {
  it('keeps Development settings usable without the retired legacy import controls', async () => {
    renderSettings('/settings?tab=advanced');

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Development' }).getAttribute('aria-current')).toBe(
        'page',
      ),
    );
    expect(document.querySelector('#agent-backend')).not.toBeNull();
    expect(document.querySelector('#git-workspace')).not.toBeNull();
    expect(document.querySelector('#data')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Import Legacy Workspaces' })).toBeNull();
    expect(appStore.state).not.toHaveProperty('legacyImport');
  });

  it('labels the main region with the accessible page name', () => {
    const { container } = renderSettings('/settings?tab=display');
    const main = container.querySelector('main');
    const heading = screen.getByRole('heading', { level: 1, name: 'Settings' });

    expect(main?.getAttribute('aria-labelledby')).toBe(heading.id);
  });

  it('renders route content through the integrated settings page and sidebar', async () => {
    const { container } = renderSettings('/settings?tab=advanced');
    const settingsPage = container.querySelector('[data-slot="settings-page"]');

    expect(settingsPage).not.toBeNull();
    expect(settingsPage?.querySelector('[data-settings-git-workspace]')).not.toBeNull();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Development' }).getAttribute('aria-current')).toBe(
        'page',
      ),
    );
    expect(settingsPage?.querySelector('[data-settings-agents-section]')).not.toBeNull();
  });

  it.each([
    ['accounts', 'Providers', 'page'],
    ['agents', 'Instructions', 'page'],
    ['setup', 'Storage', 'page'],
    ['tools', 'Storage', 'page'],
    ['git-workspace', 'Development', 'page'],
    ['fonts-colors', 'Appearance', 'page'],
    ['notifications', 'General', 'page'],
    ['general', 'Appearance', 'page'],
    ['connections', 'Connections', 'page'],
    ['devices', 'Machines', 'page'],
    ['machines', 'Machines', 'page'],
    ['mobile', 'Mobile', 'page'],
    ['interface-system', 'Appearance', 'page'],
    ['input', 'Inputs', 'page'],
    ['token-savings', 'Token Savings', 'page'],
    ['performance', 'Performance', 'page'],
    ['unknown', 'Providers', 'page'],
  ])('maps ?tab=%s to %s', async (tab, label, current) => {
    renderSettings(`/settings?tab=${tab}`);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: label }).getAttribute('aria-current')).toBe(
        current,
      ),
    );
  });

  it.each(['devices', 'machines'])('maps the compatible #%s hash to Machines', async (hash) => {
    const { container } = renderSettings(`/settings#${hash}`);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Machines' }).getAttribute('aria-current')).toBe(
        'page',
      ),
    );
    expect(container.querySelector('#devices')).not.toBeNull();
  });

  it('opens Providers when settings has no destination', async () => {
    renderSettings('/settings');
    await waitFor(() =>
      expect(
        document.querySelector('[data-settings-tab="providers"]')?.getAttribute('aria-current'),
      ).toBe('page'),
    );
    expect(document.getElementById('utility-default-model')).not.toBeNull();
    expect(document.querySelector('#global-instructions')).toBeNull();
  });

  it('switches between Mobile remote access and Machines', async () => {
    const { container } = renderSettings('/settings?tab=mobile');
    await waitFor(() => expect(container.querySelector('#websocket-api')).not.toBeNull());
    expect(container.querySelector('#devices')).toBeNull();

    await fireEvent.click(screen.getByRole('button', { name: 'Machines' }));
    await waitFor(() => expect(container.querySelector('#devices')).not.toBeNull());
    expect(container.querySelector('#websocket-api')).toBeNull();
    expect(new URL(window.location.href).searchParams.get('tab')).toBe('devices');

    await fireEvent.click(screen.getByRole('button', { name: 'Mobile', exact: true }));
    await waitFor(() => expect(container.querySelector('#websocket-api')).not.toBeNull());
    expect(container.querySelector('#devices')).toBeNull();
    expect(new URL(window.location.href).searchParams.get('tab')).toBe('mobile');
  });

  it('renders Agent Backend only on Advanced while the legacy Tools tab resolves to Storage', async () => {
    const advanced = renderSettings('/settings?tab=advanced');
    await waitFor(() => expect(advanced.container.querySelector('#agent-backend')).not.toBeNull());

    cleanup();

    const performance = renderSettings('/settings?tab=performance');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Performance' }).getAttribute('aria-current')).toBe(
        'page',
      ),
    );
    expect(performance.container.querySelector('#agent-backend')).toBeNull();

    cleanup();

    const tools = renderSettings('/settings?tab=tools');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Storage' }).getAttribute('aria-current')).toBe(
        'page',
      ),
    );
    expect(tools.container.querySelector('#agent-backend')).toBeNull();
  });

  it.each([
    ['/settings#agent-backend'],
    // Legacy deep link from when the section lived on Tools.
    ['/settings?tab=setup#agent-backend'],
    // Legacy deep link from when the section lived on Performance.
    ['/settings?tab=performance#agent-backend'],
  ])('routes %s to the Development tab that now renders the section', async (url) => {
    renderSettings(url);

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Development' }).getAttribute('aria-current')).toBe(
        'page',
      ),
    );
    expect(document.querySelector('#agent-backend')).not.toBeNull();
  });

  it.each([
    ['/settings?tab=input#voice', 'Inputs', 'voice'],
    ['/settings?tab=connections#voice', 'Inputs', 'voice'],
    ['/settings?tab=advanced#workspace-api', 'Token Savings', 'workspace-api'],
    ['/settings?tab=system#workspace-api', 'Token Savings', 'workspace-api'],
    ['/settings#mobile', 'Mobile', 'mobile'],
    ['/settings#websocket-api', 'Mobile', 'websocket-api'],
    ['/settings#remote-access', 'Mobile', 'websocket-api'],
    ['/settings?tab=devices#websocket-api', 'Mobile', 'websocket-api'],
    ['/settings?tab=machines#remote-access', 'Mobile', 'websocket-api'],
    // The sync toggle now lives in the Hosts section of Machines.
    ['/settings?tab=mobile#backend-sync', 'Machines', 'devices'],
    // Legacy deep link from when the section lived on Advanced.
    ['/settings?tab=advanced#websocket-api', 'Mobile', 'websocket-api'],
    ['/settings?tab=agent-behavior#agent-features', 'Token Savings', 'agent-features'],
    ['/settings?tab=behavior#agent-features', 'Token Savings', 'agent-features'],
    ['/settings?tab=setup#rtk', 'Token Savings', 'cli-optimization'],
    // Git, Shell and Reset moved between General and Development.
    ['/settings#git', 'Development', 'git-workspace'],
    ['/settings#shell', 'Development', 'git-workspace'],
    ['/settings?tab=app-behavior#git-workspace', 'Development', 'git-workspace'],
    ['/settings#general', 'General', 'reset'],
    ['/settings?tab=advanced#reset', 'General', 'reset'],
  ])('routes canonical and legacy URL %s to %s', async (url, category, sectionId) => {
    renderSettings(url);

    await waitFor(() =>
      expect(screen.getByRole('button', { name: category }).getAttribute('aria-current')).toBe(
        'page',
      ),
    );
    expect(document.getElementById(sectionId)).not.toBeNull();
  });

  it('activates selected specialist views', async () => {
    const developerDefinition = SPECIALISTS.find(({ id }) => id === 'developer')!;
    renderSettings('/settings?tab=specialists');
    appStore.dispatch(setBundledSpecialists([]));
    appStore.dispatch(
      setFileSpecialists([
        {
          id: developerDefinition.id,
          name: developerDefinition.name,
          description: developerDefinition.description,
          model: '',
          behaviorPrompt: 'Bundled developer prompt.\nModified',
          filePath: '/Users/test/.intent/specialists/developer.md',
          source: 'user',
          bundled: {
            name: developerDefinition.name,
            description: developerDefinition.description,
            behaviorPrompt: 'Bundled developer prompt.',
          },
        },
      ]),
    );
    const navigation = screen.getByRole('navigation', { name: 'Settings' });
    const developer = await within(navigation).findByRole('button', { name: 'Developer' });
    const createSpecialist = within(navigation).getByRole('button', {
      name: 'Create Specialist',
    });
    expect(developer.hasAttribute('aria-current')).toBe(false);

    await fireEvent.click(developer);

    expect(screen.getByTestId('ai-behavior-view').textContent).toContain('specialist:developer');
    expect(developer.getAttribute('aria-current')).toBe('page');

    await fireEvent.click(createSpecialist);

    expect(screen.getByTestId('ai-behavior-view').textContent).toContain('create-specialist');
    expect(createSpecialist.getAttribute('aria-current')).toBe('page');
    expect(developer.hasAttribute('aria-current')).toBe(false);
  });

  it('activates a specialist after navigating between settings tabs', async () => {
    renderSettings('/settings?tab=agent-behavior');
    const navigation = screen.getByRole('navigation', { name: 'Settings' });

    await fireEvent.click(within(navigation).getByRole('button', { name: 'Providers' }));
    await fireEvent.click(within(navigation).getByRole('button', { name: 'Developer' }));

    expect(
      within(navigation).getByRole('button', { name: 'Developer' }).getAttribute('aria-current'),
    ).toBe('page');
    expect(screen.getByTestId('ai-behavior-view').textContent).toContain('specialist:developer');
    expect(window.location.search).toBe('?tab=specialists&specialist=developer');
    expect(window.location.hash).toBe('#specialist-developer');
  });

  it('renders the default model row under Providers only, not Agent Behavior', async () => {
    appStore.dispatch(hydrateDefaultProvider('codex'));
    appStore.dispatch(loadProviderModelsFromStorage({ codex: 'shared-fixture' }));
    renderSettings('/settings?tab=providers');

    expect(document.getElementById('utility-default-model')).not.toBeNull();

    await fireEvent.click(screen.getByRole('button', { name: 'Instructions' }));

    expect((await screen.findByTestId('ai-behavior-view')).textContent).toContain('system-prompt');
    expect(document.getElementById('utility-default-model')).toBeNull();
    expect(selectSelectedModel.select(appStore.state, 'codex')).toBe('shared-fixture');
  });

  it('activates a clicked sidebar item while preserving params and clearing the old hash', async () => {
    renderSettings('/settings?tab=connections&specialist=reviewer#integrations');
    const connections = screen.getByRole('button', { name: 'Connections' });
    const advanced = screen.getByRole('button', { name: 'Development' });
    advanced.focus();
    await fireEvent.click(advanced);

    expect(document.activeElement).toBe(advanced);
    expect(advanced.getAttribute('aria-current')).toBe('page');
    expect(connections.hasAttribute('aria-current')).toBe(false);
    expect(window.location.search).toBe('?tab=advanced&specialist=reviewer');
    expect(window.location.hash).toBe('');
  });

  it('resets the content scroll on tab selection and cancels a pending deep-link scroll', async () => {
    vi.useFakeTimers();
    renderSettings('/settings?tab=display#note-font');
    const container = document.querySelector<HTMLElement>(
      '[data-slot="settings-page-content-scroll"]',
    )!;
    const scrollTo = vi.mocked(container.scrollTo);
    scrollTo.mockClear();

    await fireEvent.click(screen.getByRole('button', { name: 'Development' }));
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'instant' });
    await vi.advanceTimersByTimeAsync(100);
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(window.location.hash).toBe('');
  });

  it.each([
    ['/settings?specialist=reviewer', 'specialist:reviewer'],
    ['/settings?view=create-specialist', 'create-specialist'],
  ])('opens the requested Specialists query view for %s', async (url, expectedView) => {
    renderSettings(url);
    expect((await screen.findByTestId('ai-behavior-view')).textContent).toContain(expectedView);
  });

  it('syncs canonical Specialists query views while Settings remains mounted', async () => {
    const replaceState = vi.spyOn(window.history, 'replaceState');
    renderSettings('/settings?tab=specialists&specialist=developer#specialist-developer');
    expect((await screen.findByTestId('ai-behavior-view')).textContent).toContain(
      'specialist:developer',
    );

    window.history.pushState(
      {},
      '',
      '/settings?tab=specialists&specialist=reviewer#specialist-reviewer',
    );
    mocks.page.url.href = window.location.href;
    await waitFor(() =>
      expect(screen.getByTestId('ai-behavior-view').textContent).toContain('specialist:reviewer'),
    );

    window.history.pushState(
      {},
      '',
      '/settings?tab=specialists&view=create-specialist#create-specialist',
    );
    mocks.page.url.href = window.location.href;
    await waitFor(() =>
      expect(screen.getByTestId('ai-behavior-view').textContent).toContain('create-specialist'),
    );

    window.history.pushState(
      {},
      '',
      '/settings?tab=specialists&specialist=developer#specialist-developer',
    );
    mocks.page.url.href = window.location.href;
    await waitFor(() =>
      expect(screen.getByTestId('ai-behavior-view').textContent).toContain('specialist:developer'),
    );
    expect(replaceState).not.toHaveBeenCalled();
  });

  it.each([
    ['/settings?tab=agent-behavior&workspaceId=query-owner', 'value', 'query-owner'],
    ['/settings?tab=agent-behavior', 'null', 'none'],
  ])(
    'passes the expected workspace identity to AI behavior settings for %s',
    async (url, kind, value) => {
      renderSettings(url);

      await waitFor(() =>
        expect(
          screen.getByRole('button', { name: 'Instructions' }).getAttribute('aria-current'),
        ).toBe('page'),
      );
      const workspaceId = screen.getByTestId('ai-behavior-workspace-id');
      expect(workspaceId.dataset.workspaceIdKind).toBe(kind);
      expect(workspaceId.textContent?.trim()).toBe(value);
    },
  );
});

describe('settings back and footer behavior', () => {
  it('delegates back navigation', async () => {
    mocks.previousPath = '/';
    renderSettings('/settings');
    const back = screen.getByRole('button', { name: /Back/ });
    await fireEvent.click(back);
    expect(mocks.navigateBack).toHaveBeenCalledOnce();
  });

  it('dispatches install when an update is ready', async () => {
    appStore.dispatch(simulateSetState({ status: 'downloaded' }));
    renderSettings('/settings?tab=app-behavior');
    const update = screen.getByRole('button', { name: 'Restart to update' });
    const dispatchSpy = vi.spyOn(appStore, 'dispatch');
    await fireEvent.click(update);
    expect(dispatchSpy).toHaveBeenCalledWith(installUpdate());
  });
});

describe('settings hash target integration', () => {
  it('opens General and scrolls to Licenses from its deep link', async () => {
    renderSettings('/settings#licenses');

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'General' }).getAttribute('aria-current')).toBe(
        'page',
      ),
    );
    const section = screen.getByRole('region', { name: 'Licenses' });
    const container = section.closest('.overflow-auto') as HTMLElement;
    await waitFor(() => expect(container.scrollTo).toHaveBeenCalled());
  });

  it.each([
    ['default-model', 'utility-default-model', 'Providers', 'page'],
    ['quickActions.defaultModel', 'utility-default-model', 'Providers', 'page'],
    ['global-instructions', 'global-instructions', 'Instructions', 'page'],
    ['utility-default-model', 'utility-default-model', 'Providers', 'page'],
    ['updates', 'updates', 'General', 'page'],
    ['open-in', 'open-in', 'General', 'page'],
    ['github-link-action', 'github-link-action', 'General', 'page'],
    ['notifications', 'notifications', 'General', 'page'],
    ['agent-features', 'agent-features', 'Token Savings', 'page'],
    ['mcp-servers', 'mcp-servers', 'Connections', 'page'],
    ['cli-optimization', 'cli-optimization', 'Token Savings', 'page'],
    ['workspace-api', 'workspace-api', 'Token Savings', 'page'],
    ['mobile', 'mobile', 'Mobile', 'page'],
    ['websocket-api', 'websocket-api', 'Mobile', 'page'],
    ['remote-access', 'websocket-api', 'Mobile', 'page'],
    ['keyboard-shortcuts', 'keyboard-shortcuts', 'Inputs', 'page'],
    ['voice', 'voice', 'Inputs', 'page'],
    ['language', 'language', 'Appearance', 'page'],
    ['color-theme', 'color-theme', 'Appearance', 'page'],
    ['note-font', 'note-font', 'Appearance', 'page'],
    ['agent-chat-font', 'agent-chat-font', 'Appearance', 'page'],
    ['code-font', 'code-font', 'Appearance', 'page'],
  ])(
    'activates the registry tab and target for /settings#%s',
    async (hash, expectedId, tabLabel, expectedCurrent) => {
      const target = resolveHashToTarget(hash);
      expect(target?.id).toBe(expectedId);

      renderSettings(`/settings#${hash}`);

      const expectedTab = screen.getByRole('button', { name: tabLabel });
      await waitFor(() => expect(expectedTab.getAttribute('aria-current')).toBe(expectedCurrent));

      await waitFor(() => {
        const element = document.querySelector<HTMLElement>(target?.highlightSelector ?? '');
        expect(element).not.toBeNull();
      });
    },
  );

  it.each([
    ['providers', 'providers'],
    ['voice', 'input'],
    ['theme', 'display'],
  ])('preserves the /settings#%s deep link', async (hash, tab) => {
    renderSettings(`/settings#${hash}`);
    await waitFor(() => {
      expect(
        document.querySelector(`[data-settings-tab="${tab}"]`)?.getAttribute('aria-current'),
      ).toBe('page');
    });
  });

  it('waits 100 ms before scrolling the active hash target in its content container', async () => {
    vi.useFakeTimers();
    renderSettings('/settings#note-font');
    await Promise.resolve();
    await Promise.resolve();

    const target = document.getElementById('note-font');
    expect(target).not.toBeNull();
    Object.defineProperty(target!, 'offsetTop', { value: 140, configurable: true });
    const container = target!.closest('.overflow-auto') as HTMLElement;
    const scrollTo = vi.mocked(container.scrollTo);

    await vi.advanceTimersByTimeAsync(99);
    expect(scrollTo).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(scrollTo).toHaveBeenCalledWith({ top: 120, behavior: 'smooth' });
  });

  it('cancels the previous hash scroll when a newer hash is scheduled', async () => {
    vi.useFakeTimers();
    renderSettings('/settings?tab=display#note-font');
    await Promise.resolve();
    await Promise.resolve();

    const noteFont = document.getElementById('note-font')!;
    const codeFont = document.getElementById('code-font')!;
    const container = noteFont.closest('.overflow-auto') as HTMLElement;
    const scrollTo = vi.mocked(container.scrollTo);
    Object.defineProperty(noteFont, 'offsetTop', { value: 140, configurable: true });
    Object.defineProperty(codeFont, 'offsetTop', { value: 360, configurable: true });
    const pendingBeforeReschedule = vi.getTimerCount();

    window.history.replaceState({}, '', '/settings?tab=display#code-font');
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    expect(vi.getTimerCount()).toBe(pendingBeforeReschedule);
    await vi.advanceTimersByTimeAsync(100);

    expect(scrollTo).toHaveBeenCalledOnce();
    expect(scrollTo).toHaveBeenCalledWith({ top: 340, behavior: 'smooth' });
  });

  it('cancels a pending hash scroll when the hash is removed', async () => {
    vi.useFakeTimers();
    renderSettings('/settings?tab=display#note-font');
    await Promise.resolve();
    await Promise.resolve();
    const container = document
      .getElementById('note-font')!
      .closest('.overflow-auto') as HTMLElement;
    const scrollTo = vi.mocked(container.scrollTo);
    const pendingBeforeRemoval = vi.getTimerCount();

    window.history.replaceState({}, '', '/settings?tab=display');
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    expect(vi.getTimerCount()).toBe(pendingBeforeRemoval - 1);
    await vi.advanceTimersByTimeAsync(100);

    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('cancels a pending hash scroll when the page unmounts', async () => {
    vi.useFakeTimers();
    const view = renderSettings('/settings?tab=display#note-font');
    await Promise.resolve();
    await Promise.resolve();
    const container = document
      .getElementById('note-font')!
      .closest('.overflow-auto') as HTMLElement;
    const scrollTo = vi.mocked(container.scrollTo);
    const pendingBeforeUnmount = vi.getTimerCount();

    view.unmount();
    expect(vi.getTimerCount()).toBeLessThan(pendingBeforeUnmount);
    await vi.advanceTimersByTimeAsync(100);

    expect(scrollTo).not.toHaveBeenCalled();
  });
});
