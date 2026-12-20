<script lang="ts">
  import { appClient } from '$lib/client';
  import { Toast } from '$lib/components/ui/toast';
  import { onDestroy, untrack } from 'svelte';
  import {
    selectTranscriptHydration,
    selectTranscriptSnapshotMeta,
  } from '$store/renderer/slices/chat-state/chat-state-selectors';
  import { faComment } from '@fortawesome/free-solid-svg-icons';
  import type { AgentMessage, AgentSession } from '$shared/types';
  import AgentTabType from '$features/layout/tab-types/AgentTabType.svelte';
  import { tabTypeRegistry } from '$features/layout/tab-types/registry';
  import PanelLayout from '$lib/components/layout/panel-system/PanelLayout.svelte';
  import { startRootStoreLifecycle } from '$store/renderer/root-store-lifecycle';
  import { store } from '$store/renderer/store';
  import { setCondensedConversation } from '$store/renderer/slices/user-preferences/user-preferences-slice';
  import { startChatFixtureSagas } from '../../../../test/chat-fixture-sagas';
  import {
    chatScrollbackSaga,
    previousUserMessageLoadSaga,
  } from '$store/renderer/slices/chat-state/sagas/chat-scrollback-saga';
  import {
    addMessage,
    bulkUpsertSessions,
    prependHistoryMessages,
    seedHistoryAround,
    setHistoryOldestReached,
    setAgentStreaming,
  } from '$store/renderer/slices/agent-session/agent-session-slice';
  import {
    initializeLayout,
    setRestoreStatus,
  } from '$store/renderer/slices/panel-layout/panel-layout-slice';
  import { setWorkspaceEntity } from '$store/renderer/slices/workspace/workspace-slice';
  import { setAgents } from '$store/renderer/slices/workspace-agents/workspace-agents-slice';
  import {
    chatTranscriptSnapshotApplied,
    scrollbackFetchStarted,
    scrollbackGapPageSettled,
    transcriptHydrationSettled,
  } from '$store/renderer/slices/chat-state/chat-state-slice';
  import { backgroundHooksUpdated } from '$store/renderer/slices/background-hooks/background-hooks-slice';
  import { prMonitorsUpdated } from '$store/renderer/slices/pr-monitor/pr-monitor-slice';
  import { scriptMonitorsUpdated } from '$store/renderer/slices/script-monitor/script-monitor-slice';
  import { setSubscriptionSnapshot } from '$store/renderer/slices/agent-subscription-ui/agent-subscription-ui-slice';
  import { condensedTimelineSaga } from '$store/renderer/slices/condensed-timeline/sagas/condensed-timeline-saga';
  import {
    condensedGroupHeadersSettled,
    condensedGroupMessagesSettled,
    condensedTimelineCleared,
    condensedTimelineSeekSettled,
    condensedTimelineSeekStarted,
  } from '$store/renderer/slices/condensed-timeline/condensed-timeline-slice';
  import { condensedRangeKey } from '$store/renderer/slices/condensed-timeline/condensed-timeline-types';
  import type { CondensedTimelineItem } from '$shared/types/condensed-timeline';

  const workspaceId = 'message-navigator-integration';
  const agentId = 'message-navigator-agent';
  const timestamp = '2026-08-16T04:00:00.000Z';
  let {
    theme = 'light',
    messages: fixtureMessages,
    historyMessages = [],
    historyGap = false,
    historyStartLoaded = true,
    totalMessages = 1000,
    conversationPages = [],
    deferPages = false,
    discardSnapshot = false,
    retired = false,
    fullScrollbackSaga = false,
    condensed = false,
    daemonCondensedDetached = false,
    daemonCondensedReturnDelayMs = 40,
    daemonCondensedFailOnce = false,
    daemonCondensedInFlightSeek = false,
    daemonCondensedWithUpdatesGroup = false,
    withWatchTray = false,
  }: {
    theme?: 'light' | 'dark';
    messages?: AgentMessage[];
    historyMessages?: AgentMessage[];
    historyGap?: boolean;
    historyStartLoaded?: boolean;
    totalMessages?: number;
    conversationPages?: (
      Awaited<ReturnType<typeof appClient.agents.getConversation>> | { error: string }
    )[];
    deferPages?: boolean;
    discardSnapshot?: boolean;
    retired?: boolean;
    fullScrollbackSaga?: boolean;
    condensed?: boolean;
    daemonCondensedDetached?: boolean;
    daemonCondensedReturnDelayMs?: number;
    daemonCondensedFailOnce?: boolean;
    daemonCondensedInFlightSeek?: boolean;
    daemonCondensedWithUpdatesGroup?: boolean;
    withWatchTray?: boolean;
  } = $props();
  const disposeStore = startRootStoreLifecycle(store, {
    startSagas: (target) => [
      target.runSaga(fullScrollbackSaga ? chatScrollbackSaga : previousUserMessageLoadSaga),
      ...(daemonCondensedDetached ? [target.runSaga(condensedTimelineSaga)] : []),
      ...startChatFixtureSagas(target),
    ],
  });

  $effect(() => {
    const root = document.documentElement;
    const hadLight = root.classList.contains('light');
    const hadDark = root.classList.contains('dark');
    root.classList.toggle('light', theme === 'light');
    root.classList.toggle('dark', theme === 'dark');
    return () => {
      root.classList.toggle('light', hadLight);
      root.classList.toggle('dark', hadDark);
    };
  });

  const waitNote =
    '[SYSTEM NOTE] This message was queued at 2026-08-16T04:00:08.000Z and waited 37s before delivery.';
  const staleNote =
    '[SYSTEM NOTE] This message was queued before you completed; your completion report was already delivered to your parent at 2026-08-16T04:00:09.000Z. Only call reportToParent again if this message materially changes the outcome — do not re-send the same report.';

  function textMessage(
    id: string,
    role: AgentMessage['role'],
    text: string,
    second: number,
    metadata?: AgentMessage['metadata'],
  ) {
    return {
      id,
      role,
      timestamp: `2026-08-16T04:00:${String(second).padStart(2, '0')}.000Z`,
      contentBlocks: [{ type: 'text', text }],
      metadata,
    } as AgentMessage;
  }

  const messages = Array.from({ length: 25 }, (_, index) => {
    const number = index + 1;
    const userText =
      number === 1
        ? 'OK'
        : number === 2
          ? `Duplicate prefix — ${'a deliberately long message preview that must end with an ellipsis instead of clipping '.repeat(6)}`
          : number === 3
            ? 'Authored literal [SYSTEM NOTE] must stay visible'
            : number === 4
              ? 'Duplicate prefix — short sibling'
              : number === 5
                ? 'Multilingual: こんにちは Привет مرحبا café नमस्ते 😀'
                : number === 6
                  ? `Virtualized target six\n\n${staleNote}\n\n${waitNote}`
                  : `User prompt ${number} with enough transcript content to make scrolling measurable.`;
    return [
      textMessage(
        `user-${number}`,
        'user',
        userText,
        index * 2,
        number === 6
          ? { queueInfo: { queuedAt: '2026-08-16T04:00:08.000Z', waitedMs: 37_000 } }
          : undefined,
      ),
      textMessage(
        `assistant-${number}`,
        'assistant',
        `Assistant response ${number}. `.repeat(14),
        index * 2 + 1,
      ),
    ];
  }).flat();
  const session = {
    id: agentId,
    workspaceId,
    name: 'Navigation agent',
    status: 'idle',
    retiredAt: retired ? timestamp : undefined,
    isActive: false,
    isStreaming: false,
    isProcessing: false,
    isResponding: false,
    messages: fixtureMessages ?? messages,
    createdAt: timestamp,
    updatedAt: timestamp,
  } as unknown as AgentSession;

  tabTypeRegistry.register({
    type: 'agent',
    component: AgentTabType,
    icon: faComment,
    defaultTitle: 'Agent',
    categoryLabel: 'Agents',
    defaultWidthTier: 'narrow',
    sidebarTabId: 'agents',
    renameable: true,
  });
  store.dispatch(
    setWorkspaceEntity({
      id: workspaceId,
      title: 'Message navigator integration',
      branch: 'test',
      status: 'active',
      path: '/tmp/message-navigator-integration',
      createdAt: timestamp,
      updatedAt: timestamp,
    } as never),
  );
  // Fixtures keep the classic transcript unless they ask for the condensed conversation.
  store.dispatch(setCondensedConversation(condensed));
  store.dispatch(bulkUpsertSessions([session], { preserveExplicitRuntimeFlags: false }));
  const transcriptHydration$ = selectTranscriptHydration(agentId);
  const transcriptSnapshot$ = selectTranscriptSnapshotMeta(agentId);
  if (withWatchTray) {
    $effect(() => {
      if ($transcriptHydration$ === 'settled' && $transcriptSnapshot$) return;
      untrack(() => {
        store.dispatch(
          chatTranscriptSnapshotApplied(agentId, {
            truncated: false,
            totalMessages: (fixtureMessages ?? messages).length,
            nextToken: null,
            resumed: false,
          }),
        );
        store.dispatch(transcriptHydrationSettled(agentId));
      });
    });
    store.dispatch(
      prMonitorsUpdated(workspaceId, [
        {
          monitorId: 'nav-pr-1',
          workspaceId,
          agentId,
          repo: 'intent-hq/cloudlands-fe',
          prNumber: 5494,
          state: 'active',
          pendingChanges: [],
          hasPendingChanges: false,
          createdAt: timestamp,
          updatedAt: timestamp,
          title: 'Condense agent turns and automatic updates',
          url: 'https://github.com/intent-hq/cloudlands-fe/pull/5494',
        },
      ]),
    );
    store.dispatch(
      backgroundHooksUpdated(workspaceId, [
        {
          hookId: 'nav-hook-1',
          workspaceId,
          agentId,
          name: 'Wait for release build',
          state: 'scheduled',
          createdAt: timestamp,
          delayMs: 300_000,
          runCount: 1,
        },
      ]),
    );
    store.dispatch(
      scriptMonitorsUpdated(workspaceId, {
        status: 'ready',
        monitors: [
          {
            monitorId: 'nav-script-1',
            workspaceId,
            agentId,
            scriptId: 'verify',
            runId: 'verify-run',
            scriptName: 'pnpm run verify:changed',
            mode: 'command',
            state: 'active',
            createdAt: timestamp,
            expiresAt: '2027-01-01T00:00:00.000Z',
          },
        ],
        scripts: [],
      }),
    );
    store.dispatch(
      setSubscriptionSnapshot(workspaceId, agentId, {
        subscriptions: [],
        eventSubscriptions: [],
        delegationGroups: [],
        agentStatuses: {},
        waitingState: 'idle',
      }),
    );
  }
  if (discardSnapshot) {
    store.dispatch(
      chatTranscriptSnapshotApplied(agentId, { truncated: true, totalMessages, resumed: false }),
    );
  }
  if (historyMessages.length > 0) {
    store.dispatch(
      historyGap
        ? seedHistoryAround(agentId, historyMessages, 0)
        : prependHistoryMessages(agentId, historyMessages),
    );
    store.dispatch(setHistoryOldestReached(agentId, historyStartLoaded));
    // Keep the missing page in flight while testing both loaded sides. The
    // real panel otherwise drops a detached segment on return to the live tail.
    if (historyGap) store.dispatch(scrollbackFetchStarted(agentId, 'gap'));
  }
  if (!historyStartLoaded && !discardSnapshot) {
    store.dispatch(chatTranscriptSnapshotApplied(agentId, { truncated: true, totalMessages }));
  }
  store.dispatch(setAgents(workspaceId, [session]));
  store.dispatch(
    initializeLayout(workspaceId, {
      root: { type: 'panel', panelId: 'chat-panel' },
      panels: {
        'chat-panel': {
          id: 'chat-panel',
          tabs: [
            {
              id: 'agent-tab',
              type: 'agent',
              title: 'Navigation agent',
              agentId,
              workspaceId,
              closable: true,
            },
          ],
          activeTabId: 'agent-tab',
        },
      },
      focusedPanelId: 'chat-panel',
    }),
  );
  store.dispatch(setRestoreStatus(workspaceId, 'restored'));

  function appendStreamingMessage() {
    store.dispatch(setAgentStreaming(agentId, true));
    store.dispatch(
      addMessage(
        agentId,
        textMessage(
          'assistant-appended',
          'assistant',
          'New streamed tail content. '.repeat(20),
          50,
        ),
      ),
    );
  }

  const navigationState$ = store.createSelector((state) => ({
    historyIds:
      state.agentSessions?.historySegmentsByAgentId?.[agentId]?.messages.map((m) => m.id) ?? [],
    busy: state.chatState?.byAgentId[agentId]?.fetchingHistorySeek ?? false,
  }))();
  let pageResponses = $state(0);
  let panelMounted = $state(true);
  let pageRequests = $state<string[]>([]);
  let pageBudgets = $state<number[]>([]);
  const pendingPages: (() => void)[] = [];
  const originalGetConversation = appClient.agents.getConversation;
  const originalGetCondensedTimeline = appClient.agents.getCondensedTimeline;
  let condensedTailRequests = $state(0);
  let condensedSeekTargets = $state<string[]>([]);
  let condensedOlderRequests = $state(0);
  let condensedNewerRequests = $state(0);
  if (daemonCondensedDetached) {
    const makeCondensedSlice = (
      startSeq: number,
      count: number,
      label: string,
    ): CondensedTimelineItem[] =>
      Array.from({ length: count }, (_, idx) => {
        const seq = startSeq + idx;
        const isUser = idx % 2 === 0;
        const message = textMessage(
          `${label}-${seq}`,
          isUser ? 'user' : 'assistant',
          `${label} ${seq}. ${'Detailed transcript line for scrollable viewport height. '.repeat(8)}`,
          seq % 60,
        );
        message.seq = seq;
        return isUser
          ? { kind: 'request', id: `req-${label}-${seq}`, startSeq: seq, endSeq: seq, message }
          : {
              kind: 'reply',
              id: `rep-${label}-${seq}`,
              startSeq: seq,
              endSeq: seq,
              messages: [message],
            };
      });

    const initialItems = daemonCondensedWithUpdatesGroup
      ? [
          ...makeCondensedSlice(10, 2, 'Detached'),
          {
            kind: 'updates' as const,
            id: 'upd-detached-group',
            startSeq: 12,
            endSeq: 15,
            totalSectionCount: 2,
            visibleUpdateCount: 2,
            recentSenders: [{ kind: 'agent' as const, label: 'Background Worker', count: 2 }],
            otherSenderCount: 0,
            failureCount: 0,
            firstTimestamp: '2026-08-16T04:00:11.000Z',
            lastTimestamp: '2026-08-16T04:00:14.000Z',
          },
          ...makeCondensedSlice(16, 10, 'Detached'),
        ]
      : makeCondensedSlice(10, 12, 'Detached');

    store.dispatch(
      condensedTimelineSeekSettled(
        agentId,
        {
          agentId,
          classifierVersion: 1,
          items: initialItems,
          totalMessages: 100,
          hasOlder: true,
          nextToken: 'before-10',
          prevToken: daemonCondensedWithUpdatesGroup ? 'after-25' : 'after-21',
          turnInFlight: false,
          lastStreamActivityAt: null,
        },
        0,
      ),
    );
    if (daemonCondensedWithUpdatesGroup) {
      const updTrigger1 = textMessage('upd-trigger-1', 'user', 'Trigger background check 1', 11);
      updTrigger1.seq = 12;
      const updReply1 = textMessage(
        'upd-msg-1',
        'assistant',
        `Special needle payload inside collapsed daemon update. ${'Tall background update content line for sticky scrolling verification. '.repeat(35)}`,
        12,
      );
      updReply1.seq = 13;
      const updTrigger2 = textMessage('upd-trigger-2', 'user', 'Trigger background check 2', 13);
      updTrigger2.seq = 14;
      const updReply2 = textMessage(
        'upd-msg-2',
        'assistant',
        `Second background update output. ${'Additional tall background output line. '.repeat(25)}`,
        14,
      );
      updReply2.seq = 15;
      store.dispatch(
        condensedGroupHeadersSettled(
          agentId,
          condensedRangeKey(12, 15),
          {
            agentId,
            startSeq: 12,
            endSeq: 15,
            sections: [
              {
                id: 'sec-upd-1',
                startSeq: 12,
                endSeq: 13,
                kind: 'agent',
                sender: { kind: 'agent', label: 'Background Worker' },
                preview: 'First background update',
                timestamp: '2026-08-16T04:00:11.000Z',
                inputMessageId: 'upd-trigger-1',
                hasFailure: false,
                hasReply: true,
                replySurfaced: false,
                isBookkeeping: false,
                messageCount: 2,
              },
              {
                id: 'sec-upd-2',
                startSeq: 14,
                endSeq: 15,
                kind: 'agent',
                sender: { kind: 'agent', label: 'Background Worker' },
                preview: 'Second background update',
                timestamp: '2026-08-16T04:00:13.000Z',
                inputMessageId: 'upd-trigger-2',
                hasFailure: false,
                hasReply: true,
                replySurfaced: false,
                isBookkeeping: false,
                messageCount: 2,
              },
            ],
            totalSections: 2,
            nextToken: null,
            prevToken: null,
          },
          false,
          false,
          undefined,
          1,
        ),
      );
      store.dispatch(
        condensedGroupMessagesSettled(
          agentId,
          condensedRangeKey(12, 13),
          {
            agentId,
            startSeq: 12,
            endSeq: 13,
            messages: [updTrigger1, updReply1],
            nextToken: null,
            truncated: false,
          },
          false,
          undefined,
          1,
        ),
      );
      store.dispatch(
        condensedGroupMessagesSettled(
          agentId,
          condensedRangeKey(14, 15),
          {
            agentId,
            startSeq: 14,
            endSeq: 15,
            messages: [updTrigger2, updReply2],
            nextToken: null,
            truncated: false,
          },
          false,
          undefined,
          1,
        ),
      );
    }
    if (daemonCondensedInFlightSeek) {
      store.dispatch(condensedTimelineSeekStarted(agentId, 'seek:in-flight'));
    }
    let remainingTailFailures = daemonCondensedFailOnce ? 1 : 0;
    appClient.agents.getCondensedTimeline = async (_requestedAgentId, options) => {
      if (daemonCondensedReturnDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, daemonCondensedReturnDelayMs));
      }
      if (options?.aroundMessageId) {
        condensedSeekTargets = [...condensedSeekTargets, options.aroundMessageId];
        const target = messages.find((candidate) => candidate.id === options.aroundMessageId);
        const targetItems: CondensedTimelineItem[] = target
          ? (messages.map((msg, idx) => ({
              kind: msg.role === 'user' ? 'request' : 'reply',
              id: `${msg.role === 'user' ? 'req' : 'rep'}-tail-${idx}`,
              startSeq: 80 + idx,
              endSeq: 80 + idx,
              ...(msg.role === 'user' ? { message: msg } : { messages: [msg] }),
            })) as CondensedTimelineItem[])
          : makeCondensedSlice(80, 20, 'Tail reply');
        return {
          agentId,
          classifierVersion: 1,
          items: targetItems,
          totalMessages: 100,
          hasOlder: true,
          nextToken: 'before-80',
          prevToken: null,
          turnInFlight: false,
          lastStreamActivityAt: null,
        };
      }
      if (options?.nextToken === 'before-10') {
        condensedOlderRequests += 1;
        return {
          agentId,
          classifierVersion: 1,
          items: makeCondensedSlice(4, 6, 'Older'),
          totalMessages: 100,
          hasOlder: false,
          nextToken: null,
          prevToken: 'after-9',
          turnInFlight: false,
          lastStreamActivityAt: null,
        };
      }
      if (!options?.nextToken && !options?.aroundMessageId && !options?.aroundSeq) {
        condensedTailRequests += 1;
        if (daemonCondensedInFlightSeek) {
          // Simulate the superseded aroundMessageId seek settling late while return-to-tail is running.
          store.dispatch(condensedTimelineSeekSettled(agentId, null, 1, 'seek:in-flight'));
        }
        if (remainingTailFailures > 0) {
          remainingTailFailures -= 1;
          throw new Error('Transient tail fetch failure');
        }
        return {
          agentId,
          classifierVersion: 1,
          items: makeCondensedSlice(80, 20, 'Tail reply'),
          totalMessages: 100,
          hasOlder: true,
          nextToken: 'before-80',
          prevToken: null,
          turnInFlight: false,
          lastStreamActivityAt: null,
        };
      }
      condensedNewerRequests += 1;
      return {
        agentId,
        classifierVersion: 1,
        items: makeCondensedSlice(22, 10, 'Forward'),
        totalMessages: 100,
        hasOlder: true,
        nextToken: 'before-22',
        prevToken: 'after-31',
        turnInFlight: false,
        lastStreamActivityAt: null,
      };
    };
  }
  if (conversationPages.length > 0) {
    appClient.agents.getConversation = async (
      requestedAgentId,
      limit,
      token,
      anchor,
      ordinal,
      requestedWorkspaceId,
    ) => {
      if (
        requestedAgentId !== agentId ||
        requestedWorkspaceId !== workspaceId ||
        (limit !== 5 && !(fullScrollbackSaga && limit === 50)) ||
        ordinal !== undefined
      )
        throw new Error('Unexpected conversation request');
      const pageIndex = pageRequests.length;
      pageRequests = [...pageRequests, token ?? anchor ?? 'unanchored'];
      pageBudgets = [...pageBudgets, limit];
      if (deferPages) await new Promise<void>((resolve) => pendingPages.push(resolve));
      pageResponses++;
      const page = conversationPages[pageIndex];
      if (!page) throw new Error('Unexpected extra page');
      if ('error' in page) throw new Error(page.error);
      return structuredClone(page);
    };
  }
  function discardTranscript(replayed?: true) {
    store.dispatch(
      chatTranscriptSnapshotApplied(
        agentId,
        { truncated: true, totalMessages, resumed: false },
        replayed,
      ),
    );
  }
  onDestroy(() => {
    appClient.agents.getConversation = originalGetConversation;
    appClient.agents.getCondensedTimeline = originalGetCondensedTimeline;
    if (daemonCondensedDetached) store.dispatch(condensedTimelineCleared(agentId));
    for (const release of pendingPages) release();
    disposeStore();
  });
