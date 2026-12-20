import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createCollection, getItems } from '@themislib/themis/utils/collections/collection-utils';
import type { AgentMessage } from '$shared/types';
import type {
  CondensedTimelineItem,
  CondensedTimelinePage,
} from '$shared/types/condensed-timeline';
import {
  applyCondensedNewerPageToWindow,
  applyCondensedOlderPageToWindow,
  applyLiveMessageToCondensedItems,
  flattenCondensedTimelineMessages,
  normalizeCondensedTimelineDelta,
  normalizeCondensedTimelineItem,
  normalizeCondensedTimelineSnapshot,
  spliceCondensedTimelineWindow,
} from './condensed-timeline-reconciler';
import { ChatTranscriptReconciler } from './live-chat-client';
import {
  condensedGroupHeadersSettled,
  condensedGroupMessagesSettled,
  condensedTimelineOlderFetchStarted,
  condensedTimelineOlderPageSettled,
  condensedTimelineReducer,
  condensedTimelineSeekSettled,
  condensedTimelineSeekStarted,
  condensedTimelineStreamEventApplied,
  initialState,
} from '$store/renderer/slices/condensed-timeline/condensed-timeline-slice';
import { condensedRangeKey } from '$store/renderer/slices/condensed-timeline/condensed-timeline-types';
import {
  adaptDaemonCondensedTimeline,
  findDaemonCondensedMessageSeq,
  findLastDaemonCondensedHumanRequestBeforeSeq,
  indexDaemonCondensedPreviousUserMessages,
  isCondensedTimelinePrepend,
} from '$lib/components/chat/condensed-timeline-adapter';
import { selectAgentMessageById } from '$store/renderer/slices/agent-session/agent-session-selectors';
import type { StoreState } from '$store/renderer/types';

interface ContractCase {
  id: string;
  origin: string;
  input: {
    session: {
      agentId: string;
      parentAgentId?: string | null;
      provider?: string | null;
      promotedMessageIds?: string[];
      streaming?: boolean;
    };
    messages: AgentMessage[];
    budget?: {
      maxBytes: number;
      mode: 'page' | 'timeline_delta';
      replaceFromSeq?: number;
      initialPageLimit?: number;
      initialEndSeq?: number;
      simulatedMessageBytes?: Record<string, number>;
    };
  };
  expect: {
    items: Array<Record<string, unknown>>;
    delivery?: {
      frameKind: 'timeline_delta' | 'snapshot';
      resumed?: false;
      replaceFromSeq?: number;
      hasOlder: boolean;
      nextCursorBeforeSeq?: number;
    };
    olderPageItems?: Array<Record<string, unknown>>;
  };
}

const FIXTURE_PATH = resolve(process.cwd(), 'tests/fixtures/condensed-timeline/v1/cases.json');
const FIXTURE = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as {
  fixtureFormatVersion: number;
  consumers: string[];
  cases: ContractCase[];
};

function makeMsg(
  id: string,
  seq: number,
  role: AgentMessage['role'],
  text: string,
  extra: Partial<AgentMessage> = {},
): AgentMessage {
  return {
    id,
    seq,
    role,
    timestamp: `2026-12-11T00:00:${String(seq % 60).padStart(2, '0')}Z`,
    contentBlocks: [{ id: `${id}:0`, type: 'text', text }],
    ...extra,
  } as AgentMessage;
}

