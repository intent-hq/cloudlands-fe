<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import type { AgentMessage } from '$shared/types';
  import type {
    CondensedGroupHeadersPage,
    CondensedGroupMessagesPage,
    CondensedTimelineItem,
  } from '$shared/types/condensed-timeline';
  import { store } from '$store/renderer/store';
  import { startDaemonCondensedTestSaga } from './daemon-condensed-test-sagas';
  import {
    condensedGroupHeadersRequested,
    condensedGroupMessagesRequested,
    condensedTimelineCleared,
    condensedTimelineOlderPageSettled,
    condensedTimelineStreamEventApplied,
  } from '$store/renderer/slices/condensed-timeline/condensed-timeline-slice';
  import { selectCondensedTimelineAgentState } from '$store/renderer/slices/condensed-timeline/condensed-timeline-selectors';
  import { appClient } from '$lib/client';
  import ChatMessage from '../ChatMessage.svelte';
  import LiveRequestConversation from '../LiveRequestConversation.svelte';
  import NewMessagesDivider from '../NewMessagesDivider.svelte';
  import TurnFailureNotice from '../TurnFailureNotice.svelte';
  import { adaptDaemonCondensedTimeline } from '../condensed-timeline-adapter';

  let {
    customItems,
    customGroupHeaders,
    customGroupMessages,
    dividerAnchorId = null,
    isStreaming = false,
  }: {
    customItems?: CondensedTimelineItem[];
    customGroupHeaders?: Record<string, CondensedGroupHeadersPage['sections']>;
    customGroupMessages?: Record<string, AgentMessage[]>;
    dividerAnchorId?: string | null;
    isStreaming?: boolean;
  } = $props();

  const workspaceId = 'ws-daemon-condensed';
  const agentId = 'agent-daemon-condensed';

  function msg(id: string, seq: number, role: AgentMessage['role'], text: string): AgentMessage {
    return {
      id,
      seq,
      role,
      timestamp: `2026-12-11T00:00:${String(seq % 60).padStart(2, '0')}Z`,
      contentBlocks: [{ id: `${id}:0`, type: 'text', text }],
    } as AgentMessage;
  }

  let headerCalls = $state<Array<{ startSeq: number; endSeq: number; nextToken?: string }>>([]);
  let messageCalls = $state<Array<{ startSeq: number; endSeq: number; nextToken?: string }>>([]);

  const initialItems: CondensedTimelineItem[] = [
    {
      kind: 'request',
      id: 'request-u0',
      startSeq: 1,
      endSeq: 1,
      message: msg('u0', 1, 'user', 'Monitor the release train and report back.'),
    },
    {
      kind: 'updates',
      id: 'updates-w1',
      startSeq: 2,
      endSeq: 2001,
      totalSectionCount: 1000,
      visibleUpdateCount: 1000,
      failureCount: 3,
      recentSenders: [
        { kind: 'pr', label: 'PR #4390', count: 600 },
        { kind: 'script', label: 'CI Gate', count: 400 },
      ],
      otherSenderCount: 0,
      firstTimestamp: '2026-12-11T00:00:02Z',
      lastTimestamp: '2026-12-11T01:00:00Z',
      surfacedSectionIds: ['update-w1000'],
    },
    {
      kind: 'reply',
      id: 'surfaced-update-w1000',
      startSeq: 2000,
      endSeq: 2001,
      surfacedFrom: 'update-w1000',
      surfacedReason: 'closing',
      messages: [
        msg('a2000', 2001, 'assistant', 'All 1,000 checks completed and release is green.'),
      ],
      workSummary: { durationMs: 42_000, toolCount: 14, thinkingCount: 2, messageCount: 6 },
      omittedActivity: { startSeq: 1996, endSeq: 1999, messageCount: 4 },
    },
    {
      kind: 'reply',
      id: 'reply-oversized',
      startSeq: 2002,
      endSeq: 2005,
      messages: [msg('a2004', 2005, 'assistant', 'Closing summary of the oversized reply.')],
      omittedMessages: { startSeq: 2002, endSeq: 2004, messageCount: 3 },
    },
    {
      kind: 'notice',
      id: 'notice-fail-1',
      startSeq: 2006,
      endSeq: 2031,
      noticeKind: 'turn-failure',
      message: msg('f1', 2006, 'system', 'Rate limit exceeded'),
      failureRun: {
        recordedFailureCount: 25,
        foldedEchoCount: 5,
        latestReason: 'Rate limit exceeded',
        latestTimestamp: '2026-12-11T01:05:00Z',
        records: Array.from({ length: 20 }, (_, i) => ({
          messageId: `f-${i + 6}`,
          seq: 2011 + i,
          reason: 'Rate limit exceeded',
          timestamp: `2026-12-11T01:04:${String(i).padStart(2, '0')}Z`,
        })),
        recordsTruncated: true,
      },
    },
  ];

  const origHeaders = appClient.agents.getCondensedGroupHeaders;
  const origMessages = appClient.agents.getCondensedGroupMessages;
  let stopSaga: (() => void) | undefined;

  const condensedState$ = selectCondensedTimelineAgentState(agentId);
  const adapted = $derived(adaptDaemonCondensedTimeline($condensedState$));
  const agentRequestIds = $derived(
    new Set(
      adapted.entries.flatMap((entry) =>
        entry.kind === 'request' && entry.fromAgent ? [entry.message.id] : [],
      ),
    ),
  );

  onMount(() => {
    appClient.agents.getCondensedGroupHeaders = async (
      _agentId,
      startSeq,
      endSeq,
      options,
    ): Promise<CondensedGroupHeadersPage> => {
      headerCalls = [...headerCalls, { startSeq, endSeq, nextToken: options?.nextToken }];
      const customKey = `${startSeq}:${endSeq}`;
      if (customGroupHeaders?.[customKey]) {
        return {
          agentId,
          startSeq,
          endSeq,
          sections: customGroupHeaders[customKey],
          totalSections: customGroupHeaders[customKey].length,
          nextToken: null,
          prevToken: null,
        };
      }
      if (options?.nextToken === 'headers-page-2') {
        return {
          agentId,
          startSeq,
          endSeq,
          sections: [
            {
              id: 'update-w3',
              inputMessageId: 'w3',
              startSeq: 6,
              endSeq: 7,
              kind: 'script',
              sender: { kind: 'script', label: 'CI Gate' },
              preview: 'Unit test suite passed',
              timestamp: '2026-12-11T00:02:00Z',
              hasFailure: false,
              hasReply: true,
              replySurfaced: false,
              isBookkeeping: false,
              messageCount: 2,
            },
          ],
          totalSections: 1000,
          nextToken: null,
          prevToken: null,
        };
      }
      return {
        agentId,
        startSeq,
        endSeq,
        sections: [
          {
            id: 'update-w1',
            inputMessageId: 'w1',
            startSeq: 2,
            endSeq: 3,
            kind: 'pr',
            sender: { kind: 'pr', label: 'PR #4390' },
            preview: 'Checks started on commit 2874fd89',
            timestamp: '2026-12-11T00:00:02Z',
            hasFailure: false,
            hasReply: true,
            replySurfaced: false,
            isBookkeeping: false,
            messageCount: 2,
          },
          {
            id: 'update-w2',
            inputMessageId: 'w2',
            startSeq: 4,
            endSeq: 5,
            kind: 'script',
            sender: { kind: 'script', label: 'CI Gate' },
            preview: 'Clippy failed on target',
            timestamp: '2026-12-11T00:01:00Z',
            hasFailure: true,
            hasReply: true,
            replySurfaced: false,
            isBookkeeping: false,
            messageCount: 2,
          },
        ],
        totalSections: 1000,
        nextToken: 'headers-page-2',
        prevToken: null,
      };
    };

    appClient.agents.getCondensedGroupMessages = async (
      _agentId,
      startSeq,
      endSeq,
      options,
    ): Promise<CondensedGroupMessagesPage> => {
      messageCalls = [...messageCalls, { startSeq, endSeq, nextToken: options?.nextToken }];
      const customKey = `${startSeq}:${endSeq}`;
      if (customGroupMessages?.[customKey]) {
        return {
          agentId,
          startSeq,
          endSeq,
          messages: customGroupMessages[customKey],
          nextToken: null,
          truncated: false,
        };
      }
      if (startSeq === 2 && endSeq === 3) {
        return {
          agentId,
          startSeq,
          endSeq,
          messages: [
            msg('w1', 2, 'user', 'PR #4390 checks started'),
            msg('w1-reply', 3, 'assistant', 'Monitoring PR #4390 checks.'),
          ],
          nextToken: null,
          truncated: false,
        };
      }
      if (startSeq === 1996 && endSeq === 1999) {
        return {
          agentId,
          startSeq,
          endSeq,
          messages: [
            {
              id: 'tool-1995',
              seq: 1996,
              role: 'assistant',
              timestamp: '2026-12-11T00:59:00Z',
              contentBlocks: [
                {
                  id: 'tool-1995:0',
                  type: 'tool_use',
                  toolCallId: 'tc-1',
                  name: 'run_command',
                  input: { command: 'make check' },
                },
                {
                  id: 'tool-1995:1',
                  type: 'tool_result',
                  toolCallId: 'tc-1',
                  output: 'All checks passed',
                },
              ],
            } as AgentMessage,
          ],
          nextToken: null,
          truncated: false,
        };
      }
      if (startSeq === 2002 && endSeq === 2004) {
        return {
          agentId,
          startSeq,
          endSeq,
          messages: [msg('a2001', 2002, 'assistant', 'Earlier omitted reply body.')],
          nextToken: null,
          truncated: false,
        };
      }
      return { agentId, startSeq, endSeq, messages: [], nextToken: null, truncated: false };
    };

    stopSaga = startDaemonCondensedTestSaga();
    if (customItems) {
      store.dispatch(
        condensedTimelineStreamEventApplied(agentId, {
          kind: 'snapshot',
          classifierVersion: 1,
          items: customItems,
          hasOlder: false,
          nextToken: null,
          totalMessages: 20,
          turnInFlight: isStreaming,
        }),
      );
      return;
    }
    store.dispatch(
      condensedTimelineStreamEventApplied(agentId, {
        kind: 'snapshot',
        classifierVersion: 1,
        items: initialItems,
        hasOlder: true,
        nextToken: 'before-0',
        totalMessages: 2033,
        turnInFlight: false,
      }),
    );
    // Simulate an older condensed page prepended into `condensedTimeline` without
    // mirroring it into `agentSessions` (regression guard against "Loading...").
    const epoch = selectCondensedTimelineAgentState.select(store.state, agentId).discardEpoch;
    store.dispatch(
      condensedTimelineOlderPageSettled(
        agentId,
        {
          agentId,
          classifierVersion: 1,
          items: [
            {
              kind: 'reply',
              id: 'reply-older-page',
              startSeq: 0,
              endSeq: 0,
              messages: [
                msg('a-older', 0, 'assistant', 'Older condensed page reply renders cleanly.'),
              ],
            },
          ],
          totalMessages: 2033,
          hasOlder: false,
          nextToken: null,
          prevToken: null,
          turnInFlight: false,
          lastStreamActivityAt: null,
        },
        'before-0',
        epoch,
        false,
      ),
    );
  });

  $effect(() => {
    if (!customItems) return;
    store.dispatch(
      condensedTimelineStreamEventApplied(agentId, {
        kind: 'snapshot',
        classifierVersion: 1,
        items: customItems,
        hasOlder: false,
        nextToken: null,
        totalMessages: 20,
        turnInFlight: isStreaming,
      }),
    );
  });

  onDestroy(() => {
    stopSaga?.();
    store.dispatch(condensedTimelineCleared(agentId));
    appClient.agents.getCondensedGroupHeaders = origHeaders;
    appClient.agents.getCondensedGroupMessages = origMessages;
  });
