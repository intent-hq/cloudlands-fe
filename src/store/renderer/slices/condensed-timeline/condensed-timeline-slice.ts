import { createAction } from '@themislib/themis/utils/store/create-action';
import { createReducer } from '@themislib/themis/utils/store/create-reducer';
import { createCollection, getItems } from '@themislib/themis/utils/collections/collection-utils';
import type { AgentMessage } from '$shared/types';
import type {
  CondensedGroupHeadersPage,
  CondensedGroupMessagesPage,
  CondensedTimelineItem,
  CondensedTimelinePage,
  CondensedTimelineStreamEvent,
  CondensedUpdateHeader,
} from '$shared/types/condensed-timeline';
import {
  applyCondensedNewerPageToWindow,
  applyCondensedOlderPageToWindow,
  applyLiveMessageToCondensedItems,
  spliceCondensedTimelineWindow,
} from '$lib/client/live/condensed-timeline-reconciler';
import { clearAllSessions, removeSession } from '../agent-session/agent-session-slice';
import { workspaceDeleted } from '../workspace-lifecycle/workspace-lifecycle-slice';
import {
  MAX_EXPANDED_CONDENSED_GROUPS,
  MAX_HYDRATED_CONDENSED_RANGES,
  type CondensedGroupHeadersEntry,
  type CondensedGroupMessagesEntry,
  type CondensedTimelineAgentState,
  type CondensedTimelineState,
} from './condensed-timeline-types';

const emptyItems = createCollection<CondensedTimelineItem, 'id'>('id', []);
const emptySections = createCollection<CondensedUpdateHeader, 'id'>('id', []);
const emptyMessages = createCollection<AgentMessage, 'id'>('id', []);

export const emptyCondensedTimelineAgentState: CondensedTimelineAgentState = {
  active: false,
  classifierVersion: 1,
  items: emptyItems,
  totalMessages: 0,
  hasOlder: false,
  nextToken: null,
  prevToken: null,
  turnInFlight: false,
  fetchingOlder: false,
  fetchingNewer: false,
  fetchingSeek: false,
  activeSeekId: null,
  olderBlocked: false,
  newerBlocked: false,
  discardEpoch: 0,
  seekTarget: null,
  groupsByKey: {},
  messagesByRangeKey: {},
};

/** @internal */
export const initialState: CondensedTimelineState = {
  byAgentId: {},
};

function getAgent(state: CondensedTimelineState, agentId: string): CondensedTimelineAgentState {
  return state.byAgentId[agentId] ?? emptyCondensedTimelineAgentState;
}

function setAgent(
  state: CondensedTimelineState,
  agentId: string,
  next: CondensedTimelineAgentState,
): CondensedTimelineState {
  return {
    ...state,
    byAgentId: {
      ...state.byAgentId,
      [agentId]: next,
    },
  };
}

function dropAgents(
  state: CondensedTimelineState,
  agentIds: readonly string[],
): CondensedTimelineState {
  let changed = false;
  const next = { ...state.byAgentId };
  for (const agentId of agentIds) {
    if (agentId in next) {
      delete next[agentId];
      changed = true;
    }
  }
  return changed ? { ...state, byAgentId: next } : state;
}

function setBoundedEntry<T extends { status: string; seq: number }>(
  record: Record<string, T>,
  key: string,
  entry: Omit<T, 'seq'>,
  maxEntries: number,
): Record<string, T> {
  const seq = Object.values(record).reduce((max, item) => Math.max(max, item.seq), 0) + 1;
  const next: Record<string, T> = {
    ...record,
    [key]: { ...entry, seq } as T,
  };
  const keys = Object.keys(next);
  const overflow = keys.length - maxEntries;
  if (overflow > 0) {
    const settled = keys.filter((k) => k !== key && next[k].status !== 'loading');
    settled.sort((a, b) => next[a].seq - next[b].seq);
    for (const evict of settled.slice(0, overflow)) {
      delete next[evict];
    }
  }
  return next;
}

export const condensedTimelineStreamEventApplied = createAction<
  [agentId: string, event: CondensedTimelineStreamEvent]
>('condensedTimeline/streamEventApplied');

export const condensedTimelineCleared = createAction<[agentId: string]>(
  'condensedTimeline/cleared',
);

export const condensedTimelineOlderPageRequested = createAction<
  [workspaceId: string, agentId: string]
>('condensedTimeline/olderPageRequested');

export const condensedTimelineOlderFetchStarted = createAction<[agentId: string]>(
  'condensedTimeline/olderFetchStarted',
);