describe('locked condensed-timeline v1 contract fixture', () => {
  it('loads all 16 locked v1 contract cases', () => {
    expect(FIXTURE.fixtureFormatVersion).toBe(1);
    expect(FIXTURE.consumers).toContain('cloudlands-fe');
    expect(FIXTURE.cases).toHaveLength(16);
    const ids = FIXTURE.cases.map((c) => c.id);
    expect(ids).toContain('oversized-authored-reply-omits-prefix');
    expect(ids).toContain('oversized-timeline-delta-resets-tail-window');
    expect(ids).toContain('partial-initial-page-fitting-delta-reconciles-cursor');
  });

  it('case 14 (oversized-authored-reply-omits-prefix): hydrates omittedMessages inline via adapter', () => {
    const c = FIXTURE.cases.find((item) => item.id === 'oversized-authored-reply-omits-prefix')!;
    const expectedReply = c.expect.items.find((item) => item.kind === 'reply')!;
    const omitted = expectedReply.omittedMessages as {
      startSeq: number;
      endSeq: number;
      messageCount: number;
    };
    expect(omitted.messageCount).toBeGreaterThan(0);

    const closingMsg = c.input.messages.at(-1)!;
    const omittedMsgs = c.input.messages.filter(
      (m) => (m.seq ?? -1) >= omitted.startSeq && (m.seq ?? -1) <= omitted.endSeq,
    );
    const wireReply = normalizeCondensedTimelineItem({
      kind: 'reply',
      id: expectedReply.id,
      startSeq: expectedReply.startSeq,
      endSeq: expectedReply.endSeq,
      messages: [closingMsg],
      omittedMessages: omitted,
    });
    expect(wireReply).not.toBeNull();
    expect(wireReply?.kind).toBe('reply');

    // Before hydration: only closing message is present; omittedMessages range is preserved.
    const before = adaptDaemonCondensedTimeline({
      items: createCollection('id', [wireReply!]),
      groupsByKey: {},
      messagesByRangeKey: {},
      seekTarget: null,
    });
    expect(before.entries[0].kind).toBe('reply');
    if (before.entries[0].kind === 'reply') {
      expect(before.entries[0].messages.map((m) => m.id)).toEqual([closingMsg.id]);
      expect(before.entries[0].omittedMessages).toEqual(omitted);
    }

    // After hydrating omittedMessages via getCondensedGroup(detail: "messages"): merged in seq order.
    const rangeKey = condensedRangeKey(omitted.startSeq, omitted.endSeq);
    const after = adaptDaemonCondensedTimeline({
      items: createCollection('id', [wireReply!]),
      groupsByKey: {},
      messagesByRangeKey: {
        [rangeKey]: {
          status: 'loaded',
          messages: createCollection('id', omittedMsgs),
          nextToken: null,
          truncated: false,
          seq: 1,
        },
      },
      seekTarget: null,
    });
    if (after.entries[0].kind === 'reply') {
      expect(after.entries[0].messages.map((m) => m.seq)).toEqual(
        [...omittedMsgs, closingMsg].map((m) => m.seq),
      );
    }
  });

  it('case 15 (oversized-timeline-delta-resets-tail-window): resumed:false snapshot resets window and invalidates stale older fetch', () => {
    const c = FIXTURE.cases.find(
      (item) => item.id === 'oversized-timeline-delta-resets-tail-window',
    )!;
    expect(c.expect.delivery?.frameKind).toBe('snapshot');
    expect(c.expect.delivery?.resumed).toBe(false);
    expect(c.expect.delivery?.hasOlder).toBe(true);

    const agentId = c.input.session.agentId;
    const req0: CondensedTimelineItem = {
      kind: 'request',
      id: 'request-u0',
      startSeq: 0,
      endSeq: 0,
      message: makeMsg('u0', 0, 'user', 'Initial request'),
    };
    let state = condensedTimelineReducer(
      initialState,
      condensedTimelineStreamEventApplied(agentId, {
        kind: 'snapshot',
        classifierVersion: 1,
        items: [req0],
        hasOlder: true,
        nextToken: 'tok-stale',
        totalMessages: 5,
        turnInFlight: false,
      }),
    );
    const epochBeforeReset = state.byAgentId[agentId].discardEpoch;
    state = condensedTimelineReducer(state, condensedTimelineOlderFetchStarted(agentId));

    // Oversized tail reset arrives (`resumed: false`) while older fetch is in flight.
    const newestItem: CondensedTimelineItem = {
      kind: 'reply',
      id: 'reply-tail',
      startSeq: 10,
      endSeq: 12,
      messages: [makeMsg('a12', 12, 'assistant', 'Final reply')],
    };
    state = condensedTimelineReducer(
      state,
      condensedTimelineStreamEventApplied(agentId, {
        kind: 'snapshot',
        classifierVersion: 1,
        items: [newestItem],
        hasOlder: true,
        nextToken: 'tok-fresh-before-10',
        totalMessages: 13,
        turnInFlight: false,
        resumed: false,
      }),
    );
    expect(getItems(state.byAgentId[agentId].items).map((i) => i.id)).toEqual(['reply-tail']);
    expect(state.byAgentId[agentId].nextToken).toBe('tok-fresh-before-10');
    expect(state.byAgentId[agentId].discardEpoch).toBe(epochBeforeReset + 1);

    // Stale in-flight older fetch settles against the old epoch and MUST be discarded.
    const stalePage: CondensedTimelinePage = {
      agentId,
      classifierVersion: 1,
      items: [req0],
      totalMessages: 5,
      hasOlder: false,
      nextToken: null,
      prevToken: null,
      turnInFlight: false,
      lastStreamActivityAt: null,
    };
    state = condensedTimelineReducer(
      state,
      condensedTimelineOlderPageSettled(agentId, stalePage, 'tok-stale', epochBeforeReset, false),
    );
    expect(getItems(state.byAgentId[agentId].items).map((i) => i.id)).toEqual(['reply-tail']);
    expect(state.byAgentId[agentId].nextToken).toBe('tok-fresh-before-10');
  });

  it('case 16 (partial-initial-page-fitting-delta-reconciles-cursor): adopts reconciled cursor, drops stale older fetch, and pages cleanly', () => {
    const c = FIXTURE.cases.find(
      (item) => item.id === 'partial-initial-page-fitting-delta-reconciles-cursor',
    )!;
    expect(c.expect.delivery?.frameKind).toBe('timeline_delta');
    expect(c.expect.delivery?.hasOlder).toBe(true);
    const replaceFromSeq = c.expect.delivery!.replaceFromSeq!;
    const nextCursorBeforeSeq = c.expect.delivery!.nextCursorBeforeSeq!;
    expect(nextCursorBeforeSeq).toBe(replaceFromSeq);

    const agentId = c.input.session.agentId;
    // Initial count-limited snapshot (`limit: 1`) starts inside the current request scope (> replaceFromSeq).
    const initialTailItem: CondensedTimelineItem = {
      kind: 'reply',
      id: 'reply-mid',
      startSeq: replaceFromSeq + 2,
      endSeq: replaceFromSeq + 2,
      messages: [makeMsg('mid', replaceFromSeq + 2, 'assistant', 'Partial')],
    };
    const oldToken = `before:${replaceFromSeq + 2}`;
    let state = condensedTimelineReducer(
      initialState,
      condensedTimelineStreamEventApplied(agentId, {
        kind: 'snapshot',
        classifierVersion: 1,
        items: [initialTailItem],
        hasOlder: true,
        nextToken: oldToken,
        totalMessages: 8,
        turnInFlight: false,
      }),
    );
    const epoch = state.byAgentId[agentId].discardEpoch;
    state = condensedTimelineReducer(state, condensedTimelineOlderFetchStarted(agentId));

    // Fitting `timeline_delta` expands the resident window back to `replaceFromSeq` (<= oldestResidentSeq).
    const deltaRequest: CondensedTimelineItem = {
      kind: 'request',
      id: 'request-scope',
      startSeq: replaceFromSeq,
      endSeq: replaceFromSeq,
      message: makeMsg('req', replaceFromSeq, 'user', 'Scope request'),
    };
    const deltaReply: CondensedTimelineItem = {
      kind: 'reply',
      id: 'reply-settled',
      startSeq: replaceFromSeq + 1,
      endSeq: replaceFromSeq + 3,
      messages: [makeMsg('settled', replaceFromSeq + 3, 'assistant', 'Settled')],
    };
    const reconciledToken = `before:${nextCursorBeforeSeq}`;
    state = condensedTimelineReducer(
      state,
      condensedTimelineStreamEventApplied(agentId, {
        kind: 'timeline_delta',
        classifierVersion: 1,
        replaceFromSeq,
        items: [deltaRequest, deltaReply],
        hasOlder: true,
        nextToken: reconciledToken,
        totalMessages: 9,
        turnInFlight: false,
      }),
    );
    expect(getItems(state.byAgentId[agentId].items).map((i) => i.id)).toEqual([
      'request-scope',
      'reply-settled',
    ]);
    expect(state.byAgentId[agentId].hasOlder).toBe(true);
    expect(state.byAgentId[agentId].nextToken).toBe(reconciledToken);

    // Stale older fetch (minted against `oldToken`) returns mid-flight: MUST be dropped!
    const staleOlderPage: CondensedTimelinePage = {
      agentId,
      classifierVersion: 1,
      items: [deltaRequest],
      totalMessages: 8,
      hasOlder: true,
      nextToken: reconciledToken,
      prevToken: null,
      turnInFlight: false,
      lastStreamActivityAt: null,
    };
    state = condensedTimelineReducer(
      state,
      condensedTimelineOlderPageSettled(agentId, staleOlderPage, oldToken, epoch, false),
    );
    expect(getItems(state.byAgentId[agentId].items).map((i) => i.id)).toEqual([
      'request-scope',
      'reply-settled',
    ]);

    // Subsequent older page using `reconciledToken` returns items strictly before `replaceFromSeq`.
    const olderReq: CondensedTimelineItem = {
      kind: 'request',
      id: 'request-older',
      startSeq: 0,
      endSeq: 0,
      message: makeMsg('older-req', 0, 'user', 'Older request'),
    };
    const olderPage: CondensedTimelinePage = {
      agentId,
      classifierVersion: 1,
      items: [olderReq],
      totalMessages: 9,
      hasOlder: false,
      nextToken: null,
      prevToken: null,
      turnInFlight: false,
      lastStreamActivityAt: null,
    };
    state = condensedTimelineReducer(
      state,
      condensedTimelineOlderPageSettled(agentId, olderPage, reconciledToken, epoch, false),
    );
    expect(getItems(state.byAgentId[agentId].items).map((i) => i.id)).toEqual([
      'request-older',
      'request-scope',
      'reply-settled',
    ]);
    expect(state.byAgentId[agentId].hasOlder).toBe(false);
    expect(state.byAgentId[agentId].nextToken).toBeNull();
  });
});

