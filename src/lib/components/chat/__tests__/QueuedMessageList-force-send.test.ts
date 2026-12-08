/** @vitest-environment jsdom */
import { cleanup, render, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { store } from '$store/renderer/store';
import { AgentStatus, type AgentSession, type QueuedMessage, type Workspace } from '$shared/types';
import { createAdmittedLegacyPrincipal } from '../../../../test/fixtures/admitted-legacy-principal';
import { setWorkspaceEntity } from '$store/renderer/slices/workspace/workspace-slice';
import { bulkUpsertSessions } from '$store/renderer/slices/agent-session/agent-session-slice';
import { setForceSendSteers } from '$store/renderer/slices/user-preferences/user-preferences-slice';
import {
  queuedMessageMutationFinished,
  queuedMessageMutationRequested,
} from '$store/renderer/slices/agent-queue/agent-queue-slice';
import { selectQueuedMessageMutations } from '$store/renderer/slices/agent-queue/agent-queue-selectors';
import { sendQueuedMessagesNowRequested } from '$store/renderer/slices/chat-state/chat-state-slice';

vi.mock('../../ui/button/button.svelte', async () => ({
  default: (await import('./mocks/Button.svelte')).default,
}));

import QueuedMessageList from '../QueuedMessageList.svelte';

const WS = 'force-send-ws';
const AGENT = 'force-send-agent';
const SELF = 'local-legacy';

let dispose: () => void;

function queued(id: string, position = 0): QueuedMessage {
  return {
    id,
    content: `message ${id}`,
    queuedAt: '2026-10-03T12:00:00Z',
    position,
    messageMetadata: { fromPrincipalId: SELF },
  };
}

function initStore(options: {
  capability?: boolean;
  setting?: boolean;
  steerable?: boolean;
  status?: AgentStatus;
}) {
  const {
    capability = true,
    setting = true,
    steerable = true,
    status = AgentStatus.Processing,
  } = options;
  const principal = createAdmittedLegacyPrincipal();
  if (principal.principal?.snapshot) {
    principal.principal.snapshot = {
      ...principal.principal.snapshot,
      principal: { ...principal.principal.snapshot.principal, id: SELF },
      capabilities: {
        ...principal.principal.snapshot.capabilities,
        ...(capability ? { agentSteer: 1 } : {}),
      },
    };
  }
  dispose = store.init(principal);
  store.dispatch(setWorkspaceEntity({ id: WS, myRole: 'owner' } as Workspace));
  store.dispatch(
    bulkUpsertSessions([
      {
        id: AGENT,
        workspaceId: WS,
        status,
        steerable,
        messages: [],
      } as unknown as AgentSession,
    ]),
  );
  store.dispatch(setForceSendSteers(setting));
}

describe('store-backed QueuedMessageList forceSendQueued', () => {
  beforeEach(() => {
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
    dispose?.();
    document.body.innerHTML = '';
  });

  it.each([
    [
      'steers when capability, setting, steerable, and busy are all true',
      true,
      true,
      true,
      AgentStatus.Processing,
      'steer',
    ],
    ['interrupts when setting is off', true, false, true, AgentStatus.Processing, undefined],
    [
      'interrupts when agent is not steerable',
      true,
      true,
      false,
      AgentStatus.Processing,
      undefined,
    ],
    [
      'interrupts when daemon lacks agentSteer capability',
      false,
      true,
      true,
      AgentStatus.Processing,
      undefined,
    ],
    ['interrupts when agent is idle', true, true, true, AgentStatus.Idle, undefined],
  ] as const)('%s', async (_label, capability, setting, steerable, status, expectedMode) => {
    initStore({ capability, setting, steerable, status });
    const dispatch = vi.spyOn(store, 'dispatch');
    const { component } = render(QueuedMessageList, {
      props: {
        agentId: AGENT,
        workspaceId: WS,
        ownPrincipalId: SELF,
        messages: [queued('q-1')],
      },
    });

    expect(component.forceSendQueued()).toBe(true);

    await waitFor(() => {
      const call = dispatch.mock.calls.find(
        ([action]) =>
          typeof action === 'object' &&
          action !== null &&
          'type' in action &&
          action.type === queuedMessageMutationRequested.type,
      );
      expect(call).toBeDefined();
      const request = (call![0] as ReturnType<typeof queuedMessageMutationRequested>).payload[0];
      expect(request.messageId).toBe('q-1');
      expect(request.operation).toEqual(
        expectedMode ? { kind: 'sendNow', mode: expectedMode } : { kind: 'sendNow' },
      );
    });
  });

  it('dispatches sendQueuedMessagesNowRequested for multiple ready messages in interrupt mode even without onsendall (Dock parity)', async () => {
    initStore({
      capability: true,
      setting: false,
      steerable: true,
      status: AgentStatus.Processing,
    });
    const dispatch = vi.spyOn(store, 'dispatch');
    const { component } = render(QueuedMessageList, {
      props: {
        agentId: AGENT,
        workspaceId: WS,
        ownPrincipalId: SELF,
        messages: [queued('q-1', 0), queued('q-2', 1)],
      },
    });

    expect(component.forceSendQueued()).toBe(true);

    await waitFor(() => {
      const batchCall = dispatch.mock.calls.find(
        ([action]) =>
          typeof action === 'object' &&
          action !== null &&
          'type' in action &&
          action.type === sendQueuedMessagesNowRequested.type,
      );
      expect(batchCall).toBeDefined();
      const payload = (batchCall![0] as ReturnType<typeof sendQueuedMessagesNowRequested>).payload;
      expect(payload).toEqual([AGENT, WS, ['q-1', 'q-2']]);
    });
  });

  it('dispatches sequential steer mutations for multiple ready messages in store-backed steer mode', async () => {
    initStore({ capability: true, setting: true, steerable: true, status: AgentStatus.Processing });
    const requests: Array<ReturnType<typeof queuedMessageMutationRequested>['payload'][0]> = [];
    const originalDispatch = store.dispatch.bind(store);
    vi.spyOn(store, 'dispatch').mockImplementation(((action: unknown) => {
      const result = originalDispatch(action as never);
      if (
        typeof action === 'object' &&
        action !== null &&
        'type' in action &&
        action.type === queuedMessageMutationRequested.type
      ) {
        const req = (action as ReturnType<typeof queuedMessageMutationRequested>).payload[0];
        requests.push(req);
        queueMicrotask(() => {
          originalDispatch(
            queuedMessageMutationFinished(req.requestId, {
              status: 'succeeded',
              sendOutcome: 'delivered',
            }),
          );
        });
      }
      return result;
    }) as typeof store.dispatch);

    const { component } = render(QueuedMessageList, {
      props: {
        agentId: AGENT,
        workspaceId: WS,
        ownPrincipalId: SELF,
        messages: [queued('q-1', 0), queued('q-2', 1)],
      },
    });

    expect(component.forceSendQueued()).toBe(true);

    await waitFor(() => expect(requests).toHaveLength(2));
    expect(requests.map((r) => [r.messageId, r.operation])).toEqual([
      ['q-1', { kind: 'sendNow', mode: 'steer' }],
      ['q-2', { kind: 'sendNow', mode: 'steer' }],
    ]);
  });

  it('does not dispatch further steers when unmounted mid-batch', async () => {
    initStore({ capability: true, setting: true, steerable: true, status: AgentStatus.Processing });
    const requests: Array<ReturnType<typeof queuedMessageMutationRequested>['payload'][0]> = [];
    const originalDispatch = store.dispatch.bind(store);
    vi.spyOn(store, 'dispatch').mockImplementation(((action: unknown) => {
      const result = originalDispatch(action as never);
      if (
        typeof action === 'object' &&
        action !== null &&
        'type' in action &&
        action.type === queuedMessageMutationRequested.type
      ) {
        requests.push((action as ReturnType<typeof queuedMessageMutationRequested>).payload[0]);
      }
      return result;
    }) as typeof store.dispatch);

    const view = render(QueuedMessageList, {
      props: {
        agentId: AGENT,
        workspaceId: WS,
        ownPrincipalId: SELF,
        messages: [queued('q-1', 0), queued('q-2', 1)],
      },
    });

    expect(view.component.forceSendQueued()).toBe(true);
    await waitFor(() => expect(requests).toHaveLength(1));

    view.unmount();
    await Promise.resolve();
    await Promise.resolve();

    expect(requests).toHaveLength(1);
    expect(selectQueuedMessageMutations.select(store.state, AGENT, WS)).toEqual([]);
  });

  it('stops steering remaining messages when the active steer mutation is cancelled', async () => {
    initStore({ capability: true, setting: true, steerable: true, status: AgentStatus.Processing });
    const requests: Array<ReturnType<typeof queuedMessageMutationRequested>['payload'][0]> = [];
    const originalDispatch = store.dispatch.bind(store);
    vi.spyOn(store, 'dispatch').mockImplementation(((action: unknown) => {
      const result = originalDispatch(action as never);
      if (
        typeof action === 'object' &&
        action !== null &&
        'type' in action &&
        action.type === queuedMessageMutationRequested.type
      ) {
        const req = (action as ReturnType<typeof queuedMessageMutationRequested>).payload[0];
        requests.push(req);
        queueMicrotask(() => {
          originalDispatch(queuedMessageMutationFinished(req.requestId, { status: 'cancelled' }));
        });
      }
      return result;
    }) as typeof store.dispatch);

    const { component } = render(QueuedMessageList, {
      props: {
        agentId: AGENT,
        workspaceId: WS,
        ownPrincipalId: SELF,
        messages: [queued('q-1', 0), queued('q-2', 1)],
      },
    });

    expect(component.forceSendQueued()).toBe(true);
    await waitFor(() => expect(requests).toHaveLength(1));
    await Promise.resolve();
    await Promise.resolve();

    expect(requests).toHaveLength(1);
    expect(requests[0].messageId).toBe('q-1');
  });
});