export const condensedTimelineOlderPageSettled = createAction<
  [
    agentId: string,
    page: CondensedTimelinePage | null,
    requestToken: string | null,
    requestEpoch: number,
    blocked: boolean,
  ]
>('condensedTimeline/olderPageSettled');

export const condensedTimelineNewerPageRequested = createAction<
  [workspaceId: string, agentId: string]
>('condensedTimeline/newerPageRequested');

export const condensedTimelineNewerFetchStarted = createAction<[agentId: string]>(
  'condensedTimeline/newerFetchStarted',
);

export const condensedTimelineNewerPageSettled = createAction<
  [
    agentId: string,
    page: CondensedTimelinePage | null,
    requestToken: string | null,
    requestEpoch: number,
    blocked: boolean,
  ]
>('condensedTimeline/newerPageSettled');

export const condensedTimelineSeekStarted = createAction<[agentId: string, requestId?: string]>(
  'condensedTimeline/seekStarted',
);

export const condensedTimelineSeekSettled = createAction<
  [agentId: string, page: CondensedTimelinePage | null, requestEpoch: number, requestId?: string]
>('condensedTimeline/seekSettled');

export const condensedTimelineReturnToTailRequested = createAction<
  [workspaceId: string, agentId: string]
>('condensedTimeline/returnToTailRequested');

export const condensedGroupHeadersRequested = createAction<
  [
    workspaceId: string,
    agentId: string,
    startSeq: number,
    endSeq: number,
    options?: { loadMore?: boolean; includeBookkeeping?: boolean; aroundMessageId?: string },
  ]
>('condensedTimeline/groupHeadersRequested');

export const condensedGroupHeadersFetchStarted = createAction<
  [agentId: string, rangeKey: string, includeBookkeeping: boolean, reset: boolean]
>('condensedTimeline/groupHeadersFetchStarted');

export const condensedGroupHeadersSettled = createAction<
  [
    agentId: string,
    rangeKey: string,
    page: CondensedGroupHeadersPage | null,
    append: boolean,
    includeBookkeeping: boolean,
    error?: string,
    requestEpoch?: number,
  ]
>('condensedTimeline/groupHeadersSettled');

export const condensedGroupMessagesRequested = createAction<
  [
    workspaceId: string,
    agentId: string,
    startSeq: number,
    endSeq: number,
    options?: { loadMore?: boolean },
  ]
>('condensedTimeline/groupMessagesRequested');

export const condensedGroupMessagesFetchStarted = createAction<
  [agentId: string, rangeKey: string, reset: boolean]
>('condensedTimeline/groupMessagesFetchStarted');

export const condensedGroupMessagesSettled = createAction<
  [
    agentId: string,
    rangeKey: string,
    page: CondensedGroupMessagesPage | null,
    append: boolean,
    error?: string,
    requestEpoch?: number,
  ]
>('condensedTimeline/groupMessagesSettled');

export const condensedTimelineReducer = createReducer<CondensedTimelineState>(initialState);

