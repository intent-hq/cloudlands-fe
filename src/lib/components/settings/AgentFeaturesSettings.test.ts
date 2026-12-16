import { m } from '$shared/paraglide/messages.js';
import { admitLegacyPrincipal } from '../../../test/fixtures/principal-state';
/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import AgentFeaturesSettings from './AgentFeaturesSettings.svelte';
import { store } from '$store/renderer/store';
import { settingsFormSaga } from '$store/renderer/slices/settings-events/sagas/settings-form-saga';
import { desktopControlSaga } from '$store/renderer/slices/desktop-control/sagas/desktop-control-saga';
import { settingsFormSaveRequested } from '$store/renderer/slices/settings-events/settings-events-slice';
import { getItems } from '@themislib/themis/utils/collections/collection-utils';

let stop: () => void;
beforeEach(() => {
  store.init();
  admitLegacyPrincipal();
  const stopForm = store.runSaga(settingsFormSaga);
  const stopDesktop = store.runSaga(desktopControlSaga);
  stop = () => {
    stopForm();
    stopDesktop();
  };
});
afterEach(() => {
  cleanup();
  stop();
  store.dispose();
});

async function renderReady() {
  render(AgentFeaturesSettings);
  await waitFor(() =>
    expect(
      (screen.getByRole('switch', { name: 'Background hooks' }) as HTMLButtonElement).disabled,
    ).toBe(false),
  );
}

// Mock appClient - use vi.hoisted to avoid hoisting issues
const mocks = vi.hoisted(() => ({
  mockSettingsList: vi.fn(),
  mockSettingsUpdate: vi.fn(),
}));

vi.mock('$lib/client', () => ({
  appClient: {
    settings: {
      list: mocks.mockSettingsList,
      update: mocks.mockSettingsUpdate,
    },
  },
}));

// Mock toast
const mockToast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
}));

vi.mock('$lib/components/patterns/notify', () => ({
  notify: mockToast,
}));

const desktopMocks = vi.hoisted(() => ({ requestOsPermissions: vi.fn() }));
vi.mock('$features/desktop/renderer/desktop-client', () => ({
  desktopClient: { requestOsPermissions: desktopMocks.requestOsPermissions },
}));

const FEATURE_PATHS = [
  'agentFeatures.backgroundHooks',
  'agentFeatures.hostExec',
  'agentFeatures.scripts',
  'agentFeatures.terminalAccess',
  'agentFeatures.browserAutomation',
  'agentFeatures.desktopControl',
  'agentFeatures.richChatBlocks',
  'agentFeatures.structuredQuestions',
  'agentFeatures.secretRequests',
  'agentFeatures.attentionRequests',
  'agentFeatures.stateSnapshot',
  'agentFeatures.prMonitor',
  'agentFeatures.taskGraph',
  'agentFeatures.peerAgents',
  'agentFeatures.mcpTools',
  'agentFeatures.crossWorkspaceSearch',
];

