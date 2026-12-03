<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte';
  import { appClient } from '$lib/client';
  import type { AgentMessage } from '$shared/types';
  import { store } from '$store/renderer/store';
  import { startRootStoreLifecycle } from '$store/renderer/root-store-lifecycle';
  // eslint-disable-next-line themis/forbidden-component-import -- Browser fixture runs the real bounded history workflow.
  import { chatScrollbackSaga } from '$store/renderer/slices/chat-state/sagas/chat-scrollback-saga';
  import {
    seedHistoryAround,
    setHistoryOldestReached,
  } from '$store/renderer/slices/agent-session/agent-session-slice';
  import { chatTranscriptSnapshotApplied } from '$store/renderer/slices/chat-state/chat-state-slice';
  import {
    selectTranscriptHydration,
    selectTranscriptSnapshotMeta,
  } from '$store/renderer/slices/chat-state/chat-state-selectors';
  import ChatPanelOperationalGeometryHost from './ChatPanelOperationalGeometryHost.svelte';

  let {
    failure,
    humanInGap = false,
    height = 800,
    startOrdinal = 0,
    fastSeek = false,
    seekFailure,
    pagesReleased = Infinity,
    fullTranscript = false,
    longHistory = false,
  }: {
    failure?: 'error' | 'stalled';
    humanInGap?: boolean;
    height?: number;
    startOrdinal?: number;
    fastSeek?: boolean;
    seekFailure?: 'error' | 'unsupported';
    pagesReleased?: number;
    fullTranscript?: boolean;
    longHistory?: boolean;
  } = $props();
  const agentId = 'chat-panel-operational-agent';
  const ordinal = untrack(() => startOrdinal);
  const dispose = startRootStoreLifecycle(store, {
    startSagas: (appStore) => [appStore.runSaga(chatScrollbackSaga)],
  });
  const hydration$ = selectTranscriptHydration(agentId);
  const snapshot$ = selectTranscriptSnapshotMeta(agentId);
  let requests = $state<Array<Array<string | number | null>>>([]);
  const pageWaiters = new Map<number, () => void>();
  $effect(() => {
    const released = pagesReleased;
    for (const [page, release] of pageWaiters) {
      if (page <= released) {
        pageWaiters.delete(page);
        release();
      }
    }
  });
  const message = (
    id: string,
    role: AgentMessage['role'],
    seq: number,
    text: string,
  ): AgentMessage => ({
    id,
    role,
    seq: ordinal + seq,
    timestamp: new Date(
      Date.parse('2026-10-22T12:00:00.000Z') + (ordinal + seq) * 1000,
    ).toISOString(),
    contentBlocks: [{ type: 'text', text }],
  });
  const history = [
    message(
      'gap-earlier-answer',
      'assistant',
      0,
      untrack(() => longHistory)
        ? Array.from({ length: 40 }, (_, index) => `Earlier response paragraph ${index + 1}.`).join(
            '\n\n',
          )
        : 'An earlier automatic status update.',
    ),
  ];
  const missing = untrack(() => [
    {
      ...message(
        'gap-middle-input',
        'user',
        1,
        humanInGap ? 'A new human question inside the gap.' : 'Automatic check completed.',
      ),
      metadata: humanInGap
        ? { fromPrincipalId: 'local-user' }
        : { type: 'hook_wake', hookId: 'gap-check' },
    },
    message('gap-middle-answer', 'assistant', 2, 'An intermediate automatic answer.'),
  ]);
  const tail = [
    {
      ...message('gap-tail-input', 'user', 3, 'Final automatic check completed.'),
      metadata: { type: 'hook_wake', hookId: 'gap-final' },
    },
    {
      ...message('gap-final-answer', 'assistant', 4, 'The latest answer is ready.'),
      contentBlocks: [
        ...(fullTranscript
          ? [
              {
                type: 'text' as const,
                text: Array.from(
                  { length: 24 },
                  (_, index) =>
                    `Earlier raw activity paragraph ${index + 1}. Review the completed work.`,
                ).join('\n\n'),
              },
            ]
          : []),
        {
          type: 'tool_use' as const,
          id: 'gap-last-tool',
          name: 'view',
          input: { path: 'src/result.ts' },
        },
        { type: 'text' as const, text: 'The latest answer is ready.' },
      ],
    },
  ];
  const previousGetConversation = appClient.agents.getConversation;
  let backwardStart = 0;
  let failedSeek = false;
  const earlierPage = (start: number) => ({
    messages: [
      {
        ...message(`scrollback-human-${start}`, 'user', start, 'An earlier human question.'),
        metadata: { fromPrincipalId: 'local-user' },
      },
      message(
        `scrollback-answer-${start}`,
        'assistant',
        start + 1,
        'The earlier answer is available.',
      ),
      {
        ...message(
          `scrollback-next-question-${start}`,
          'user',
          start + 2,
          'A subsequent human question.',
        ),
        metadata: { fromPrincipalId: 'local-user' },
      },
    ],
    truncated: true,
    totalMessages: ordinal + 5,
    nextToken: ordinal + start <= 0 ? null : `scrollback-backward:${start}`,
    prevToken: 'scrollback-forward',
  });
  appClient.agents.getConversation = async (...args) => {
    if (args[0] !== agentId) return previousGetConversation.apply(appClient.agents, args);
    requests = [...requests, args.map((arg) => arg ?? null)];
    const request = requests.length;
    if (request > pagesReleased) {
      await new Promise<void>((resolve) => pageWaiters.set(request, resolve));
    }
    if (fastSeek && typeof args[4] === 'number') {
      if (seekFailure && !failedSeek) {
        failedSeek = true;
        throw Object.assign(new Error('Seek unavailable.'), {
          rpcCode: seekFailure === 'unsupported' ? -32602 : -32000,
        });
      }
      const start = Math.max(0, args[4] - 1) - ordinal;
      backwardStart = start;
      // An immediately resolved transport must not require a rendered fetching frame.
      return earlierPage(start);
    }
    if (fastSeek && request > 2 && args[2] !== 'scrollback-forward') {
      // A serial fallback advances through earlier pages, just like the daemon.
      backwardStart = Math.max(-ordinal, backwardStart - 3);
      return earlierPage(backwardStart);
    }
    // A transport response arrives after the fetching state reaches the renderer.
    await tick();
    if (request === 2 && failure === 'error') throw new Error('History page unavailable.');
    if (
      request === 1 ||
      (request === 2 && failure === 'stalled') ||
      (!fastSeek && ordinal > 0 && args[2] !== 'gap-forward')
    ) {
      return {
        messages: history,
        truncated: true,
        totalMessages: ordinal + 5,
        nextToken: ordinal > 0 ? 'gap-backward' : null,
        prevToken: 'gap-forward',
      };
    }
    return {
      messages: [...missing, tail[0]],
      truncated: true,
      totalMessages: ordinal + 5,
      nextToken: ordinal > 0 ? 'gap-backward' : null,
      prevToken: 'gap-tail',
    };
  };
  let seeded = false;
  $effect(() => {
    if (seeded || $hydration$ !== 'settled' || !$snapshot$) return;
    seeded = true;
    untrack(() => {
      store.dispatch(
        chatTranscriptSnapshotApplied(agentId, {
          truncated: true,
          totalMessages: ordinal + 5,
          resumed: true,
        }),
      );
      store.dispatch(seedHistoryAround(agentId, history, ordinal));
      store.dispatch(setHistoryOldestReached(agentId, ordinal === 0));
    });
  });
  onDestroy(() => {
    for (const release of pageWaiters.values()) release();
    pageWaiters.clear();
    appClient.agents.getConversation = previousGetConversation;
    dispose();
  });
</script>

<div data-gap-requests={JSON.stringify(requests)}>
  <ChatPanelOperationalGeometryHost
    initializeStore={false}
    {fullTranscript}
    transcriptReady
    cardSeamMessages={tail}
    {height}
  />
</div>
