import { afterEach, describe, expect, it, vi } from 'vitest';
import { runSaga, stdChannel } from 'redux-saga';

const mocks = vi.hoisted(() => ({
  getConversation: vi.fn(),
}));
vi.mock('$lib/client', () => ({
  appClient: {
    agents: { getConversation: mocks.getConversation },
    chat: {},
  },
}));

import type { AgentMessage, AgentSession } from '$shared/types';
import { AgentStatus } from '$shared/types';
import { QUESTION_RESOURCE_MIME_TYPE } from '$shared/types/question-resource';
import type { Proposal } from '$shared/types/proposal';
import { createProposalResource } from '$shared/types/proposal-resource';
import type { StoreState } from '$store/renderer/types';
import { composeTranscript } from '$lib/components/chat/chat-scrollback-composition';
import {
  deriveMarkedQuestionRecoveryState,
  deriveWizardPendingQuestions,
} from '$lib/components/chat/questions/wizard-gate';
import { derivePendingProposalRecoveryState } from '$lib/components/chat/proposals/pending-proposal-recovery';
import { pendingProposalKeyOf } from '$lib/components/chat/proposals/pending-proposals';
import { rememberProposalIdentity } from '$lib/components/chat/proposals/proposal-action-handlers';
import { getCardProposalId } from '$lib/components/chat/proposals/proposal-id';
import {
  HISTORY_SEGMENT_MAX,
  agentSessionReducer,
  appendHistoryMessages,
  bulkUpsertSessions,
  clearAllSessions,
  clearHistorySegment,
  initialState as agentSessionInitialState,
  prependHistoryMessages,
  removeSession,
  seedHistoryAround,
  removeWorkspaceSessions,
  updateSession,
} from '../../agent-session/agent-session-slice';
import {
  chatStateReducer,
  chatTranscriptSnapshotApplied,
  chatInitialHistoryProgressed,
  chatLiveStreamPhaseChanged,
  historyGapFillRequested,
  historySeekRequested,
  initialState as chatStateInitialState,
  olderHistoryPageRequested,
  pendingProposalRecoveryPruned,
  pendingProposalRecoveryRequested,
  pendingQuestionRecoveryRequested,
  pendingQuestionRecoveryCleared,
  previousUserMessageLoadConsumed,
  previousUserMessageLoadReleased,
  previousUserMessageLoadRequested,
  scrollbackSeekSettled,
} from '../chat-state-slice';
import { CHAT_PAGE_SIZE } from '$shared/constants';
import { chatScrollbackSaga } from './chat-scrollback-saga';

const WS = 'ws-scrollback';
const AGENT = 'agent-scrollback';
const BASE_TIME = Date.parse('2026-01-01T00:00:00.000Z');
const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

function ts(index: number): string {
  return new Date(BASE_TIME + index * 1000).toISOString();
}

function session(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id: AGENT,
    workspaceId: WS,
    backendSessionId: null,
    name: 'Agent',
    status: AgentStatus.Active,
    messages: [],
    createdAt: ts(0),
    updatedAt: ts(0),
    ...overrides,
  } as AgentSession;
}

function message(id: string, index: number): AgentMessage {
  return {
    id,
    role: 'assistant',
    timestamp: ts(index),
    contentBlocks: [{ type: 'text', text: id }],
  };
}

function questionMessage(id: string, index: number): AgentMessage {
  return {
    ...message(id, index),
    contentBlocks: [
      {
        type: 'resource',
        resource: {
          uri: 'intent-question://tar-abc123def456',
          name: 'Marked question',
          mimeType: QUESTION_RESOURCE_MIME_TYPE,
          text: JSON.stringify({
            attachmentId: 'tar-abc123def456',
            header: 'Marked question',
            question: 'Which option?',
            options: [
              { label: 'First', description: 'Use the first option' },
              { label: 'Second', description: 'Use the second option' },
            ],
            multiSelect: false,
          }),
        },
      },
    ],
  } as AgentMessage;
}

function proposal(applyToolCallId: string): Proposal {
  return {
    kind: 'workspace-create',
    applyToolCallId,
    payload: { params: { title: `Proposal ${applyToolCallId}` } },
    preview: { title: `Proposal ${applyToolCallId}` },
  } as Proposal;
}

function proposalMessage(id: string, index: number, proposals: Proposal[]): AgentMessage {
  return {
    ...message(id, index),
    contentBlocks: proposals.map((proposal) => ({
      type: 'resource',
      resource: createProposalResource(proposal),
    })),
  } as AgentMessage;
}

function page(
  messages: AgentMessage[],
  overrides: Partial<{
    truncated: boolean;
    totalMessages: number;
    nextToken: string | null;
    prevToken: string | null;
  }> = {},
) {
  return {
    messages,
    truncated: false,
    totalMessages: messages.length,
    nextToken: null,
    prevToken: null,
    ...overrides,
  };
}

function harness(condensed = false) {
  const channel = stdChannel();
  let agentSessions = agentSessionInitialState;
  let chatState = chatStateInitialState;
  const dispatch = vi.fn((action) => {
    agentSessions = agentSessionReducer(agentSessions, action);
    chatState = chatStateReducer(chatState, action);
    channel.put(action);
  });
  const task = runSaga(
    {
      channel,
      dispatch,
      getState: () => ({
        agentSessions,
        chatState,
        userPreferences: {
          collapseIntermediateOutput: condensed,
          labsCondensedConversationEnabled: condensed,
        },
      }),
    },
    chatScrollbackSaga,
  );
  return {
    channel,
    dispatch,
    task,
    history: () => agentSessions.historySegmentsByAgentId?.[AGENT],
    chat: () => chatState.byAgentId[AGENT],
    state: () => ({ agentSessions, chatState }) as StoreState,
  };
}