condensedTimelineReducer.with(
  condensedTimelineStreamEventApplied,
  (state, { payload: [agentId, event] }) => {
    const current = getAgent(state, agentId);
    const currentItems = getItems(current.items);
    if (event.kind === 'snapshot') {
      if (event.resumed === true && event.replaceFromSeq !== undefined && current.active) {
        const spliced = spliceCondensedTimelineWindow(
          {
            items: currentItems,
            hasOlder: current.hasOlder,
            nextToken: current.nextToken,
            prevToken: current.prevToken,
            totalMessages: current.totalMessages,
            turnInFlight: current.turnInFlight,
            discardEpoch: current.discardEpoch,
          },
          {
            replaceFromSeq: event.replaceFromSeq,
            items: event.items,
            hasOlder: event.hasOlder,
            nextToken: event.nextToken,
            totalMessages: event.totalMessages,
            turnInFlight: event.turnInFlight,
          },
        );
        return setAgent(state, agentId, {
          ...current,
          active: true,
          classifierVersion: event.classifierVersion,
          items: createCollection('id', spliced.items),
          hasOlder: spliced.hasOlder,
          nextToken: spliced.nextToken,
          totalMessages: spliced.totalMessages,
          turnInFlight: spliced.turnInFlight,
          olderBlocked: false,
        });
      }
      const hardReset =
        event.resumed === false || event.resetsCachedHistory === true || !current.active;
      if (!hardReset && current.prevToken !== null) {
        return setAgent(state, agentId, {
          ...current,
          active: true,
          classifierVersion: event.classifierVersion,
          totalMessages: Math.max(current.totalMessages, event.totalMessages),
          turnInFlight: event.turnInFlight,
        });
      }
      return setAgent(state, agentId, {
        ...current,
        active: true,
        classifierVersion: event.classifierVersion,
        items: createCollection('id', event.items),
        hasOlder: event.hasOlder,
        nextToken: event.nextToken,
        prevToken: null,
        totalMessages: event.totalMessages,
        turnInFlight: event.turnInFlight,
        fetchingOlder: false,
        fetchingNewer: false,
        fetchingSeek: false,
        activeSeekId: null,
        olderBlocked: false,
        newerBlocked: false,
        discardEpoch: current.discardEpoch + 1,
        seekTarget: null,
        ...(hardReset ? { groupsByKey: {}, messagesByRangeKey: {} } : {}),
      });
    }

    if (event.kind === 'timeline_delta') {
      const spliced = spliceCondensedTimelineWindow(
        {
          items: currentItems,
          hasOlder: current.hasOlder,
          nextToken: current.nextToken,
          prevToken: current.prevToken,
          totalMessages: current.totalMessages,
          turnInFlight: current.turnInFlight,
          discardEpoch: current.discardEpoch,
        },
        event,
      );
      const nextGroups: Record<string, CondensedGroupHeadersEntry> = {};
      for (const [key, entry] of Object.entries(current.groupsByKey)) {
        const endSeq = Number(key.split(':')[1]);
        if (!Number.isFinite(endSeq) || endSeq < event.replaceFromSeq) {
          nextGroups[key] = entry;
        }
      }
      const nextRanges: Record<string, CondensedGroupMessagesEntry> = {};
      for (const [key, entry] of Object.entries(current.messagesByRangeKey)) {
        const endSeq = Number(key.split(':')[1]);
        if (!Number.isFinite(endSeq) || endSeq < event.replaceFromSeq) {
          nextRanges[key] = entry;
        }
      }
      return setAgent(state, agentId, {
        ...current,
        active: true,
        classifierVersion: event.classifierVersion,
        items: createCollection('id', spliced.items),
        hasOlder: spliced.hasOlder,
        nextToken: spliced.nextToken,
        totalMessages: spliced.totalMessages,
        turnInFlight: spliced.turnInFlight,
        olderBlocked: current.nextToken !== spliced.nextToken ? false : current.olderBlocked,
        groupsByKey: nextGroups,
        messagesByRangeKey: nextRanges,
      });
    }

    // `live_delta`: overlay only the newly touched streaming messages onto the
    // resident live tail without discarding older scrollback pages or splicing
    // into a seeked slice.
    if (current.prevToken !== null) {
      return setAgent(state, agentId, {
        ...current,
        totalMessages: event.totalMessages,
        turnInFlight: event.turnInFlight,
      });
    }
    const liveMessages = event.updatedMessages;
    let nextItems = currentItems;
    for (const message of liveMessages) {
      nextItems = applyLiveMessageToCondensedItems(
        nextItems,
        message,
        event.turnInFlight && message.isStreaming === true,
      );
    }
    return setAgent(state, agentId, {
      ...current,
      active: true,
      classifierVersion: event.classifierVersion,
      items: createCollection('id', nextItems),
      totalMessages: Math.max(current.totalMessages, event.totalMessages),
      turnInFlight: event.turnInFlight,
    });
  },
);

condensedTimelineReducer.with(condensedTimelineCleared, (state, { payload: [agentId] }) =>
  dropAgents(state, [agentId]),
);

condensedTimelineReducer.with(
  condensedTimelineOlderFetchStarted,
  (state, { payload: [agentId] }) => {
    const current = getAgent(state, agentId);
    return setAgent(state, agentId, { ...current, fetchingOlder: true });
  },
);

condensedTimelineReducer.with(
  condensedTimelineOlderPageSettled,
  (state, { payload: [agentId, page, requestToken, requestEpoch, blocked] }) => {
    const current = getAgent(state, agentId);
    if (current.discardEpoch !== requestEpoch || current.nextToken !== requestToken) {
      return setAgent(state, agentId, { ...current, fetchingOlder: false });
    }
    if (!page) {
      return setAgent(state, agentId, {
        ...current,
        fetchingOlder: false,
        olderBlocked: blocked,
      });
    }
    const { applied, window } = applyCondensedOlderPageToWindow(
      {
        items: getItems(current.items),
        hasOlder: current.hasOlder,
        nextToken: current.nextToken,
        prevToken: current.prevToken,
        totalMessages: current.totalMessages,
        turnInFlight: current.turnInFlight,
        discardEpoch: current.discardEpoch,
      },
      page,
      requestToken,
      requestEpoch,
    );
    if (!applied) {
      return setAgent(state, agentId, { ...current, fetchingOlder: false });
    }
    return setAgent(state, agentId, {
      ...current,
      items: createCollection('id', window.items),
      hasOlder: window.hasOlder,
      nextToken: window.nextToken,
      totalMessages: window.totalMessages,
      fetchingOlder: false,
      olderBlocked: blocked,
    });
  },
);

