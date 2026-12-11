/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { store } from '$store/renderer/store';
import { AgentStatus, type AgentSession, type Workspace } from '$shared/types';
import { AgentId } from '$shared/types/branded-ids';
import { createAdmittedLegacyPrincipal } from '../../../../test/fixtures/admitted-legacy-principal';
import { setWorkspaceEntity } from '$store/renderer/slices/workspace/workspace-slice';
import { bulkUpsertSessions } from '$store/renderer/slices/agent-session/agent-session-slice';
import { transcriptHydrationSettled } from '$store/renderer/slices/chat-state/chat-state-slice';
import {
  installMockBackend,
  resetMockBackend,
} from '../../../../test/mocks/backend-transport.mock';
import ChatPanel from '../ChatPanel.svelte';
import PanelBannerHost from './mocks/PanelBannerHost.svelte';

vi.mock(
  '$lib/client/live/backend-transport',
  async () =>
    (await import('../../../../test/mocks/backend-transport.mock')).mockBackendTransportModule,
);
vi.mock('$features/workspace/workspace-detail-hydration', () => ({
  ensureWorkspaceDetail: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('$lib/components/patterns/notify', () => ({
  notify: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));
vi.mock('svelte-fa', async () => ({ default: (await import('./mocks/FaIcon.svelte')).default }));
vi.mock('$lib/components/ui/button', async () => ({
  Button: (await import('./mocks/Button.svelte')).default,
}));
vi.mock('../input/SimpleRichInput.svelte', async () => ({
  default: (await import('./mocks/SlotOnly.svelte')).default,
}));
vi.mock('../ChatMessage.svelte', async () => ({
  default: (await import('./mocks/SlotOnly.svelte')).default,
}));
vi.mock('../AgentCard.svelte', async () => ({
  default: (await import('./mocks/SlotOnly.svelte')).default,
}));
vi.mock('../AgentSubscriptions.svelte', async () => ({
  default: (await import('./mocks/SlotOnly.svelte')).default,
}));
vi.mock('../BackgroundHooksRow.svelte', async () => ({
  default: (await import('./mocks/SlotOnly.svelte')).default,
}));
vi.mock('../MonitoredScriptsRow.svelte', async () => ({
  default: (await import('./mocks/SlotOnly.svelte')).default,
}));
vi.mock('../AuroraBackground.svelte', async () => ({
  default: (await import('./mocks/SlotOnly.svelte')).default,
}));

const workspace = { id: 'status-bar-ws', title: 'Fix the build', myRole: 'owner' } as Workspace;
const agentId = AgentId('status-bar-agent');
const agentName = 'Remote agent';
const NODE = 'status-bar-node';
let dispose: () => void;

// The agent started on its machine after the setup script failed there.
const remoteAgent = {
  id: agentId,
  workspaceId: workspace.id,
  backendSessionId: null,
  name: agentName,
  status: AgentStatus.Idle,
  messages: [],
  createdAt: '2026-11-02T08:00:00.000Z',
  updatedAt: '2026-11-02T08:00:00.000Z',
  nodeId: NODE,
  nodeName: 'Mac mini',
  leaseId: `lease-${NODE}`,
  placement: { target: 'remote', checkout: 'isolated', os: 'macos', arch: 'aarch64', nodeId: NODE },
  setup: { state: 'failed', exitCode: 2 },
} as AgentSession;

beforeEach(() => {
  const backend = installMockBackend();
  backend.onRequest('agent.getQueue', () => ({ success: true, queue: [] }));
  dispose = store.init(createAdmittedLegacyPrincipal());
  store.dispatch(setWorkspaceEntity(workspace));
  store.dispatch(bulkUpsertSessions([remoteAgent]));
  store.dispatch(transcriptHydrationSettled(agentId));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  dispose();
  resetMockBackend();
  vi.unstubAllGlobals();
});

const statusBars = () => Array.from(document.querySelectorAll('[data-agent-status-bar]'));
const chat = () => screen.getByRole('region', { name: agentName });

describe('where the agent status bar shows', () => {
  it('shows at the top of the chat when the chat is not in a panel', async () => {
    render(ChatPanel, { props: { workspace, agentId, agentName, isActive: true } });

    await waitFor(() => expect(statusBars()).toHaveLength(1));
    expect(chat().contains(statusBars()[0])).toBe(true);
  });

  it("shows in the panel's banner, not in the chat, when the chat is in a panel", async () => {
    render(PanelBannerHost, { props: { workspace, agentId, agentName } });

    await waitFor(() => expect(statusBars()).toHaveLength(1));
    expect(screen.getByTestId('panel-banner-slot').contains(statusBars()[0])).toBe(true);
    expect(chat().contains(statusBars()[0])).toBe(false);
  });

  it('shows no bar for a chat that is not the active tab of its panel', async () => {
    render(PanelBannerHost, { props: { workspace, agentId, agentName, isActive: false } });

    await waitFor(() => expect(chat()).toBeTruthy());
    expect(statusBars()).toEqual([]);
  });

  it('keeps the setup output open while the chat is not the active tab', async () => {
    const setupLog = () => document.querySelector('[data-remote-setup-log]');
    const { rerender } = render(PanelBannerHost, { props: { workspace, agentId, agentName } });
    await waitFor(() => expect(statusBars()).toHaveLength(1));
    await fireEvent.click(statusBars()[0].querySelector('[aria-expanded]')!);
    expect(setupLog()).not.toBeNull();

    await rerender({ isActive: false });
    await waitFor(() => expect(statusBars()).toEqual([]));
    await rerender({ isActive: true });

    await waitFor(() => expect(setupLog()).not.toBeNull());
  });
});