describe('condensed timeline reconciler & ChatTranscriptReconciler', () => {
  it('preserves older resident items and cursor when timeline_delta replaceFromSeq > oldestResidentSeq', () => {
    const result = spliceCondensedTimelineWindow(
      {
        items: [
          {
            kind: 'request',
            id: 'request-0',
            startSeq: 0,
            endSeq: 0,
            message: makeMsg('u0', 0, 'user', 'Old'),
          },
          {
            kind: 'request',
            id: 'request-5',
            startSeq: 5,
            endSeq: 5,
            message: makeMsg('u5', 5, 'user', 'New'),
          },
        ],
        hasOlder: true,
        nextToken: 'tok-before-0',
        prevToken: null,
        totalMessages: 6,
        turnInFlight: true,
        discardEpoch: 1,
      },
      {
        replaceFromSeq: 5,
        items: [
          {
            kind: 'request',
            id: 'request-5',
            startSeq: 5,
            endSeq: 5,
            message: makeMsg('u5', 5, 'user', 'New'),
          },
          {
            kind: 'reply',
            id: 'reply-6',
            startSeq: 6,
            endSeq: 6,
            messages: [makeMsg('a6', 6, 'assistant', 'Done')],
          },
        ],
        hasOlder: true,
        nextToken: 'tok-before-5',
        totalMessages: 7,
        turnInFlight: false,
      },
    );
    expect(result.items.map((i) => i.id)).toEqual(['request-0', 'request-5', 'reply-6']);
    expect(result.nextToken).toBe('tok-before-0');
    expect(result.hasOlder).toBe(true);
  });

  it('does not splice live-tail timeline_delta into a seeked historical slice (prevToken != null)', () => {
    const initial = {
      items: [
        {
          kind: 'request' as const,
          id: 'request-10',
          startSeq: 10,
          endSeq: 10,
          message: makeMsg('u10', 10, 'user', 'Historical'),
        },
      ],
      hasOlder: true,
      nextToken: 'tok-before-10',
      prevToken: 'tok-after-10',
      totalMessages: 50,
      turnInFlight: false,
      discardEpoch: 2,
    };
    const next = spliceCondensedTimelineWindow(initial, {
      replaceFromSeq: 48,
      items: [
        {
          kind: 'reply',
          id: 'reply-50',
          startSeq: 50,
          endSeq: 50,
          messages: [makeMsg('a50', 50, 'assistant', 'Live tail')],
        },
      ],
      hasOlder: true,
      nextToken: 'tok-before-48',
      totalMessages: 51,
      turnInFlight: false,
    });
    expect(next.items.map((i) => i.id)).toEqual(['request-10']);
    expect(next.prevToken).toBe('tok-after-10');
    expect(next.totalMessages).toBe(51);
  });

  it('reduces condensed snapshot -> incremental textDelta live frames -> atomic timeline_delta settlement in ChatTranscriptReconciler', () => {
    const reconciler = new ChatTranscriptReconciler('agent-1');
    const applied = reconciler.applySnapshot(0, {
      timeline: 'condensed',
      classifierVersion: 1,
      deltaEncoding: 'incremental',
      agentId: 'agent-1',
      items: [
        {
          kind: 'request',
          id: 'request-u1',
          startSeq: 0,
          endSeq: 0,
          message: makeMsg('u1', 0, 'user', 'Hello'),
        },
      ],
      hasOlder: false,
      nextToken: null,
      totalMessages: 1,
      turnInFlight: true,
    });
    expect(applied).toBe(true);
    expect(reconciler.transcript().condensedTimeline?.kind).toBe('snapshot');

    // Incremental textDelta frames while streaming.
    expect(
      reconciler.applyDelta(1, {
        added: [
          {
            messageId: 'a1',
            role: 'assistant',
            block: { id: 'a1:0', type: 'text', textDelta: 'Hel' },
          },
        ],
        updated: [],
        removedIds: [],
      }),
    ).toBe('applied');
    expect(
      reconciler.applyDelta(2, {
        added: [],
        updated: [
          {
            messageId: 'a1',
            role: 'assistant',
            block: { id: 'a1:0', type: 'text', textDelta: 'lo!' },
          },
        ],
        removedIds: [],
      }),
    ).toBe('applied');
    const liveTranscript = reconciler.transcript();
    expect(liveTranscript.condensedTimeline?.kind).toBe('live_delta');
    const liveReply = liveTranscript.condensedTimeline?.items.at(-1);
    expect(liveReply?.kind).toBe('reply');
    if (liveReply?.kind === 'reply') {
      expect(liveReply.messages[0].contentBlocks?.[0]).toMatchObject({
        type: 'text',
        text: 'Hello!',
      });
    }

    // Atomic timeline_delta settlement replaces the provisional streaming overlay cleanly.
    expect(
      reconciler.applyTimelineDelta(3, {
        replaceFromSeq: 0,
        items: [
          {
            kind: 'request',
            id: 'request-u1',
            startSeq: 0,
            endSeq: 0,
            message: makeMsg('u1', 0, 'user', 'Hello'),
          },
          {
            kind: 'reply',
            id: 'reply-a1',
            startSeq: 1,
            endSeq: 1,
            inputMessageId: 'u1',
            inputSeq: 0,
            messages: [makeMsg('a1', 1, 'assistant', 'Hello!')],
          },
        ],
        hasOlder: false,
        nextToken: null,
        totalMessages: 2,
        turnInFlight: false,
      }),
    ).toBe('applied');
    const settled = reconciler.transcript();
    expect(settled.condensedTimeline?.kind).toBe('timeline_delta');
    expect(settled.isStreaming).toBe(false);
    expect(settled.messages.map((m) => m.id)).toEqual(['u1', 'a1']);
  });

  it('tracks forward walk from a seeked slice back to live tail cleanly', () => {
    const base = {
      items: [
        {
          kind: 'request' as const,
          id: 'request-10',
          startSeq: 10,
          endSeq: 10,
          message: makeMsg('u10', 10, 'user', 'Seeked'),
        },
      ],
      hasOlder: true,
      nextToken: 'before:10',
      prevToken: 'after:10',
      totalMessages: 20,
      turnInFlight: false,
      discardEpoch: 3,
    };
    const forward = applyCondensedNewerPageToWindow(
      base,
      {
        items: [
          {
            kind: 'reply',
            id: 'reply-11',
            startSeq: 11,
            endSeq: 11,
            messages: [makeMsg('a11', 11, 'assistant', 'Tail reply')],
          },
        ],
        prevToken: null,
        totalMessages: 20,
        turnInFlight: false,
      },
      'after:10',
      3,
    );
    expect(forward.applied).toBe(true);
    expect(forward.window.prevToken).toBeNull();
    expect(forward.window.items.map((i) => i.id)).toEqual(['request-10', 'reply-11']);
  });

  it('normalizes group headers and messages through reducer and adapter', () => {
    const agentId = 'agent-2';
    let state = condensedTimelineReducer(initialState, condensedTimelineSeekStarted(agentId));
    state = condensedTimelineReducer(
      state,
      condensedTimelineSeekSettled(
        agentId,
        {
          agentId,
          classifierVersion: 1,
          items: [
            {
              kind: 'updates',
              id: 'updates-w1',
              startSeq: 1,
              endSeq: 200,
              totalSectionCount: 100,
              visibleUpdateCount: 100,
              failureCount: 2,
              recentSenders: [{ kind: 'hook', label: 'CI Watch', count: 100 }],
              otherSenderCount: 0,
              firstTimestamp: '2026-12-11T00:00:01Z',
              lastTimestamp: '2026-12-11T00:05:00Z',
            },
          ],
          totalMessages: 201,
          hasOlder: false,
          nextToken: null,
          prevToken: null,
          turnInFlight: false,
          lastStreamActivityAt: null,
          seekTarget: {
            messageId: 'w50',
            seq: 100,
            itemId: 'updates-w1',
            itemKind: 'updates',
            sectionId: 'update-w50',
            sectionStartSeq: 99,
            sectionEndSeq: 100,
          },
        },
        0,
      ),
    );
    state = condensedTimelineReducer(
      state,
      condensedGroupHeadersSettled(
        agentId,
        condensedRangeKey(1, 200),
        {
          agentId,
          startSeq: 1,
          endSeq: 200,
          sections: [
            {
              id: 'update-w50',
              inputMessageId: 'w50',
              startSeq: 99,
              endSeq: 100,
              kind: 'hook',
              sender: { kind: 'hook', label: 'CI Watch' },
              preview: 'Check green',
              timestamp: '2026-12-11T00:02:00Z',
              hasFailure: false,
              hasReply: true,
              replySurfaced: false,
              isBookkeeping: false,
              messageCount: 2,
            },
          ],
          totalSections: 100,
          nextToken: 'headers-page-2',
          prevToken: null,
        },
        false,
        false,
      ),
    );
    state = condensedTimelineReducer(
      state,
      condensedGroupMessagesSettled(
        agentId,
        condensedRangeKey(99, 100),
        {
          agentId,
          startSeq: 99,
          endSeq: 100,
          messages: [
            makeMsg('w50', 99, 'user', 'Hook fired'),
            makeMsg('w50-reply', 100, 'assistant', 'All good'),
          ],
          nextToken: null,
          truncated: false,
        },
        false,
      ),
    );
    const adapted = adaptDaemonCondensedTimeline(state.byAgentId[agentId]);
    expect(adapted.entries).toHaveLength(1);
    const updates = adapted.entries[0];
    expect(updates.kind).toBe('updates');
    if (updates.kind === 'updates') {
      expect(updates.daemonGroup?.autoExpandSectionId).toBe('update-w50');
      expect(updates.daemonGroup?.headers?.sections).toHaveLength(1);
      expect(updates.daemonGroup?.sectionMessagesByKey['99:100']?.messages).toHaveLength(2);
    }
    expect(flattenCondensedTimelineMessages(getItems(state.byAgentId[agentId].items))).toEqual([]);
    expect(normalizeCondensedTimelineSnapshot({ timeline: 'raw' })).toBeNull();
    expect(normalizeCondensedTimelineDelta({ replaceFromSeq: -1, items: [] })).toBeNull();
    expect(
      applyLiveMessageToCondensedItems(
        [],
        makeMsg('stream-1', 0, 'assistant', 'Streaming...', { isStreaming: true }),
        true,
      ),
    ).toHaveLength(1);
    expect(
      applyCondensedOlderPageToWindow(
        {
          items: [],
          hasOlder: true,
          nextToken: 'tok-b',
          prevToken: null,
          totalMessages: 1,
          turnInFlight: false,
          discardEpoch: 1,
        },
        { items: [], hasOlder: false, nextToken: null, totalMessages: 1 },
        'tok-a',
        1,
      ).applied,
    ).toBe(false);
    vi.restoreAllMocks();
  });

  it('keeps stale failed older fetch from blocking a reconciled cursor and prunes stale group caches on timeline_delta', () => {
    const agentId = 'agent-review-fixes';
    let state = condensedTimelineReducer(
      initialState,
      condensedTimelineStreamEventApplied(agentId, {
        kind: 'snapshot',
        classifierVersion: 1,
        items: [
          {
            kind: 'updates',
            id: 'updates-1',
            startSeq: 5,
            endSeq: 8,
            totalSectionCount: 2,
            visibleUpdateCount: 2,
            failureCount: 0,
            recentSenders: [{ kind: 'hook', label: 'Watch', count: 2 }],
            otherSenderCount: 0,
            firstTimestamp: '2026-12-11T00:00:05Z',
            lastTimestamp: '2026-12-11T00:00:08Z',
          },
        ],
        hasOlder: true,
        nextToken: 'tok-before-5',
        totalMessages: 9,
        turnInFlight: false,
      }),
    );
    const epoch = state.byAgentId[agentId].discardEpoch;
    state = condensedTimelineReducer(
      state,
      condensedGroupHeadersSettled(
        agentId,
        condensedRangeKey(5, 8),
        {
          agentId,
          startSeq: 5,
          endSeq: 8,
          sections: [],
          totalSections: 2,
          nextToken: null,
          prevToken: null,
        },
        false,
        false,
        undefined,
        epoch,
      ),
    );
    state = condensedTimelineReducer(state, condensedTimelineOlderFetchStarted(agentId));

    // Reconciling timeline_delta replaces from seq 4 and updates nextToken without bumping discardEpoch.
    state = condensedTimelineReducer(
      state,
      condensedTimelineStreamEventApplied(agentId, {
        kind: 'timeline_delta',
        classifierVersion: 1,
        replaceFromSeq: 4,
        items: [
          {
            kind: 'request',
            id: 'request-4',
            startSeq: 4,
            endSeq: 4,
            message: makeMsg('u4', 4, 'user', 'Prompt'),
          },
        ],
        hasOlder: true,
        nextToken: 'tok-before-4',
        totalMessages: 10,
        turnInFlight: false,
      }),
    );
    expect(state.byAgentId[agentId].groupsByKey[condensedRangeKey(5, 8)]).toBeUndefined();

    // Stale failed older fetch against 'tok-before-5' must NOT set olderBlocked on 'tok-before-4'.
    state = condensedTimelineReducer(
      state,
      condensedTimelineOlderPageSettled(agentId, null, 'tok-before-5', epoch, true),
    );
    expect(state.byAgentId[agentId].olderBlocked).toBe(false);
    expect(state.byAgentId[agentId].fetchingOlder).toBe(false);
  });

  it('uses max endSeq for live messages after nested surfaced replies and keeps empty live deltas from replaying snapshots', () => {
    const items: CondensedTimelineItem[] = [
      {
        kind: 'updates',
        id: 'updates-1',
        startSeq: 1,
        endSeq: 10,
        totalSectionCount: 3,
        visibleUpdateCount: 3,
        failureCount: 0,
        recentSenders: [{ kind: 'agent', label: 'Helper', count: 3 }],
        otherSenderCount: 0,
        firstTimestamp: '2026-12-11T00:00:01Z',
        lastTimestamp: '2026-12-11T00:00:10Z',
      },
      {
        kind: 'reply',
        id: 'reply-surfaced',
        startSeq: 4,
        endSeq: 5,
        surfacedFrom: 'updates',
        messages: [makeMsg('a5', 5, 'assistant', 'Surfaced')],
      },
    ];
    const updated = applyLiveMessageToCondensedItems(
      items,
      makeMsg('a11', 11, 'assistant', 'Streaming...', { isStreaming: true }),
      true,
    );
    const provisional = updated.at(-1);
    expect(provisional?.kind).toBe('reply');
    expect(provisional?.startSeq).toBe(11);

    const reconciler = new ChatTranscriptReconciler();
    reconciler.applySnapshot(0, {
      timeline: 'condensed',
      classifierVersion: 1,
      items: [
        {
          kind: 'request',
          id: 'req-1',
          startSeq: 0,
          endSeq: 0,
          message: makeMsg('u0', 0, 'user', 'Hello'),
        },
      ],
      hasOlder: false,
      nextToken: null,
      totalMessages: 1,
      turnInFlight: true,
      isResponding: true,
      deltaEncoding: 'incremental',
    });
    expect(reconciler.transcript().condensedTimeline?.kind).toBe('snapshot');
    reconciler.applyDelta(1, { added: [], updated: [], removedIds: [] });
    const afterEmptyDelta = reconciler.transcript();
    expect(afterEmptyDelta.condensedTimeline?.kind).toBe('live_delta');
  });

  it('preserves already-loaded omitted reply rows while loading the next page', () => {
    const omittedMsg = makeMsg('m1', 1, 'assistant', 'Earlier step');
    const closingMsg = makeMsg('m2', 2, 'assistant', 'Final answer');
    const adapted = adaptDaemonCondensedTimeline({
      items: createCollection('id', [
        {
          kind: 'reply',
          id: 'reply-2',
          startSeq: 1,
          endSeq: 2,
          messages: [closingMsg],
          omittedActivity: { startSeq: 1, endSeq: 1, messageCount: 1 },
        },
      ]),
      groupsByKey: {},
      messagesByRangeKey: {
        [condensedRangeKey(1, 1)]: {
          status: 'loading',
          messages: createCollection('id', [omittedMsg]),
          nextToken: 'page-2',
          truncated: false,
          seq: 1,
        },
      },
      seekTarget: null,
    });
    expect(adapted.entries[0]?.kind).toBe('reply');
    if (adapted.entries[0]?.kind === 'reply') {
      expect(adapted.entries[0].messages.map((m) => m.id)).toEqual(['m1', 'm2']);
    }
  });

  it('resolves condensed timeline items and hydrated ranges through selectAgentMessageById', () => {
    const agentId = 'agent-lookup';
    const tailRow = makeMsg('m-tail', 20, 'assistant', 'Live tail');
    const staleCondensedTail = makeMsg('m-tail', 20, 'assistant', 'Stale condensed tail');
    const olderRequest = makeMsg('m-req', 0, 'user', 'Older prompt');
    const olderReply = makeMsg('m-reply', 1, 'assistant', 'Older reply');
    const liveUpdate = makeMsg('m-live', 2, 'assistant', 'Live update stream');
    const noticeRow = makeMsg('m-notice', 4, 'system', 'Failure notice');
    const groupMsg = makeMsg('m-group', 3, 'assistant', 'Hydrated group body');

    let condensedSlice = condensedTimelineReducer(
      initialState,
      condensedTimelineSeekSettled(
        agentId,
        {
          agentId,
          classifierVersion: 1,
          items: [
            { kind: 'request', id: 'req-0', startSeq: 0, endSeq: 0, message: olderRequest },
            {
              kind: 'reply',
              id: 'rep-1',
              startSeq: 1,
              endSeq: 1,
              messages: [olderReply, staleCondensedTail],
            },
            {
              kind: 'updates',
              id: 'upd-2',
              startSeq: 2,
              endSeq: 3,
              totalSectionCount: 1,
              visibleUpdateCount: 1,
              failureCount: 0,
              recentSenders: [],
              otherSenderCount: 0,
              firstTimestamp: '2026-12-11T00:00:02Z',
              lastTimestamp: '2026-12-11T00:00:03Z',
              liveSection: {
                id: 'sec-live',
                inputMessageId: 'w-live',
                startSeq: 2,
                endSeq: 2,
                sender: { kind: 'hook', label: 'Watch' },
                message: liveUpdate,
              },
            },
            {
              kind: 'notice',
              id: 'not-4',
              startSeq: 4,
              endSeq: 4,
              noticeKind: 'turn-failure',
              message: noticeRow,
            },
          ],
          totalMessages: 25,
          hasOlder: true,
          nextToken: 'before-0',
          prevToken: 'after-4',
          turnInFlight: false,
          lastStreamActivityAt: null,
        },
        0,
      ),
    );
    const epoch = condensedSlice.byAgentId[agentId].discardEpoch;
    condensedSlice = condensedTimelineReducer(
      condensedSlice,
      condensedGroupMessagesSettled(
        agentId,
        condensedRangeKey(2, 3),
        {
          agentId,
          startSeq: 2,
          endSeq: 3,
          messages: [groupMsg],
          nextToken: null,
          truncated: false,
        },
        false,
        undefined,
        epoch,
      ),
    );

    // Works when detached seek window is active and agentSessions has a live tail:
    // live tail takes precedence for shared IDs, while condensed rows resolve cleanly.
    const withSession = {
      agentSessions: {
        byAgentId: { [agentId]: { messages: [tailRow] } },
        historySegmentsByAgentId: {},
      },
      condensedTimeline: condensedSlice,
    } as unknown as StoreState;
    expect(selectAgentMessageById.select(withSession, agentId, 'm-tail')).toEqual(tailRow);
    expect(selectAgentMessageById.select(withSession, agentId, 'm-req')).toEqual(olderRequest);
    expect(selectAgentMessageById.select(withSession, agentId, 'm-reply')).toEqual(olderReply);
    expect(selectAgentMessageById.select(withSession, agentId, 'm-live')).toEqual(liveUpdate);
    expect(selectAgentMessageById.select(withSession, agentId, 'm-notice')).toEqual(noticeRow);
    expect(selectAgentMessageById.select(withSession, agentId, 'm-group')).toEqual(groupMsg);

    // Still resolves when agentSessions has no entry for the agent yet.
    const withoutSession = {
      agentSessions: { byAgentId: {}, historySegmentsByAgentId: {} },
      condensedTimeline: condensedSlice,
    } as unknown as StoreState;
    expect(selectAgentMessageById.select(withoutSession, agentId, 'm-reply')).toEqual(olderReply);

    // Returns undefined when condensedTimeline is inactive for the agent.
    const inactive = {
      ...withoutSession,
      condensedTimeline: {
        byAgentId: {
          [agentId]: { ...condensedSlice.byAgentId[agentId], active: false },
        },
      },
    } as unknown as StoreState;
    expect(selectAgentMessageById.select(inactive, agentId, 'm-reply')).toBeUndefined();
  });

  it('detects genuine older-page prepends vs tail appends and return-to-tail replacements', () => {
    expect(isCondensedTimelinePrepend(undefined, { id: 'a', startSeq: 10 })).toBe(false);
    expect(isCondensedTimelinePrepend({ id: 'a', startSeq: 10 }, null)).toBe(false);
    // Older page prepended (startSeq moved strictly earlier) -> true
    expect(isCondensedTimelinePrepend({ id: 'a', startSeq: 10 }, { id: 'b', startSeq: 2 })).toBe(
      true,
    );
    // Streaming live_delta / tail append / forward newer page (same head startSeq) -> false
    expect(isCondensedTimelinePrepend({ id: 'a', startSeq: 10 }, { id: 'a', startSeq: 10 })).toBe(
      false,
    );
    // Return-to-tail replacement (newer head startSeq) -> false
    expect(isCondensedTimelinePrepend({ id: 'a', startSeq: 10 }, { id: 'c', startSeq: 80 })).toBe(
      false,
    );

    const adapted = adaptDaemonCondensedTimeline({
      items: createCollection('id', [
        {
          kind: 'request',
          id: 'req-12',
          startSeq: 12,
          endSeq: 12,
          message: makeMsg('u12', 12, 'user', 'Head prompt'),
        },
        {
          kind: 'reply',
          id: 'rep-13',
          startSeq: 13,
          endSeq: 14,
          messages: [makeMsg('a14', 14, 'assistant', 'Tail reply')],
        },
      ]),
      groupsByKey: {},
      messagesByRangeKey: {},
      seekTarget: null,
    });
    expect(adapted.oldestItem).toEqual({ id: 'req-12', startSeq: 12 });
  });

  it('scopes seek settlements by requestId so an aborted or superseded seek cannot clear a newer return-to-tail', () => {
    const agentId = 'agent-seek-race';
    let state = condensedTimelineReducer(
      initialState,
      condensedTimelineSeekSettled(
        agentId,
        {
          agentId,
          classifierVersion: 1,
          items: [
            {
              kind: 'request',
              id: 'req-10',
              startSeq: 10,
              endSeq: 10,
              message: makeMsg('m10', 10, 'user', 'Detached prompt'),
            },
          ],
          totalMessages: 100,
          hasOlder: true,
          nextToken: 'before-10',
          prevToken: 'after-10',
          turnInFlight: false,
          lastStreamActivityAt: null,
        },
        0,
      ),
    );
    const epoch = state.byAgentId[agentId].discardEpoch;

    // 1. An aroundMessageId seek starts.
    state = condensedTimelineReducer(state, condensedTimelineSeekStarted(agentId, 'seek:old-req'));
    expect(state.byAgentId[agentId].fetchingSeek).toBe(true);
    expect(state.byAgentId[agentId].activeSeekId).toBe('seek:old-req');

    // 2. Return-to-tail supersedes the in-flight seek.
    state = condensedTimelineReducer(state, condensedTimelineSeekStarted(agentId, 'tail:new-req'));
    expect(state.byAgentId[agentId].fetchingSeek).toBe(true);
    expect(state.byAgentId[agentId].activeSeekId).toBe('tail:new-req');

    // 3. The superseded seek settles (null/abort or stale page) and is ignored completely.
    const beforeStaleSettle = state;
    state = condensedTimelineReducer(
      state,
      condensedTimelineSeekSettled(agentId, null, epoch, 'seek:old-req'),
    );
    expect(state).toBe(beforeStaleSettle);
    expect(state.byAgentId[agentId].fetchingSeek).toBe(true);
    expect(state.byAgentId[agentId].activeSeekId).toBe('tail:new-req');

    // 4. The return-to-tail settles and lands the live tail.
    state = condensedTimelineReducer(
      state,
      condensedTimelineSeekSettled(
        agentId,
        {
          agentId,
          classifierVersion: 1,
          items: [
            {
              kind: 'reply',
              id: 'rep-99',
              startSeq: 99,
              endSeq: 99,
              messages: [makeMsg('m99', 99, 'assistant', 'Live tail')],
            },
          ],
          totalMessages: 100,
          hasOlder: true,
          nextToken: 'before-99',
          prevToken: null,
          turnInFlight: false,
          lastStreamActivityAt: null,
        },
        epoch,
        'tail:new-req',
      ),
    );
    expect(state.byAgentId[agentId].fetchingSeek).toBe(false);
    expect(state.byAgentId[agentId].activeSeekId).toBeNull();
    expect(state.byAgentId[agentId].prevToken).toBeNull();
    expect(getItems(state.byAgentId[agentId].items).map((i) => i.id)).toEqual(['rep-99']);

    // 5. Reject a superseded tagged seek even AFTER the superseding seek fails/aborts
    //    and clears activeSeekId back to null without advancing discardEpoch.
    let detachedState = condensedTimelineReducer(
      initialState,
      condensedTimelineSeekSettled(
        agentId,
        {
          agentId,
          classifierVersion: 1,
          items: [
            {
              kind: 'request',
              id: 'req-20',
              startSeq: 20,
              endSeq: 20,
              message: makeMsg('m20', 20, 'user', 'Detached'),
            },
          ],
          totalMessages: 100,
          hasOlder: true,
          nextToken: 'before-20',
          prevToken: 'after-20',
          turnInFlight: false,
          lastStreamActivityAt: null,
        },
        0,
      ),
    );
    const detachedEpoch = detachedState.byAgentId[agentId].discardEpoch;
    detachedState = condensedTimelineReducer(
      detachedState,
      condensedTimelineSeekStarted(agentId, 'tail:old'),
    );
    detachedState = condensedTimelineReducer(
      detachedState,
      condensedTimelineSeekStarted(agentId, 'seek:new'),
    );
    // Superseding seek aborts/fails -> clears activeSeekId to null, keeps discardEpoch unchanged.
    detachedState = condensedTimelineReducer(
      detachedState,
      condensedTimelineSeekSettled(agentId, null, detachedEpoch, 'seek:new'),
    );
    expect(detachedState.byAgentId[agentId].activeSeekId).toBeNull();
    expect(detachedState.byAgentId[agentId].discardEpoch).toBe(detachedEpoch);

    // Late response for `tail:old` must still be rejected so it cannot overwrite the detached view.
    const afterAbort = detachedState;
    detachedState = condensedTimelineReducer(
      detachedState,
      condensedTimelineSeekSettled(
        agentId,
        {
          agentId,
          classifierVersion: 1,
          items: [
            {
              kind: 'reply',
              id: 'rep-99',
              startSeq: 99,
              endSeq: 99,
              messages: [makeMsg('m99', 99, 'assistant', 'Stale tail')],
            },
          ],
          totalMessages: 100,
          hasOlder: true,
          nextToken: 'before-99',
          prevToken: null,
          turnInFlight: false,
          lastStreamActivityAt: null,
        },
        detachedEpoch,
        'tail:old',
      ),
    );
    expect(detachedState).toBe(afterAbort);
    expect(detachedState.byAgentId[agentId].prevToken).toBe('after-20');
  });

  it('preserves a detached condensed window on non-reset snapshots without replaceFromSeq and resets on hard reset', () => {
    const agentId = 'agent-detached-snap';
    let state = condensedTimelineReducer(
      initialState,
      condensedTimelineSeekSettled(
        agentId,
        {
          agentId,
          classifierVersion: 1,
          items: [
            {
              kind: 'request',
              id: 'req-10',
              startSeq: 10,
              endSeq: 10,
              message: makeMsg('m10', 10, 'user', 'Detached prompt'),
            },
          ],
          totalMessages: 50,
          hasOlder: true,
          nextToken: 'before-10',
          prevToken: 'after-10',
          turnInFlight: false,
          lastStreamActivityAt: null,
        },
        0,
      ),
    );

    // Non-reset snapshot (resumed !== false, no resetsCachedHistory) keeps the detached slice.
    state = condensedTimelineReducer(
      state,
      condensedTimelineStreamEventApplied(agentId, {
        kind: 'snapshot',
        classifierVersion: 1,
        items: [
          {
            kind: 'reply',
            id: 'rep-55',
            startSeq: 55,
            endSeq: 55,
            messages: [makeMsg('m55', 55, 'assistant', 'Tail')],
          },
        ],
        hasOlder: true,
        nextToken: 'before-55',
        totalMessages: 56,
        turnInFlight: true,
        resumed: true,
      }),
    );
    expect(state.byAgentId[agentId].prevToken).toBe('after-10');
    expect(getItems(state.byAgentId[agentId].items).map((i) => i.id)).toEqual(['req-10']);
    expect(state.byAgentId[agentId].totalMessages).toBe(56);
    expect(state.byAgentId[agentId].turnInFlight).toBe(true);

    // Hard reset (`resumed: false`) replaces the detached window with the fresh live tail.
    state = condensedTimelineReducer(
      state,
      condensedTimelineStreamEventApplied(agentId, {
        kind: 'snapshot',
        classifierVersion: 1,
        items: [
          {
            kind: 'reply',
            id: 'rep-55',
            startSeq: 55,
            endSeq: 55,
            messages: [makeMsg('m55', 55, 'assistant', 'Tail')],
          },
        ],
        hasOlder: true,
        nextToken: 'before-55',
        totalMessages: 56,
        turnInFlight: false,
        resumed: false,
      }),
    );
    expect(state.byAgentId[agentId].prevToken).toBeNull();
    expect(getItems(state.byAgentId[agentId].items).map((i) => i.id)).toEqual(['rep-55']);
  });

  it('replaces a grown boundary item in applyCondensedNewerPageToWindow while appending newer items', () => {
    const initial = {
      items: [
        {
          kind: 'request' as const,
          id: 'req-10',
          startSeq: 10,
          endSeq: 10,
          message: makeMsg('m10', 10, 'user', 'Question'),
        },
        {
          kind: 'reply' as const,
          id: 'rep-11',
          startSeq: 11,
          endSeq: 12,
          messages: [makeMsg('m11', 11, 'assistant', 'Partial')],
        },
      ],
      hasOlder: true,
      nextToken: 'before-10',
      prevToken: 'after-12',
      totalMessages: 20,
      turnInFlight: true,
      discardEpoch: 1,
    };
    const updatedBoundary = {
      kind: 'reply' as const,
      id: 'rep-11',
      startSeq: 11,
      endSeq: 14,
      messages: [
        makeMsg('m11', 11, 'assistant', 'Partial'),
        makeMsg('m14', 14, 'assistant', 'Completed'),
      ],
    };
    const tailRequest = {
      kind: 'request' as const,
      id: 'req-15',
      startSeq: 15,
      endSeq: 15,
      message: makeMsg('m15', 15, 'user', 'Next'),
    };
    const { applied, window } = applyCondensedNewerPageToWindow(
      initial,
      {
        items: [updatedBoundary, tailRequest],
        prevToken: null,
        totalMessages: 22,
        turnInFlight: false,
      },
      'after-12',
      1,
    );
    expect(applied).toBe(true);
    expect(window.items.map((item) => [item.id, item.endSeq])).toEqual([
      ['req-10', 10],
      ['rep-11', 14],
      ['req-15', 15],
    ]);
    expect(window.prevToken).toBeNull();

    // Surfaced replies nested inside a grown boundary updates group must not be dropped.
    const withUpdates = {
      items: [
        {
          kind: 'updates' as const,
          id: 'upd-1',
          startSeq: 1,
          endSeq: 8,
          totalSectionCount: 2,
          visibleUpdateCount: 2,
          failureCount: 0,
          recentSenders: [],
          otherSenderCount: 0,
          firstTimestamp: '2026-12-11T00:00:01Z',
          lastTimestamp: '2026-12-11T00:00:08Z',
        },
      ],
      hasOlder: false,
      nextToken: null,
      prevToken: 'after-8',
      totalMessages: 20,
      turnInFlight: false,
      discardEpoch: 2,
    };
    const surfaced = applyCondensedNewerPageToWindow(
      withUpdates,
      {
        items: [
          {
            ...withUpdates.items[0],
            endSeq: 10,
            totalSectionCount: 3,
            visibleUpdateCount: 3,
          },
          {
            kind: 'reply',
            id: 'rep-surfaced-9',
            startSeq: 9,
            endSeq: 10,
            messages: [makeMsg('m9', 9, 'assistant', 'Surfaced update answer')],
            surfacedFrom: 'upd-1',
          },
          {
            kind: 'request',
            id: 'req-11',
            startSeq: 11,
            endSeq: 11,
            message: makeMsg('m11', 11, 'user', 'Follow-up'),
          },
        ],
        prevToken: null,
        totalMessages: 20,
        turnInFlight: false,
      },
      'after-8',
      2,
    );
    expect(surfaced.applied).toBe(true);
    expect(surfaced.window.items.map((item) => item.id)).toEqual([
      'upd-1',
      'rep-surfaced-9',
      'req-11',
    ]);
  });

  it('tracks renderedMessageIds for resident items and indexes previous human requests in condensed windows', () => {
    const reqHuman1 = makeMsg('u-10', 10, 'user', 'First human prompt');
    const reply1 = makeMsg('a-11', 11, 'assistant', 'First reply');
    const omittedMsg = makeMsg('a-12', 12, 'assistant', 'Hydrated omitted activity');
    const reqAgent = makeMsg('u-13', 13, 'user', 'Delegated agent request');
    const liveUpdateMsg = makeMsg('a-14', 14, 'assistant', 'Live update');
    const cachedSectionMsg = makeMsg('a-15', 15, 'assistant', 'Collapsed group section');
    const reqHuman2 = makeMsg('u-20', 20, 'user', 'Second human prompt');
    const noticeMsg = makeMsg('n-21', 21, 'system', 'Turn failure notice');

    const items: CondensedTimelineItem[] = [
      { kind: 'request', id: 'req-10', startSeq: 10, endSeq: 10, message: reqHuman1 },
      {
        kind: 'reply',
        id: 'rep-11',
        startSeq: 11,
        endSeq: 12,
        messages: [reply1],
        omittedActivity: { startSeq: 12, endSeq: 12, messageCount: 1 },
      },
      {
        kind: 'request',
        id: 'req-13',
        startSeq: 13,
        endSeq: 13,
        message: reqAgent,
        fromAgent: true,
      },
      {
        kind: 'updates',
        id: 'upd-14',
        startSeq: 14,
        endSeq: 15,
        totalSectionCount: 2,
        visibleUpdateCount: 2,
        recentSenders: [{ kind: 'agent', label: 'Worker', count: 2 }],
        otherSenderCount: 0,
        failureCount: 0,
        firstTimestamp: '2026-08-16T04:00:14.000Z',
        lastTimestamp: '2026-08-16T04:00:15.000Z',
        liveSection: {
          id: 'sec-live',
          inputMessageId: 'u-13',
          startSeq: 14,
          endSeq: 14,
          sender: { kind: 'agent', label: 'Worker' },
          message: liveUpdateMsg,
        },
      },
      { kind: 'request', id: 'req-20', startSeq: 20, endSeq: 20, message: reqHuman2 },
      {
        kind: 'notice',
        id: 'notice-21',
        startSeq: 21,
        endSeq: 21,
        noticeKind: 'turn-failure',
        message: noticeMsg,
      },
    ];
    const condensedState = {
      items: createCollection('id', items),
      hasOlder: true,
      groupsByKey: {
        [condensedRangeKey(14, 15)]: {
          status: 'loaded' as const,
          sections: createCollection('id', [
            {
              id: 'sec-15',
              inputMessageId: 'u-15',
              startSeq: 15,
              endSeq: 15,
              kind: 'agent' as const,
              sender: { kind: 'agent' as const, label: 'Worker' },
              preview: 'Collapsed group section',
              timestamp: '2026-08-16T04:00:15.000Z',
              hasFailure: false,
              hasReply: true,
              replySurfaced: false,
              isBookkeeping: false,
              messageCount: 1,
            },
          ]),
          totalSections: 2,
          nextToken: null,
          includeBookkeeping: false,
          seq: 1,
        },
      },
      messagesByRangeKey: {
        [condensedRangeKey(12, 12)]: {
          status: 'loaded' as const,
          messages: createCollection('id', [omittedMsg]),
          nextToken: null,
          truncated: false,
          seq: 1,
        },
        [condensedRangeKey(15, 15)]: {
          status: 'loaded' as const,
          messages: createCollection('id', [cachedSectionMsg]),
          nextToken: null,
          truncated: false,
          seq: 2,
        },
      },
      seekTarget: null,
    };

    const projection = adaptDaemonCondensedTimeline(condensedState);
    expect(projection.renderedMessageIds.has('u-10')).toBe(true);
    expect(projection.renderedMessageIds.has('a-11')).toBe(true);
    expect(projection.renderedMessageIds.has('a-12')).toBe(true);
    expect(projection.renderedMessageIds.has('u-13')).toBe(true);
    expect(projection.renderedMessageIds.has('a-14')).toBe(true);
    expect(projection.renderedMessageIds.has('u-20')).toBe(true);
    expect(projection.renderedMessageIds.has('n-21')).toBe(true);
    // Collapsed section messages and live-tail messages outside `items` are not top-level rendered.
    expect(projection.renderedMessageIds.has('a-15')).toBe(false);
    expect(projection.renderedMessageIds.has('live-tail-99')).toBe(false);

    const targetsWithOlder = indexDaemonCondensedPreviousUserMessages(condensedState);
    // First human request has unknown predecessor while hasOlder is true.
    expect(targetsWithOlder.get('u-10')).toBeUndefined();
    expect(targetsWithOlder.get('a-11')?.id).toBe('u-10');
    expect(targetsWithOlder.get('a-12')?.id).toBe('u-10');
    // Agent-authored requests do not become human-prompt targets.
    expect(targetsWithOlder.get('u-13')?.id).toBe('u-10');
    expect(targetsWithOlder.get('a-14')?.id).toBe('u-10');
    expect(targetsWithOlder.get('a-15')?.id).toBe('u-10');
    expect(targetsWithOlder.get('u-20')?.id).toBe('u-10');
    expect(targetsWithOlder.get('n-21')?.id).toBe('u-20');

    const targetsAtStart = indexDaemonCondensedPreviousUserMessages({
      ...condensedState,
      hasOlder: false,
    });
    expect(targetsAtStart.get('u-10')).toBeNull();
    expect(targetsAtStart.get('u-20')?.id).toBe('u-10');

    expect(findDaemonCondensedMessageSeq(condensedState, 'u-20')).toBe(20);
    expect(findDaemonCondensedMessageSeq(condensedState, 'a-15')).toBe(15);
    expect(findLastDaemonCondensedHumanRequestBeforeSeq(condensedState, 20)?.id).toBe('u-10');
    expect(findLastDaemonCondensedHumanRequestBeforeSeq(condensedState, 10)).toBeNull();
  });

  it('orders updates.liveSection.message after surfaced replies belonging to the same updates group', () => {
    const req = makeMsg('u-1', 1, 'user', 'Track PRs and Duo work');
    const surfaced = makeMsg('a-4', 4, 'assistant', 'I merged #166, the side rail.');
    const live = {
      ...makeMsg('a-6', 6, 'assistant', 'Reviewing folded Duo screenshots...'),
      isStreaming: true,
    };
    const nextReq = makeMsg('u-7', 7, 'user', 'Follow-up prompt');

    const items: CondensedTimelineItem[] = [
      { kind: 'request', id: 'req-1', startSeq: 1, endSeq: 1, message: req },
      {
        kind: 'updates',
        id: 'updates-3',
        startSeq: 3,
        endSeq: 6,
        totalSectionCount: 2,
        visibleUpdateCount: 2,
        failureCount: 0,
        recentSenders: [
          { kind: 'agent', label: 'iOS app core', count: 1 },
          { kind: 'pr', label: 'panghy/lull #166', count: 1 },
        ],
        otherSenderCount: 0,
        firstTimestamp: '2026-12-15T07:00:00Z',
        lastTimestamp: '2026-12-15T07:02:00Z',
        surfacedSectionIds: ['update-pr166'],
        liveSection: {
          id: 'update-duo',
          inputMessageId: 'u-5',
          startSeq: 5,
          endSeq: 6,
          sender: { kind: 'agent', label: 'iOS app core' },
          message: live,
        },
      },
      {
        kind: 'reply',
        id: 'surfaced-update-pr166',
        startSeq: 4,
        endSeq: 4,
        surfacedFrom: 'update-pr166',
        messages: [surfaced],
      },
    ];

    expect(flattenCondensedTimelineMessages(items).map((m) => m.id)).toEqual(['u-1', 'a-4', 'a-6']);
    expect(
      flattenCondensedTimelineMessages([
        ...items,
        { kind: 'request', id: 'req-7', startSeq: 7, endSeq: 7, message: nextReq },
      ]).map((m) => m.id),
    ).toEqual(['u-1', 'a-4', 'a-6', 'u-7']);
  });
});