condensedTimelineReducer.with(
  condensedTimelineNewerFetchStarted,
  (state, { payload: [agentId] }) => {
    const current = getAgent(state, agentId);
    return setAgent(state, agentId, { ...current, fetchingNewer: true });
  },
);

condensedTimelineReducer.with(
  condensedTimelineNewerPageSettled,
  (state, { payload: [agentId, page, requestToken, requestEpoch, blocked] }) => {
    const current = getAgent(state, agentId);
    if (current.discardEpoch !== requestEpoch || current.prevToken !== requestToken) {
      return setAgent(state, agentId, { ...current, fetchingNewer: false });
    }
    if (!page) {
      return setAgent(state, agentId, {
        ...current,
        fetchingNewer: false,
        newerBlocked: blocked,
      });
    }
    const { applied, window } = applyCondensedNewerPageToWindow(
      {
        items: getItems(current.items),
        hasOlder: current.hasOlder,
        nextToken: current.nextToken,
        prevToken: current.prevToken,
        totalMessages: current.totalMessages,
        turnInFlight: current.turnInFlight,
        discardEpoch: current.discardEpoch,
      },
      page,
      requestToken,
      requestEpoch,
    );
    if (!applied) {
      return setAgent(state, agentId, { ...current, fetchingNewer: false });
    }
    return setAgent(state, agentId, {
      ...current,
      items: createCollection('id', window.items),
      prevToken: window.prevToken,
      totalMessages: window.totalMessages,
      turnInFlight: window.turnInFlight,
      fetchingNewer: false,
      newerBlocked: blocked,
      ...(window.prevToken === null ? { seekTarget: null } : {}),
    });
  },
);

condensedTimelineReducer.with(
  condensedTimelineSeekStarted,
  (state, { payload: [agentId, requestId] }) => {
    const current = getAgent(state, agentId);
    return setAgent(state, agentId, {
      ...current,
      fetchingSeek: true,
      activeSeekId: requestId ?? null,
    });
  },
);

condensedTimelineReducer.with(
  condensedTimelineSeekSettled,
  (state, { payload: [agentId, page, requestEpoch, requestId] }) => {
    const current = getAgent(state, agentId);
    if (
      requestId !== undefined &&
      current.activeSeekId !== null &&
      current.activeSeekId !== requestId
    ) {
      return state;
    }
    if (!page || current.discardEpoch !== requestEpoch) {
      return setAgent(state, agentId, { ...current, fetchingSeek: false, activeSeekId: null });
    }
    return setAgent(state, agentId, {
      ...current,
      active: true,
      classifierVersion: page.classifierVersion,
      items: createCollection('id', page.items),
      totalMessages: page.totalMessages,
      hasOlder: page.hasOlder,
      nextToken: page.nextToken,
      prevToken: page.prevToken,
      turnInFlight: page.turnInFlight,
      fetchingSeek: false,
      activeSeekId: null,
      fetchingOlder: false,
      fetchingNewer: false,
      olderBlocked: false,
      newerBlocked: false,
      discardEpoch: current.discardEpoch + 1,
      seekTarget: page.seekTarget ?? null,
    });
  },
);

condensedTimelineReducer.with(
  condensedGroupHeadersFetchStarted,
  (state, { payload: [agentId, rangeKey, includeBookkeeping, reset] }) => {
    const current = getAgent(state, agentId);
    const prior = current.groupsByKey[rangeKey];
    const nextGroups = setBoundedEntry<CondensedGroupHeadersEntry>(
      current.groupsByKey,
      rangeKey,
      {
        status: 'loading',
        sections: reset || !prior ? emptySections : prior.sections,
        totalSections: reset || !prior ? 0 : prior.totalSections,
        nextToken: reset || !prior ? null : prior.nextToken,
        includeBookkeeping,
      },
      MAX_EXPANDED_CONDENSED_GROUPS,
    );
    return setAgent(state, agentId, { ...current, groupsByKey: nextGroups });
  },
);