</script>

<div class="bg-background p-6 text-foreground" data-testid="daemon-condensed-host">
  <pre class="sr-only" data-testid="rpc-log">{JSON.stringify({ headerCalls, messageCalls })}</pre>
  <LiveRequestConversation
    entries={adapted.entries}
    {agentId}
    {workspaceId}
    {isStreaming}
    onRequestGroupHeaders={(startSeq, endSeq) =>
      store.dispatch(condensedGroupHeadersRequested(workspaceId, agentId, startSeq, endSeq))}
    onLoadMoreGroupHeaders={(startSeq, endSeq) =>
      store.dispatch(
        condensedGroupHeadersRequested(workspaceId, agentId, startSeq, endSeq, { loadMore: true }),
      )}
    onRequestGroupMessages={(startSeq, endSeq, loadMore) =>
      store.dispatch(
        condensedGroupMessagesRequested(
          workspaceId,
          agentId,
          startSeq,
          endSeq,
          loadMore ? { loadMore: true } : undefined,
        ),
      )}
  >
    {#snippet messageContent(message)}
      {#if adapted.failureRunsByAnchor.has(message.id)}
        {@const run = adapted.failureRunsByAnchor.get(message.id)!}
        <TurnFailureNotice condensed records={run.records} totalCount={run.recordedFailureCount} />
      {:else}
        <ChatMessage
          message={message.id === 'a-older' ? undefined : message}
          {agentId}
          messageId={message.id}
          ownsMessageIdentity={false}
          proseInset="message"
          requestLayout
          agentRequest={agentRequestIds.has(message.id)}
          readOnly
        />
      {/if}
    {/snippet}
    {#snippet afterMessage(messageId)}
      {#if dividerAnchorId === messageId}
        <NewMessagesDivider />
      {/if}
    {/snippet}
  </LiveRequestConversation>
</div>
