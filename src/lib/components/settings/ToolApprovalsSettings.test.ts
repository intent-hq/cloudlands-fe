import { admitLegacyPrincipal } from '../../../test/fixtures/principal-state';
/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import ToolApprovalsSettings from './ToolApprovalsSettings.svelte';
import { m } from '$shared/paraglide/messages.js';
import { store } from '$store/renderer/store';
import { settingsFormSaga } from '$store/renderer/slices/settings-events/sagas/settings-form-saga';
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
  render(ToolApprovalsSettings);
  await waitFor(() => expect(getItems(store.state.settingsEvents.forms)[0]?.loaded).toBe(true));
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
describe('ToolApprovalsSettings default (agents.permissionPolicy)', () => {
  const LABEL = m.settings_toolApprovals_default_label();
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
    render(ToolApprovalsSettings);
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
    expect(screen.queryByText(m.settings_section_toolApprovals())).toBeNull();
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
