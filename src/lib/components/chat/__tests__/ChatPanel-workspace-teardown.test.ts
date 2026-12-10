/** @vitest-environment jsdom */
import { cleanup, render, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { store } from '$store/renderer/store';
import { AgentStatus, type AgentSession, type Workspace } from '$shared/types';
import { AgentId, WorkspaceId } from '$shared/types/branded-ids';
import { createAdmittedLegacyPrincipal } from '../../../../test/fixtures/admitted-legacy-principal';
import { setWorkspaceEntity } from '$store/renderer/slices/workspace/workspace-slice';
import { bulkUpsertSessions } from '$store/renderer/slices/agent-session/agent-session-slice';
import { transcriptHydrationSettled } from '$store/renderer/slices/chat-state/chat-state-slice';
import {
  setCollapseIntermediateOutput,
  setLabsCondensedConversationEnabled,
} from '$store/renderer/slices/user-preferences/user-preferences-slice';
import {
  installMockBackend,
  resetMockBackend,
  type MockBackendHandle,
} from '../../../../test/mocks/backend-transport.mock';
import ChatPanelWorkspaceTeardownHost from './ChatPanelWorkspaceTeardownHost.svelte';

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

const workspace = {
  id: WorkspaceId('ws-teardown'),
  title: 'Teardown Workspace',
  myRole: 'owner',
} as Workspace;
const agentId = AgentId('agent-teardown');

let dispose: () => void;
let backend: MockBackendHandle;

beforeEach(() => {
  backend = installMockBackend();
  backend.onRequest('agent.getQueue', () => ({ success: true, queue: [] }));
  dispose = store.init(createAdmittedLegacyPrincipal());
  store.dispatch(setWorkspaceEntity(workspace));
  store.dispatch(
    bulkUpsertSessions([
      {
        id: agentId,
        backendSessionId: null,
        workspaceId: workspace.id,
        name: 'Teardown Agent',
        status: AgentStatus.Idle,
        createdAt: '2026-12-10T05:00:00Z',
        updatedAt: '2026-12-10T05:00:05Z',
        messages: [
          {
            id: 'msg-user-1',
            role: 'user',
            contentBlocks: [{ type: 'text', text: 'Check the files' }],
            timestamp: '2026-12-10T05:00:00Z',
          },
          {
            id: 'msg-assistant-1',
            role: 'assistant',
            contentBlocks: [
              {
                type: 'tool_use',
                id: 'tool-1',
                name: 'read_file',
                input: { path: 'src/index.ts' },
              },
              {
                type: 'tool_result',
                tool_use_id: 'tool-1',
                content: 'ok',
              },
              {
                type: 'text',
                text: 'Done checking.',
              },
            ],
            timestamp: '2026-12-10T05:00:05Z',
          },
        ],
      } satisfies AgentSession,
    ]),
  );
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

describe('ChatPanel teardown when workspace becomes undefined', () => {
  it.each([
    { label: 'condensed conversation (LiveRequestConversation)', condensed: true },
    { label: 'standard conversation', condensed: false },
  ])('unmounts without TypeError in $label', async ({ condensed }) => {
    store.dispatch(setLabsCondensedConversationEnabled(condensed));
    store.dispatch(setCollapseIntermediateOutput(condensed));

    const errors: unknown[] = [];
    const onError = (event: ErrorEvent) => {
      errors.push(event.error ?? event.message);
      event.preventDefault();
    };
    window.addEventListener('error', onError);

    try {
      const { container, queryByTestId, rerender } = render(ChatPanelWorkspaceTeardownHost, {
        props: { workspaceId: workspace.id, agentId },
      });

      await waitFor(() => {
        expect(queryByTestId('workspace-teardown-host')).not.toBeNull();
        if (condensed) {
          expect(container.querySelector('[data-request-reply]')).not.toBeNull();
          expect(container.querySelector('[data-response-activity-id]')).not.toBeNull();
        }
      });

      // Flip the store-backed `$workspace` to `undefined` in an earlier
      // pre-effect in the same flush as tearing down the branch mounting
      // `ChatPanel`, forcing Svelte 5's `teardown_view` to re-evaluate child
      // `workspaceId` prop deriveds against the undefined `workspace`.
      await rerender({ workspaceId: 'ws-missing', agentId, mounted: false });

      await waitFor(() => expect(queryByTestId('workspace-teardown-host')).toBeNull());
      expect(errors).toEqual([]);
    } finally {
      window.removeEventListener('error', onError);
    }
  });
});