</script>

<div
  class="relative h-[min(640px,100vh)] w-full max-w-[720px]"
  data-testid="message-navigator-integration-host"
  data-theme={theme}
>
  <Toast />
  <span class="sr-only" data-testid="navigation-state">{JSON.stringify($navigationState$)}</span>
  <span class="sr-only" data-testid="page-responses">{pageResponses}</span>
  <span class="sr-only" data-testid="condensed-tail-requests">{condensedTailRequests}</span>
  <span class="sr-only" data-testid="condensed-seek-targets"
    >{JSON.stringify(condensedSeekTargets)}</span
  >
  <span class="sr-only" data-testid="condensed-older-requests">{condensedOlderRequests}</span>
  <span class="sr-only" data-testid="condensed-newer-requests">{condensedNewerRequests}</span>
  <span class="sr-only" data-testid="page-requests">{JSON.stringify(pageRequests)}</span>
  <span class="sr-only" data-testid="page-budgets">{JSON.stringify(pageBudgets)}</span>
  <button class="sr-only" data-testid="release-page" onclick={() => pendingPages.shift()?.()}
    >Release page</button
  >
  <button class="sr-only" data-testid="discard-transcript" onclick={() => discardTranscript()}
    >Discard transcript</button
  >
  <button class="sr-only" data-testid="replay-discard" onclick={() => discardTranscript(true)}
    >Replay discard snapshot</button
  >
  <button
    class="sr-only"
    data-testid="settle-gap"
    onclick={() => store.dispatch(scrollbackGapPageSettled(agentId, null))}>Settle gap</button
  >
  <button class="sr-only" data-testid="toggle-panel" onclick={() => (panelMounted = !panelMounted)}
    >Toggle panel</button
  >
  {#if panelMounted}<PanelLayout {workspaceId} layoutId={workspaceId} contained />{/if}
  <button
    type="button"
    class="sr-only"
    data-testid="append-streaming-message"
    onclick={appendStreamingMessage}>Append streaming message</button
  >
</div>