describe('AgentFeaturesSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Default daemon state (PROTOCOL §5.12 settings.list entries): all on
    mocks.mockSettingsList.mockResolvedValue(FEATURE_PATHS.map((path) => ({ path, value: true })));
  });

  afterEach(() => {
    cleanup();
  });

  it('locks a previously loaded owner form after joining as a guest', async () => {
    await renderReady();
    const toggle = screen.getByRole('switch', { name: 'Background hooks' }) as HTMLButtonElement;
    admitLegacyPrincipal('guest');
    await waitFor(() => expect(toggle.disabled).toBe(true));
    await fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(mocks.mockSettingsUpdate).not.toHaveBeenCalled();
  });

  it.each([
    ['Maximum top-level agents per workspace', 'agents.maxTopLevelAgents', '30'],
    ['PR monitor change debounce in seconds', 'prMonitor.debounceSeconds', '90'],
  ])('locks an unsaved owner draft for %s after joining as a guest', async (name, path, value) => {
    await renderReady();
    const input = screen.getByRole('spinbutton', { name }) as HTMLInputElement;
    await fireEvent.input(input, { target: { value } });
    const save = (await screen.findByRole('button', { name: 'Save' })) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    admitLegacyPrincipal('guest');
    await waitFor(() => expect(input.disabled).toBe(true));
    const dispatch = vi.spyOn(store, 'dispatch');
    await fireEvent.click(save);
    const requests = dispatch.mock.calls.filter(
      ([action]) => action.type === settingsFormSaveRequested.type,
    );
    dispatch.mockRestore();
    expect.soft(save.disabled).toBe(true);
    expect.soft(requests).toHaveLength(0);
    expect.soft(mocks.mockSettingsUpdate).not.toHaveBeenCalled();
    const form = getItems(store.state.settingsEvents.forms)[0];
    expect(getItems(form.operations).some((operation) => operation.resource === path)).toBe(false);
  });

  it('renders sixteen toggles; all on when the daemon reports every path true', async () => {
    await renderReady();

    await waitFor(() => {
      expect(screen.getAllByRole('switch')).toHaveLength(16);
    });
    for (const toggle of screen.getAllByRole('switch')) {
      expect(toggle.getAttribute('aria-checked')).toBe('true');
    }
  });

  it('keeps unregistered peer agents off while preserving other feature fallbacks', async () => {
    // Daemon predates agentFeatures.* — settings.list returns unrelated entries only
    mocks.mockSettingsList.mockResolvedValue([{ path: 'rtk.enabled', value: true }]);

    await renderReady();

    await waitFor(() => {
      expect(screen.getAllByRole('switch')).toHaveLength(16);
      expect((screen.getAllByRole('switch')[0] as HTMLButtonElement).disabled).toBe(false);
    });
    for (const toggle of screen.getAllByRole('switch')) {
      const peerAgents =
        toggle ===
        screen.getByRole('switch', {
          name: 'Top-level agent spawning & retirement',
        });
      // Secret requests and cross-workspace search, like peer agents, need a registered settings.list entry.
      const secretRequests = toggle === screen.getByRole('switch', { name: 'Secret requests' });
      const crossWorkspaceSearch =
        toggle === screen.getByRole('switch', { name: 'Cross-workspace search' });
      const unregistered = peerAgents || secretRequests || crossWorkspaceSearch;
      expect(toggle.getAttribute('aria-checked')).toBe(String(!unregistered));
      expect((toggle as HTMLButtonElement).disabled).toBe(unregistered);
    }
  });

  it('keeps cross-workspace search off and unavailable when the daemon does not register it', async () => {
    mocks.mockSettingsList.mockResolvedValue(
      FEATURE_PATHS.filter((path) => path !== 'agentFeatures.crossWorkspaceSearch').map((path) => ({
        path,
        value: true,
      })),
    );

    await renderReady();

    const toggle = await screen.findByRole('switch', { name: 'Cross-workspace search' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect((toggle as HTMLButtonElement).disabled).toBe(true);
    await fireEvent.click(toggle);
    expect(mocks.mockSettingsUpdate).not.toHaveBeenCalled();
  });

  it('toggles cross-workspace search on when registered off by default', async () => {
    mocks.mockSettingsList.mockResolvedValue(
      FEATURE_PATHS.map((path) => ({
        path,
        value: path !== 'agentFeatures.crossWorkspaceSearch',
      })),
    );
    mocks.mockSettingsUpdate.mockResolvedValueOnce([
      { path: 'agentFeatures.crossWorkspaceSearch', value: true },
    ]);

    await renderReady();

    const toggle = await screen.findByRole('switch', { name: 'Cross-workspace search' });
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
    expect((toggle as HTMLButtonElement).disabled).toBe(false);

    await fireEvent.click(toggle);

    await waitFor(() =>
      expect(mocks.mockSettingsUpdate).toHaveBeenCalledWith([
        { path: 'agentFeatures.crossWorkspaceSearch', value: true },
      ]),
    );
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
  });

  it('keeps secret requests off and unavailable when the daemon does not register it', async () => {
    mocks.mockSettingsList.mockResolvedValue(
      FEATURE_PATHS.filter((path) => path !== 'agentFeatures.secretRequests').map((path) => ({
        path,
        value: true,
      })),
    );

    await renderReady();

    const toggle = await screen.findByRole('switch', { name: 'Secret requests' });
    const hostExec = screen.getByRole('switch', { name: 'Host command execution' });
    await waitFor(() => expect(hostExec.getAttribute('aria-checked')).toBe('true'));
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect((toggle as HTMLButtonElement).disabled).toBe(true);
    await fireEvent.click(toggle);
    expect(mocks.mockSettingsUpdate).not.toHaveBeenCalled();
  });

  it('keeps secret requests unavailable while host command execution is off', async () => {
    mocks.mockSettingsList.mockResolvedValue(
      FEATURE_PATHS.map((path) => ({
        path,
        value: path !== 'agentFeatures.hostExec' && path !== 'agentFeatures.secretRequests',
      })),
    );

    await renderReady();

    const toggle = await screen.findByRole('switch', { name: 'Secret requests' });
    const hostExec = screen.getByRole('switch', { name: 'Host command execution' });
    await waitFor(() => expect(hostExec.getAttribute('aria-checked')).toBe('false'));
    expect((toggle as HTMLButtonElement).disabled).toBe(true);
    await fireEvent.click(toggle);
    expect(mocks.mockSettingsUpdate).not.toHaveBeenCalled();

    mocks.mockSettingsUpdate.mockResolvedValueOnce([
      { path: 'agentFeatures.hostExec', value: true },
    ]);
    await fireEvent.click(hostExec);
    await waitFor(() => expect((toggle as HTMLButtonElement).disabled).toBe(false));
  });

  it.each([true, false])('renders secret requests with daemon value %s', async (enabled) => {
    mocks.mockSettingsList.mockResolvedValue(
      FEATURE_PATHS.map((path) => ({
        path,
        value: path === 'agentFeatures.secretRequests' ? enabled : true,
      })),
    );

    await renderReady();

    const toggle = await screen.findByRole('switch', { name: 'Secret requests' });
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe(String(enabled)));
  });

  it('renders task graph on when an older daemon does not report the key', async () => {
    // Daemon predates agentFeatures.taskGraph — the other entries are present
    mocks.mockSettingsList.mockResolvedValue(
      FEATURE_PATHS.filter((path) => path !== 'agentFeatures.taskGraph').map((path) => ({
        path,
        value: true,
      })),
    );

    await renderReady();

    const taskGraph = await screen.findByRole('switch', { name: 'Task graph coordination' });
    await waitFor(() => {
      expect(taskGraph.getAttribute('aria-checked')).toBe('true');
    });
  });

  it('renders task graph off when the daemon reports value false', async () => {
    mocks.mockSettingsList.mockResolvedValue(
      FEATURE_PATHS.map((path) => ({
        path,
        value: path !== 'agentFeatures.taskGraph',
      })),
    );

    await renderReady();

    const taskGraph = await screen.findByRole('switch', { name: 'Task graph coordination' });
    await waitFor(() => {
      expect(taskGraph.getAttribute('aria-checked')).toBe('false');
    });
  });

  it('toggling task graph off sends the exact settings.update request', async () => {
    mocks.mockSettingsUpdate.mockResolvedValueOnce([
      { path: 'agentFeatures.taskGraph', value: false },
    ]);

    await renderReady();

    const toggle = await screen.findByRole('switch', { name: 'Task graph coordination' });
    await waitFor(() => {
      expect(toggle.getAttribute('aria-checked')).toBe('true');
    });
    await fireEvent.click(toggle);

    await waitFor(() => {
      expect(mocks.mockSettingsUpdate).toHaveBeenCalledWith([
        { path: 'agentFeatures.taskGraph', value: false },
      ]);
    });
    expect(mockToast.error).not.toHaveBeenCalled();
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
  });

  it.each([true, false])('renders desktop control with daemon value %s', async (enabled) => {
    mocks.mockSettingsList.mockResolvedValue(
      FEATURE_PATHS.map((path) => ({
        path,
        value: path === 'agentFeatures.desktopControl' ? enabled : true,
      })),
    );
    await renderReady();
    const toggle = await screen.findByRole('switch', { name: 'Desktop control' });
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe(String(enabled)));
    expect(
      screen.getByRole('button', { name: m.settings_agentFeatures_desktopControl_info() }),
    ).toBeTruthy();
  });

  it('defaults desktop control on without granting permission and updates only its feature setting', async () => {
    mocks.mockSettingsList.mockResolvedValue(
      FEATURE_PATHS.filter((path) => path !== 'agentFeatures.desktopControl').map((path) => ({
        path,
        value: true,
      })),
    );
    mocks.mockSettingsUpdate.mockResolvedValueOnce([
      { path: 'agentFeatures.desktopControl', value: false },
    ]);
    await renderReady();
    const toggle = await screen.findByRole('switch', { name: 'Desktop control' });
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
    await fireEvent.click(toggle);
    await waitFor(() =>
      expect(mocks.mockSettingsUpdate).toHaveBeenCalledExactlyOnceWith([
        { path: 'agentFeatures.desktopControl', value: false },
      ]),
    );
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
  });

  describe('desktop control OS permissions', () => {
    const missing = {
      guidance: 'Allow Intent in System Settings.',
      checklist: { accessibility: true, screenRecording: false, screenCapture: 'blocked' },
    };
    function listWithDesktop(enabled: boolean) {
      mocks.mockSettingsList.mockResolvedValue(
        FEATURE_PATHS.map((path) => ({
          path,
          value: path === 'agentFeatures.desktopControl' ? enabled : true,
        })),
      );
    }

    it('asks the OS for permissions as soon as desktop control is turned on', async () => {
      listWithDesktop(false);
      mocks.mockSettingsUpdate.mockResolvedValueOnce([
        { path: 'agentFeatures.desktopControl', value: true },
      ]);
      desktopMocks.requestOsPermissions.mockResolvedValueOnce(missing);
      await renderReady();
      const toggle = await screen.findByRole('switch', { name: 'Desktop control' });
      expect(desktopMocks.requestOsPermissions).not.toHaveBeenCalled();
      await fireEvent.click(toggle);
      expect(desktopMocks.requestOsPermissions).toHaveBeenCalledOnce();
      const checklist = await screen.findByRole('list', { name: 'macOS permissions' });
      expect(checklist.textContent).toContain('Screen Recording');
      expect(screen.getByText('Allow Intent in System Settings.')).toBeTruthy();
    });

    it('re-checks the same request until a grant made in System Settings shows up', async () => {
      listWithDesktop(false);
      mocks.mockSettingsUpdate.mockResolvedValueOnce([
        { path: 'agentFeatures.desktopControl', value: true },
      ]);
      desktopMocks.requestOsPermissions
        .mockResolvedValueOnce({
          guidance: 'Allow Intent in System Settings.',
          checklist: { accessibility: true, screenRecording: false, screenCapture: 'blocked' },
        })
        .mockResolvedValueOnce(undefined);
      await renderReady();
      await fireEvent.click(await screen.findByRole('switch', { name: 'Desktop control' }));
      await screen.findByRole('list', { name: 'macOS permissions' });
      await waitFor(() =>
        expect(screen.queryByRole('list', { name: 'macOS permissions' })).toBeNull(),
      );
      const [[first], [second]] = desktopMocks.requestOsPermissions.mock.calls;
      expect(first).toMatch(/\S/);
      expect(second).toBe(first);
    });

    it('starts a new check with a new request when asked again after a settled failure', async () => {
      listWithDesktop(false);
      mocks.mockSettingsUpdate.mockResolvedValueOnce([
        { path: 'agentFeatures.desktopControl', value: true },
      ]);
      const unavailable = {
        guidance: 'Allow Intent in System Settings.',
        checklist: { accessibility: true, screenRecording: true, screenCapture: 'unavailable' },
      };
      desktopMocks.requestOsPermissions
        .mockResolvedValueOnce(unavailable)
        .mockResolvedValueOnce(undefined);
      await renderReady();
      await fireEvent.click(await screen.findByRole('switch', { name: 'Desktop control' }));
      await fireEvent.click(await screen.findByRole('button', { name: 'Check again' }));
      await waitFor(() =>
        expect(screen.queryByRole('list', { name: 'macOS permissions' })).toBeNull(),
      );
      const [[first], [second]] = desktopMocks.requestOsPermissions.mock.calls;
      expect(second).not.toBe(first);
    });

    it('stops re-checking when desktop control is turned off', async () => {
      listWithDesktop(false);
      mocks.mockSettingsUpdate
        .mockResolvedValueOnce([{ path: 'agentFeatures.desktopControl', value: true }])
        .mockResolvedValueOnce([{ path: 'agentFeatures.desktopControl', value: false }]);
      desktopMocks.requestOsPermissions.mockResolvedValue(missing);
      await renderReady();
      const toggle = await screen.findByRole('switch', { name: 'Desktop control' });
      await fireEvent.click(toggle);
      await screen.findByRole('list', { name: 'macOS permissions' });
      await fireEvent.click(toggle);
      await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
      const calls = desktopMocks.requestOsPermissions.mock.calls.length;
      await expect(
        waitFor(
          () => expect(desktopMocks.requestOsPermissions.mock.calls.length).toBeGreaterThan(calls),
          { timeout: 1500 },
        ),
      ).rejects.toThrow();
    });

    it('keeps the checklist without an error when a background re-check is refused', async () => {
      listWithDesktop(false);
      mocks.mockSettingsUpdate.mockResolvedValueOnce([
        { path: 'agentFeatures.desktopControl', value: true },
      ]);
      desktopMocks.requestOsPermissions
        .mockResolvedValueOnce(missing)
        .mockRejectedValueOnce(
          Object.assign(new Error('The Mac session is locked'), {
            code: 'desktop-unsupported-operation',
          }),
        )
        .mockResolvedValueOnce(undefined);
      await renderReady();
      await fireEvent.click(await screen.findByRole('switch', { name: 'Desktop control' }));
      await waitFor(() => expect(desktopMocks.requestOsPermissions).toHaveBeenCalledTimes(2));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(mockToast.error).not.toHaveBeenCalled();
      const checklist = screen.getByRole('list', { name: 'macOS permissions' });
      expect(checklist.textContent).toContain('Screen Recording');
      const again = screen.getByRole('button', { name: 'Check again' });
      await waitFor(() => expect(again.hasAttribute('disabled')).toBe(false));
      await fireEvent.click(again);
      await waitFor(() =>
        expect(screen.queryByRole('list', { name: 'macOS permissions' })).toBeNull(),
      );
      expect(desktopMocks.requestOsPermissions).toHaveBeenCalledTimes(3);
    });

    it('does not ask the OS when desktop control is turned off', async () => {
      listWithDesktop(true);
      mocks.mockSettingsUpdate.mockResolvedValueOnce([
        { path: 'agentFeatures.desktopControl', value: false },
      ]);
      await renderReady();
      await fireEvent.click(await screen.findByRole('switch', { name: 'Desktop control' }));
      await waitFor(() => expect(mocks.mockSettingsUpdate).toHaveBeenCalled());
      expect(desktopMocks.requestOsPermissions).not.toHaveBeenCalled();
    });

    it('stays quiet where native desktop control is unsupported and reports other refusals', async () => {
      listWithDesktop(false);
      mocks.mockSettingsUpdate.mockResolvedValue([
        { path: 'agentFeatures.desktopControl', value: true },
      ]);
      desktopMocks.requestOsPermissions
        .mockRejectedValueOnce(
          Object.assign(new Error('unsupported'), { code: 'desktop-unsupported' }),
        )
        .mockRejectedValueOnce(
          Object.assign(new Error('The Mac session is locked'), {
            code: 'desktop-unsupported-operation',
          }),
        );
      await renderReady();
      const toggle = await screen.findByRole('switch', { name: 'Desktop control' });
      await fireEvent.click(toggle);
      await waitFor(() => expect(desktopMocks.requestOsPermissions).toHaveBeenCalledOnce());
      expect(mockToast.error).not.toHaveBeenCalled();
      mocks.mockSettingsUpdate.mockResolvedValueOnce([
        { path: 'agentFeatures.desktopControl', value: false },
      ]);
      await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
      await fireEvent.click(toggle);
      await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
      await fireEvent.click(toggle);
      await waitFor(() =>
        expect(mockToast.error).toHaveBeenCalledWith('Desktop control could not start', {
          description: 'The Mac session is locked',
        }),
      );
    });
  });

  it('renders a feature off when the daemon reports value false', async () => {
    mocks.mockSettingsList.mockResolvedValue(
      FEATURE_PATHS.map((path) => ({
        path,
        value: path !== 'agentFeatures.hostExec',
      })),
    );

    await renderReady();

    const hostExec = await screen.findByRole('switch', { name: 'Host command execution' });
    await waitFor(() => {
      expect(hostExec.getAttribute('aria-checked')).toBe('false');
    });
    expect(
      screen.getByRole('switch', { name: 'Background hooks' }).getAttribute('aria-checked'),
    ).toBe('true');
  });

  it('toggling a feature off sends the exact settings.update request', async () => {
    mocks.mockSettingsUpdate.mockResolvedValueOnce([
      { path: 'agentFeatures.browserAutomation', value: false },
    ]);

    await renderReady();

    const toggle = await screen.findByRole('switch', { name: 'Browser automation' });
    await fireEvent.click(toggle);

    await waitFor(() => {
      expect(mocks.mockSettingsUpdate).toHaveBeenCalledWith([
        { path: 'agentFeatures.browserAutomation', value: false },
      ]);
    });
    expect(mockToast.error).not.toHaveBeenCalled();
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
  });

  it('toggling attention requests off sends the exact settings.update request', async () => {
    mocks.mockSettingsUpdate.mockResolvedValueOnce([
      { path: 'agentFeatures.attentionRequests', value: false },
    ]);

    await renderReady();

    const toggle = await screen.findByRole('switch', { name: 'Attention requests' });
    await fireEvent.click(toggle);

    await waitFor(() => {
      expect(mocks.mockSettingsUpdate).toHaveBeenCalledWith([
        { path: 'agentFeatures.attentionRequests', value: false },
      ]);
    });
    expect(mockToast.error).not.toHaveBeenCalled();
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
  });

  it('toggling the state snapshot off sends the exact settings.update request', async () => {
    mocks.mockSettingsUpdate.mockResolvedValueOnce([
      { path: 'agentFeatures.stateSnapshot', value: false },
    ]);

    await renderReady();

    const toggle = await screen.findByRole('switch', { name: 'State snapshot' });
    await fireEvent.click(toggle);

    await waitFor(() => {
      expect(mocks.mockSettingsUpdate).toHaveBeenCalledWith([
        { path: 'agentFeatures.stateSnapshot', value: false },
      ]);
    });
    expect(mockToast.error).not.toHaveBeenCalled();
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
  });

  it('renders the state snapshot off when the daemon reports value false', async () => {
    mocks.mockSettingsList.mockResolvedValue(
      FEATURE_PATHS.map((path) => ({
        path,
        value: path !== 'agentFeatures.stateSnapshot',
      })),
    );

    await renderReady();

    const toggle = await screen.findByRole('switch', { name: 'State snapshot' });
    await waitFor(() => {
      expect(toggle.getAttribute('aria-checked')).toBe('false');
    });
  });

  it('renders tokenImpact when the daemon provides it (§5.12)', async () => {
    mocks.mockSettingsList.mockResolvedValue(
      FEATURE_PATHS.map((path) => ({
        path,
        value: true,
        tokenImpact:
          path === 'agentFeatures.stateSnapshot' ? '~50 tokens/turn' : '~620 tokens/session',
      })),
    );

    await renderReady();

    await waitFor(() => {
      expect(screen.getAllByText('~620 tokens/session')).toHaveLength(15);
    });
    expect(screen.getByText('~50 tokens/turn')).toBeTruthy();
  });

  it('renders no token-impact line when the daemon omits the field (older daemon)', async () => {
    await renderReady();

    await waitFor(() => {
      expect(screen.getAllByRole('switch')).toHaveLength(16);
    });
    expect(screen.queryByText(/tokens\/(session|turn)/)).toBeNull();
  });

  it('shows toast.error and reverts when the daemon returns a rolled-back value', async () => {
    // Daemon rolled back to true when toggling off
    mocks.mockSettingsUpdate.mockResolvedValueOnce([
      { path: 'agentFeatures.scripts', value: true },
    ]);

    await renderReady();

    const toggle = await screen.findByRole('switch', { name: 'Saved scripts' });
    await fireEvent.click(toggle);

    await waitFor(() => {
      expect(mockToast.error).toHaveBeenCalled();
      expect(toggle.getAttribute('aria-checked')).toBe('true');
    });
  });

  it('shows toast.error and reverts when settings.update rejects', async () => {
    mocks.mockSettingsUpdate.mockRejectedValueOnce(new Error('daemon unavailable'));

    await renderReady();

    const toggle = await screen.findByRole('switch', { name: 'Background hooks' });
    await fireEvent.click(toggle);

    await waitFor(() => {
      expect(mockToast.error).toHaveBeenCalledWith(expect.stringContaining('daemon unavailable'));
      expect(toggle.getAttribute('aria-checked')).toBe('true');
    });
  });

  it('restores a fast failed optimistic switch and retries the same intent through the configured Store', async () => {
    mocks.mockSettingsUpdate
      .mockRejectedValueOnce(new Error('unavailable'))
      .mockResolvedValueOnce([{ path: 'agentFeatures.backgroundHooks', value: false }]);
    await renderReady();
    const toggle = screen.getByRole('switch', { name: 'Background hooks' });
    await fireEvent.click(toggle);
    await waitFor(() => {
      expect(mockToast.error).toHaveBeenCalled();
      expect(toggle.getAttribute('aria-checked')).toBe('true');
      expect((toggle as HTMLButtonElement).disabled).toBe(false);
    });
    await fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
    expect(mocks.mockSettingsUpdate.mock.calls).toEqual([
      [[{ path: 'agentFeatures.backgroundHooks', value: false }]],
      [[{ path: 'agentFeatures.backgroundHooks', value: false }]],
    ]);
  });

  describe('peer agents', () => {
    const maxAgentsInputName = 'Maximum top-level agents per workspace';

    it('keeps peer agents and the cap unavailable when an older daemon does not register them', async () => {
      mocks.mockSettingsList.mockResolvedValue(
        FEATURE_PATHS.filter((path) => path !== 'agentFeatures.peerAgents').map((path) => ({
          path,
          value: true,
        })),
      );

      await renderReady();

      await waitFor(() => {
        expect(
          (screen.getByRole('switch', { name: 'Background hooks' }) as HTMLButtonElement).disabled,
        ).toBe(false);
      });
      const toggle = screen.getByRole('switch', {
        name: 'Top-level agent spawning & retirement',
      });
      const input = screen.getByRole('spinbutton', { name: maxAgentsInputName });
      expect(toggle.getAttribute('aria-checked')).toBe('false');
      expect((toggle as HTMLButtonElement).disabled).toBe(true);
      expect((input as HTMLInputElement).disabled).toBe(true);
      expect(mocks.mockSettingsUpdate).not.toHaveBeenCalled();
    });

    it('enables peer agents and the cap for registered defaults without a stored preference', async () => {
      mocks.mockSettingsList.mockResolvedValue([
        { path: 'agentFeatures.peerAgents', value: true, defaultValue: true, origin: 'default' },
        { path: 'agents.maxTopLevelAgents', value: 20, defaultValue: 20, origin: 'default' },
      ]);

      await renderReady();

      const input = await screen.findByRole('spinbutton', { name: maxAgentsInputName });
      await waitFor(() => expect((input as HTMLInputElement).disabled).toBe(false));
      expect(
        screen
          .getByRole('switch', { name: 'Top-level agent spawning & retirement' })
          .getAttribute('aria-checked'),
      ).toBe('true');
    });

    it('renders peer agents on when the daemon reports value true', async () => {
      await renderReady();

      const toggle = await screen.findByRole('switch', {
        name: 'Top-level agent spawning & retirement',
      });
      await waitFor(() => {
        expect(toggle.getAttribute('aria-checked')).toBe('true');
      });
    });

    it('toggling peer agents on sends the exact settings.update request', async () => {
      mocks.mockSettingsList.mockResolvedValue(
        FEATURE_PATHS.map((path) => ({
          path,
          value: path !== 'agentFeatures.peerAgents',
        })),
      );
      mocks.mockSettingsUpdate.mockResolvedValueOnce([
        { path: 'agentFeatures.peerAgents', value: true },
      ]);

      await renderReady();

      const toggle = await screen.findByRole('switch', {
        name: 'Top-level agent spawning & retirement',
      });
      await waitFor(() => {
        expect(toggle.getAttribute('aria-checked')).toBe('false');
      });
      await fireEvent.click(toggle);

      await waitFor(() => {
        expect(mocks.mockSettingsUpdate).toHaveBeenCalledWith([
          { path: 'agentFeatures.peerAgents', value: true },
        ]);
      });
      expect(mockToast.error).not.toHaveBeenCalled();
      await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
    });

    it.each([false, true])(
      'restores peer agents to %s when the daemon rolls back',
      async (value) => {
        mocks.mockSettingsList.mockResolvedValue([{ path: 'agentFeatures.peerAgents', value }]);
        mocks.mockSettingsUpdate.mockResolvedValueOnce([
          { path: 'agentFeatures.peerAgents', value },
        ]);

        await renderReady();

        const toggle = await screen.findByRole('switch', {
          name: 'Top-level agent spawning & retirement',
        });
        await waitFor(() => expect((toggle as HTMLButtonElement).disabled).toBe(false));
        await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe(String(value)));
        await fireEvent.click(toggle);

        await waitFor(() => expect(mockToast.error).toHaveBeenCalled());
        expect(mocks.mockSettingsUpdate).toHaveBeenCalledWith([
          { path: 'agentFeatures.peerAgents', value: !value },
        ]);
        await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe(String(value)));
      },
    );

    it('restores default-enabled peer agents when settings.update rejects', async () => {
      mocks.mockSettingsList.mockResolvedValue([
        { path: 'agentFeatures.peerAgents', value: true, defaultValue: true, origin: 'default' },
      ]);

      await renderReady();

      const toggle = await screen.findByRole('switch', {
        name: 'Top-level agent spawning & retirement',
      });
      await waitFor(() => expect((toggle as HTMLButtonElement).disabled).toBe(false));
      expect(toggle.getAttribute('aria-checked')).toBe('true');
      mocks.mockSettingsUpdate.mockRejectedValueOnce(new Error('daemon unavailable'));
      await fireEvent.click(toggle);

      await waitFor(() => {
        expect(mockToast.error).toHaveBeenCalledWith(expect.stringContaining('daemon unavailable'));
      });
      expect(mocks.mockSettingsUpdate).toHaveBeenCalledWith([
        { path: 'agentFeatures.peerAgents', value: false },
      ]);
      await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
    });

    it('seeds the max agents input from agents.maxTopLevelAgents in settings.list', async () => {
      mocks.mockSettingsList.mockResolvedValue([
        ...FEATURE_PATHS.map((path) => ({ path, value: true })),
        { path: 'agents.maxTopLevelAgents', value: 8 },
      ]);

      await renderReady();

      const input = await screen.findByRole('spinbutton', { name: maxAgentsInputName });
      await waitFor(() => {
        expect((input as HTMLInputElement).value).toBe('8');
      });
    });

    it('saving the max agents cap sends the exact settings.update request', async () => {
      mocks.mockSettingsList.mockResolvedValue([
        ...FEATURE_PATHS.map((path) => ({ path, value: true })),
        { path: 'agents.maxTopLevelAgents', value: 20 },
      ]);
      mocks.mockSettingsUpdate.mockResolvedValueOnce([
        { path: 'agents.maxTopLevelAgents', value: 5 },
      ]);

      await renderReady();

      const input = await screen.findByRole('spinbutton', { name: maxAgentsInputName });
      await waitFor(() => expect((input as HTMLInputElement).value).toBe('20'));
      await fireEvent.input(input, { target: { value: '5' } });
      const save = await screen.findByRole('button', { name: 'Save' });
      await fireEvent.click(save);

      await waitFor(() => {
        expect(mocks.mockSettingsUpdate).toHaveBeenCalledWith([
          { path: 'agents.maxTopLevelAgents', value: 5 },
        ]);
      });
      expect(mockToast.error).not.toHaveBeenCalled();
    });

    it('rejects a sub-minimum max agents value without calling settings.update', async () => {
      await renderReady();

      const input = await screen.findByRole('spinbutton', { name: maxAgentsInputName });
      await fireEvent.input(input, { target: { value: '0' } });

      const save = await screen.findByRole('button', { name: 'Save' });
      expect((save as HTMLButtonElement).disabled).toBe(true);
      expect(mocks.mockSettingsUpdate).not.toHaveBeenCalled();
    });

    it('rejects a non-integer max agents value without calling settings.update', async () => {
      await renderReady();

      const input = await screen.findByRole('spinbutton', { name: maxAgentsInputName });
      await fireEvent.input(input, { target: { value: '2.5' } });

      const save = await screen.findByRole('button', { name: 'Save' });
      expect((save as HTMLButtonElement).disabled).toBe(true);
      expect(mocks.mockSettingsUpdate).not.toHaveBeenCalled();
    });

    it('disables the max agents input while the peer agents toggle is off', async () => {
      mocks.mockSettingsList.mockResolvedValue(
        FEATURE_PATHS.map((path) => ({
          path,
          value: path !== 'agentFeatures.peerAgents',
        })),
      );

      await renderReady();

      const toggle = await screen.findByRole('switch', {
        name: 'Top-level agent spawning & retirement',
      });
      await waitFor(() => {
        expect(toggle.getAttribute('aria-checked')).toBe('false');
      });
      const input = screen.getByRole('spinbutton', { name: maxAgentsInputName });
      expect((input as HTMLInputElement).disabled).toBe(true);
    });

    it('reverts the max agents input when the daemon rolls the value back', async () => {
      mocks.mockSettingsList.mockResolvedValue([
        ...FEATURE_PATHS.map((path) => ({ path, value: true })),
        { path: 'agents.maxTopLevelAgents', value: 20 },
      ]);
      // Daemon clamps/rolls back to 20
      mocks.mockSettingsUpdate.mockResolvedValueOnce([
        { path: 'agents.maxTopLevelAgents', value: 20 },
      ]);

      await renderReady();

      const input = await screen.findByRole('spinbutton', { name: maxAgentsInputName });
      await waitFor(() => expect((input as HTMLInputElement).value).toBe('20'));
      await fireEvent.input(input, { target: { value: '50' } });
      const save = await screen.findByRole('button', { name: 'Save' });
      await fireEvent.click(save);

      await waitFor(() => {
        expect(mockToast.error).toHaveBeenCalled();
        expect((input as HTMLInputElement).value).toBe('20');
      });
    });
  });

  describe('PR monitoring (§6.9)', () => {
    const debounceInputName = 'PR monitor change debounce in seconds';

    it('toggling PR monitoring off sends the exact settings.update request', async () => {
      mocks.mockSettingsUpdate.mockResolvedValueOnce([
        { path: 'agentFeatures.prMonitor', value: false },
      ]);

      await renderReady();

      const toggle = await screen.findByRole('switch', { name: 'PR monitoring' });
      await fireEvent.click(toggle);

      await waitFor(() => {
        expect(mocks.mockSettingsUpdate).toHaveBeenCalledWith([
          { path: 'agentFeatures.prMonitor', value: false },
        ]);
      });
      await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
    });

    it('seeds the debounce input from prMonitor.debounceSeconds in settings.list', async () => {
      mocks.mockSettingsList.mockResolvedValue([
        ...FEATURE_PATHS.map((path) => ({ path, value: true })),
        { path: 'prMonitor.debounceSeconds', value: 120 },
      ]);

      await renderReady();

      const input = await screen.findByRole('spinbutton', { name: debounceInputName });
      await waitFor(() => {
        expect((input as HTMLInputElement).value).toBe('120');
      });
    });

    it('never renders a pollSeconds field even when settings.list carries it', async () => {
      mocks.mockSettingsList.mockResolvedValue([
        ...FEATURE_PATHS.map((path) => ({ path, value: true })),
        { path: 'prMonitor.debounceSeconds', value: 60 },
        { path: 'prMonitor.pollSeconds', value: 30 },
      ]);

      await renderReady();

      await screen.findByRole('spinbutton', { name: debounceInputName });
      // Exactly two numeric inputs: the debounce and the max top-level agents cap
      expect(screen.getAllByRole('spinbutton')).toHaveLength(2);
    });

    it('saving the debounce sends the exact settings.update request', async () => {
      mocks.mockSettingsList.mockResolvedValue([
        ...FEATURE_PATHS.map((path) => ({ path, value: true })),
        { path: 'prMonitor.debounceSeconds', value: 60 },
      ]);
      mocks.mockSettingsUpdate.mockResolvedValueOnce([
        { path: 'prMonitor.debounceSeconds', value: 90 },
      ]);

      await renderReady();

      const input = await screen.findByRole('spinbutton', { name: debounceInputName });
      await waitFor(() => expect((input as HTMLInputElement).value).toBe('60'));
      await fireEvent.input(input, { target: { value: '90' } });
      const save = await screen.findByRole('button', { name: 'Save' });
      await fireEvent.click(save);

      await waitFor(() => {
        expect(mocks.mockSettingsUpdate).toHaveBeenCalledWith([
          { path: 'prMonitor.debounceSeconds', value: 90 },
        ]);
      });
      expect(mockToast.error).not.toHaveBeenCalled();
    });

    it('rejects a sub-minimum debounce without calling settings.update', async () => {
      await renderReady();

      const input = await screen.findByRole('spinbutton', { name: debounceInputName });
      await fireEvent.input(input, { target: { value: '5' } });

      const save = await screen.findByRole('button', { name: 'Save' });
      expect((save as HTMLButtonElement).disabled).toBe(true);
      expect(mocks.mockSettingsUpdate).not.toHaveBeenCalled();
    });

    it('rejects an above-maximum debounce (daemon cap 86400) without calling settings.update', async () => {
      await renderReady();

      const input = await screen.findByRole('spinbutton', { name: debounceInputName });
      await fireEvent.input(input, { target: { value: '100000' } });

      const save = await screen.findByRole('button', { name: 'Save' });
      expect((save as HTMLButtonElement).disabled).toBe(true);
      expect(mocks.mockSettingsUpdate).not.toHaveBeenCalled();
    });

    it('disables the debounce input while the PR monitoring toggle is off', async () => {
      mocks.mockSettingsList.mockResolvedValue(
        FEATURE_PATHS.map((path) => ({
          path,
          value: path !== 'agentFeatures.prMonitor',
        })),
      );

      await renderReady();

      const toggle = await screen.findByRole('switch', { name: 'PR monitoring' });
      await waitFor(() => {
        expect(toggle.getAttribute('aria-checked')).toBe('false');
      });
      const input = screen.getByRole('spinbutton', { name: debounceInputName });
      expect((input as HTMLInputElement).disabled).toBe(true);
    });

    it('reverts the debounce input when the daemon rolls the value back', async () => {
      mocks.mockSettingsList.mockResolvedValue([
        ...FEATURE_PATHS.map((path) => ({ path, value: true })),
        { path: 'prMonitor.debounceSeconds', value: 60 },
      ]);
      // Daemon clamps/rolls back to 60
      mocks.mockSettingsUpdate.mockResolvedValueOnce([
        { path: 'prMonitor.debounceSeconds', value: 60 },
      ]);

      await renderReady();

      const input = await screen.findByRole('spinbutton', { name: debounceInputName });
      await waitFor(() => expect((input as HTMLInputElement).value).toBe('60'));
      await fireEvent.input(input, { target: { value: '90' } });
      const save = await screen.findByRole('button', { name: 'Save' });
      await fireEvent.click(save);

      await waitFor(() => {
        expect(mockToast.error).toHaveBeenCalled();
        expect((input as HTMLInputElement).value).toBe('60');
      });
    });
  });
});

