<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte';
  import { put, takeEvery } from 'typed-redux-saga';
  import ChatPanel from '../ChatPanel.svelte';
  import { seekConversationToMessage } from '$lib/utils/open-message';
  import { dispatchWindowEvent } from '$lib/utils/window-events';
  import { isFollowingBottom } from '$lib/utils/smartScroll';
  import type { AgentMessage, AgentSession, Workspace } from '$shared/types';
  import type { CondensedTimelineItem } from '$shared/types/condensed-timeline';
  import { WorkspaceStatus } from '$shared/types';
  import { WorkspaceId } from '$shared/types/branded-ids';
  import {
    condensedTimelineCleared,
    condensedTimelineStreamEventApplied,
  } from '$store/renderer/slices/condensed-timeline/condensed-timeline-slice';
  import { startRootStoreLifecycle } from '$store/renderer/root-store-lifecycle';
  import { startChatFixtureSagas } from '../../../../test/chat-fixture-sagas';
  import { store } from '$store/renderer/store';
  import {
    gitReadRequested,
    gitReadStarted,
    gitReadCompleted,
  } from '$store/renderer/slices/git/git-slice';
  import type { AutoCommitReadStatus } from '$store/renderer/slices/git/git-types';
  import { gitReadKey } from '$store/renderer/slices/git/utils/git-read-key';
  import {
    openWorkspaceChatChanges,
    openWorkspaceCommitChangeset,
  } from '$store/renderer/slices/workspace-navigation/workspace-navigation-slice';
  import { setSubscriptionSnapshot } from '$store/renderer/slices/agent-subscription-ui/agent-subscription-ui-slice';
  import { backgroundHooksUpdated } from '$store/renderer/slices/background-hooks/background-hooks-slice';
  import { prMonitorsUpdated } from '$store/renderer/slices/pr-monitor/pr-monitor-slice';
  import { scriptMonitorsUpdated } from '$store/renderer/slices/script-monitor/script-monitor-slice';
  import {
    bulkUpsertSessions,
    replaceMessages,
    updateMessage,
    updateSession,
    seedHistoryAround,
    setHistoryOldestReached,
  } from '$store/renderer/slices/agent-session/agent-session-slice';
  import {
    chatTranscriptSnapshotApplied,
    transcriptHydrationSettled,
    scrollbackSeekSettled,
    chatSendStarted,
    streamCompleted,
  } from '$store/renderer/slices/chat-state/chat-state-slice';
  // eslint-disable-next-line themis/forbidden-component-import -- CT exercises the production subscription owner.
  import { chatSubscribeSaga } from '$store/renderer/slices/chat-state/sagas/chat-subscribe-saga';
  // eslint-disable-next-line themis/forbidden-component-import -- CT exercises production hydration completion.
  import { chatReadSaga } from '$store/renderer/slices/chat-state/sagas/chat-read-saga';
  // eslint-disable-next-line themis/forbidden-component-import -- CT runs the real paging owner against the scripted wire.
  import { chatScrollbackSaga } from '$store/renderer/slices/chat-state/sagas/chat-scrollback-saga';
  import { setWorkspaceEntity } from '$store/renderer/slices/workspace/workspace-slice';
  import { installMockElectronBridge } from '../../../../test/ct-mock-electron-bridge';
  import { emitMockIpcEvent } from '$shared/ipc-mock-router';
  import { IPC_CHANNELS } from '$shared/ipc-registry';
  import { admitLegacyPrincipal } from '../../../../test/fixtures/principal-state';
  import { setCondensedConversation } from '$store/renderer/slices/user-preferences/user-preferences-slice';

  let {
    progressive,
    received = 1,
    complete = false,
    height = 900,
    width = 640,
    theme,
    active = true,
    focused = false,
    agent = 'primary',
    scenario = 'short',
    compact = false,
    retained = false,
    refreshSnapshot = false,
    controlled = false,
    releasedPages = 0,
    expanded = false,
    lastSeen,
    advanceSeenTo,
    condensed = false,
    daemonCondensedItems,
    liveMessages,
    openMessageId,
    pendingQuestionMessageId,
    streamingStartedAt,
    streamingComplete,
    autoCommitStatuses,
    captureFollowupActions = false,
    lineageSenderVerified = false,
    extraWorkspaces = [],
  }: {
    progressive?: number;
    received?: number;
    complete?: boolean;
    height?: number;
    width?: number;
    theme?: 'light' | 'dark';
    active?: boolean;
    focused?: boolean;
    agent?: string;
    scenario?:
      | 'short'
      | 'large'
      | 'filtered'
      | 'error'
      | 'stalled'
      | 'exhausted'
      | 'gap-error-once'
      | 'gap-error'
      | 'gap-stalled'
      | 'automatic'
      | 'long-response'
      | 'long-updates'
      | 'seek';
    condensed?: boolean;
    daemonCondensedItems?: CondensedTimelineItem[];
    liveMessages?: AgentMessage[];
    openMessageId?: string;
    pendingQuestionMessageId?: string;
    streamingStartedAt?: number;
    streamingComplete?: boolean;
    autoCommitStatuses?: AutoCommitReadStatus[];
    captureFollowupActions?: boolean;
    lineageSenderVerified?: boolean;
    extraWorkspaces?: Array<{ id: string; title: string }>;
    expanded?: boolean;
    controlled?: boolean;
    releasedPages?: number;
    refreshSnapshot?: boolean;
    retained?: boolean;
    compact?: boolean;
    /** Seeds the session's daemon seen marker (`metadata.lastSeenMessageId`). */
    lastSeen?: string;
    /** Converges the seen marker mid-transfer (e.g. a markSeen landing). */
    advanceSeenTo?: string;
  } = $props();
  $effect(() => {
    if (!theme) return;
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
  const fixture = untrack(() => scenario);
  const seenMarker = untrack(() => lastSeen);
  const forwardGap = fixture.startsWith('gap-');
  // One missing row lets a five-row inclusive fallback overlap the tail
  // and close the gap with exactly one successful retry.
  const progressiveTotal = untrack(() => progressive);
  const total =
    progressiveTotal ??
    (forwardGap
      ? 11
      : fixture === 'seek'
        ? 1000
        : fixture === 'exhausted'
          ? 8
          : fixture === 'automatic'
            ? 400
            : fixture === 'long-response' || fixture === 'long-updates'
              ? 700
              : 100);
  const initialCount = progressiveTotal !== undefined ? 0 : untrack(() => retained) ? 40 : 5;
  const timestamp = '2026-09-01T00:00:00.000Z';
  const workspace = {
    id: WorkspaceId('viewport-fill'),
    title: 'Viewport fill',
    branch: 'test',
    changesets: [],
    timeline: [],
    conversationInfo: [],
    path: '/tmp/viewport-fill',
    status: WorkspaceStatus.Active,
    createdAt: timestamp,
    updatedAt: timestamp,
  } as Workspace;
  let requests = $state<
    {
      agentId: string;
      limit: number;
      nextToken?: string;
      aroundMessageId?: string;
      placeholders: number;
    }[]
  >([]);
  const pendingPages: (() => void)[] = [];
  let following = $state<boolean | null>(null);
  $effect(() => {
    for (let i = 0; i < releasedPages; i++) pendingPages[i]?.();
  });
  let inFlight = $state(0);
  let maxInFlight = $state(0);
  const message = (index: number, large = false): AgentMessage =>
    ({
      id: `m-${index}`,
      ...(fixture === 'seek' ||
      fixture === 'automatic' ||
      fixture === 'long-updates' ||
      progressiveTotal !== undefined
        ? { seq: index }
        : {}),
      role:
        fixture === 'long-response'
          ? index === 0
            ? 'user'
            : 'assistant'
          : index % 2
            ? 'assistant'
            : 'user',
      ...(fixture === 'automatic' && index % 2 === 0
        ? {
            metadata:
              index % 24 === 0
                ? { fromPrincipalId: 'local-user' }
                : { type: 'hook_wake', hookId: `check-${index}` },
          }
        : fixture === 'long-updates' && index % 2 === 0
          ? {
              metadata:
                index === 0
                  ? { fromPrincipalId: 'local-user' }
                  : { type: 'hook_wake', hookId: `check-${index}` },
            }
          : {}),
      timestamp: new Date(Date.parse(timestamp) + index * 1000).toISOString(),
      contentBlocks: [
        {
          type: 'text',
          text: large
            ? Array.from({ length: 90 }, (_, i) => `Long message line ${i}.`).join('\n\n')
            : `Message ${index}.`,
        },
      ],
    }) as AgentMessage;
  let subscribed = $state(false);
  let followupActions = $state<Array<{ type: string; payload: unknown }>>([]);
  installMockElectronBridge({
    'agent.get': (input) =>
      store.state.agentSessions.byAgentId[(input as { agentId: string }).agentId],
    'chat.subscribe': () => {
      subscribed = true;
      return { subscriptionId: 'progressive-initial' };
    },
    'chat.unsubscribe': () => ({}),
    'agent.getQueue': () => ({ success: true, queue: [] }),
    'agent.getConversation': async (input) => {
      if (liveMessages !== undefined)
        return {
          messages: [...liveMessages],
          totalMessages: liveMessages.length,
          truncated: false,
          nextToken: null,
          prevToken: null,
        };
      const params = input as {
        agentId: string;
        limit: number;
        nextToken?: string;
        aroundMessageId?: string;
      };
      requests = [
        ...requests,
        {
          ...params,
          placeholders: document.querySelectorAll('[data-lazy-visible="false"]').length,
        },
      ];
      maxInFlight = Math.max(maxInFlight, ++inFlight);
      if (controlled) {
        await new Promise<void>((resolve) => {
          pendingPages.push(resolve);
          if (pendingPages.length <= releasedPages) resolve();
        });
      } else await new Promise((resolve) => setTimeout(resolve, 100));
      inFlight--;
      if (
        fixture === 'seek' ||
        fixture === 'automatic' ||
        fixture === 'long-response' ||
        fixture === 'long-updates'
      ) {
        const anchor = Number(params.aroundMessageId?.replace('m-', ''));
        const start = params.nextToken?.startsWith('before-')
          ? Math.max(0, Number(params.nextToken.slice(7)) - params.limit)
          : params.nextToken?.startsWith('after-')
            ? Number(params.nextToken.slice(6)) + 1
            : Math.max(0, anchor - 2);
        const end = params.nextToken?.startsWith('before-')
          ? Number(params.nextToken.slice(7))
          : Math.min(total, start + params.limit);
        return {
          messages: Array.from({ length: end - start }, (_, i) => message(start + i)),
          totalMessages: total,
          truncated: start > 0,
          nextToken: start ? `before-${start}` : null,
          prevToken: end < total ? `after-${end - 1}` : null,
        };
      }
      if (forwardGap) {
        if (fixture === 'gap-error' || (fixture === 'gap-error-once' && requests.length === 1)) {
          throw new Error('Forward paging fixture failure');
        }
        const start = params.nextToken
          ? Number(params.nextToken.replace('after-', '')) + 1
          : Math.max(0, Number(params.aroundMessageId?.replace('m-', '')) - 2);
        const end = Math.min(total, start + params.limit);
        return {
          messages:
            fixture === 'gap-stalled'
              ? []
              : Array.from({ length: end - start }, (_, i) => message(start + i)),
          totalMessages: total,
          truncated: start > 0,
          nextToken: start ? `before-${start}` : null,
          prevToken:
            fixture === 'gap-stalled' ? params.nextToken : end < total ? `after-${end - 1}` : null,
        };
      }
      if (fixture === 'error') throw new Error('Paging fixture failure');
      const end = Number(params.nextToken?.replace('before-', '') ?? total - initialCount);
      const start = Math.max(0, end - params.limit);
      const messages =
        fixture === 'filtered' && end > 80
          ? []
          : Array.from({ length: end - start }, (_, i) => message(start + i));
      return {
        messages,
        totalMessages: total,
        truncated: start > 0,
        nextToken: fixture === 'stalled' ? params.nextToken : start ? `before-${start}` : null,
        prevToken: `after-${end - 1}`,
      };
    },
  });
  const dispose = startRootStoreLifecycle(store, {
    startSagas: () => [
      ...startChatFixtureSagas(store),
      store.runSaga(chatScrollbackSaga),
      store.runSaga(function* liveFollowupFixtureSaga() {
        if (autoCommitStatuses !== undefined) {
          yield* takeEvery(gitReadRequested, function* seedAutoCommitRead(action) {
            const [wsId, , requestId, request] = action.payload;
            if (request.kind !== 'autoCommitStatus') return;
            const key = gitReadKey(request);
            yield* put(gitReadStarted(wsId, key, requestId));
            yield* put(
              gitReadCompleted(
                wsId,
                key,
                requestId,
                { kind: 'autoCommitStatus', statuses: autoCommitStatuses ?? [] },
                null,
              ),
            );
          });
        }
        if (captureFollowupActions) {
          yield* takeEvery(openWorkspaceChatChanges, (action) => {
            followupActions = [...followupActions, { type: action.type, payload: action.payload }];
          });
          yield* takeEvery(openWorkspaceCommitChangeset, (action) => {
            followupActions = [...followupActions, { type: action.type, payload: action.payload }];
          });
        }
      }),
      ...(progressiveTotal !== undefined
        ? [store.runSaga(chatSubscribeSaga), store.runSaga(chatReadSaga)]
        : []),
    ],
  });
  admitLegacyPrincipal(
    'owner',
    untrack(() => lineageSenderVerified) ? { lineageSenderVerified: 1 } : {},
  );
  store.dispatch(setCondensedConversation(untrack(() => condensed)));
  $effect(() => {
    const next = condensed;
    untrack(() => store.dispatch(setCondensedConversation(next)));
  });
  store.dispatch(setWorkspaceEntity(workspace));
  for (const extra of untrack(() => extraWorkspaces)) {
    store.dispatch(
      setWorkspaceEntity({
        ...workspace,
        id: WorkspaceId(extra.id),
        title: extra.title,
      } as Workspace),
    );
  }
  store.dispatch(backgroundHooksUpdated(workspace.id, []));
  store.dispatch(prMonitorsUpdated(workspace.id, []));
  store.dispatch(
    scriptMonitorsUpdated(workspace.id, { monitors: [], scripts: [], status: 'ready' }),
  );
  for (const id of ['primary', 'secondary']) {
    store.dispatch(
      setSubscriptionSnapshot(workspace.id, id, {
        subscriptions: [],
        eventSubscriptions: [],
        delegationGroups: [],
        agentStatuses: {},
        waitingState: 'idle',
      }),
    );
    store.dispatch(
      bulkUpsertSessions([
        {
          id,
          workspaceId: workspace.id,
          name: id,
          status: 'idle',
          messages:
            untrack(() => liveMessages) ??
            Array.from({ length: initialCount }, (_, i) =>
              message(total - initialCount + i, fixture === 'large' || fixture === 'seek'),
            ),
          createdAt: timestamp,
          updatedAt: timestamp,
          ...(seenMarker === undefined ? {} : { metadata: { lastSeenMessageId: seenMarker } }),
        } as AgentSession,
      ]),
    );
    if (untrack(() => liveMessages) !== undefined) {
      store.dispatch(
        chatTranscriptSnapshotApplied(id, {
          truncated: false,
          totalMessages: untrack(() => liveMessages)?.length ?? 0,
          nextToken: null,
        }),
      );
      store.dispatch(setHistoryOldestReached(id));
      store.dispatch(transcriptHydrationSettled(id));
      continue;
    }
    if (progressiveTotal !== undefined) continue;
    store.dispatch(
      chatTranscriptSnapshotApplied(id, {
        truncated: true,
        totalMessages: total,
        oldestMessageId: `m-${total - initialCount}`,
        nextToken: `before-${total - initialCount}`,
      }),
    );
    if (forwardGap) {
      store.dispatch(
        seedHistoryAround(
          id,
          Array.from({ length: 5 }, (_, i) => message(i)),
          0,
        ),
      );
      store.dispatch(setHistoryOldestReached(id));
      store.dispatch(scrollbackSeekSettled(id, { nextToken: null, prevToken: 'after-4' }, false));
    }
    store.dispatch(transcriptHydrationSettled(id));
  }
  let sent = -1;
  $effect(() => {
    const startedAt = streamingStartedAt;
    if (startedAt === undefined) return;
    untrack(() => store.dispatch(chatSendStarted('primary', workspace.id, startedAt)));
  });
  $effect(() => {
    if (!streamingComplete) return;
    untrack(() =>
      store.dispatch(
        streamCompleted('primary', { lastAttemptedMessage: null, modelUnavailable: null }),
      ),
    );
  });
  $effect(() => {
    const messageId = pendingQuestionMessageId;
    if (messageId === undefined) return;
    untrack(() =>
      store.dispatch(
        updateSession('primary', {
          metadataPatch: { pendingQuestionsMessageId: { op: 'set', value: messageId } },
        }),
      ),
    );
  });
  $effect(() => {
    const messages = liveMessages;
    if (messages === undefined) return;
    untrack(() => {
      store.dispatch(replaceMessages('primary', [...messages]));
      store.dispatch(
        chatTranscriptSnapshotApplied('primary', {
          truncated: false,
          totalMessages: messages.length,
          nextToken: null,
        }),
      );
    });
  });
  $effect(() => {
    const items = daemonCondensedItems;
    if (items === undefined) return;
    untrack(() => {
      store.dispatch(
        condensedTimelineStreamEventApplied('primary', {
          kind: 'snapshot',
          classifierVersion: 1,
          items: [...items],
          hasOlder: false,
          nextToken: null,
          totalMessages: liveMessages?.length ?? items.length,
          turnInFlight: false,
        }),
      );
    });
  });
  let openMessageSequence = 0;
  $effect(() => {
    const messageId = openMessageId;
    if (!messageId) return;
    const requestId = `live-open-${++openMessageSequence}`;
    void tick().then(() =>
      dispatchWindowEvent('chat:open-message', {
        agentId: 'primary',
        messageId,
        requestId,
      }),
    );
  });
  let sequence = 0;
  let finished = false;
  $effect(() => {
    if (progressiveTotal === undefined || !subscribed) return;
    const count = Math.min(received, progressiveTotal, 20);
    const finish = complete;
    untrack(() => {
      const push = (kind: string, payload: object) =>
        emitMockIpcEvent(IPC_CHANNELS.BACKEND.NOTIFICATION, {
          method: 'subscription.push',
          params: {
            subscriptionId: 'progressive-initial',
            kind,
            seq: sequence++,
            [kind]: payload,
          },
        });
      if (sent === -1) {
        if (total === 0 && !finish) return;
        sent = count > 0 ? 1 : 0;
        push('snapshot', {
          agentId: 'primary',
          messages: sent ? [message(total - 1)] : [],
          totalMessages: total,
          historyDelivery: 'progressive',
          initialHistory: { target: 20, received: sent, complete: total === 0 },
          ...(total === 0 ? { nextToken: null, truncated: false } : {}),
        });
      }
      if (total === 0) finished = true;
      while (sent < count) {
        sent++;
        push('history', {
          message: message(total - sent),
          target: 20,
          received: sent,
          complete: false,
        });
      }
      if (finish && !finished) {
        finished = true;
        push('history', {
          target: 20,
          received: sent,
          complete: true,
          totalMessages: total,
          truncated: total > sent,
          nextToken: total > sent ? `before-${total - sent}` : null,
        });
      }
    });
  });
  $effect(() => {
    const seen = advanceSeenTo;
    if (seen === undefined) return;
    untrack(() =>
      store.dispatch(
        updateSession('primary', {
          metadataPatch: { lastSeenMessageId: { op: 'set', value: seen } },
        }),
      ),
    );
  });
  $effect(() => {
    if (!compact) return;
    untrack(() =>
      store.dispatch(
        replaceMessages(
          'primary',
          Array.from({ length: 5 }, (_, i) => message(95 + i)),
        ),
      ),
    );
  });
  $effect(() => {
    if (!refreshSnapshot) return;
    untrack(() =>
      store.dispatch(
        chatTranscriptSnapshotApplied('primary', {
          truncated: true,
          totalMessages: total,
          oldestMessageId: `m-${total - initialCount}`,
          nextToken: `before-${total - initialCount}`,
        }),
      ),
    );
  });
  $effect(() => {
    if (!expanded) return;
    untrack(() =>
      store.dispatch(updateMessage('primary', `m-${total - 3}`, message(total - 3, true))),
    );
  });
  async function seekMiddle() {
    if (await seekConversationToMessage('primary', 'm-500', workspace.id)) {
      dispatchWindowEvent('chat:open-message', {
        agentId: 'primary',
        messageId: 'm-500',
        requestId: 'seek-middle',
      });
    }
  }
  onDestroy(() => {
    store.dispatch(condensedTimelineCleared('primary'));
    dispose();
  });
</script>

{#if fixture === 'seek'}
  <button data-testid="seek-middle" onclick={seekMiddle}>Open message 500</button>
{/if}
<div
  style:height="{height}px"
  style:width="{width}px"
  data-testid="fill-host"
  data-following={following}
  onscrollcapture={(event) => {
    const target = event.target;
    if (
      target instanceof HTMLElement &&
      target.matches('[data-testid="chat-transcript-scroll-viewport"]')
    )
      following = isFollowingBottom(target);
  }}
>
  <ChatPanel {workspace} agentId={agent} isActive={active} isPanelFocused={focused} />
</div>
<output data-testid="requests">{JSON.stringify({ requests, maxInFlight, inFlight })}</output>
{#if captureFollowupActions}
  <output data-testid="followup-actions" hidden>{JSON.stringify(followupActions)}</output>
{/if}
