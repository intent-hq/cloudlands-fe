/**
 * Unit tests for the deep-open helper (openMessage).
 *
 * The backend seam (`appClient.agents.getConversation`), the store, and
 * SvelteKit's `goto` are all mocked; the tests assert the navigation +
 * hydration + hand-off choreography, including the §5.5 `aroundMessageId`
 * seek path for messages absent from the (pruned) store.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockDispatch, mockState, mockGetConversation } = vi.hoisted(() => ({
  mockDispatch: vi.fn(),
  mockState: { value: {} as Record<string, unknown> },
  mockGetConversation: vi.fn(),
}));

vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');
  return createAppStoreMockModule({
    state: () => mockState.value,
    dispatch: mockDispatch,
  });
});

vi.mock('$lib/client', () => ({
  appClient: { agents: { getConversation: mockGetConversation } },
}));

vi.mock('$store/renderer/slices/app-layout/app-layout-slice', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/app-layout/app-layout-slice')>()),
  openAgentTabRequested: Object.assign(
    (...args: unknown[]) => ({ type: 'appLayout/openAgentTabRequested', payload: args }),
    { type: 'appLayout/openAgentTabRequested' },
  ),
}));

vi.mock('$store/renderer/slices/agent-session/agent-session-slice', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/agent-session/agent-session-slice')
  >()),
  setHistoryOldestReached: (agentId: string) => ({
    type: 'agentSessions/setHistoryOldestReached',
    payload: [agentId],
  }),
  seedHistoryAround: Object.assign(
    (...args: unknown[]) => ({ type: 'agentSessions/seedHistoryAround', payload: args }),
    { type: 'agentSessions/seedHistoryAround' },
  ),
}));

vi.mock('$store/renderer/slices/sidebar-nav/sidebar-nav-slice', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/sidebar-nav/sidebar-nav-slice')
  >()),
  setChiefActiveAgentId: (agentId: string) => ({
    type: 'sidebarNav/setChiefActiveAgentId',
    payload: [agentId],
  }),
  openPanel: (panel: string) => ({ type: 'sidebarNav/openPanel', payload: [panel] }),
}));

vi.mock(
  '$store/renderer/slices/workspace-agents/workspace-agents-slice',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace-agents/workspace-agents-slice')
    >()),
    setActiveAgentId: (workspaceId: string, agentId: string) => ({
      type: 'workspaceAgents/setActiveAgentId',
      payload: [workspaceId, agentId],
    }),
  }),
);

import { goto } from '$app/navigation';
import {
  openMessage,
  seekConversationToMessage,
  type OpenMessageEventDetail,
} from './open-message';

function stateWith({
  messages = [] as Array<{ id: string }>,
  hydration,
}: {
  messages?: Array<{ id: string }>;
  hydration?: 'loading' | 'settled';
}) {
  return {
    agentSessions: { byAgentId: { 'agent-1': { messages, workspaceId: 'ws-1' } } },
    chatState: {
      byAgentId: hydration ? { 'agent-1': { transcriptHydration: hydration } } : {},
    },
  };
}

function setPathname(pathname: string) {
  Object.defineProperty(window, 'location', {
    value: { pathname },
    writable: true,
  });
}

describe('openMessage', () => {
  let handoffs: OpenMessageEventDetail[];
  const captureHandoff = (event: Event) => {
    handoffs.push((event as CustomEvent<OpenMessageEventDetail>).detail);
  };
  beforeEach(() => {
    vi.useFakeTimers();
    handoffs = [];
    window.addEventListener('chat:open-message', captureHandoff);
    vi.clearAllMocks();
    (goto as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
    mockState.value = stateWith({ messages: [{ id: 'msg-1' }] });
    setPathname('/workspace/ws-1');
  });

  afterEach(() => {
    window.removeEventListener('chat:open-message', captureHandoff);
    vi.useRealTimers();
  });

  it('opens the agent tab and dispatches the scroll hand-off when the message is loaded', async () => {
    const eventListener = vi.fn();
    window.addEventListener('chat:open-message', eventListener);

    const done = openMessage({
      workspaceId: 'ws-1',
      agentId: 'agent-1',
      messageId: 'msg-1',
      query: 'hello world',
    });
    await vi.runAllTimersAsync();
    await done;

    // Already on /workspace/ws-1 — no route navigation.
    expect(goto).not.toHaveBeenCalled();
    expect(mockDispatch).toHaveBeenCalledWith({
      type: 'appLayout/openAgentTabRequested',
      payload: ['ws-1', { agentId: 'agent-1' }],
    });
    // Message already in the store — no seek fetch.
    expect(mockGetConversation).not.toHaveBeenCalled();
    expect(eventListener).toHaveBeenCalled();
    const detail = (eventListener.mock.calls[0][0] as CustomEvent).detail;
    expect(detail).toMatchObject({
      agentId: 'agent-1',
      messageId: 'msg-1',
      query: 'hello world',
    });
    expect(detail.requestId).toEqual(expect.any(String));

    window.removeEventListener('chat:open-message', eventListener);
  });

  it('targets the already-open tab without changing the route or opening another viewer', async () => {
    setPathname('/workspace/ws-OTHER');
    await openMessage({
      workspaceId: 'ws-1',
      agentId: 'agent-1',
      messageId: 'msg-1',
      contentAlreadyOpen: true,
      targetTabId: 'right-pane-agent-tab',
    });
    await vi.runAllTimersAsync();

    expect(goto).not.toHaveBeenCalled();
    expect(mockDispatch).not.toHaveBeenCalled();
    expect(handoffs).toHaveLength(5);
    expect(handoffs.every((detail) => detail.targetTabId === 'right-pane-agent-tab')).toBe(true);
  });

  it('abandons older hydration when a newer message is selected', async () => {
    const older = openMessage({
      workspaceId: 'ws-1',
      agentId: 'agent-1',
      messageId: 'msg-old',
      contentAlreadyOpen: true,
      targetTabId: 'target-tab',
    });
    await openMessage({
      workspaceId: 'ws-1',
      agentId: 'agent-1',
      messageId: 'msg-1',
      contentAlreadyOpen: true,
      targetTabId: 'target-tab',
    });
    await vi.runAllTimersAsync();
    await older;

    expect(mockGetConversation).not.toHaveBeenCalled();
    expect(handoffs.map((detail) => detail.messageId)).toEqual(Array(5).fill('msg-1'));
  });

  it('does not install an old seek response after a newer loaded destination wins', async () => {
    mockState.value = stateWith({ messages: [{ id: 'msg-1' }], hydration: 'settled' });
    let finishSeek!: (page: { messages: Array<{ id: string }> }) => void;
    mockGetConversation.mockReturnValueOnce(
      new Promise((resolve) => {
        finishSeek = resolve;
      }),
    );
    const older = openMessage({
      workspaceId: 'ws-1',
      agentId: 'agent-1',
      messageId: 'msg-old',
      contentAlreadyOpen: true,
      targetTabId: 'target-tab',
    });
    await vi.advanceTimersByTimeAsync(300);
    expect(mockGetConversation).toHaveBeenCalledTimes(1);
    await openMessage({
      workspaceId: 'ws-1',
      agentId: 'agent-1',
      messageId: 'msg-1',
      contentAlreadyOpen: true,
      targetTabId: 'target-tab',
    });
    finishSeek({ messages: [{ id: 'msg-old' }] });
    await older;
    await vi.runAllTimersAsync();

    expect(mockDispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'agentSessions/seedHistoryAround' }),
    );
    expect(handoffs.map((detail) => detail.messageId)).toEqual(Array(5).fill('msg-1'));
  });

  it('cancels old retries and the handed-off frame when another tab becomes the destination', async () => {
    await openMessage({
      workspaceId: 'ws-1',
      agentId: 'agent-1',
      messageId: 'msg-1',
      contentAlreadyOpen: true,
      targetTabId: 'old-tab',
    });
    await vi.advanceTimersByTimeAsync(150);
    expect(handoffs).toHaveLength(1);
    const first = handoffs[0];
    await openMessage({
      workspaceId: 'ws-1',
      agentId: 'agent-1',
      messageId: 'msg-1',
      contentAlreadyOpen: true,
      targetTabId: 'new-tab',
    });
    await vi.runAllTimersAsync();

    expect(first.signal?.aborted).toBe(true);
    expect(handoffs.slice(1).map((detail) => detail.targetTabId)).toEqual(Array(5).fill('new-tab'));
  });

  it('lets the caller cancel pending hydration when navigating to non-message content', async () => {
    const controller = new AbortController();
    const opening = openMessage({
      workspaceId: 'ws-1',
      agentId: 'agent-1',
      messageId: 'msg-old',
      contentAlreadyOpen: true,
      targetTabId: 'target-tab',
      signal: controller.signal,
    });
    controller.abort();
    await vi.runAllTimersAsync();
    await opening;

    expect(mockGetConversation).not.toHaveBeenCalled();
    expect(handoffs).toEqual([]);
  });

  it('does nothing for a destination the caller already cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    await openMessage({
      workspaceId: 'ws-1',
      agentId: 'agent-1',
      messageId: 'msg-1',
      signal: controller.signal,
    });
    await vi.runAllTimersAsync();

    expect(mockDispatch).not.toHaveBeenCalled();
    expect(goto).not.toHaveBeenCalled();
    expect(handoffs).toEqual([]);
  });

  it('navigates to the workspace route when opened cross-workspace', async () => {
    setPathname('/workspace/ws-OTHER');
    (goto as ReturnType<typeof vi.fn>).mockImplementationOnce(async (route: string) => {
      setPathname(route);
    });

    const done = openMessage({ workspaceId: 'ws-1', agentId: 'agent-1', messageId: 'msg-1' });
    await vi.runAllTimersAsync();
    await done;

    expect(goto).toHaveBeenCalledWith('/workspace/ws-1');
    const types = mockDispatch.mock.calls.map(([action]) => action.type);
    // The workspace tab opens (shared helper) before the agent tab.
    expect(mockDispatch).toHaveBeenCalledWith({
      type: 'tabState/openWorkspaceTab',
      payload: ['ws-1'],
    });
    expect(types.indexOf('tabState/openWorkspaceTab')).toBeLessThan(
      types.indexOf('appLayout/openAgentTabRequested'),
    );
    expect(mockDispatch).toHaveBeenCalledWith({
      type: 'appLayout/openAgentTabRequested',
      payload: ['ws-1', { agentId: 'agent-1' }],
    });
  });

  it('fails closed without opening an agent tab when workspace navigation fails', async () => {
    setPathname('/workspace/ws-OTHER');
    (goto as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('workspace not found'));

    await openMessage({ workspaceId: 'ws-stale', agentId: 'agent-1', messageId: 'msg-1' });

    expect(goto).toHaveBeenCalledWith('/workspace/ws-stale');
    expect(mockDispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'appLayout/openAgentTabRequested' }),
    );
    expect(mockGetConversation).not.toHaveBeenCalled();
  });

  it('fails closed when HUD navigation returns without leaving the HUD', async () => {
    setPathname('/hud');
    const eventListener = vi.fn();
    window.addEventListener('chat:open-message', eventListener);

    await openMessage({ workspaceId: 'ws-1', agentId: 'agent-1', messageId: 'msg-1' });
    await vi.runAllTimersAsync();

    expect(goto).not.toHaveBeenCalled();
    expect(mockDispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'agentSessions/seedHistoryAround' }),
    );
    expect(mockGetConversation).not.toHaveBeenCalled();
    expect(eventListener).not.toHaveBeenCalled();

    window.removeEventListener('chat:open-message', eventListener);
  });

  it('opens Home and selects the exact Assistant thread', async () => {
    const done = openMessage({
      workspaceId: '__chief__',
      agentId: 'agent-1',
      messageId: 'msg-1',
    });
    await vi.runAllTimersAsync();
    await done;

    expect(goto).toHaveBeenCalledWith('/');
    expect(mockDispatch).toHaveBeenCalledWith({
      type: 'sidebarNav/setChiefActiveAgentId',
      payload: ['agent-1'],
    });
    expect(mockDispatch).toHaveBeenCalledWith({
      type: 'workspaceAgents/setActiveAgentId',
      payload: ['__chief__', 'agent-1'],
    });
    expect(mockDispatch).toHaveBeenCalledWith({
      type: 'sidebarNav/openPanel',
      payload: ['chief'],
    });
    expect(mockDispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'appLayout/openAgentTabRequested' }),
    );
  });

  it('seeks the page via aroundMessageId when the message is absent after hydration settles', async () => {
    // Old message pruned from the (500-cap) store; hydration settled without it.
    mockState.value = stateWith({ messages: [{ id: 'msg-recent' }], hydration: 'settled' });
    const seekPage = {
      messages: [{ id: 'msg-old-1' }, { id: 'msg-1' }, { id: 'msg-old-2' }],
      truncated: true,
      totalMessages: 900,
      nextToken: 'older',
      prevToken: 'newer',
    };
    mockGetConversation.mockImplementation(async () => {
      // The seedHistoryAround upsert lands the seek page in the store.
      mockState.value = stateWith({ messages: seekPage.messages, hydration: 'settled' });
      return seekPage;
    });
    const eventListener = vi.fn();
    window.addEventListener('chat:open-message', eventListener);

    const done = openMessage({ workspaceId: 'ws-1', agentId: 'agent-1', messageId: 'msg-1' });
    await vi.runAllTimersAsync();
    await done;

    expect(mockGetConversation).toHaveBeenCalledWith(
      'agent-1',
      5,
      undefined,
      'msg-1',
      undefined,
      'ws-1',
    );
    expect(mockDispatch).toHaveBeenCalledWith({
      type: 'agentSessions/seedHistoryAround',
      payload: ['agent-1', seekPage.messages, undefined],
    });
    expect(eventListener).toHaveBeenCalled();

    window.removeEventListener('chat:open-message', eventListener);
  });

  it('falls back gracefully (no scroll event) when the message no longer exists', async () => {
    mockState.value = stateWith({ messages: [], hydration: 'settled' });
    // Daemon rejects an unknown message id with -32602.
    mockGetConversation.mockRejectedValue(new Error('unknown message id: msg-gone'));
    const eventListener = vi.fn();
    window.addEventListener('chat:open-message', eventListener);

    const done = openMessage({ workspaceId: 'ws-1', agentId: 'agent-1', messageId: 'msg-gone' });
    await vi.runAllTimersAsync();
    await done;

    // Conversation still opened (tab dispatch) but no scroll hand-off.
    expect(mockDispatch).toHaveBeenCalledWith({
      type: 'appLayout/openAgentTabRequested',
      payload: ['ws-1', { agentId: 'agent-1' }],
    });
    expect(mockDispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'agentSessions/seedHistoryAround' }),
    );
    expect(eventListener).not.toHaveBeenCalled();

    window.removeEventListener('chat:open-message', eventListener);
  });

  it('waits for hydration to land the message before dispatching the hand-off', async () => {
    // Message not yet in the store; hydration in flight.
    mockState.value = stateWith({ messages: [], hydration: 'loading' });
    const eventListener = vi.fn();
    window.addEventListener('chat:open-message', eventListener);

    const done = openMessage({ workspaceId: 'ws-1', agentId: 'agent-1', messageId: 'msg-1' });
    // Let a couple of polls elapse, then land the message.
    await vi.advanceTimersByTimeAsync(400);
    mockState.value = stateWith({ messages: [{ id: 'msg-1' }], hydration: 'settled' });
    await vi.runAllTimersAsync();
    await done;

    expect(mockGetConversation).not.toHaveBeenCalled();
    expect(eventListener).toHaveBeenCalled();

    window.removeEventListener('chat:open-message', eventListener);
  });
});

// The navigator's jump-to-unloaded path (ChatPanel.navigateToUserMessage)
// reuses this seek + replace directly, without the tab-opening choreography.
describe('seekConversationToMessage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockState.value = stateWith({ messages: [] });
  });

  it('seeds the history with the page containing the message and returns true', async () => {
    const seekPage = {
      messages: [{ id: 'msg-old-1' }, { id: 'msg-target' }, { id: 'msg-old-2' }],
      truncated: true,
      totalMessages: 900,
      nextToken: 'older',
      prevToken: 'newer',
    };
    mockGetConversation.mockImplementation(async () => {
      // The seedHistoryAround upsert lands the seek page in the store.
      mockState.value = stateWith({ messages: seekPage.messages });
      return seekPage;
    });

    await expect(seekConversationToMessage('agent-1', 'msg-target')).resolves.toBe(true);

    expect(mockGetConversation).toHaveBeenCalledWith(
      'agent-1',
      5,
      undefined,
      'msg-target',
      undefined,
      'ws-1',
    );
    expect(mockDispatch).toHaveBeenCalledWith({
      type: 'agentSessions/seedHistoryAround',
      payload: ['agent-1', seekPage.messages, undefined],
    });
  });

  it('returns false without replacing when the returned page lacks the message', async () => {
    mockGetConversation.mockResolvedValue({
      messages: [{ id: 'msg-other' }],
      truncated: false,
      totalMessages: 1,
      nextToken: null,
      prevToken: null,
    });

    await expect(seekConversationToMessage('agent-1', 'msg-target')).resolves.toBe(false);

    expect(mockDispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'agentSessions/seedHistoryAround' }),
    );
  });

  it('returns false gracefully when the seek is rejected (message deleted)', async () => {
    mockGetConversation.mockRejectedValue(new Error('unknown message id: msg-target'));

    await expect(seekConversationToMessage('agent-1', 'msg-target')).resolves.toBe(false);

    expect(mockDispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'agentSessions/seedHistoryAround' }),
    );
  });
});
