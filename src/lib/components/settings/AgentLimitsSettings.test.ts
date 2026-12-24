import { admitLegacyPrincipal } from '../../../test/fixtures/principal-state';
/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import AgentLimitsSettings from './AgentLimitsSettings.svelte';
import { store } from '$store/renderer/store';
import { settingsFormSaga } from '$store/renderer/slices/settings-events/sagas/settings-form-saga';
import { settingsFormSaveRequested } from '$store/renderer/slices/settings-events/settings-events-slice';
import { getItems } from '@themislib/themis/utils/collections/collection-utils';

let stop: () => void;
beforeEach(() => {
  store.init();
  admitLegacyPrincipal();
  stop = store.runSaga(settingsFormSaga);
});
afterEach(() => {
  cleanup();
  stop();
  store.dispose();
});

async function renderReady() {
  render(AgentLimitsSettings);
  await waitFor(() =>
    expect(
      (
        screen.getByRole('spinbutton', {
          name: 'Maximum top-level agents per workspace',
        }) as HTMLInputElement
      ).disabled,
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
describe('AgentLimitsSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockSettingsList.mockResolvedValue(FEATURE_PATHS.map((path) => ({ path, value: true })));
  });

  afterEach(() => {
    cleanup();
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

  describe('max top-level agents', () => {
    const maxAgentsInputName = 'Maximum top-level agents per workspace';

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

  describe('PR monitor debounce (§6.9)', () => {
    const debounceInputName = 'PR monitor change debounce in seconds';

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

describe('AgentLimitsSettings delegation depth (agents.maxDelegationDepth)', () => {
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
    render(AgentLimitsSettings);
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

  it('hides the delegation depth row when the daemon omits agents.maxDelegationDepth', async () => {
    listWith();
    await renderReady();
    expect(screen.queryByRole('spinbutton', { name: INPUT_NAME })).toBeNull();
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