describe('chatScrollbackSaga (on-demand history paging)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it.each([
    [false, 5],
    [true, 50],
  ] as const)('uses the bounded history budget for condensed=%s', async (condensed, limit) => {
    const run = harness(condensed);
    try {
      run.dispatch(bulkUpsertSessions([session({ messages: [message('m-10', 10)] })]));
      mocks.getConversation.mockResolvedValueOnce(
        page([message('m-9', 9)], { nextToken: 'before-9', prevToken: 'after-9' }),
      );
      run.dispatch(olderHistoryPageRequested(WS, AGENT));
      await settle();
      expect(mocks.getConversation).toHaveBeenCalledWith(
        AGENT,
        limit,
        undefined,
        'm-10',
        undefined,
        WS,
      );
      expect(run.history()?.messages.map((row) => row.id)).toEqual(['m-9']);
      expect(run.chat()?.scrollbackOlderToken).toBe('before-9');
      expect(run.chat()?.fetchingOlderHistory).toBe(false);
    } finally {
      run.task.cancel();
    }
  });

  it('stops passive condensed fill at the resident cap without opening a repair gap', async () => {
    const run = harness(true);
    try {
      run.dispatch(bulkUpsertSessions([session({ messages: [message('m-1000', 1000)] })]));
      run.dispatch(
        prependHistoryMessages(
          AGENT,
          Array.from({ length: 490 }, (_, index) => message(`m-${510 + index}`, 510 + index)),
        ),
      );
      mocks.getConversation.mockResolvedValueOnce(
        page(
          Array.from({ length: 10 }, (_, index) => message(`m-${500 + index}`, 500 + index)),
          {
            nextToken: 'before-500',
            prevToken: 'after-509',
          },
        ),
      );
      run.dispatch(olderHistoryPageRequested(WS, AGENT, 'viewport'));
      await settle();
      expect(mocks.getConversation).toHaveBeenCalledWith(
        AGENT,
        10,
        undefined,
        'm-510',
        undefined,
        WS,
      );
      expect(run.history()?.messages).toHaveLength(500);
      expect(run.history()?.detachedFromTail).toBe(false);
      run.dispatch(olderHistoryPageRequested(WS, AGENT, 'viewport'));
      await settle();
      expect(mocks.getConversation).toHaveBeenCalledTimes(1);
      expect(run.chat()?.fetchingOlderHistory).toBe(false);
    } finally {
      run.task.cancel();
    }
  });

  it.each(['older', 'gap', 'seek', 'previous', 'question', 'proposal'] as const)(
    'gates %s history reads until progressive completion',
    async (producer) => {
      const run = harness();
      try {
        run.dispatch(bulkUpsertSessions([session({ messages: [message('m-10', 10)] })]));
        run.dispatch(
          chatTranscriptSnapshotApplied(AGENT, {
            truncated: true,
            totalMessages: 11,
            initialHistory: { target: 20, received: 1, complete: false },
          }),
        );
        mocks.getConversation.mockResolvedValue(page([message('m-1', 1)], { totalMessages: 11 }));
        const request = () =>
          run.dispatch(
            producer === 'older'
              ? olderHistoryPageRequested(WS, AGENT)
              : producer === 'gap'
                ? historyGapFillRequested(WS, AGENT)
                : producer === 'seek'
                  ? historySeekRequested(WS, AGENT, 1)
                  : producer === 'previous'
                    ? previousUserMessageLoadRequested(WS, AGENT, 'nav', 'm-10')
                    : producer === 'question'
                      ? pendingQuestionRecoveryRequested(AGENT, 'm-1')
                      : pendingProposalRecoveryRequested(AGENT, 'm-1'),
          );
        request();
        run.dispatch(
          chatInitialHistoryProgressed(AGENT, { target: 20, received: 2, complete: false }),
        );
        await settle();
        expect(mocks.getConversation).not.toHaveBeenCalled();
        run.dispatch(
          chatTranscriptSnapshotApplied(AGENT, {
            truncated: true,
            totalMessages: 11,
            nextToken: 'before-9',
            oldestMessageId: 'm-10',
            initialHistory: { target: 20, received: 2, complete: true },
          }),
        );
        if (producer === 'older') request();
        await settle();
        if (producer !== 'gap') expect(mocks.getConversation).toHaveBeenCalled();
        if (producer === 'older')
          expect(mocks.getConversation).toHaveBeenCalledWith(
            AGENT,
            5,
            'before-9',
            undefined,
            undefined,
            WS,
          );
      } finally {
        run.task.cancel();
        await run.task.toPromise();
      }
    },
  );

  it.each(['question', 'proposal'] as const)(
    'cancels deferred %s recovery before history completes',
    async (producer) => {
      const run = harness();
      try {
        run.dispatch(bulkUpsertSessions([session({ messages: [message('m-10', 10)] })]));
        run.dispatch(
          chatInitialHistoryProgressed(AGENT, { target: 20, received: 1, complete: false }),
        );
        mocks.getConversation.mockResolvedValue(page([]));
        run.dispatch(
          producer === 'question'
            ? pendingQuestionRecoveryRequested(AGENT, 'm-1')
            : pendingProposalRecoveryRequested(AGENT, 'm-1'),
        );
        await settle();
        run.dispatch(
          producer === 'question'
            ? pendingQuestionRecoveryCleared(AGENT)
            : pendingProposalRecoveryPruned(AGENT, []),
        );
        run.dispatch(
          chatTranscriptSnapshotApplied(AGENT, {
            nextToken: null,
            initialHistory: { target: 20, received: 1, complete: true },
          }),
        );
        await settle();
        expect(mocks.getConversation).not.toHaveBeenCalled();
      } finally {
        run.task.cancel();
      }
    },
  );

  it('keeps an advancing cursor across an empty page and latches a repeated cursor', async () => {
    const run = harness();
    try {
      run.dispatch(bulkUpsertSessions([session({ messages: [message('m-10', 10)] })]));
      run.dispatch(
        chatTranscriptSnapshotApplied(AGENT, {
          truncated: true,
          totalMessages: 11,
          nextToken: 'before-10',
        }),
      );
      mocks.getConversation
        .mockResolvedValueOnce(page([], { nextToken: 'before-5' }))
        .mockResolvedValueOnce(page([], { nextToken: 'before-5' }));
      run.dispatch(olderHistoryPageRequested(WS, AGENT));
      await settle();
      expect(run.chat()?.scrollbackOlderToken).toBe('before-5');
      expect(run.chat()?.scrollbackOlderBlocked).toBe(false);
      run.dispatch(olderHistoryPageRequested(WS, AGENT));
      await settle();
      expect(mocks.getConversation.mock.calls[1][2]).toBe('before-5');
      expect(run.chat()?.scrollbackOlderBlocked).toBe(true);
      run.dispatch(
        chatTranscriptSnapshotApplied(AGENT, {
          truncated: true,
          totalMessages: 11,
          nextToken: 'before-10',
          resumed: false,
        }),
      );
      await settle();
      expect(run.chat()?.scrollbackOlderBlocked).toBe(false);
    } finally {
      run.task.cancel();
    }
  });

  it('retains a failure latch before the first history segment exists', async () => {
    const run = harness();
    try {
      run.dispatch(bulkUpsertSessions([session({ messages: [message('m-10', 10)] })]));
      mocks.getConversation.mockRejectedValueOnce(new Error('offline'));
      run.dispatch(olderHistoryPageRequested(WS, AGENT));
      await settle();
      expect(run.chat()?.fetchingOlderHistory).toBe(false);
      expect(run.chat()?.scrollbackOlderBlocked).toBe(true);
    } finally {
      run.task.cancel();
    }
  });

  it.each([undefined, false] as const)(
    'starts older history from a byte-shortened snapshot cursor (resumed=%s)',
    async (resumed) => {
      const run = harness();
      try {
        const rows = Array.from({ length: 20 }, (_, i) => message(`m-${i}`, i));
        // The wire may return fewer than five rows after byte budgeting.
        // Its opaque boundary, not the assumed page size or an inclusive
        // re-seek at m-18, is the authoritative start of the older walk.
        run.dispatch(bulkUpsertSessions([session({ messages: rows.slice(18) })]));
        const snapshot = {
          truncated: true,
          totalMessages: 20,
          oldestMessageId: 'm-18',
          nextToken: 'before-18',
          ...(resumed === undefined ? {} : { resumed }),
        };
        run.dispatch(chatTranscriptSnapshotApplied(AGENT, snapshot));
        await settle();
        mocks.getConversation
          .mockResolvedValueOnce(page(rows.slice(13, 18), { nextToken: 'before-13' }))
          .mockResolvedValueOnce(page(rows.slice(8, 13), { nextToken: 'before-8' }));
        run.dispatch(olderHistoryPageRequested(WS, AGENT));
        await settle();
        run.dispatch(olderHistoryPageRequested(WS, AGENT));
        await settle();
        expect(run.history()?.messages.map((row) => row.id)).toEqual(
          rows.slice(8, 18).map((row) => row.id),
        );
        // Budget assertions live in the other tests: isolate the cursor
        // handoff here so a changed page constant cannot hide this failure.
        expect(mocks.getConversation.mock.calls).toEqual([
          [AGENT, expect.any(Number), 'before-18', undefined, undefined, WS],
          [AGENT, expect.any(Number), 'before-13', undefined, undefined, WS],
        ]);
      } finally {
        run.task.cancel();
        await run.task.toPromise();
      }
    },
  );

  it('keeps the existing older cursor when a recent resume carries nextToken null', async () => {
    const run = harness();
    try {
      const rows = Array.from({ length: 20 }, (_, i) => message(`m-${i}`, i));
      run.dispatch(bulkUpsertSessions([session({ messages: rows.slice(15) })]));
      mocks.getConversation.mockResolvedValueOnce(
        page(rows.slice(13, 18), { nextToken: 'before-13' }),
      );
      run.dispatch(olderHistoryPageRequested(WS, AGENT));
      await settle();
      // A resumed suffix has no gap to its resume anchor; null here must
      // not erase the independent cursor for older retained history.
      const snapshot = { resumed: true, truncated: false, totalMessages: 20, nextToken: null };
      run.dispatch(chatTranscriptSnapshotApplied(AGENT, snapshot));
      await settle();
      mocks.getConversation.mockResolvedValueOnce(
        page(rows.slice(8, 13), { nextToken: 'before-8' }),
      );
      run.dispatch(olderHistoryPageRequested(WS, AGENT));
      await settle();
      expect(mocks.getConversation.mock.calls[1]).toEqual([
        AGENT,
        expect.any(Number),
        'before-13',
        undefined,
        undefined,
        WS,
      ]);
      expect(run.history()?.messages.map((row) => row.id)).toEqual(
        rows.slice(8, 15).map((row) => row.id),
      );
    } finally {
      run.task.cancel();
      await run.task.toPromise();
    }
  });

  it('walks five-message older pages past an inclusive fallback anchor', async () => {
    const run = harness();
    try {
      const rows = Array.from({ length: 20 }, (_, i) => message(`m-${i}`, i));
      run.dispatch(bulkUpsertSessions([session({ messages: rows.slice(15) })]));
      // Inclusive seek at m-15 overlaps the tail, then nextToken moves to
      // the exclusive boundary. These are explicit daemon responses, not
      // a second implementation of its paginator.
      mocks.getConversation
        .mockResolvedValueOnce(page(rows.slice(13, 18), { nextToken: 'before-13' }))
        .mockResolvedValueOnce(page(rows.slice(8, 13), { nextToken: 'before-8' }));
      run.dispatch(olderHistoryPageRequested(WS, AGENT));
      await settle();
      run.dispatch(olderHistoryPageRequested(WS, AGENT));
      await settle();
      expect(run.history()?.messages.map((row) => row.id)).toEqual(
        rows.slice(8, 15).map((row) => row.id),
      );
      expect(run.chat()?.scrollbackOlderToken).toBe('before-8');
      expect(mocks.getConversation.mock.calls).toEqual([
        [AGENT, 5, undefined, 'm-15', undefined, WS],
        [AGENT, 5, 'before-13', undefined, undefined, WS],
      ]);
    } finally {
      run.task.cancel();
      await run.task.toPromise();
    }
  });

  it('walks five-message newer pages past an inclusive fallback anchor and closes the gap', async () => {
    const run = harness();
    try {
      const rows = Array.from({ length: 20 }, (_, i) => message(`m-${i}`, i));
      run.dispatch(bulkUpsertSessions([session({ messages: rows.slice(15) })]));
      run.dispatch(seedHistoryAround(AGENT, rows.slice(3, 8), 3));
      expect(run.history()?.detachedFromTail).toBe(true);
      mocks.getConversation
        .mockResolvedValueOnce(page(rows.slice(5, 10), { prevToken: 'after-9' }))
        .mockResolvedValueOnce(page(rows.slice(10, 15), { prevToken: 'after-14' }))
        .mockResolvedValueOnce(page(rows.slice(15), { prevToken: null }));
      for (let request = 0; request < 3; request++) {
        run.dispatch(historyGapFillRequested(WS, AGENT));
        await settle();
      }
      expect(run.history()?.detachedFromTail).toBe(false);
      expect(run.history()?.messages.map((row) => row.id)).toEqual(
        rows.slice(3, 15).map((row) => row.id),
      );
      expect(mocks.getConversation.mock.calls).toEqual([
        [AGENT, 5, undefined, 'm-7', undefined, WS],
        [AGENT, 5, 'after-9', undefined, undefined, WS],
        [AGENT, 5, 'after-14', undefined, undefined, WS],
      ]);
    } finally {
      run.task.cancel();
      await run.task.toPromise();
    }
  });

  it.each(['error', 'stalled'] as const)(
    'allows a requested forward retry after %s while keeping concurrent requests serialized',
    async (failure) => {
      const run = harness();
      try {
        const rows = Array.from({ length: 12 }, (_, i) => message(`m-${i}`, i));
        run.dispatch(bulkUpsertSessions([session({ messages: rows.slice(7) })]));
        run.dispatch(seedHistoryAround(AGENT, rows.slice(0, 5), 0));
        run.dispatch(
          scrollbackSeekSettled(AGENT, { nextToken: null, prevToken: 'after-4' }, false),
        );
        if (failure === 'error')
          mocks.getConversation.mockRejectedValueOnce(new Error('Temporary failure'));
        else mocks.getConversation.mockResolvedValueOnce(page([], { prevToken: 'after-4' }));
        run.dispatch(historyGapFillRequested(WS, AGENT));
        await settle();
        expect(run.chat()?.scrollbackGapBlocked).toBe(true);
        expect(run.chat()?.fetchingGapFill).toBe(false);
        expect(run.history()?.detachedFromTail).toBe(true);
        let resolvePage!: (value: ReturnType<typeof page>) => void;
        mocks.getConversation.mockReturnValueOnce(
          new Promise((resolve) => {
            resolvePage = resolve;
          }),
        );
        run.dispatch(historyGapFillRequested(WS, AGENT));
        run.dispatch(historyGapFillRequested(WS, AGENT));
        expect(mocks.getConversation).toHaveBeenCalledTimes(2);
        expect(mocks.getConversation.mock.calls[1]).toEqual([
          AGENT,
          5,
          failure === 'stalled' ? 'after-4' : undefined,
          failure === 'error' ? 'm-4' : undefined,
          undefined,
          WS,
        ]);
        resolvePage(page(rows.slice(5, 10), { prevToken: 'after-9' }));
        await settle();
        expect(run.history()?.detachedFromTail).toBe(false);
        expect(run.history()?.messages.map((row) => row.id)).toEqual(
          rows.slice(0, 7).map((row) => row.id),
        );
        expect(run.chat()?.fetchingGapFill).toBe(false);
        expect(run.chat()?.scrollbackGapBlocked).toBe(false);
      } finally {
        run.task.cancel();
        await run.task.toPromise();
      }
    },
  );

  it('uses one five-message seek window for a distant jump', async () => {
    const run = harness();
    try {
      run.dispatch(bulkUpsertSessions([session({ messages: [message('tail', 2000)] })]));
      mocks.getConversation.mockResolvedValueOnce(
        page(
          Array.from({ length: 5 }, (_, i) => message(`m-${998 + i}`, 998 + i)),
          { nextToken: 'before-998', prevToken: 'after-1002', totalMessages: 2001 },
        ),
      );
      run.dispatch(historySeekRequested(WS, AGENT, 1000));
      await settle();
      expect(run.history()?.messages).toHaveLength(5);
      expect(mocks.getConversation.mock.calls).toEqual([
        [AGENT, 5, undefined, undefined, 1000, WS],
      ]);
    } finally {
      run.task.cancel();
      await run.task.toPromise();
    }
  });

  it('seeks at the tail oldest on the first older request, then continues from the persisted token', async () => {
    const run = harness();
    run.dispatch(bulkUpsertSessions([session({ messages: [message('m-10', 10)] })]));

    mocks.getConversation.mockResolvedValueOnce(
      page([message('m-08', 8), message('m-09', 9), message('m-10', 10)], {
        nextToken: 'older-1',
      }),
    );
    run.channel.put(olderHistoryPageRequested(WS, AGENT));
    await settle();

    expect(run.history()?.messages.map((m) => m.id)).toEqual(['m-08', 'm-09']);
    expect(run.chat()?.scrollbackOlderToken).toBe('older-1');
    expect(run.chat()?.fetchingOlderHistory).toBe(false);
    expect(run.history()?.oldestReached).toBe(false);

    mocks.getConversation.mockResolvedValueOnce(
      page([message('m-06', 6), message('m-07', 7)], { nextToken: null }),
    );
    run.channel.put(olderHistoryPageRequested(WS, AGENT));
    await settle();

    expect(mocks.getConversation.mock.calls).toEqual([
      [AGENT, 5, undefined, 'm-10', undefined, WS],
      [AGENT, 5, 'older-1', undefined, undefined, WS],
    ]);
    expect(run.history()?.messages.map((m) => m.id)).toEqual(['m-06', 'm-07', 'm-08', 'm-09']);
    expect(run.history()?.oldestReached).toBe(true);
    expect(run.chat()?.scrollbackOlderToken).toBeNull();

    // Exhausted: further requests are no-ops.
    run.channel.put(olderHistoryPageRequested(WS, AGENT));
    await settle();
    expect(mocks.getConversation).toHaveBeenCalledTimes(2);

    run.task.cancel();
    await run.task.toPromise();
  });

  it('anchors at the history oldest (not the tail) once history rows exist', async () => {
    const run = harness();
    run.dispatch(bulkUpsertSessions([session({ messages: [message('m-10', 10)] })]));
    run.dispatch(prependHistoryMessages(AGENT, [message('m-05', 5)]));

    // No token persisted (e.g. fresh app session): re-seek at history's oldest.
    mocks.getConversation.mockResolvedValueOnce(page([message('m-04', 4), message('m-05', 5)]));
    run.channel.put(olderHistoryPageRequested(WS, AGENT));
    await settle();

    expect(mocks.getConversation).toHaveBeenCalledWith(AGENT, 5, undefined, 'm-05', undefined, WS);
    expect(run.history()?.messages.map((m) => m.id)).toEqual(['m-04', 'm-05']);
    expect(run.history()?.oldestReached).toBe(true);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('honors the persisted token when the previous page merged to an empty segment (all rows tail-resident)', async () => {
    const run = harness();
    run.dispatch(
      bulkUpsertSessions([session({ messages: [message('m-10', 10), message('m-11', 11)] })]),
    );

    // Anchored seek at the tail's oldest returns a page whose rows are ALL
    // already tail-resident (e.g. the row above the tail exceeds the slim
    // page budget): the prepend merges to an EMPTY segment, but the daemon
    // minted a backward cursor — the walk's only way to make progress.
    mocks.getConversation.mockResolvedValueOnce(
      page([message('m-10', 10), message('m-11', 11)], { nextToken: 'older-1' }),
    );
    run.channel.put(olderHistoryPageRequested(WS, AGENT));
    await settle();

    // The segment record exists with zero rows; the cursor survives the
    // settle (post-settle hygiene only drops it when the RECORD is gone).
    expect(run.history()?.messages).toEqual([]);
    expect(run.chat()?.scrollbackOlderToken).toBe('older-1');
    expect(run.history()?.oldestReached).toBe(false);

    // The NEXT older request continues from the token — no re-seek at the
    // same anchor (which would refetch the identical page forever).
    mocks.getConversation.mockResolvedValueOnce(
      page([message('m-08', 8)], { nextToken: 'older-2' }),
    );
    run.channel.put(olderHistoryPageRequested(WS, AGENT));
    await settle();
    expect(run.history()?.messages.map((m) => m.id)).toEqual(['m-08']);
    expect(run.chat()?.scrollbackOlderToken).toBe('older-2');

    // The token chain exhausts: oldestReached, no repeated identical requests.
    mocks.getConversation.mockResolvedValueOnce(page([message('m-07', 7)], { nextToken: null }));
    run.channel.put(olderHistoryPageRequested(WS, AGENT));
    await settle();

    expect(mocks.getConversation.mock.calls).toEqual([
      [AGENT, 5, undefined, 'm-10', undefined, WS],
      [AGENT, 5, 'older-1', undefined, undefined, WS],
      [AGENT, 5, 'older-2', undefined, undefined, WS],
    ]);
    expect(run.history()?.messages.map((m) => m.id)).toEqual(['m-07', 'm-08']);
    expect(run.history()?.oldestReached).toBe(true);
    expect(run.chat()?.scrollbackOlderToken).toBeNull();
    run.task.cancel();
    await run.task.toPromise();
  });

  it('still drops the cursor when the session (and segment record) is removed mid-flight', async () => {
    const run = harness();
    run.dispatch(bulkUpsertSessions([session({ messages: [message('m-10', 10)] })]));
    let resolvePage!: (value: ReturnType<typeof page>) => void;
    mocks.getConversation.mockReturnValueOnce(
      new Promise((done) => {
        resolvePage = done;
      }),
    );
    run.channel.put(olderHistoryPageRequested(WS, AGENT));
    await settle();
    expect(run.chat()?.fetchingOlderHistory).toBe(true);

    // Session removal clears the segment RECORD; the settle re-persists the
    // stale cursor, and post-settle hygiene must still drop it.
    run.dispatch(removeSession(AGENT));
    resolvePage(page([message('m-05', 5)], { nextToken: 'stale-older-1' }));
    await settle();

    expect(run.history()).toBeUndefined();
    expect(run.chat()?.scrollbackOlderToken).toBeNull();
    expect(run.chat()?.fetchingOlderHistory).toBe(false);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('drops the cursor on removeWorkspaceSessions for the removed workspace only', async () => {
    const OTHER_WS = 'ws-other';
    const OTHER_AGENT = 'agent-other';
    const run = harness();
    run.dispatch(
      bulkUpsertSessions([
        session({ messages: [message('m-10', 10)] }),
        session({ id: OTHER_AGENT, workspaceId: OTHER_WS, messages: [message('n-10', 10)] }),
      ]),
    );

    // Persist a backward cursor for each agent.
    mocks.getConversation.mockResolvedValueOnce(
      page([message('m-09', 9), message('m-10', 10)], { nextToken: 'older-1' }),
    );
    run.channel.put(olderHistoryPageRequested(WS, AGENT));
    await settle();
    mocks.getConversation.mockResolvedValueOnce(
      page([message('n-09', 9), message('n-10', 10)], { nextToken: 'other-older-1' }),
    );
    run.channel.put(olderHistoryPageRequested(OTHER_WS, OTHER_AGENT));
    await settle();
    expect(run.chat()?.scrollbackOlderToken).toBe('older-1');
    expect(run.state().chatState.byAgentId[OTHER_AGENT]?.scrollbackOlderToken).toBe(
      'other-older-1',
    );

    // The bulk removal drops the segment RECORD; the cursor must go with it —
    // a re-hydrated agent would otherwise continue from a stale continuation.
    run.dispatch(removeWorkspaceSessions(WS));
    await settle();

    expect(run.history()).toBeUndefined();
    expect(run.chat()?.scrollbackOlderToken).toBeNull();
    // The other workspace's agent keeps its session, segment, and cursor.
    expect(run.state().chatState.byAgentId[OTHER_AGENT]?.scrollbackOlderToken).toBe(
      'other-older-1',
    );
    run.task.cancel();
    await run.task.toPromise();
  });

  it('drops every cursor on clearAllSessions', async () => {
    const run = harness();
    run.dispatch(bulkUpsertSessions([session({ messages: [message('m-10', 10)] })]));
    mocks.getConversation.mockResolvedValueOnce(
      page([message('m-09', 9), message('m-10', 10)], { nextToken: 'older-1' }),
    );
    run.channel.put(olderHistoryPageRequested(WS, AGENT));
    await settle();
    expect(run.chat()?.scrollbackOlderToken).toBe('older-1');

    run.dispatch(clearAllSessions());
    await settle();

    expect(run.history()).toBeUndefined();
    expect(run.chat()?.scrollbackOlderToken).toBeNull();
    run.task.cancel();
    await run.task.toPromise();
  });

  it('dedupes concurrent older requests per agent (takeLeading semantics)', async () => {
    const run = harness();
    run.dispatch(bulkUpsertSessions([session({ messages: [message('m-10', 10)] })]));
    let resolvePage!: (value: unknown) => void;
    mocks.getConversation.mockReturnValueOnce(
      new Promise((done) => {
        resolvePage = done;
      }),
    );
    run.channel.put(olderHistoryPageRequested(WS, AGENT));
    await settle();
    expect(run.chat()?.fetchingOlderHistory).toBe(true);

    // Second request while the first is in flight: dropped, no second call.
    run.channel.put(olderHistoryPageRequested(WS, AGENT));
    await settle();
    expect(mocks.getConversation).toHaveBeenCalledTimes(1);

    resolvePage(page([message('m-09', 9)], { nextToken: null }));
    await settle();
    expect(run.chat()?.fetchingOlderHistory).toBe(false);
    expect(run.history()?.messages.map((m) => m.id)).toEqual(['m-09']);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('retains one recovered marker across existing history and both cap-pruning directions', async () => {
    const run = harness();
    run.dispatch(
      bulkUpsertSessions([
        session({
          status: AgentStatus.Idle,
          messages: [message('m-tail', 2000)],
          metadata: { pendingQuestionsMessageId: 'm-question' },
        }),
      ]),
    );
    run.dispatch(
      prependHistoryMessages(AGENT, [message('m-existing-1', 1100), message('m-existing-2', 1101)]),
    );
    const historyBeforeRecovery = run.history()?.messages;
    mocks.getConversation.mockResolvedValueOnce(
      page([questionMessage('m-question', 1000)], {
        totalMessages: 2001,
        nextToken: 'unused',
      }),
    );

    run.dispatch(pendingQuestionRecoveryRequested(AGENT, 'm-question'));
    await settle();

    expect(mocks.getConversation).toHaveBeenCalledTimes(1);
    expect(mocks.getConversation).toHaveBeenCalledWith(
      AGENT,
      1,
      undefined,
      'm-question',
      undefined,
      WS,
    );
    expect(run.history()?.messages).toBe(historyBeforeRecovery);
    expect(run.chat()?.pendingQuestionRecovery).toMatchObject({
      messageId: 'm-question',
      status: 'found',
    });
    expect(
      deriveWizardPendingQuestions(run.state(), AGENT, [message('m-tail', 2000)]),
    ).toMatchObject({ messageId: 'm-question' });

    run.dispatch(prependHistoryMessages(AGENT, [questionMessage('m-question', 1000)]));
    const composed = composeTranscript(
      run.history()?.messages ?? [],
      [message('m-tail', 2000)],
      run.history()?.detachedFromTail === true,
    );
    expect(
      composed.groups.flatMap((group) => group.messages).filter((item) => item.id === 'm-question'),
    ).toHaveLength(1);

    run.dispatch(
      prependHistoryMessages(
        AGENT,
        Array.from({ length: HISTORY_SEGMENT_MAX }, (_, index) =>
          message(`m-older-${index}`, index),
        ),
      ),
    );
    expect(run.history()?.messages.some((item) => item.id === 'm-question')).toBe(false);
    run.dispatch(pendingQuestionRecoveryRequested(AGENT, 'm-question'));
    expect(deriveWizardPendingQuestions(run.state(), AGENT, [])).toMatchObject({
      messageId: 'm-question',
    });

    run.dispatch(
      appendHistoryMessages(
        AGENT,
        Array.from({ length: HISTORY_SEGMENT_MAX }, (_, index) =>
          message(`m-newer-${index}`, 1200 + index),
        ),
      ),
    );
    run.dispatch(pendingQuestionRecoveryRequested(AGENT, 'm-question'));
    await settle();
    expect(deriveWizardPendingQuestions(run.state(), AGENT, [])).toMatchObject({
      messageId: 'm-question',
    });
    expect(mocks.getConversation).toHaveBeenCalledTimes(1);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('does not land a recovered row when the marker clears during the request', async () => {
    const run = harness();
    run.dispatch(
      bulkUpsertSessions([
        session({
          messages: [message('m-tail', 100)],
          metadata: { pendingQuestionsMessageId: 'm-question' },
        }),
      ]),
    );
    let resolvePage!: (value: ReturnType<typeof page>) => void;
    mocks.getConversation.mockReturnValueOnce(
      new Promise((done) => {
        resolvePage = done;
      }),
    );
    run.dispatch(pendingQuestionRecoveryRequested(AGENT, 'm-question'));
    await settle();
    run.dispatch(
      updateSession(AGENT, {
        metadataPatch: { pendingQuestionsMessageId: { op: 'set', value: '' } },
      }),
    );
    resolvePage(page([message('m-question', 10)]));
    await settle();

    expect(run.history()).toBeUndefined();
    expect(run.chat()?.pendingQuestionRecovery).toBeUndefined();
    expect(mocks.getConversation).toHaveBeenCalledTimes(1);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('retries one transient recovery failure without allowing duplicate panel requests', async () => {
    vi.useFakeTimers();
    const run = harness();
    run.dispatch(
      bulkUpsertSessions([
        session({
          status: AgentStatus.Idle,
          metadata: { pendingQuestionsMessageId: 'm-question' },
        }),
      ]),
    );
    mocks.getConversation
      .mockRejectedValueOnce(new Error('temporary transport failure'))
      .mockResolvedValueOnce(page([questionMessage('m-question', 10)]));

    run.dispatch(pendingQuestionRecoveryRequested(AGENT, 'm-question'));
    run.dispatch(pendingQuestionRecoveryRequested(AGENT, 'm-question'));
    await settle();

    expect(mocks.getConversation).toHaveBeenCalledTimes(1);
    expect(run.chat()?.pendingQuestionRecovery?.status).toBe('loading');
    await vi.advanceTimersByTimeAsync(250);
    await settle();

    expect(mocks.getConversation).toHaveBeenCalledTimes(2);
    expect(run.chat()?.pendingQuestionRecovery?.status).toBe('found');
    expect(deriveWizardPendingQuestions(run.state(), AGENT, [])).toMatchObject({
      messageId: 'm-question',
    });
    run.task.cancel();
    await run.task.toPromise();
  });

  it('exhausts bounded transport retries and does not restart for the same marker', async () => {
    vi.useFakeTimers();
    const run = harness();
    run.dispatch(
      bulkUpsertSessions([session({ metadata: { pendingQuestionsMessageId: 'm-question' } })]),
    );
    mocks.getConversation.mockRejectedValue(new Error('transport unavailable'));

    run.dispatch(pendingQuestionRecoveryRequested(AGENT, 'm-question'));
    await settle();
    await vi.advanceTimersByTimeAsync(250);
    await settle();
    await vi.advanceTimersByTimeAsync(1_000);
    await settle();

    expect(mocks.getConversation).toHaveBeenCalledTimes(3);
    expect(run.chat()?.pendingQuestionRecovery).toEqual({
      messageId: 'm-question',
      status: 'error',
    });
    expect(deriveMarkedQuestionRecoveryState(run.state(), AGENT)).toEqual({
      messageId: 'm-question',
      shouldRequest: false,
      loading: true,
    });
    run.dispatch(pendingQuestionRecoveryRequested(AGENT, 'm-question'));
    await vi.advanceTimersByTimeAsync(10_000);
    await settle();
    expect(mocks.getConversation).toHaveBeenCalledTimes(3);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('cancels a stale in-flight completion when the marker changes', async () => {
    const run = harness();
    run.dispatch(
      bulkUpsertSessions([session({ metadata: { pendingQuestionsMessageId: 'm-old' } })]),
    );
    let resolveOld!: (value: ReturnType<typeof page>) => void;
    mocks.getConversation
      .mockReturnValueOnce(new Promise((resolve) => (resolveOld = resolve)))
      .mockResolvedValueOnce(page([questionMessage('m-new', 11)]));

    run.dispatch(pendingQuestionRecoveryRequested(AGENT, 'm-old'));
    await settle();
    run.dispatch(
      updateSession(AGENT, {
        metadataPatch: { pendingQuestionsMessageId: { op: 'set', value: 'm-new' } },
      }),
    );
    run.dispatch(pendingQuestionRecoveryRequested(AGENT, 'm-new'));
    await settle();
    resolveOld(page([questionMessage('m-old', 10)]));
    await settle();

    expect(mocks.getConversation).toHaveBeenCalledTimes(2);
    expect(run.chat()?.pendingQuestionRecovery).toMatchObject({
      messageId: 'm-new',
      status: 'found',
    });
    run.task.cancel();
    await run.task.toPromise();
  });

  it('stops a scheduled retry when the session is removed', async () => {
    vi.useFakeTimers();
    const run = harness();
    run.dispatch(
      bulkUpsertSessions([session({ metadata: { pendingQuestionsMessageId: 'm-question' } })]),
    );
    mocks.getConversation.mockRejectedValue(new Error('temporary transport failure'));

    run.dispatch(pendingQuestionRecoveryRequested(AGENT, 'm-question'));
    await settle();
    run.dispatch(removeSession(AGENT));
    await settle();
    await vi.advanceTimersByTimeAsync(10_000);
    await settle();

    expect(mocks.getConversation).toHaveBeenCalledTimes(1);
    expect(run.chat()?.pendingQuestionRecovery).toBeUndefined();
    run.task.cancel();
    await run.task.toPromise();
  });

  it('recovers a pending-proposal carrying message with a bounded targeted seek', async () => {
    const run = harness();
    const pendingProposal = proposal('toolu-1');
    run.dispatch(
      bulkUpsertSessions([
        session({
          status: AgentStatus.Idle,
          messages: [message('m-tail', 2000)],
          metadata: {
            pendingProposals: [{ proposalId: 'toolu-1', messageId: 'm-proposal' }],
          },
        }),
      ]),
    );
    // The carrying message is outside the loaded window: recovery names one
    // needed lookup.
    expect(derivePendingProposalRecoveryState(run.state(), AGENT)).toEqual([
      { messageId: 'm-proposal', shouldRequest: true, loading: true },
    ]);
    mocks.getConversation.mockResolvedValueOnce(
      page([proposalMessage('m-proposal', 1000, [pendingProposal])], { totalMessages: 2001 }),
    );
    run.dispatch(pendingProposalRecoveryRequested(AGENT, 'm-proposal'));
    await settle();

    expect(mocks.getConversation).toHaveBeenCalledTimes(1);
    expect(mocks.getConversation).toHaveBeenCalledWith(
      AGENT,
      1,
      undefined,
      'm-proposal',
      undefined,
      WS,
    );
    expect(run.chat()?.pendingProposalRecovery?.['m-proposal']).toMatchObject({
      status: 'found',
    });
    // Recovered rows never land in transcript state.
    expect(run.history()).toBeUndefined();
    run.task.cancel();
    await run.task.toPromise();
  });

  it('runs independent recoveries per carrying message and settles resident rows without a fetch', async () => {
    const run = harness();
    const p1 = proposal('toolu-1');
    const p2 = proposal('toolu-2');
    run.dispatch(
      bulkUpsertSessions([
        session({
          messages: [proposalMessage('m-resident', 90, [p2])],
          metadata: {
            pendingProposals: [
              { proposalId: 'toolu-1', messageId: 'm-far' },
              { proposalId: 'toolu-2', messageId: 'm-resident' },
            ],
          },
        }),
      ]),
    );
    // Only the non-resident message needs a lookup.
    expect(derivePendingProposalRecoveryState(run.state(), AGENT)).toEqual([
      { messageId: 'm-far', shouldRequest: true, loading: true },
    ]);
    mocks.getConversation.mockResolvedValueOnce(page([proposalMessage('m-far', 10, [p1])]));
    run.dispatch(pendingProposalRecoveryRequested(AGENT, 'm-far'));
    run.dispatch(pendingProposalRecoveryRequested(AGENT, 'm-resident'));
    await settle();

    expect(mocks.getConversation).toHaveBeenCalledTimes(1);
    expect(run.chat()?.pendingProposalRecovery?.['m-far']?.status).toBe('found');
    // Resident carrying message settles synchronously from the loaded row.
    expect(run.chat()?.pendingProposalRecovery?.['m-resident']?.status).toBe('found');
    run.task.cancel();
    await run.task.toPromise();
  });

  it('keeps a same-title legacy ref in another unloaded message pending and recovers it', async () => {
    const run = harness();
    // Legacy cards (no applyToolCallId) share the title-derived ref key.
    const legacy = {
      kind: 'workspace-create',
      payload: { params: { title: 'Same title' } },
      preview: { title: 'Same title' },
    } as Proposal;
    const key = pendingProposalKeyOf(legacy);
    // Card A (message m-a, no longer loaded) rendered, remembered its
    // identity and was applied.
    const localIdA = getCardProposalId(legacy, AGENT, 'm-a');
    rememberProposalIdentity(AGENT, { proposalId: key, messageId: 'm-a' }, localIdA);
    run.dispatch(
      bulkUpsertSessions([
        session({
          messages: [message('m-tail', 2000)],
          metadata: { pendingProposals: [{ proposalId: key, messageId: 'm-b' }] },
        }),
      ]),
    );
    const state = {
      ...run.state(),
      proposalLifecycle: { [localIdA]: { status: 'applied', completedAt: 1 } },
    } as StoreState;

    // Message B's ref must not inherit card A's applied lifecycle.
    expect(derivePendingProposalRecoveryState(state, AGENT)).toEqual([
      { messageId: 'm-b', shouldRequest: true, loading: true },
    ]);
    mocks.getConversation.mockResolvedValueOnce(page([proposalMessage('m-b', 1000, [legacy])]));
    run.dispatch(pendingProposalRecoveryRequested(AGENT, 'm-b'));
    await settle();

    expect(run.chat()?.pendingProposalRecovery?.['m-b']?.status).toBe('found');
    run.task.cancel();
    await run.task.toPromise();
  });

  it('cancels an in-flight proposal recovery when a prune drops its messageId', async () => {
    const run = harness();
    run.dispatch(
      bulkUpsertSessions([
        session({
          metadata: { pendingProposals: [{ proposalId: 'toolu-1', messageId: 'm-proposal' }] },
        }),
      ]),
    );
    let resolvePage!: (value: ReturnType<typeof page>) => void;
    mocks.getConversation.mockReturnValueOnce(
      new Promise((done) => {
        resolvePage = done;
      }),
    );
    run.dispatch(pendingProposalRecoveryRequested(AGENT, 'm-proposal'));
    await settle();
    run.dispatch(
      updateSession(AGENT, { metadataPatch: { pendingProposals: { op: 'set', value: [] } } }),
    );
    run.dispatch(pendingProposalRecoveryPruned(AGENT, []));
    resolvePage(page([proposalMessage('m-proposal', 10, [proposal('toolu-1')])]));
    await settle();

    expect(run.chat()?.pendingProposalRecovery).toBeUndefined();
    expect(mocks.getConversation).toHaveBeenCalledTimes(1);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('latches a stale marker after one failed seek and ignores repeated derivations', async () => {
    const run = harness();
    run.dispatch(
      bulkUpsertSessions([
        session({
          messages: [message('m-tail', 100)],
          metadata: { pendingQuestionsMessageId: 'm-stale' },
        }),
      ]),
    );
    mocks.getConversation.mockRejectedValueOnce({ code: 'INVALID_PARAMS' });

    run.dispatch(pendingQuestionRecoveryRequested(AGENT, 'm-stale'));
    await settle();
    run.dispatch(pendingQuestionRecoveryRequested(AGENT, 'm-stale'));
    run.dispatch(pendingQuestionRecoveryRequested(AGENT, 'm-stale'));
    await settle();

    expect(mocks.getConversation).toHaveBeenCalledTimes(1);
    expect(run.chat()?.pendingQuestionRecovery).toEqual({
      messageId: 'm-stale',
      status: 'not-found',
    });
    expect(run.history()).toBeUndefined();
    run.task.cancel();
    await run.task.toPromise();
  });

  it('clears the fetching flag and drops the cursor when the older fetch fails', async () => {
    const run = harness();
    run.dispatch(bulkUpsertSessions([session({ messages: [message('m-10', 10)] })]));
    mocks.getConversation.mockRejectedValueOnce(new Error('wire failed'));
    run.channel.put(olderHistoryPageRequested(WS, AGENT));
    await settle();

    expect(run.chat()?.fetchingOlderHistory).toBe(false);
    expect(run.chat()?.scrollbackOlderToken).toBeNull();
    expect(run.history()).toBeUndefined();

    // Next request recovers with a fresh seek.
    mocks.getConversation.mockResolvedValueOnce(page([message('m-09', 9)], { nextToken: null }));
    run.channel.put(olderHistoryPageRequested(WS, AGENT));
    await settle();
    expect(mocks.getConversation.mock.calls).toEqual([
      [AGENT, 5, undefined, 'm-10', undefined, WS],
      [AGENT, 5, undefined, 'm-10', undefined, WS],
    ]);
    expect(run.history()?.messages.map((m) => m.id)).toEqual(['m-09']);
    run.task.cancel();
    await run.task.toPromise();
  });

  it.each([
    [false, 5],
    [true, 50],
  ] as const)(
    'refills a cap-pruned gap with the bounded budget for condensed=%s',
    async (condensed, limit) => {
      const run = harness(condensed);
      run.dispatch(bulkUpsertSessions([session({ messages: [message('m-tail', 2000)] })]));
      // Fill history to the cap, then prepend one more page: the reducer prunes
      // from the NEWEST side and flips detachedFromTail.
      const bulk: AgentMessage[] = [];
      for (let index = 0; index < HISTORY_SEGMENT_MAX; index++) {
        bulk.push(message(`m-${String(index + 1000)}`, index + 1000));
      }
      run.dispatch(prependHistoryMessages(AGENT, bulk));
      expect(run.history()?.detachedFromTail).toBe(false);
      run.dispatch(prependHistoryMessages(AGENT, [message('m-0999', 999)]));
      expect(run.history()?.detachedFromTail).toBe(true);
      expect(run.history()?.messages).toHaveLength(HISTORY_SEGMENT_MAX);

      const newest = run.history()!.messages[HISTORY_SEGMENT_MAX - 1].id as string;
      // Gap refill: seek at history's newest; the page overlaps the tail row,
      // so appendHistoryMessages closes the hole.
      mocks.getConversation.mockResolvedValueOnce(
        page([message(newest, 1000), message('m-mid', 1600), message('m-tail', 2000)], {
          prevToken: null,
        }),
      );
      run.channel.put(historyGapFillRequested(WS, AGENT));
      await settle();

      expect(mocks.getConversation).toHaveBeenCalledWith(
        AGENT,
        limit,
        undefined,
        newest,
        undefined,
        WS,
      );
      expect(run.history()?.detachedFromTail).toBe(false);
      expect(run.chat()?.fetchingGapFill).toBe(false);
      expect(run.chat()?.scrollbackGapToken).toBeNull();
      expect(run.chat()?.scrollbackGapBlocked).toBe(false);

      // A later upward walk opens a different hole. Its forward boundary
      // must be eligible for automatic loading after the reader reverses.
      mocks.getConversation.mockResolvedValueOnce(
        page([message('m-0998', 998)], { nextToken: 'older-reopened' }),
      );
      run.channel.put(olderHistoryPageRequested(WS, AGENT));
      await settle();
      expect(run.history()?.detachedFromTail).toBe(true);
      expect(run.chat()?.scrollbackGapBlocked).toBe(false);
      const reopenedNewest = run.history()!.messages.at(-1)!.id as string;
      mocks.getConversation.mockResolvedValueOnce(page([message('m-tail', 2000)]));
      run.channel.put(historyGapFillRequested(WS, AGENT));
      await settle();
      expect(mocks.getConversation.mock.lastCall).toEqual([
        AGENT,
        limit,
        undefined,
        reopenedNewest,
        undefined,
        WS,
      ]);
      expect(run.history()?.detachedFromTail).toBe(false);
      run.task.cancel();
      await run.task.toPromise();
    },
  );

  it.each(['older', 'gap'] as const)(
    'keeps a failed %s page blocked until the opposite resident boundary moves',
    async (direction) => {
      const run = harness(true);
      run.dispatch(bulkUpsertSessions([session({ messages: [message('m-tail', 2000)] })]));
      run.dispatch(
        prependHistoryMessages(
          AGENT,
          Array.from({ length: HISTORY_SEGMENT_MAX + 1 }, (_, i) =>
            message(`m-${1000 + i}`, 1000 + i),
          ),
        ),
      );
      const request = direction === 'older' ? olderHistoryPageRequested : historyGapFillRequested;
      const opposite = direction === 'older' ? historyGapFillRequested : olderHistoryPageRequested;
      const isBlocked = () =>
        direction === 'older'
          ? run.chat()?.scrollbackOlderBlocked
          : run.chat()?.scrollbackGapBlocked;
      mocks.getConversation.mockRejectedValueOnce(new Error('Unavailable history page'));
      run.channel.put(request(WS, AGENT));
      await settle();
      expect(isBlocked()).toBe(true);
      // Overlap-only success leaves the failed request's boundary unchanged.
      mocks.getConversation.mockResolvedValueOnce(
        page([message('m-1200', 1200)], {
          nextToken: 'older-overlap',
          prevToken: 'forward-overlap',
        }),
      );
      run.channel.put(opposite(WS, AGENT));
      await settle();
      expect(isBlocked()).toBe(true);
      // A capped page evicts the failed boundary, so a new anchored walk is valid.
      mocks.getConversation.mockResolvedValueOnce(
        page([direction === 'older' ? message('m-newer', 1800) : message('m-earlier', 999)], {
          nextToken: 'older-moved',
          prevToken: 'forward-moved',
        }),
      );
      run.channel.put(opposite(WS, AGENT));
      await settle();
      expect(isBlocked()).toBe(false);
      run.task.cancel();
      await run.task.toPromise();
    },
  );

  it('keeps walking prevToken across gap-fill requests while the hole stays open', async () => {
    const run = harness();
    run.dispatch(bulkUpsertSessions([session({ messages: [message('m-tail', 2000)] })]));
    const bulk: AgentMessage[] = [];
    for (let index = 0; index <= HISTORY_SEGMENT_MAX; index++) {
      bulk.push(message(`m-${String(index + 1000)}`, index + 1000));
    }
    run.dispatch(prependHistoryMessages(AGENT, bulk));
    expect(run.history()?.detachedFromTail).toBe(true);

    // Page of rows the tail has since pruned: no overlap, gap stays open,
    // forward cursor persists for the next request.
    mocks.getConversation.mockResolvedValueOnce(
      page([message('m-pruned-1', 1900)], { prevToken: 'fwd-1' }),
    );
    run.channel.put(historyGapFillRequested(WS, AGENT));
    await settle();
    expect(run.history()?.detachedFromTail).toBe(true);
    expect(run.chat()?.scrollbackGapToken).toBe('fwd-1');

    mocks.getConversation.mockResolvedValueOnce(
      page([message('m-tail', 2000)], { prevToken: null }),
    );
    run.channel.put(historyGapFillRequested(WS, AGENT));
    await settle();

    expect(mocks.getConversation.mock.calls[1]).toEqual([
      AGENT,
      5,
      'fwd-1',
      undefined,
      undefined,
      WS,
    ]);
    expect(run.history()?.detachedFromTail).toBe(false);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('skips the gap fill entirely when no hole is open', async () => {
    const run = harness();
    run.dispatch(bulkUpsertSessions([session({ messages: [message('m-10', 10)] })]));
    run.dispatch(prependHistoryMessages(AGENT, [message('m-05', 5)]));
    run.channel.put(historyGapFillRequested(WS, AGENT));
    await settle();
    expect(mocks.getConversation).not.toHaveBeenCalled();
    run.task.cancel();
    await run.task.toPromise();
  });

  it('an older prepend settle drops the gap cursor (cap prune invalidates the forward walk)', async () => {
    const run = harness();
    run.dispatch(bulkUpsertSessions([session({ messages: [message('m-tail', 2000)] })]));
    const bulk: AgentMessage[] = [];
    for (let index = 0; index <= HISTORY_SEGMENT_MAX; index++) {
      bulk.push(message(`m-${String(index + 1000)}`, index + 1000));
    }
    run.dispatch(prependHistoryMessages(AGENT, bulk));
    mocks.getConversation.mockResolvedValueOnce(
      page([message('m-pruned-1', 1900)], { prevToken: 'fwd-1' }),
    );
    run.channel.put(historyGapFillRequested(WS, AGENT));
    await settle();
    expect(run.chat()?.scrollbackGapToken).toBe('fwd-1');

    mocks.getConversation.mockResolvedValueOnce(
      page([message('m-0500', 500)], { nextToken: 'older-1' }),
    );
    run.channel.put(olderHistoryPageRequested(WS, AGENT));
    await settle();
    expect(run.chat()?.scrollbackOlderToken).toBe('older-1');
    expect(run.chat()?.scrollbackGapToken).toBeNull();
    run.task.cancel();
    await run.task.toPromise();
  });

  it('resets segment + continuation state on a §7.1 resumed:false snapshot', async () => {
    const run = harness();
    run.dispatch(bulkUpsertSessions([session({ messages: [message('m-10', 10)] })]));
    mocks.getConversation.mockResolvedValueOnce(
      page([message('m-05', 5)], { nextToken: 'older-1' }),
    );
    run.channel.put(olderHistoryPageRequested(WS, AGENT));
    await settle();
    expect(run.history()?.messages).toHaveLength(1);
    expect(run.chat()?.scrollbackOlderToken).toBe('older-1');

    run.channel.put(
      chatTranscriptSnapshotApplied(AGENT, {
        truncated: true,
        totalMessages: 20,
        oldestMessageId: 'm-15',
        resumed: false,
      }),
    );
    await settle();

    expect(run.history()).toBeUndefined();
    expect(run.chat()?.scrollbackOlderToken).toBeNull();
    expect(run.chat()?.scrollbackGapToken).toBeNull();
    expect(run.chat()?.fetchingOlderHistory).toBe(false);
    expect(run.chat()?.fetchingGapFill).toBe(false);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('a resumed:false snapshot clears a stranded fetching flag even while the wire call hangs', async () => {
    const run = harness();
    run.dispatch(bulkUpsertSessions([session({ messages: [message('m-10', 10)] })]));
    // Transport died mid-fetch: the promise never settles, so the saga's
    // finally-settle can never clear the flag — the reducer's atomic reset
    // on the discard snapshot must.
    mocks.getConversation.mockReturnValueOnce(new Promise(() => {}));
    run.channel.put(olderHistoryPageRequested(WS, AGENT));
    await settle();
    expect(run.chat()?.fetchingOlderHistory).toBe(true);

    // Dispatch (not a bare channel put): the reducers must see the snapshot
    // — the atomic reset under test lives there, not in the saga chain.
    run.dispatch(
      chatTranscriptSnapshotApplied(AGENT, {
        truncated: false,
        totalMessages: 3,
        resumed: false,
      }),
    );
    await settle();

    expect(run.chat()?.fetchingOlderHistory).toBe(false);
    expect(run.chat()?.fetchingGapFill).toBe(false);
    expect(run.chat()?.fetchingHistorySeek).toBe(false);
    expect(run.chat()?.scrollbackOlderToken).toBeNull();
    expect(run.chat()?.scrollbackGapToken).toBeNull();
    expect(run.history()).toBeUndefined();
    run.task.cancel();
    await run.task.toPromise();
  });

  it('drops an in-flight older page that resolves AFTER a resumed:false discard', async () => {
    const run = harness();
    run.dispatch(bulkUpsertSessions([session({ messages: [message('m-10', 10)] })]));
    let resolvePage!: (value: ReturnType<typeof page>) => void;
    mocks.getConversation.mockReturnValueOnce(
      new Promise((done) => {
        resolvePage = done;
      }),
    );
    run.channel.put(olderHistoryPageRequested(WS, AGENT));
    await settle();
    expect(run.chat()?.fetchingOlderHistory).toBe(true);

    // §7.1 discard lands while the wire call is in flight: the reducer
    // resets the walk atomically (flags + cursors + epoch bump).
    run.dispatch(
      chatTranscriptSnapshotApplied(AGENT, {
        truncated: false,
        totalMessages: 3,
        resumed: false,
      }),
    );
    await settle();
    expect(run.chat()?.fetchingOlderHistory).toBe(false);

    // The stale page resolves afterwards: the worker resumes past its
    // `yield call` — it must drop the result wholesale, not recreate a
    // segment of discarded rows or persist a continuation cursor minted
    // against the discarded transcript.
    resolvePage(page([message('m-05', 5)], { nextToken: 'stale-older-1' }));
    await settle();

    expect(run.history()).toBeUndefined();
    expect(run.chat()?.scrollbackOlderToken).toBeNull();
    expect(run.chat()?.fetchingOlderHistory).toBe(false);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('drops an in-flight gap-fill page that resolves AFTER a resumed:false discard', async () => {
    const run = harness();
    run.dispatch(bulkUpsertSessions([session({ messages: [message('m-tail', 2000)] })]));
    const bulk: AgentMessage[] = [];
    for (let index = 0; index <= HISTORY_SEGMENT_MAX; index++) {
      bulk.push(message(`m-${String(index + 1000)}`, index + 1000));
    }
    run.dispatch(prependHistoryMessages(AGENT, bulk));
    expect(run.history()?.detachedFromTail).toBe(true);

    let resolveGap!: (value: ReturnType<typeof page>) => void;
    mocks.getConversation.mockReturnValueOnce(
      new Promise((done) => {
        resolveGap = done;
      }),
    );
    run.channel.put(historyGapFillRequested(WS, AGENT));
    await settle();
    expect(run.chat()?.fetchingGapFill).toBe(true);

    run.dispatch(
      chatTranscriptSnapshotApplied(AGENT, {
        truncated: false,
        totalMessages: 3,
        resumed: false,
      }),
    );
    await settle();
    expect(run.history()).toBeUndefined();

    resolveGap(page([message('m-1900', 1900)], { prevToken: 'stale-fwd-1' }));
    await settle();

    expect(run.history()).toBeUndefined();
    expect(run.chat()?.scrollbackGapToken).toBeNull();
    expect(run.chat()?.fetchingGapFill).toBe(false);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('drops an in-flight seek landing that resolves AFTER a resumed:false discard', async () => {
    const run = harness();
    run.dispatch(bulkUpsertSessions([session({ messages: [message('m-tail', 2000)] })]));
    let resolveSeek!: (value: ReturnType<typeof page>) => void;
    mocks.getConversation.mockReturnValueOnce(
      new Promise((done) => {
        resolveSeek = done;
      }),
    );
    run.channel.put(historySeekRequested(WS, AGENT, 500));
    await settle();
    expect(run.chat()?.fetchingHistorySeek).toBe(true);

    run.dispatch(
      chatTranscriptSnapshotApplied(AGENT, {
        truncated: false,
        totalMessages: 3,
        resumed: false,
      }),
    );
    await settle();
    expect(run.chat()?.fetchingHistorySeek).toBe(false);

    resolveSeek(
      page([message('m-500', 500)], {
        totalMessages: 2000,
        nextToken: 'stale-older',
        prevToken: 'stale-newer',
      }),
    );
    await settle();

    expect(run.history()).toBeUndefined();
    expect(run.chat()?.scrollbackOlderToken).toBeNull();
    expect(run.chat()?.scrollbackGapToken).toBeNull();
    expect(run.chat()?.fetchingHistorySeek).toBe(false);
    run.task.cancel();
    await run.task.toPromise();
  });

  // ── Far-flick seek (aroundIndex) ────────────────────────────────────────

  it('seek REPLACES the segment with the landing page, opens the gap, persists both cursors', async () => {
    const run = harness();
    run.dispatch(bulkUpsertSessions([session({ messages: [message('m-tail', 2000)] })]));
    // Pre-existing serial-walk segment that must be discarded wholesale.
    run.dispatch(prependHistoryMessages(AGENT, [message('m-old-a', 1), message('m-old-b', 2)]));
    expect(run.history()?.messages).toHaveLength(2);

    mocks.getConversation.mockResolvedValueOnce(
      page([message('m-500', 500), message('m-501', 501)], {
        totalMessages: 2000,
        nextToken: 'older-from-landing',
        prevToken: 'newer-from-landing',
      }),
    );
    run.channel.put(historySeekRequested(WS, AGENT, 500));
    await settle();

    // Page limit asserted loosely: the QA tiny-caps branch shrinks it.
    expect(mocks.getConversation).toHaveBeenCalledWith(
      AGENT,
      expect.any(Number),
      undefined,
      undefined,
      500,
      WS,
    );
    expect(run.history()?.messages.map((m) => m.id)).toEqual(['m-500', 'm-501']);
    expect(run.history()?.detachedFromTail).toBe(true);
    expect(run.history()?.oldestReached).toBe(false);
    expect(run.history()?.startOrdinalEstimate).toBeGreaterThanOrEqual(0);
    expect(run.chat()?.fetchingHistorySeek).toBe(false);
    expect(run.chat()?.scrollbackOlderToken).toBe('older-from-landing');
    expect(run.chat()?.scrollbackGapToken).toBe('newer-from-landing');
    expect(run.chat()?.historySeekUnsupported).toBe(false);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('cursor walks continue BOTH directions from the landing page without re-seeking', async () => {
    const run = harness();
    run.dispatch(bulkUpsertSessions([session({ messages: [message('m-tail', 2000)] })]));
    mocks.getConversation.mockResolvedValueOnce(
      page([message('m-500', 500)], {
        totalMessages: 2000,
        nextToken: 'older-1',
        prevToken: 'newer-1',
      }),
    );
    run.channel.put(historySeekRequested(WS, AGENT, 500));
    await settle();

    // Older direction: continues from the landing's backward cursor.
    mocks.getConversation.mockResolvedValueOnce(
      page([message('m-499', 499)], { nextToken: 'older-2' }),
    );
    run.channel.put(olderHistoryPageRequested(WS, AGENT));
    await settle();
    expect(mocks.getConversation.mock.calls[1]).toEqual([
      AGENT,
      expect.any(Number),
      'older-1',
      undefined,
      undefined,
      WS,
    ]);
    expect(run.history()?.messages.map((m) => m.id)).toEqual(['m-499', 'm-500']);
    // The prepend settle drops the forward cursor (cap-prune safety), so the
    // next gap fill re-seeks at history's newest — standard walk semantics.
    expect(run.chat()?.scrollbackGapToken).toBeNull();

    // Forward direction: gap fill toward the tail from history's newest.
    mocks.getConversation.mockResolvedValueOnce(
      page([message('m-501', 501)], { prevToken: 'newer-2' }),
    );
    run.channel.put(historyGapFillRequested(WS, AGENT));
    await settle();
    expect(mocks.getConversation.mock.calls[2]).toEqual([
      AGENT,
      expect.any(Number),
      undefined,
      'm-500',
      undefined,
      WS,
    ]);
    expect(run.history()?.messages.map((m) => m.id)).toEqual(['m-499', 'm-500', 'm-501']);
    expect(run.chat()?.scrollbackGapToken).toBe('newer-2');
    run.task.cancel();
    await run.task.toPromise();
  });

  it('seek landing with nextToken null marks oldestReached (start ordinal exact 0)', async () => {
    const run = harness();
    run.dispatch(bulkUpsertSessions([session({ messages: [message('m-tail', 2000)] })]));
    mocks.getConversation.mockResolvedValueOnce(
      page([message('m-0', 0), message('m-1', 1)], {
        totalMessages: 2000,
        nextToken: null,
        prevToken: 'newer-1',
      }),
    );
    run.channel.put(historySeekRequested(WS, AGENT, 0));
    await settle();

    expect(run.history()?.oldestReached).toBe(true);
    expect(run.history()?.startOrdinalEstimate).toBe(0);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('-32602 rejection latches historySeekUnsupported; later seeks are no-ops (serial fallback)', async () => {
    const run = harness();
    run.dispatch(bulkUpsertSessions([session({ messages: [message('m-10', 10)] })]));
    mocks.getConversation.mockRejectedValueOnce(
      Object.assign(new Error('invalid params'), { rpcCode: -32602 }),
    );
    run.channel.put(historySeekRequested(WS, AGENT, 500));
    await settle();

    expect(run.chat()?.fetchingHistorySeek).toBe(false);
    expect(run.chat()?.historySeekUnsupported).toBe(true);
    expect(run.history()).toBeUndefined();

    // Latched: a second seek request never reaches the wire.
    run.channel.put(historySeekRequested(WS, AGENT, 400));
    await settle();
    expect(mocks.getConversation).toHaveBeenCalledTimes(1);

    // The serial walk still works exactly as before.
    mocks.getConversation.mockResolvedValueOnce(page([message('m-09', 9)], { nextToken: null }));
    run.channel.put(olderHistoryPageRequested(WS, AGENT));
    await settle();
    expect(run.history()?.messages.map((m) => m.id)).toEqual(['m-09']);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('a daemon silently ignoring aroundIndex (legacy newest page, target far away) latches unsupported', async () => {
    const run = harness();
    run.dispatch(bulkUpsertSessions([session({ messages: [message('m-tail', 2000)] })]));
    // Legacy response: newest page, no prevToken key (normalized to null),
    // and the page cannot contain the far target ordinal.
    mocks.getConversation.mockResolvedValueOnce(
      page([message('m-1999', 1999)], { totalMessages: 2000, nextToken: 'older-1' }),
    );
    run.channel.put(historySeekRequested(WS, AGENT, 500));
    await settle();

    expect(run.chat()?.historySeekUnsupported).toBe(true);
    expect(run.history()).toBeUndefined();
    run.task.cancel();
    await run.task.toPromise();
  });

  it('a prevToken-null landing that DOES cover the target seeds at the newest page (edge clamp)', async () => {
    const run = harness();
    run.dispatch(bulkUpsertSessions([session({ messages: [] })]));
    // Seek near the newest end: daemon clamps, page covers ordinals 1998-1999.
    mocks.getConversation.mockResolvedValueOnce(
      page([message('m-1998', 1998), message('m-1999', 1999)], {
        totalMessages: 2000,
        nextToken: 'older-1',
      }),
    );
    run.channel.put(historySeekRequested(WS, AGENT, 1999));
    await settle();

    expect(run.chat()?.historySeekUnsupported).toBe(false);
    expect(run.history()?.messages.map((m) => m.id)).toEqual(['m-1998', 'm-1999']);
    expect(run.history()?.startOrdinalEstimate).toBe(1998);
    expect(run.chat()?.scrollbackOlderToken).toBe('older-1');
    run.task.cancel();
    await run.task.toPromise();
  });

  it('dedupes concurrent seeks and refuses to race an in-flight serial fetch', async () => {
    const run = harness();
    run.dispatch(bulkUpsertSessions([session({ messages: [message('m-10', 10)] })]));
    let resolveOlder!: (value: unknown) => void;
    mocks.getConversation.mockReturnValueOnce(
      new Promise((done) => {
        resolveOlder = done;
      }),
    );
    run.channel.put(olderHistoryPageRequested(WS, AGENT));
    await settle();
    expect(run.chat()?.fetchingOlderHistory).toBe(true);

    // Seek while a serial page is in flight: dropped.
    run.channel.put(historySeekRequested(WS, AGENT, 500));
    await settle();
    expect(mocks.getConversation).toHaveBeenCalledTimes(1);

    resolveOlder(page([message('m-09', 9)], { nextToken: null }));
    await settle();
    run.task.cancel();
    await run.task.toPromise();
  });

  it('refuses to start a serial page or gap fill while a seek is in flight', async () => {
    const run = harness();
    run.dispatch(bulkUpsertSessions([session({ messages: [message('m-10', 10)] })]));
    let resolveSeek!: (value: unknown) => void;
    mocks.getConversation.mockReturnValueOnce(
      new Promise((done) => {
        resolveSeek = done;
      }),
    );
    run.channel.put(historySeekRequested(WS, AGENT, 500));
    await settle();
    expect(run.chat()?.fetchingHistorySeek).toBe(true);

    // Serial page and gap fill while the seek is in flight: both dropped —
    // the seek's landing REPLACES the segment, so a page anchored at the
    // pre-seek segment must never merge into the seeded one.
    run.channel.put(olderHistoryPageRequested(WS, AGENT));
    run.channel.put(historyGapFillRequested(WS, AGENT));
    await settle();
    expect(mocks.getConversation).toHaveBeenCalledTimes(1);

    resolveSeek(page([message('m-500', 500)], { totalMessages: 2000, nextToken: 'older-1' }));
    await settle();
    expect(run.chat()?.fetchingHistorySeek).toBe(false);
    run.task.cancel();
    await run.task.toPromise();
  });
});

describe('chatScrollbackSaga (unloaded previous-user-message walk)', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  function userMessage(id: string, index: number): AgentMessage {
    return { ...message(id, index), role: 'user' };
  }

  function seededTail() {
    const run = harness();
    run.dispatch(
      bulkUpsertSessions([session({ messages: [message('a-10', 10), message('a-11', 11)] })]),
    );
    run.dispatch(
      chatTranscriptSnapshotApplied(AGENT, {
        truncated: true,
        totalMessages: 12,
        nextToken: 'snapshot-older',
      }),
    );
    return run;
  }

  function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((done, fail) => {
      resolve = done;
      reject = fail;
    });
    return { promise, resolve, reject };
  }

  it.each([
    [false, false],
    [false, true],
    [true, false],
    [true, true],
  ])(
    'rejects an in-flight previous-user page across reconnect (predecessor: %s, discard: %s)',
    async (hasPredecessor, discarded) => {
      const run = seededTail();
      const pending = deferred<ReturnType<typeof page>>();
      mocks.getConversation
        .mockReturnValueOnce(pending.promise)
        .mockResolvedValueOnce(page([], { nextToken: null }));
      try {
        run.dispatch(previousUserMessageLoadRequested(WS, AGENT, 'reconnect', 'a-10'));
        await settle();
        expect(mocks.getConversation).toHaveBeenCalledTimes(1);
        run.dispatch(chatLiveStreamPhaseChanged(AGENT, 'connecting'));
        // Completion before the old response must not make that response current again.
        run.dispatch(
          chatTranscriptSnapshotApplied(AGENT, {
            truncated: true,
            totalMessages: 30,
            nextToken: 'fresh-older',
            ...(discarded ? { resumed: false } : {}),
            initialHistory: { target: 20, received: 20, complete: true },
          }),
        );
        pending.resolve(
          page([hasPredecessor ? userMessage('u-9', 9) : message('a-9', 9), message('a-10', 10)], {
            nextToken: 'stale-older',
            prevToken: 'stale-newer',
          }),
        );
        await settle();
        await settle();
        expect(mocks.getConversation).toHaveBeenCalledTimes(1);
        expect(run.chat()?.previousUserMessageLoad?.status).toBe('cancelled');
        expect(run.history()?.messages ?? []).toEqual([]);
        run.dispatch(previousUserMessageLoadReleased(AGENT, 'reconnect'));
        await settle();
        expect(run.chat()?.fetchingHistorySeek).toBe(false);
        expect(run.chat()?.scrollbackOlderToken).toBe(discarded ? 'fresh-older' : 'snapshot-older');
        expect(run.chat()?.scrollbackGapToken).toBeNull();
        // Snapshot reset seeds its cursor through the normal page-settled action.
        expect(run.chat()?.scrollbackWalkStarted).toBe(true);
      } finally {
        run.task.cancel();
        mocks.getConversation.mockReset();
      }
    },
  );

  it('cancels a continuation response while reconnect history is still pending', async () => {
    const run = seededTail();
    const pending = deferred<ReturnType<typeof page>>();
    mocks.getConversation
      .mockResolvedValueOnce(
        page([message('a-9', 9), message('a-10', 10)], { nextToken: 'before-9' }),
      )
      .mockReturnValueOnce(pending.promise);
    try {
      run.dispatch(previousUserMessageLoadRequested(WS, AGENT, 'continuation', 'a-10'));
      await settle();
      expect(mocks.getConversation).toHaveBeenCalledTimes(2);
      run.dispatch(chatLiveStreamPhaseChanged(AGENT, 'connecting'));
      pending.resolve(page([message('a-8', 8)], { nextToken: 'before-8' }));
      await settle();
      expect(mocks.getConversation).toHaveBeenCalledTimes(2);
      expect(run.chat()?.initialHistoryPending).toBe(true);
      expect(run.chat()?.previousUserMessageLoad?.status).toBe('cancelled');
      expect(run.chat()?.fetchingHistorySeek).toBe(false);
      expect(run.chat()?.scrollbackOlderToken).toBe('snapshot-older');
      expect(run.history()).toBeUndefined();
    } finally {
      run.task.cancel();
      mocks.getConversation.mockReset();
    }
  });

  it('releases a landed previous-user seek without stale cursors when reconnect starts before panel release', async () => {
    const run = seededTail();
    mocks.getConversation.mockResolvedValueOnce(
      page([userMessage('u-9', 9), message('a-10', 10)], {
        nextToken: 'stale-older',
        prevToken: 'stale-newer',
      }),
    );
    try {
      run.dispatch(previousUserMessageLoadRequested(WS, AGENT, 'landed', 'a-10'));
      await settle();
      expect(run.chat()?.previousUserMessageLoad?.status).toBe('found');
      run.dispatch(chatLiveStreamPhaseChanged(AGENT, 'connecting'));
      run.dispatch(previousUserMessageLoadReleased(AGENT, 'landed'));
      await settle();
      expect(run.chat()?.fetchingHistorySeek).toBe(false);
      expect(run.chat()?.scrollbackOlderToken).toBe('snapshot-older');
      expect(run.chat()?.scrollbackGapToken).toBeNull();
    } finally {
      run.task.cancel();
      mocks.getConversation.mockReset();
    }
  });

  it('walks with the exact anchored wire, seeds the landing estimate, and holds the seek until release', async () => {
    const run = seededTail();
    mocks.getConversation.mockResolvedValueOnce(
      page([userMessage('u-8', 8), message('a-9', 9), message('a-10', 10)], {
        totalMessages: 12,
        nextToken: 'before-8',
        prevToken: 'after-10',
      }),
    );
    run.dispatch(previousUserMessageLoadRequested(WS, AGENT, 'req-1', 'a-10'));
    expect(run.chat()?.fetchingHistorySeek).toBe(true);
    await settle();

    expect(mocks.getConversation.mock.calls).toEqual([
      [AGENT, CHAT_PAGE_SIZE, undefined, 'a-10', undefined, WS],
    ]);
    expect(run.chat()?.previousUserMessageLoad).toEqual({
      requestId: 'req-1',
      currentMessageId: 'a-10',
      status: 'found',
      targetId: 'u-8',
      epoch: run.chat()?.scrollbackDiscardEpoch,
    });
    // Clicked row ordinal 10 minus the two rows before the anchor.
    expect(run.history()?.startOrdinalEstimate).toBe(8);
    expect(run.history()?.oldestReached).toBe(false);
    expect(run.chat()?.fetchingHistorySeek).toBe(true);
    expect(run.chat()?.scrollbackOlderToken).toBe('snapshot-older');

    run.dispatch(previousUserMessageLoadConsumed(AGENT, 'req-1'));
    expect(run.chat()?.previousUserMessageLoad?.consumed).toBe(true);
    run.dispatch(previousUserMessageLoadReleased(AGENT, 'req-1'));
    await settle();

    expect(run.chat()?.previousUserMessageLoad).toBeUndefined();
    expect(run.chat()?.fetchingHistorySeek).toBe(false);
    expect(run.chat()?.scrollbackOlderToken).toBe('before-8');
    expect(run.chat()?.scrollbackGapToken).toBe('after-10');
    run.task.cancel();
  });

  it('follows backward cursors to a confirmed start and marks the oldest page', async () => {
    const run = seededTail();
    mocks.getConversation
      .mockResolvedValueOnce(page([message('a-9', 9), message('a-10', 10)], { nextToken: 'b-9' }))
      .mockResolvedValueOnce(page([message('a-7', 7), message('a-8', 8)], { nextToken: null }));
    run.dispatch(previousUserMessageLoadRequested(WS, AGENT, 'req-start', 'a-10'));
    await settle();
    await settle();

    expect(mocks.getConversation.mock.calls).toEqual([
      [AGENT, CHAT_PAGE_SIZE, undefined, 'a-10', undefined, WS],
      [AGENT, CHAT_PAGE_SIZE, 'b-9', undefined, undefined, WS],
    ]);
    expect(run.chat()?.previousUserMessageLoad?.status).toBe('start');
    expect(run.chat()?.previousUserMessageLoad?.targetId).toBeUndefined();
    expect(run.history()?.startOrdinalEstimate).toBe(0);
    expect(run.history()?.oldestReached).toBe(true);
    run.dispatch(previousUserMessageLoadReleased(AGENT, 'req-start'));
    await settle();
    expect(run.chat()?.scrollbackOlderToken).toBeNull();
    run.task.cancel();
  });

  it('waits for an in-flight serial page before reserving the shared seek slot', async () => {
    const run = seededTail();
    const older = deferred<ReturnType<typeof page>>();
    mocks.getConversation.mockReturnValueOnce(older.promise);
    run.dispatch(olderHistoryPageRequested(WS, AGENT));
    await settle();
    expect(run.chat()?.fetchingOlderHistory).toBe(true);

    mocks.getConversation.mockResolvedValueOnce(
      page([userMessage('u-9', 9), message('a-10', 10)], { nextToken: 'b-9' }),
    );
    run.dispatch(previousUserMessageLoadRequested(WS, AGENT, 'req-wait', 'a-10'));
    await settle();
    expect(mocks.getConversation).toHaveBeenCalledTimes(1);
    expect(run.chat()?.fetchingHistorySeek).toBe(false);

    older.resolve(page([message('a-8', 8)], { nextToken: 'before-8' }));
    await settle();
    await settle();
    expect(mocks.getConversation.mock.calls[1]).toEqual([
      AGENT,
      CHAT_PAGE_SIZE,
      undefined,
      'a-10',
      undefined,
      WS,
    ]);
    expect(run.chat()?.previousUserMessageLoad?.status).toBe('found');
    expect(run.chat()?.fetchingHistorySeek).toBe(true);
    // The held seek excludes further serial paging.
    run.dispatch(olderHistoryPageRequested(WS, AGENT));
    await settle();
    expect(mocks.getConversation).toHaveBeenCalledTimes(2);
    run.dispatch(previousUserMessageLoadReleased(AGENT, 'req-wait'));
    await settle();
    run.task.cancel();
  });

  it('drops a page resolving after a resumed:false discard and leaves post-discard state', async () => {
    const run = seededTail();
    const pending = deferred<ReturnType<typeof page>>();
    mocks.getConversation.mockReturnValueOnce(pending.promise);
    run.dispatch(previousUserMessageLoadRequested(WS, AGENT, 'req-stale', 'a-10'));
    await settle();
    run.dispatch(
      chatTranscriptSnapshotApplied(AGENT, {
        truncated: true,
        totalMessages: 12,
        nextToken: 'fresh-older',
        resumed: false,
      }),
    );
    await settle();

    pending.resolve(page([userMessage('u-9', 9), message('a-10', 10)], { nextToken: 'stale' }));
    await settle();
    expect(run.chat()?.previousUserMessageLoad?.status).toBe('cancelled');
    expect(mocks.getConversation).toHaveBeenCalledTimes(1);
    expect(run.history()).toBeUndefined();
    run.dispatch(previousUserMessageLoadReleased(AGENT, 'req-stale'));
    await settle();
    expect(run.chat()?.previousUserMessageLoad).toBeUndefined();
    expect(run.chat()?.fetchingHistorySeek).toBe(false);
    expect(run.chat()?.scrollbackOlderToken).toBe('fresh-older');
    run.task.cancel();
  });

  it('does not settle landing cursors when a discard lands between outcome and release', async () => {
    const run = seededTail();
    mocks.getConversation.mockResolvedValueOnce(
      page([userMessage('u-9', 9), message('a-10', 10)], {
        nextToken: 'landing-older',
        prevToken: 'landing-newer',
      }),
    );
    run.dispatch(previousUserMessageLoadRequested(WS, AGENT, 'req-held', 'a-10'));
    await settle();
    expect(run.chat()?.previousUserMessageLoad?.status).toBe('found');
    run.dispatch(
      chatTranscriptSnapshotApplied(AGENT, {
        truncated: true,
        totalMessages: 12,
        nextToken: 'fresh-older',
        resumed: false,
      }),
    );
    await settle();
    expect(run.chat()?.fetchingHistorySeek).toBe(false);
    expect(run.chat()?.previousUserMessageLoad?.epoch).not.toBe(run.chat()?.scrollbackDiscardEpoch);
    const settledBefore = run.dispatch.mock.calls.filter(
      ([action]) => action.type === scrollbackSeekSettled.type,
    ).length;
    run.dispatch(previousUserMessageLoadReleased(AGENT, 'req-held'));
    await settle();
    expect(
      run.dispatch.mock.calls.filter(([action]) => action.type === scrollbackSeekSettled.type),
    ).toHaveLength(settledBefore);
    expect(run.chat()?.scrollbackOlderToken).toBe('fresh-older');
    run.task.cancel();
  });

  it('releases the seek without seeding when cancelled mid-walk, and a newer request proceeds', async () => {
    const run = seededTail();
    const first = deferred<ReturnType<typeof page>>();
    mocks.getConversation.mockReturnValueOnce(first.promise);
    run.dispatch(previousUserMessageLoadRequested(WS, AGENT, 'req-old', 'a-10'));
    await settle();
    run.dispatch(previousUserMessageLoadReleased(AGENT, 'req-other'));
    expect(run.chat()?.previousUserMessageLoad?.requestId).toBe('req-old');
    run.dispatch(previousUserMessageLoadReleased(AGENT, 'req-old'));
    await settle();
    expect(run.chat()?.previousUserMessageLoad).toBeUndefined();
    expect(run.chat()?.fetchingHistorySeek).toBe(false);
    expect(run.chat()?.scrollbackOlderToken).toBeNull();

    first.resolve(page([userMessage('u-9', 9), message('a-10', 10)], { nextToken: 'stale' }));
    await settle();
    expect(run.history()).toBeUndefined();

    mocks.getConversation.mockResolvedValueOnce(
      page([userMessage('u-7', 7), message('a-11', 11)], { nextToken: 'b-7' }),
    );
    run.dispatch(previousUserMessageLoadRequested(WS, AGENT, 'req-new', 'a-11'));
    await settle();
    expect(mocks.getConversation.mock.calls[1]).toEqual([
      AGENT,
      CHAT_PAGE_SIZE,
      undefined,
      'a-11',
      undefined,
      WS,
    ]);
    expect(run.chat()?.previousUserMessageLoad).toMatchObject({
      requestId: 'req-new',
      status: 'found',
      targetId: 'u-7',
    });
    run.task.cancel();
  });

  it('settles a wire failure as error and frees the slot on release', async () => {
    const run = seededTail();
    mocks.getConversation.mockRejectedValueOnce(new Error('offline'));
    run.dispatch(previousUserMessageLoadRequested(WS, AGENT, 'req-error', 'a-10'));
    await settle();
    expect(run.chat()?.previousUserMessageLoad?.status).toBe('error');
    expect(run.history()).toBeUndefined();
    run.dispatch(previousUserMessageLoadReleased(AGENT, 'req-error'));
    await settle();
    expect(run.chat()?.fetchingHistorySeek).toBe(false);
    expect(run.chat()?.scrollbackOlderToken).toBeNull();
    run.task.cancel();
  });

  it('ends the hold without settling when the session is removed', async () => {
    const run = seededTail();
    mocks.getConversation.mockResolvedValueOnce(
      page([userMessage('u-9', 9), message('a-10', 10)], { nextToken: 'b-9' }),
    );
    run.dispatch(previousUserMessageLoadRequested(WS, AGENT, 'req-gone', 'a-10'));
    await settle();
    const settledBefore = run.dispatch.mock.calls.filter(
      ([action]) => action.type === scrollbackSeekSettled.type,
    ).length;
    run.dispatch(removeSession(AGENT));
    await settle();
    expect(
      run.dispatch.mock.calls.filter(([action]) => action.type === scrollbackSeekSettled.type),
    ).toHaveLength(settledBefore);
    run.task.cancel();
  });
});

describe('chatScrollbackSaga (contiguous window)', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('re-anchors at the oldest loaded row when the held cursor was minted against a dropped row', async () => {
    const run = harness();
    try {
      run.dispatch(
        bulkUpsertSessions([session({ messages: [message('m-10', 10), message('m-11', 11)] })]),
      );
      run.dispatch(
        chatTranscriptSnapshotApplied(AGENT, {
          truncated: true,
          totalMessages: 12,
          nextToken: 'before-10',
          oldestMessageId: 'm-10',
        }),
      );
      run.dispatch(
        bulkUpsertSessions([session({ messages: [message('m-11', 11), message('m-12', 12)] })]),
      );
      mocks.getConversation.mockResolvedValueOnce(
        page([message('m-09', 9), message('m-10', 10), message('m-11', 11)], {
          nextToken: 'before-9',
        }),
      );
      run.channel.put(olderHistoryPageRequested(WS, AGENT));
      await settle();
      expect(mocks.getConversation.mock.calls).toEqual([
        [AGENT, CHAT_PAGE_SIZE, undefined, 'm-11', undefined, WS],
      ]);
      expect(run.history()?.messages.map((m) => m.id)).toEqual(['m-09', 'm-10']);
      expect(run.chat()?.scrollbackOlderToken).toBe('before-9');
    } finally {
      run.task.cancel();
      mocks.getConversation.mockReset();
    }
  });

  it('drops an older page whose anchor stopped being the oldest loaded row while it was in flight', async () => {
    const run = harness();
    let resolvePage!: (value: ReturnType<typeof page>) => void;
    try {
      run.dispatch(
        bulkUpsertSessions([session({ messages: [message('m-10', 10), message('m-11', 11)] })]),
      );
      mocks.getConversation.mockReturnValueOnce(
        new Promise((resolve) => {
          resolvePage = resolve;
        }),
      );
      run.channel.put(olderHistoryPageRequested(WS, AGENT));
      await settle();
      run.dispatch(
        bulkUpsertSessions([session({ messages: [message('m-11', 11), message('m-12', 12)] })]),
      );
      resolvePage(page([message('m-08', 8), message('m-09', 9)], { nextToken: 'before-8' }));
      await settle();
      expect(run.history()?.messages ?? []).toEqual([]);
      expect(run.chat()?.scrollbackOlderToken).toBeNull();
      expect(run.chat()?.fetchingOlderHistory).toBe(false);
    } finally {
      run.task.cancel();
      mocks.getConversation.mockReset();
    }
  });

  it('drops a far-jump landing that resolves after the reader returned to the tail', async () => {
    const run = harness();
    let resolvePage!: (value: ReturnType<typeof page>) => void;
    try {
      run.dispatch(bulkUpsertSessions([session({ messages: [message('m-90', 90)] })]));
      mocks.getConversation.mockReturnValueOnce(
        new Promise((resolve) => {
          resolvePage = resolve;
        }),
      );
      run.channel.put(historySeekRequested(WS, AGENT, 10));
      await settle();
      expect(run.chat()?.fetchingHistorySeek).toBe(true);
      run.dispatch(clearHistorySegment(AGENT));
      resolvePage(
        page([message('m-09', 9), message('m-10', 10)], {
          totalMessages: 91,
          nextToken: 'before-9',
          prevToken: 'after-10',
        }),
      );
      await settle();
      expect(run.history()).toBeUndefined();
      expect(run.chat()?.scrollbackOlderToken).toBeNull();
    } finally {
      run.task.cancel();
      mocks.getConversation.mockReset();
    }
  });

  it('attaches the window when a forward page reaches the newest row, so no stuck Load more remains', async () => {
    const run = harness();
    try {
      run.dispatch(bulkUpsertSessions([session({ messages: [message('live-x', 99)] })]));
      run.dispatch(seedHistoryAround(AGENT, [message('m-01', 1), message('m-02', 2)], 0));
      expect(run.history()?.detachedFromTail).toBe(true);
      mocks.getConversation.mockResolvedValueOnce(
        page([message('m-02', 2), message('m-03', 3)], { prevToken: null }),
      );
      run.channel.put(historyGapFillRequested(WS, AGENT));
      await settle();
      expect(run.history()?.messages.map((m) => m.id)).toEqual(['m-01', 'm-02', 'm-03']);
      expect(run.history()?.detachedFromTail).toBe(false);
      expect(run.chat()?.scrollbackGapBlocked).toBe(false);
    } finally {
      run.task.cancel();
      mocks.getConversation.mockReset();
    }
  });
});