describe('AgentFeaturesSettings tool approvals default (agents.permissionPolicy)', () => {
  const LABEL = 'Default for chats';
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(() => {
    cleanup();
  });

  function listWith(policy?: unknown) {
    const entries: Record<string, unknown>[] = FEATURE_PATHS.map((path) => ({
      path,
      value: true,
    }));
    if (policy !== undefined) {
      entries.push({
        path: 'agents.permissionPolicy',
        value: policy,
        defaultValue: 'allow',
        origin: 'default',
      });
    }
    mocks.mockSettingsList.mockResolvedValue(entries);
  }

  it('renders the section disabled while settings.list is pending, so loading does not shift the page', async () => {
    let resolveList!: (entries: unknown[]) => void;
    mocks.mockSettingsList.mockReturnValue(
      new Promise((resolve) => {
        resolveList = resolve;
      }),
    );
    render(AgentFeaturesSettings);
    const pending = (await screen.findByRole('combobox', { name: LABEL })) as HTMLButtonElement;
    expect(pending.disabled).toBe(true);
    resolveList([
      ...FEATURE_PATHS.map((path) => ({ path, value: true })),
      { path: 'agents.permissionPolicy', value: 'deny', defaultValue: 'allow', origin: 'user' },
    ]);
    await waitFor(() => {
      const trigger = screen.getByRole('combobox', { name: LABEL }) as HTMLButtonElement;
      expect(trigger.disabled).toBe(false);
      expect(trigger.textContent).toContain('Deny all');
    });
  });

  it('hides the select when the daemon has no agents.permissionPolicy entry', async () => {
    listWith();
    await renderReady();
    expect(screen.queryByRole('combobox', { name: LABEL })).toBeNull();
    expect(screen.queryByText('Tool approvals')).toBeNull();
  });

  it.each([
    ['interactive', 'Ask each time'],
    ['allow', 'Allow all'],
    ['auto', 'Allow reads only'],
    ['deny', 'Deny all'],
    ['bogus', 'Allow all'],
  ])('shows the stored policy %s as %s', async (policy, label) => {
    listWith(policy);
    await renderReady();
    const trigger = await screen.findByRole('combobox', { name: LABEL });
    expect(trigger.textContent).toContain(label);
  });

  it('writes the chosen policy through settings.update', async () => {
    listWith('allow');
    mocks.mockSettingsUpdate.mockResolvedValueOnce([
      { path: 'agents.permissionPolicy', value: 'interactive' },
    ]);
    await renderReady();
    const trigger = await screen.findByRole('combobox', { name: LABEL });
    trigger.focus();
    await fireEvent.keyDown(trigger, { key: 'Enter' });
    await screen.findByRole('option', { name: 'Ask each time' });
    await fireEvent.keyDown(trigger, { key: 'ArrowUp' });
    await fireEvent.keyDown(trigger, { key: 'Enter' });
    await waitFor(() =>
      expect(mocks.mockSettingsUpdate).toHaveBeenCalledWith([
        { path: 'agents.permissionPolicy', value: 'interactive' },
      ]),
    );
  });
});