condensedTimelineReducer.with(
  condensedGroupHeadersSettled,
  (
    state,
    { payload: [agentId, rangeKey, page, append, includeBookkeeping, error, requestEpoch] },
  ) => {
    const current = getAgent(state, agentId);
    if (requestEpoch !== undefined && current.discardEpoch !== requestEpoch) {
      return state;
    }
    const prior = current.groupsByKey[rangeKey];
    if (!page) {
      const nextGroups = setBoundedEntry<CondensedGroupHeadersEntry>(
        current.groupsByKey,
        rangeKey,
        {
          status: 'error',
          sections: prior?.sections ?? emptySections,
          totalSections: prior?.totalSections ?? 0,
          nextToken: prior?.nextToken ?? null,
          includeBookkeeping,
          ...(error ? { error } : {}),
        },
        MAX_EXPANDED_CONDENSED_GROUPS,
      );
      return setAgent(state, agentId, { ...current, groupsByKey: nextGroups });
    }
    const existing = append && prior ? getItems(prior.sections) : [];
    const seen = new Set(existing.map((section) => section.id));
    const merged = [...existing, ...page.sections.filter((section) => !seen.has(section.id))];
    const nextGroups = setBoundedEntry<CondensedGroupHeadersEntry>(
      current.groupsByKey,
      rangeKey,
      {
        status: 'loaded',
        sections: createCollection('id', merged),
        totalSections: page.totalSections,
        nextToken: page.nextToken,
        includeBookkeeping,
      },
      MAX_EXPANDED_CONDENSED_GROUPS,
    );
    return setAgent(state, agentId, { ...current, groupsByKey: nextGroups });
  },
);

condensedTimelineReducer.with(
  condensedGroupMessagesFetchStarted,
  (state, { payload: [agentId, rangeKey, reset] }) => {
    const current = getAgent(state, agentId);
    const prior = current.messagesByRangeKey[rangeKey];
    const nextRanges = setBoundedEntry<CondensedGroupMessagesEntry>(
      current.messagesByRangeKey,
      rangeKey,
      {
        status: 'loading',
        messages: reset || !prior ? emptyMessages : prior.messages,
        nextToken: reset || !prior ? null : prior.nextToken,
        truncated: reset || !prior ? false : prior.truncated,
      },
      MAX_HYDRATED_CONDENSED_RANGES,
    );
    return setAgent(state, agentId, { ...current, messagesByRangeKey: nextRanges });
  },
);

condensedTimelineReducer.with(
  condensedGroupMessagesSettled,
  (state, { payload: [agentId, rangeKey, page, append, error, requestEpoch] }) => {
    const current = getAgent(state, agentId);
    if (requestEpoch !== undefined && current.discardEpoch !== requestEpoch) {
      return state;
    }
    const prior = current.messagesByRangeKey[rangeKey];
    if (!page) {
      const nextRanges = setBoundedEntry<CondensedGroupMessagesEntry>(
        current.messagesByRangeKey,
        rangeKey,
        {
          status: 'error',
          messages: prior?.messages ?? emptyMessages,
          nextToken: prior?.nextToken ?? null,
          truncated: prior?.truncated ?? false,
          ...(error ? { error } : {}),
        },
        MAX_HYDRATED_CONDENSED_RANGES,
      );
      return setAgent(state, agentId, { ...current, messagesByRangeKey: nextRanges });
    }
    const existing = append && prior ? getItems(prior.messages) : [];
    const seen = new Set(existing.map((message) => message.id));
    const merged = [...existing, ...page.messages.filter((message) => !seen.has(message.id))].sort(
      (a, b) => (a.seq ?? Number.MAX_SAFE_INTEGER) - (b.seq ?? Number.MAX_SAFE_INTEGER),
    );
    const nextRanges = setBoundedEntry<CondensedGroupMessagesEntry>(
      current.messagesByRangeKey,
      rangeKey,
      {
        status: 'loaded',
        messages: createCollection('id', merged),
        nextToken: page.nextToken,
        truncated: page.truncated,
      },
      MAX_HYDRATED_CONDENSED_RANGES,
    );
    return setAgent(state, agentId, { ...current, messagesByRangeKey: nextRanges });
  },
);

condensedTimelineReducer.with(removeSession, (state, { payload: [agentId] }) =>
  dropAgents(state, [agentId]),
);
condensedTimelineReducer.with(workspaceDeleted, (state, { payload: [_wsId, agentIds] }) =>
  dropAgents(state, agentIds),
);
condensedTimelineReducer.with(clearAllSessions, () => initialState);
