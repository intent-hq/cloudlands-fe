import { runSaga, stdChannel } from 'redux-saga';
import type { Action } from '@redux-saga/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CHIEF_WORKSPACE_ID } from '$shared/types/branded-ids';

const marks = vi.hoisted(() => ({
  boundary: vi.fn(),
  finish: vi.fn(),
  focus: vi.fn(),
  hydrated: vi.fn(),
  release: vi.fn(),
  send: vi.fn(),
  view: vi.fn(),
}));
vi.mock('$features/agent/mark-agent-seen', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$features/agent/mark-agent-seen')>();
  return {
    ...actual,
    markAgentSeenAtBoundary: marks.boundary,
    markAgentSeenOnTranscriptHydrated: marks.hydrated,
    markAgentSeenOnTurnFinish: marks.finish,
    markAgentSeenOnUserSend: marks.send,
    markAgentSeenOnView: marks.view,
    markAgentSeenOnWindowFocus: marks.focus,
    releaseViewAwaitingTranscript: marks.release,
  };
});

import {
  acquireChatInterestLease,
  HYDRATION_LEASE_HOLDER_PREFIX,
  releaseChatInterestLease,
} from '$features/agent/utils/chat-interest-leases';
import {
  clearChatScrollCacheForTests,
  getCachedChatScroll,
  setCachedChatScroll,
} from '$lib/components/chat/chat-scroll-cache';
import {
  resolveLatchedDividerAnchor,
  resolveNewMessagesDividerAnchor,
} from '$lib/components/chat/new-messages-divider';
import { replaceMessages } from '../../agent-session/agent-session-slice';
import { chatTurnEnded, sendMessage } from '../../chat-state/chat-state-slice';
import { closeTab } from '../../panel-layout/panel-layout-slice';
import { closePanel, sidebarNavReducer } from '../../sidebar-nav/sidebar-nav-slice';
import { openWorkspaceTab } from '../../tab-state/tab-state-slice';
import { agentStreamUpdateReceived } from '../../workspace-agents/workspace-agents-stream-slice';
import { workspaceUnmounted } from '../../workspace-lifecycle/workspace-lifecycle-slice';
import type { StoreState } from '../../../types';
import type { DividerBoundarySnapshot } from '../unread-tracking-selectors';
import {
  chatViewEnded,
  clearCurrentlyViewedAgent,
  markAgentAsViewed,
  startDividerSession,
  unreadTrackingReducer,
} from '../unread-tracking-slice';
import { detectDividerSessionBoundary, unreadTrackingSaga } from './unread-tracking-saga';

const snapshot = (overrides: Partial<DividerBoundarySnapshot> = {}): DividerBoundarySnapshot => ({
  activeWorkspaceId: 'ws-1',
  chiefCardVisible: false,
  chiefSessionAgentIds: [],
  dividerSessionAgentIds: [],
  openAgentTabIds: [],
  ...overrides,
});

function state(
  current: DividerBoundarySnapshot,
  agentSessionsByAgentId: Record<string, { messages: unknown[]; isStreaming?: boolean }> = {},
  currentlyViewedAgentId: string | null = null,
): StoreState {
  return {
    tabState: { currentTabId: current.activeWorkspaceId },
    sidebarNav: {
      panelItem: current.chiefCardVisible ? 'chief' : null,
    },
    unreadTracking: {
      currentlyViewedAgentId,
      dividerSessionByAgentId: Object.fromEntries(
        current.dividerSessionAgentIds.map((id) => [id, { anchorId: null }]),
      ),
      watchedStreamingTailByAgentId: {},
    },
    agentSessions: {
      byAgentId: agentSessionsByAgentId,
      agentIdsByWorkspace: { [CHIEF_WORKSPACE_ID]: current.chiefSessionAgentIds },
    },
    panelLayout: {
      byWorkspaceId: {
        'ws-1': {
          panels: {
            main: {
              id: 'main',
              activeTabId: null,
              tabs: current.openAgentTabIds.map((agentId) => ({
                id: `tab-${agentId}`,
                type: 'agent',
                agentId,
                title: agentId,
                closable: true,
              })),
            },
          },
        },
      },
    },
  } as unknown as StoreState;
}

