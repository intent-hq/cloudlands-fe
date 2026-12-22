/**
 * @vitest-environment jsdom
 *
 * Wire contract test for AgentFeaturesSettings — asserts PROTOCOL §5.12 request
 * shapes at the transport boundary (backendRequest). Mocks backendRequest, not the
 * appClient facade, and uses the real LiveSettingsClient to verify the exact wire
 * payloads for the agentFeatures.* settings.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';

// Mock backend transport (the wire seam)
const mocks = vi.hoisted(() => ({
  mockBackendRequest: vi.fn(),
}));

vi.mock('$lib/client/live/backend-transport', async () =>
  (await import('../../../test/mocks/backend-transport-fake')).createBackendTransportFake({
    backendRequest: mocks.mockBackendRequest,
    onBackendNotification: vi.fn(() => () => {}),
    onBackendReconnected: vi.fn(() => () => {}),
    BackendError: class BackendError extends Error {
      constructor(payload: { code: string; message: string }) {
        super(payload.message);
        this.code = payload.code;
      }
      code: string;
    },
  }),
);

import AgentLimitsSettings from './AgentLimitsSettings.svelte';
import { __resetSettingsReadCacheForTests } from '$lib/client/live/live-settings-client';
import { store } from '$store/renderer/store';
import { settingsFormSaga } from '$store/renderer/slices/settings-events/sagas/settings-form-saga';
import { admitLegacyPrincipal } from '../../../test/fixtures/principal-state';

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

const FEATURE_PATHS = [
  'agentFeatures.backgroundHooks',
  'agentFeatures.hostExec',
  'agentFeatures.scripts',
  'agentFeatures.terminalAccess',
  'agentFeatures.browserAutomation',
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

// PROTOCOL §5.12 settings.list response with the agentFeatures.* entries
// plus the prMonitor.debounceSeconds (§6.9) and agents.maxTopLevelAgents numbers.
// Entries are FLAT SettingDefinitionWithValue objects — the daemon merges `value`
// into the definition itself (no nested `definition` key; that shape is settings.get's).
function listResponse() {
  return {
    revision: 0,
    settings: [
      ...FEATURE_PATHS.map((path) => ({
        path,
        label: path,
        description: '',
        category: 'agentFeatures',
        type: 'boolean',
        // secretRequests (historic mock) and crossWorkspaceSearch default off.
        defaultValue:
          path !== 'agentFeatures.secretRequests' && path !== 'agentFeatures.crossWorkspaceSearch',
        value:
          path !== 'agentFeatures.secretRequests' && path !== 'agentFeatures.crossWorkspaceSearch',
        origin: 'default',
      })),
      {
        path: 'prMonitor.debounceSeconds',
        label: 'PR monitor debounce',
        description: '',
        category: 'prMonitor',
        type: 'number',
        min: 10,
        defaultValue: 60,
        value: 60,
      },
      {
        path: 'agents.maxTopLevelAgents',
        label: 'Maximum top-level agents',
        description: '',
        category: 'agents',
        type: 'number',
        min: 1,
        defaultValue: 20,
        value: 20,
        origin: 'default',
      },
      {
        path: 'agents.maxDelegationDepth',
        label: 'Max delegation depth',
        description: '',
        category: 'agents',
        type: 'number',
        min: 0,
        max: 10,
        defaultValue: 2,
        value: 2,
        origin: 'default',
      },
    ],
  };
}

describe('AgentLimitsSettings wire contract (PROTOCOL §5.12)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    __resetSettingsReadCacheForTests();
    cleanup();
  });

  it('issues settings.update for agents.maxTopLevelAgents when the cap is saved', async () => {
    mocks.mockBackendRequest.mockImplementation(async (method: string) => {
      if (method === 'settings.list') return listResponse();
      if (method === 'settings.update') {
        return { applied: [{ path: 'agents.maxTopLevelAgents', value: 5 }] };
      }
      throw new Error(`Unexpected method: ${method}`);
    });

    await renderReady();

    const input = await screen.findByRole('spinbutton', {
      name: 'Maximum top-level agents per workspace',
    });
    await waitFor(() => {
      expect((input as HTMLInputElement).value).toBe('20');
    });
    await fireEvent.input(input, { target: { value: '5' } });
    const save = await screen.findByRole('button', { name: 'Save' });
    await fireEvent.click(save);

    await waitFor(() => {
      const updateCall = vi
        .mocked(mocks.mockBackendRequest)
        .mock.calls.find((call) => call[0] === 'settings.update');
      expect(updateCall).toBeDefined();
      expect(updateCall![1]).toEqual({
        changes: [{ path: 'agents.maxTopLevelAgents', value: 5 }],
      });
    });
  });

  it('issues settings.update for prMonitor.debounceSeconds when the debounce is saved (§6.9)', async () => {
    mocks.mockBackendRequest.mockImplementation(async (method: string) => {
      if (method === 'settings.list') return listResponse();
      if (method === 'settings.update') {
        return { applied: [{ path: 'prMonitor.debounceSeconds', value: 90 }] };
      }
      throw new Error(`Unexpected method: ${method}`);
    });

    await renderReady();

    const input = await screen.findByRole('spinbutton', {
      name: 'PR monitor change debounce in seconds',
    });
    await waitFor(() => {
      expect((input as HTMLInputElement).value).toBe('60');
    });
    await fireEvent.input(input, { target: { value: '90' } });
    const save = await screen.findByRole('button', { name: 'Save' });
    await fireEvent.click(save);

    await waitFor(() => {
      const updateCall = vi
        .mocked(mocks.mockBackendRequest)
        .mock.calls.find((call) => call[0] === 'settings.update');
      expect(updateCall).toBeDefined();
      expect(updateCall![1]).toEqual({
        changes: [{ path: 'prMonitor.debounceSeconds', value: 90 }],
      });
    });
  });

  it('issues settings.update for agents.maxDelegationDepth when the depth is saved', async () => {
    mocks.mockBackendRequest.mockImplementation(async (method: string) => {
      if (method === 'settings.list') return listResponse();
      if (method === 'settings.update') {
        return { applied: [{ path: 'agents.maxDelegationDepth', value: 0 }] };
      }
      throw new Error(`Unexpected method: ${method}`);
    });

    await renderReady();

    const input = await screen.findByRole('spinbutton', {
      name: 'Maximum sub-agent delegation depth',
    });
    await waitFor(() => {
      expect((input as HTMLInputElement).value).toBe('2');
    });
    await fireEvent.input(input, { target: { value: '0' } });
    const save = await screen.findByRole('button', { name: 'Save' });
    await fireEvent.click(save);

    await waitFor(() => {
      const updateCall = vi
        .mocked(mocks.mockBackendRequest)
        .mock.calls.find((call) => call[0] === 'settings.update');
      expect(updateCall).toBeDefined();
      expect(updateCall![1]).toEqual({
        changes: [{ path: 'agents.maxDelegationDepth', value: 0 }],
      });
    });
  });
});