describe('AgentFeaturesSettings delegation depth (agents.maxDelegationDepth)', () => {
  const INPUT_NAME = 'Maximum sub-agent delegation depth';
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(() => {
    cleanup();
  });

  function listWith(depth?: unknown) {
    const entries: Record<string, unknown>[] = FEATURE_PATHS.map((path) => ({
      path,
      value: true,
    }));
    if (depth !== undefined) {
      entries.push({
        path: 'agents.maxDelegationDepth',
        value: depth,
        defaultValue: 2,
        min: 0,
        max: 10,
        origin: 'default',
      });
    }
    mocks.mockSettingsList.mockResolvedValue(entries);
  }

  it('renders disabled while settings.list is pending, then enables with the stored value', async () => {
    let resolveList!: (entries: unknown[]) => void;
    mocks.mockSettingsList.mockReturnValue(
      new Promise((resolve) => {
        resolveList = resolve;
      }),
    );
    render(AgentFeaturesSettings);
    const pending = (await screen.findByRole('spinbutton', {
      name: INPUT_NAME,
    })) as HTMLInputElement;
    expect(pending.disabled).toBe(true);

    resolveList([
      ...FEATURE_PATHS.map((path) => ({ path, value: true })),
      { path: 'agents.maxDelegationDepth', value: 4, defaultValue: 2, min: 0, max: 10 },
    ]);
    await waitFor(() => {
      const input = screen.getByRole('spinbutton', { name: INPUT_NAME }) as HTMLInputElement;
      expect(input.disabled).toBe(false);
      expect(input.value).toBe('4');
    });
  });

  it('hides the Delegation section when the daemon omits agents.maxDelegationDepth', async () => {
    listWith();
    await renderReady();
    expect(screen.queryByRole('spinbutton', { name: INPUT_NAME })).toBeNull();
    expect(screen.queryByText('Delegation')).toBeNull();
  });

  it.each([0, 5])('saves a valid delegation depth (%s) via settings.update', async (nextDepth) => {
    listWith(2);
    mocks.mockSettingsUpdate.mockResolvedValueOnce([
      { path: 'agents.maxDelegationDepth', value: nextDepth },
    ]);

    await renderReady();
    const input = await screen.findByRole('spinbutton', { name: INPUT_NAME });
    await waitFor(() => expect((input as HTMLInputElement).value).toBe('2'));

    await fireEvent.input(input, { target: { value: String(nextDepth) } });
    const save = await screen.findByRole('button', { name: 'Save' });
    await fireEvent.click(save);

    await waitFor(() => {
      expect(mocks.mockSettingsUpdate).toHaveBeenCalledWith([
        { path: 'agents.maxDelegationDepth', value: nextDepth },
      ]);
    });
    expect(mockToast.error).not.toHaveBeenCalled();
  });

  it.each(['', '-1', '11', '2.5'])(
    'rejects invalid delegation depth input %j without calling settings.update',
    async (bad) => {
      listWith(2);
      await renderReady();
      const input = await screen.findByRole('spinbutton', { name: INPUT_NAME });
      await fireEvent.input(input, { target: { value: bad } });

      const save = (await screen.findByRole('button', { name: 'Save' })) as HTMLButtonElement;
      expect(save.disabled).toBe(true);
      expect(screen.getByText('Enter a whole number between 0 and 10.')).toBeTruthy();
      expect(mocks.mockSettingsUpdate).not.toHaveBeenCalled();
    },
  );

  it('locks an unsaved delegation depth draft after joining as a guest', async () => {
    listWith(2);
    await renderReady();
    const input = (await screen.findByRole('spinbutton', {
      name: INPUT_NAME,
    })) as HTMLInputElement;
    await fireEvent.input(input, { target: { value: '3' } });
    const save = (await screen.findByRole('button', { name: 'Save' })) as HTMLButtonElement;
    expect(save.disabled).toBe(false);

    admitLegacyPrincipal('guest');
    await waitFor(() => expect(input.disabled).toBe(true));
    expect(save.disabled).toBe(true);
    await fireEvent.click(save);
    expect(mocks.mockSettingsUpdate).not.toHaveBeenCalled();
  });

  it('reverts the delegation depth input when the daemon rolls the value back', async () => {
    listWith(2);
    mocks.mockSettingsUpdate.mockResolvedValueOnce([
      { path: 'agents.maxDelegationDepth', value: 2 },
    ]);

    await renderReady();
    const input = (await screen.findByRole('spinbutton', {
      name: INPUT_NAME,
    })) as HTMLInputElement;
    await waitFor(() => expect(input.value).toBe('2'));
    await fireEvent.input(input, { target: { value: '7' } });
    const save = await screen.findByRole('button', { name: 'Save' });
    await fireEvent.click(save);

    await waitFor(() => {
      expect(mockToast.error).toHaveBeenCalled();
      expect(input.value).toBe('2');
    });
  });
});