const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

function startSaga(
  channel: ReturnType<typeof stdChannel>,
  dispatch: ReturnType<typeof vi.fn>,
  getState: () => StoreState,
) {
  const listeners = new Set<() => void>();
  const reduxStore = {
    getState,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const task = runSaga(
    { channel, dispatch, getState, context: { reduxStore } },
    unreadTrackingSaga,
  );
  return { task, notify: () => listeners.forEach((listener) => listener()) };
}

describe('detectDividerSessionBoundary', () => {
  it('detects only sessions whose previously open tab closed', () => {
    const previous = snapshot({
      dividerSessionAgentIds: ['a1', 'chief-1'],
      openAgentTabIds: ['a1'],
    });
    const current = snapshot({ dividerSessionAgentIds: ['a1', 'chief-1'] });
    expect(detectDividerSessionBoundary(previous, current, closeTab.type)).toEqual({
      kind: 'tab-close',
      agentIds: ['a1'],
    });
  });

  it('exempts chief sessions from workspace switches', () => {
    const previous = snapshot({ dividerSessionAgentIds: ['a1', 'chief-1'] });
    const current = snapshot({
      activeWorkspaceId: 'ws-2',
      dividerSessionAgentIds: ['a1', 'chief-1'],
      chiefSessionAgentIds: ['chief-1'],
    });
    expect(detectDividerSessionBoundary(previous, current, openWorkspaceTab.type)).toEqual({
      kind: 'workspace-switch',
      agentIds: ['a1'],
      previousWorkspaceId: 'ws-1',
      nextWorkspaceId: 'ws-2',
    });
  });
});

describe('unreadTrackingSaga', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearChatScrollCacheForTests();
  });

  it('owns user-send and terminal-stream mark-seen triggers', async () => {
    const channel = stdChannel();
    const current = snapshot();
    const { task } = startSaga(channel, vi.fn(), () => state(current));
    channel.put(sendMessage('a1', { wsId: 'ws-1', text: 'hello' }));
    channel.put(
      agentStreamUpdateReceived({
        agentId: 'a1',
        handlerSessionId: 'handler-1',
        source: 'sendMessage',
        eventType: 'complete',
      }),
    );
    await settle();
    expect(marks.send).toHaveBeenCalledWith('a1');
    expect(marks.finish).toHaveBeenCalledWith('a1');
    task.cancel();
    await task.toPromise();
  });

  it('triggers markAgentSeenOnTurnFinish on chatTurnEnded (covers text-only turns without stream accumulator)', async () => {
    const channel = stdChannel();
    const current = snapshot();
    const { task } = startSaga(channel, vi.fn(), () => state(current));
    channel.put(chatTurnEnded('a1', false));
    await settle();
    expect(marks.finish).toHaveBeenCalledWith('a1');
    task.cancel();
    await task.toPromise();
  });

  it('triggers markAgentSeenOnWindowFocus for the currently viewed agent on window focus', async () => {
    const channel = stdChannel();
    const current = snapshot();
    let viewedAgentId: string | null = 'a1';
    const { task } = startSaga(channel, vi.fn(), () => state(current, {}, viewedAgentId));
    await settle();

    window.dispatchEvent(new Event('focus'));
    await settle();
    expect(marks.focus).toHaveBeenCalledTimes(1);
    expect(marks.focus).toHaveBeenCalledWith('a1');

    viewedAgentId = null;
    window.dispatchEvent(new Event('focus'));
    await settle();
    expect(marks.focus).toHaveBeenCalledTimes(1);

    task.cancel();
    await task.toPromise();
  });

  it('owns the view trigger: markAgentAsViewed schedules markAgentSeenOnView', async () => {
    // Opening an already-finished conversation: the panel dispatches
    // markAgentAsViewed and the saga schedules the (self-gating) view
    // trigger — this is the only path that can clear an agent whose turn
    // finished before the conversation was opened.
    const channel = stdChannel();
    const current = snapshot();
    const { task } = startSaga(channel, vi.fn(), () => state(current));
    channel.put(markAgentAsViewed('a1'));
    await settle();
    expect(marks.view).toHaveBeenCalledWith('a1');
    task.cancel();
    await task.toPromise();
  });

  it('re-arms the view trigger when the viewed agent transcript hydrates late', async () => {
    // Remote daemon: the chat.subscribe seq-0 snapshot (replaceMessages) can
    // land after the view debounce fired against an empty transcript; it must
    // re-trigger the view path for the agent still on screen — exactly once.
    const channel = stdChannel();
    const current = snapshot();
    const { task } = startSaga(channel, vi.fn(), () => state(current, {}, 'a1'));
    channel.put(replaceMessages('a1', []));
    await settle();
    expect(marks.hydrated).toHaveBeenCalledTimes(1);
    expect(marks.hydrated).toHaveBeenCalledWith('a1');
    task.cancel();
    await task.toPromise();
  });

  it('releases the late-transcript re-arm when the viewed conversation is cleared', async () => {
    const channel = stdChannel();
    const current = snapshot();
    const { task } = startSaga(channel, vi.fn(), () => state(current, {}, null));
    channel.put(clearCurrentlyViewedAgent());
    await settle();
    expect(marks.release).toHaveBeenCalledTimes(1);
    task.cancel();
    await task.toPromise();
  });

  it('keeps the re-arm when a scoped clear was ignored because another agent is viewed', async () => {
    // A deactivating background panel's trailing clear(a1) after a2 became
    // viewed is a reducer no-op (monorepo#1215); it must not release a2's arm.
    const channel = stdChannel();
    const current = snapshot();
    const { task } = startSaga(channel, vi.fn(), () => state(current, {}, 'a2'));
    channel.put(clearCurrentlyViewedAgent('a1'));
    await settle();
    expect(marks.release).not.toHaveBeenCalled();
    task.cancel();
    await task.toPromise();
  });

  it('ignores transcript hydration for agents that are not the viewed one', async () => {
    const channel = stdChannel();
    const current = snapshot();
    const { task } = startSaga(channel, vi.fn(), () => state(current, {}, 'a1'));
    channel.put(replaceMessages('a2', []));
    await settle();
    expect(marks.hydrated).not.toHaveBeenCalled();
    task.cancel();
    await task.toPromise();
  });

  it('marks and ends a divider session when its tab closes', async () => {
    const channel = stdChannel();
    let current = snapshot({ dividerSessionAgentIds: ['a1'], openAgentTabIds: ['a1'] });
    const dispatch = vi.fn();
    const { task } = startSaga(channel, dispatch, () => state(current));
    await settle();
    current = snapshot({ dividerSessionAgentIds: ['a1'] });
    channel.put(closeTab('ws-1', 'tab-a1'));
    await settle();
    expect(marks.boundary).toHaveBeenCalledWith(['a1']);
    expect(dispatch).toHaveBeenCalledWith({
      type: 'unreadTracking/endDividerSession',
      payload: ['a1'],
    });
    task.cancel();
    await task.toPromise();
  });

  // Regression: a conversation shown outside a panel-layout agent tab (the
  // Home preview's chat) never hit a tab-close or workspace-switch boundary,
  // so leaving it in Home neither advanced the seen marker nor ended its
  // divider session — the "New messages" divider stayed stale on return.
  it('marks and ends a divider session when a chat view ends outside a tab', async () => {
    setCachedChatScroll('ws-1', 'a1', { scrollTop: 987, shouldFollowBottom: false });
    const channel = stdChannel();
    const current = snapshot({ activeWorkspaceId: null, dividerSessionAgentIds: ['a1'] });
    const dispatch = vi.fn();
    const { task } = startSaga(channel, dispatch, () => state(current));
    await settle();
    channel.put(chatViewEnded('a1'));
    await settle();
    expect(marks.boundary).toHaveBeenCalledWith(['a1']);
    expect(dispatch).toHaveBeenCalledWith({
      type: 'unreadTracking/endDividerSession',
      payload: ['a1'],
    });
    expect(getCachedChatScroll('ws-1', 'a1')).toBeUndefined();
    task.cancel();
    await task.toPromise();
  });

  it('records the watched streaming tail when a chat view ends mid-reply', async () => {
    const channel = stdChannel();
    const current = snapshot({ activeWorkspaceId: null, dividerSessionAgentIds: ['a1'] });
    const dispatch = vi.fn();
    const agentSessionsByAgentId = {
      a1: {
        isStreaming: true,
        messages: [
          { id: 'msg-1', role: 'user', isStreaming: false },
          { id: 'msg-2', role: 'assistant', isStreaming: true },
        ],
      },
    };
    const { task } = startSaga(channel, dispatch, () => state(current, agentSessionsByAgentId));
    await settle();
    channel.put(chatViewEnded('a1'));
    await settle();
    expect(marks.boundary).toHaveBeenCalledWith(['a1']);
    expect(dispatch).toHaveBeenCalledWith({
      type: 'unreadTracking/recordWatchedStreamingTail',
      payload: ['a1', 'msg-1'],
    });
    task.cancel();
    await task.toPromise();
  });

  it('keeps the divider session when another live panel still shows the agent', async () => {
    setCachedChatScroll('ws-1', 'a1', { scrollTop: 987, shouldFollowBottom: false });
    const channel = stdChannel();
    const current = snapshot({ dividerSessionAgentIds: ['a1'], openAgentTabIds: ['a1'] });
    const dispatch = vi.fn();
    const { task } = startSaga(channel, dispatch, () => state(current));
    await settle();
    acquireChatInterestLease('a1', 'split-panel');
    try {
      channel.put(chatViewEnded('a1'));
      await settle();
    } finally {
      releaseChatInterestLease('a1', 'split-panel');
    }
    expect(marks.boundary).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'unreadTracking/endDividerSession' }),
    );
    expect(getCachedChatScroll('ws-1', 'a1')).toEqual({
      scrollTop: 987,
      shouldFollowBottom: false,
    });
    task.cancel();
    await task.toPromise();
  });

  // Review regression: a background history hydration still holding its
  // lease after the user left must not swallow the boundary for good.
  it('still ends the divider session while only a hydration lease is held', async () => {
    const channel = stdChannel();
    const current = snapshot({ activeWorkspaceId: null, dividerSessionAgentIds: ['a1'] });
    const dispatch = vi.fn();
    const { task } = startSaga(channel, dispatch, () => state(current));
    await settle();
    const hydrationHolder = `${HYDRATION_LEASE_HOLDER_PREFIX}7`;
    acquireChatInterestLease('a1', hydrationHolder);
    try {
      channel.put(chatViewEnded('a1'));
      await settle();
    } finally {
      releaseChatInterestLease('a1', hydrationHolder);
    }
    expect(marks.boundary).toHaveBeenCalledWith(['a1']);
    expect(dispatch).toHaveBeenCalledWith({
      type: 'unreadTracking/endDividerSession',
      payload: ['a1'],
    });
    task.cancel();
    await task.toPromise();
  });

  it('ignores a chat view end when no divider viewing session started', async () => {
    const channel = stdChannel();
    const current = snapshot({ activeWorkspaceId: null });
    const dispatch = vi.fn();
    const { task } = startSaga(channel, dispatch, () => state(current));
    await settle();
    channel.put(chatViewEnded('a1'));
    channel.put(chatViewEnded(''));
    await settle();
    expect(marks.boundary).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'unreadTracking/endDividerSession' }),
    );
    task.cancel();
    await task.toPromise();
  });

  it('marks and ends a Chief divider session when the Assistant destination closes', async () => {
    const channel = stdChannel();
    let current = snapshot({
      chiefCardVisible: true,
      chiefSessionAgentIds: ['chief-1'],
      dividerSessionAgentIds: ['chief-1'],
    });
    const dispatch = vi.fn();
    const { task } = startSaga(channel, dispatch, () => state(current));
    await settle();
    current = snapshot({
      chiefSessionAgentIds: ['chief-1'],
      dividerSessionAgentIds: ['chief-1'],
    });
    channel.put(closePanel());
    await settle();
    expect(marks.boundary).toHaveBeenCalledWith(['chief-1']);
    expect(dispatch).toHaveBeenCalledWith({
      type: 'unreadTracking/endDividerSession',
      payload: ['chief-1'],
    });
    task.cancel();
    await task.toPromise();
  });

  it.each(['old-seen', null])(
    'refreshes the Assistant divider after Home unmount with previous anchor %s',
    async (anchorId) => {
      const channel = stdChannel();
      let current = state(
        snapshot({
          chiefCardVisible: true,
          chiefSessionAgentIds: ['chief-1'],
          dividerSessionAgentIds: ['a1'],
        }),
      );
      const dispatch = vi.fn((action: Action) => {
        current = {
          ...current,
          sidebarNav: sidebarNavReducer(current.sidebarNav, action),
          unreadTracking: unreadTrackingReducer(current.unreadTracking, action),
        };
        channel.put(action);
      });
      dispatch(startDividerSession('chief-1', anchorId));
      const { task } = startSaga(channel, dispatch, () => current);
      try {
        dispatch(workspaceUnmounted('ws-other'));
        await settle();
        expect(current.unreadTracking.dividerSessionByAgentId['chief-1']).toEqual({ anchorId });
        expect(marks.boundary).not.toHaveBeenCalled();

        dispatch(workspaceUnmounted(CHIEF_WORKSPACE_ID));
        await settle();
        expect(marks.boundary).toHaveBeenCalledExactlyOnceWith(['chief-1']);
        expect(current.unreadTracking.dividerSessionByAgentId['chief-1']).toBeUndefined();
        expect(current.unreadTracking.dividerSessionByAgentId.a1).toEqual({ anchorId: null });
        expect(current.sidebarNav.panelItem).toBe('chief');

        const messageIds = ['old-seen', 'seen-at-leave', 'received-while-away'];
        dispatch(
          startDividerSession(
            'chief-1',
            resolveNewMessagesDividerAnchor(messageIds, 'seen-at-leave'),
          ),
        );
        expect(
          resolveLatchedDividerAnchor(
            messageIds,
            current.unreadTracking.dividerSessionByAgentId['chief-1']?.anchorId,
          ),
        ).toBe('seen-at-leave');
        expect(current.sidebarNav.panelItem).toBe('chief');
      } finally {
        task.cancel();
        await task.toPromise();
      }
    },
  );

  it('records the watched streaming tail when the Assistant workspace unmounts', async () => {
    const channel = stdChannel();
    const current = snapshot({
      chiefCardVisible: true,
      chiefSessionAgentIds: ['chief-1'],
      dividerSessionAgentIds: ['chief-1'],
    });
    const dispatch = vi.fn();
    const { task } = startSaga(channel, dispatch, () =>
      state(current, {
        'chief-1': {
          messages: [
            { id: 'persisted-1', role: 'user', isStreaming: false },
            { id: 'streaming-1', role: 'assistant', isStreaming: true },
          ],
        },
      }),
    );
    try {
      channel.put(workspaceUnmounted(CHIEF_WORKSPACE_ID));
      await settle();
      expect(dispatch).toHaveBeenCalledWith({
        type: 'unreadTracking/recordWatchedStreamingTail',
        payload: ['chief-1', 'persisted-1'],
      });
      expect(dispatch).toHaveBeenCalledWith({
        type: 'unreadTracking/endDividerSession',
        payload: ['chief-1'],
      });
    } finally {
      task.cancel();
      await task.toPromise();
    }
  });

  it('ignores Assistant unmount when no divider viewing session started', async () => {
    const channel = stdChannel();
    const current = snapshot({ chiefCardVisible: true, chiefSessionAgentIds: ['chief-1'] });
    const dispatch = vi.fn();
    const { task } = startSaga(channel, dispatch, () => state(current));
    try {
      channel.put(workspaceUnmounted(CHIEF_WORKSPACE_ID));
      await settle();
      expect(marks.boundary).not.toHaveBeenCalled();
      expect(dispatch).not.toHaveBeenCalled();
    } finally {
      task.cancel();
      await task.toPromise();
    }
  });

  it('routes workspace boundaries from the selected workspace', async () => {
    const channel = stdChannel();
    let current = snapshot({
      activeWorkspaceId: 'ws-1',
      dividerSessionAgentIds: ['a1'],
    });
    const dispatch = vi.fn();
    const { task, notify } = startSaga(channel, dispatch, () => state(current));
    await settle();

    expect(marks.boundary).not.toHaveBeenCalled();
    current = { ...current, activeWorkspaceId: 'ws-2' };
    notify();
    await settle();

    expect(marks.boundary).toHaveBeenCalledWith(['a1']);
    expect(dispatch).toHaveBeenCalledWith({
      type: 'unreadTracking/endDividerSession',
      payload: ['a1'],
    });
    task.cancel();
    await task.toPromise();
  });

  it('routes clearing the selected workspace', async () => {
    const channel = stdChannel();
    let current = snapshot({
      activeWorkspaceId: 'ws-1',
      dividerSessionAgentIds: ['a1'],
    });
    const dispatch = vi.fn();
    const { task, notify } = startSaga(channel, dispatch, () => state(current));
    await settle();

    expect(marks.boundary).not.toHaveBeenCalled();
    current = { ...current, activeWorkspaceId: null };
    notify();
    await settle();

    expect(marks.boundary).toHaveBeenCalledWith(['a1']);
    expect(dispatch).toHaveBeenCalledWith({
      type: 'unreadTracking/endDividerSession',
      payload: ['a1'],
    });
    task.cancel();
    await task.toPromise();
  });

  it('clears the cached chat scroll for affected agents on tab close', async () => {
    // Regression (top-landing on re-entry): a stale cached position must not
    // survive a tab-close boundary — the next open lands at the bottom or
    // the divider, not at a clamped old scrollTop.
    setCachedChatScroll('ws-1', 'a1', { scrollTop: 987, shouldFollowBottom: false });
    setCachedChatScroll('ws-1', 'other', { scrollTop: 55, shouldFollowBottom: false });
    const channel = stdChannel();
    let current = snapshot({ dividerSessionAgentIds: ['a1'], openAgentTabIds: ['a1'] });
    const { task } = startSaga(channel, vi.fn(), () => state(current));
    await settle();
    current = snapshot({ dividerSessionAgentIds: ['a1'] });
    channel.put(closeTab('ws-1', 'tab-a1'));
    await settle();
    expect(getCachedChatScroll('ws-1', 'a1')).toBeUndefined();
    expect(getCachedChatScroll('ws-1', 'other')).toEqual({
      scrollTop: 55,
      shouldFollowBottom: false,
    });
    task.cancel();
    await task.toPromise();
  });

  // NOTE: the boundary clear runs in the dispatch tick, BEFORE Svelte's
  // microtask teardown flush destroys the departing ChatPanel. The panel's
  // destroy-time cache write cannot repopulate the cleared entry because it
  // is suppressed state-side (canRecordChatScroll refuses once
  // endDividerSession — dispatched in the same finishBoundary — has ended
  // the agent's session); that cross-layer regression is pinned in
  // ChatPanel-lifecycle.test.ts, which can mount a real panel.

  it('clears the cached chat scroll for affected agents on workspace switch', async () => {
    setCachedChatScroll('ws-1', 'a1', { scrollTop: 987, shouldFollowBottom: false });
    const channel = stdChannel();
    let current = snapshot({ activeWorkspaceId: 'ws-1', dividerSessionAgentIds: ['a1'] });
    const { task, notify } = startSaga(channel, vi.fn(), () => state(current));
    await settle();
    current = { ...current, activeWorkspaceId: 'ws-2' };
    notify();
    await settle();
    expect(getCachedChatScroll('ws-1', 'a1')).toBeUndefined();
    task.cancel();
    await task.toPromise();
  });

  it('keeps the cached chat scroll on a chief-card-close boundary', async () => {
    setCachedChatScroll('ws-1', 'chief-1', { scrollTop: 321, shouldFollowBottom: false });
    const channel = stdChannel();
    let current = snapshot({
      chiefCardVisible: true,
      chiefSessionAgentIds: ['chief-1'],
      dividerSessionAgentIds: ['chief-1'],
    });
    const { task } = startSaga(channel, vi.fn(), () => state(current));
    await settle();
    current = snapshot({
      chiefSessionAgentIds: ['chief-1'],
      dividerSessionAgentIds: ['chief-1'],
    });
    channel.put(closePanel());
    await settle();
    expect(getCachedChatScroll('ws-1', 'chief-1')).toEqual({
      scrollTop: 321,
      shouldFollowBottom: false,
    });
    task.cancel();
    await task.toPromise();
  });

  it('records the watched streaming tail when a boundary hits a live-streaming agent', async () => {
    const channel = stdChannel();
    let current = snapshot({ dividerSessionAgentIds: ['a1'], openAgentTabIds: ['a1'] });
    const dispatch = vi.fn();
    const agentSessionsByAgentId = {
      a1: {
        isStreaming: true,
        messages: [
          { id: 'msg-1', role: 'user', isStreaming: false },
          { id: 'msg-2', role: 'assistant', isStreaming: true },
        ],
      },
    };
    const { task } = startSaga(channel, dispatch, () => state(current, agentSessionsByAgentId));
    await settle();
    current = snapshot({ dividerSessionAgentIds: ['a1'] });
    channel.put(closeTab('ws-1', 'tab-a1'));
    await settle();
    expect(dispatch).toHaveBeenCalledWith({
      type: 'unreadTracking/recordWatchedStreamingTail',
      payload: ['a1', 'msg-1'],
    });
    task.cancel();
    await task.toPromise();
  });

  it('does not record a watched streaming tail when a persisted message follows the streaming assistant row (interrupt-priority send)', async () => {
    const channel = stdChannel();
    let current = snapshot({ dividerSessionAgentIds: ['a1'], openAgentTabIds: ['a1'] });
    const dispatch = vi.fn();
    const agentSessionsByAgentId = {
      a1: {
        isStreaming: true,
        messages: [
          { id: 'msg-1', role: 'assistant', isStreaming: true },
          { id: 'msg-2', role: 'user', isStreaming: false },
        ],
      },
    };
    const { task } = startSaga(channel, dispatch, () => state(current, agentSessionsByAgentId));
    await settle();
    current = snapshot({ dividerSessionAgentIds: ['a1'] });
    channel.put(closeTab('ws-1', 'tab-a1'));
    await settle();
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'unreadTracking/recordWatchedStreamingTail' }),
    );
    task.cancel();
    await task.toPromise();
  });

  it('does not record a watched streaming tail when the agent has no live stream', async () => {
    const channel = stdChannel();
    let current = snapshot({ dividerSessionAgentIds: ['a1'], openAgentTabIds: ['a1'] });
    const dispatch = vi.fn();
    const agentSessionsByAgentId = {
      a1: {
        isStreaming: false,
        messages: [{ id: 'msg-1', role: 'assistant', isStreaming: false }],
      },
    };
    const { task } = startSaga(channel, dispatch, () => state(current, agentSessionsByAgentId));
    await settle();
    current = snapshot({ dividerSessionAgentIds: ['a1'] });
    channel.put(closeTab('ws-1', 'tab-a1'));
    await settle();
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'unreadTracking/recordWatchedStreamingTail' }),
    );
    task.cancel();
    await task.toPromise();
  });
});
