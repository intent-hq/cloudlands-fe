<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';
  interface Props {
    live?: boolean;
    phase?: 'opening' | 'next' | 'complete';
    raw?: boolean;
    width?: number;
    theme?: 'light' | 'dark';
    events?: boolean;
    taskEvents?: boolean;
    continuations?: boolean;
    workDurationMs?: number;
    workToolCount?: number;
    workLive?: boolean;
    workInterrupted?: boolean;
    workExpanded?: boolean;
    notificationPhase?: 'pending' | 'working';
    olderUpdates?: boolean;
    coalescedUpdates?: boolean;
    updatesExpanded?: boolean;
    interruptedRequest?: boolean;
  }
  export const preview = definePreview<Props>({
    id: 'condensed-transcript',
    title: 'Condensed transcript',
    defaultState: 'completed',
    states: {
      completed: { props: {} },
      live: { props: { live: true } },
      'next-step': { props: { live: true, phase: 'next' } },
      'full-transcript': { props: { raw: true } },
      'narrow-dark': { props: { width: 300, theme: 'dark' } },
      events: { props: { events: true } },
      'task-updates': { props: { taskEvents: true } },
      'events-full-transcript': { props: { events: true, raw: true } },
      'one-response': { props: { continuations: true } },
      'one-response-full': { props: { continuations: true, raw: true } },
      'quick-work': { props: { workDurationMs: 8_000, workToolCount: 2 } },
      'one-minute-work': { props: { workDurationMs: 60_000, workToolCount: 4 } },
      'three-minute-work': { props: { workDurationMs: 180_000, workToolCount: 6 } },
      'expanded-work': {
        props: { workDurationMs: 600_000, workToolCount: 18, workExpanded: true },
      },
      'longer-work': { props: { workDurationMs: 600_000, workToolCount: 18 } },
      'reasoning-only-work': { props: { workDurationMs: 30_000, workToolCount: 0 } },
      'working-work': { props: { workDurationMs: 125_000, workToolCount: 4, workLive: true } },
      'working-reasoning': { props: { workDurationMs: 125_000, workToolCount: 0, workLive: true } },
      'interrupted-work': {
        props: { workDurationMs: 56_000, workToolCount: 4, workInterrupted: true },
      },
      'streaming-notification': { props: { notificationPhase: 'working' } },
      'pending-notification': { props: { notificationPhase: 'pending' } },
      'grouped-script-expanded': { props: { coalescedUpdates: true, updatesExpanded: true } },
      'interrupted-request': { props: { interruptedRequest: true, updatesExpanded: true } },
      'coalesced-updates': { props: { coalescedUpdates: true } },
      'older-updates': { props: { olderUpdates: true } },
    },
  });
</script>

<script lang="ts">
  import { onDestroy } from 'svelte';
  import { appClient } from '$lib/client';
  import { store } from '$store/renderer/store';
  import { selectAgentQueueMessages } from '$store/renderer/slices/agent-queue/agent-queue-selectors';
  import CondensedTranscriptHost from './__tests__/CondensedTranscriptHost.svelte';
  import ChatPanelOperationalGeometryHost from './__tests__/ChatPanelOperationalGeometryHost.svelte';
  import {
    condensedEventHistory,
    condensedEventQueue,
    condensedResponseHistory,
    taskEventHistory,
    createCompletedWorkHistory,
    createLiveWorkHistory,
    createInterruptedWorkHistory,
    createNotificationWorkHistory,
    createOlderUpdateHistory,
    createCoalescedUpdateHistory,
  } from './condensed-transcript.preview-fixtures';
  let {
    events = false,
    taskEvents = false,
    continuations = false,
    workDurationMs,
    workToolCount = 4,
    workLive = false,
    workInterrupted = false,
    workExpanded = false,
    notificationPhase,
    olderUpdates = false,
    coalescedUpdates = false,
    updatesExpanded = false,
    interruptedRequest = false,
    ...props
  }: Props = $props();
  let previewWidth = $state(560);
  function expandWork(node: HTMLElement) {
    if (!workExpanded && !updatesExpanded) return;
    const expand = () => {
      if (updatesExpanded) {
        const trigger = node.querySelector<HTMLButtonElement>(
          '[data-testid="request-background-toggle"]',
        );
        if (!trigger) return false;
        if (trigger.getAttribute('aria-expanded') !== 'true') trigger.click();
        return true;
      }
      const trigger = node.querySelector<HTMLButtonElement>(
        '[data-testid="response-group-disclosure"]',
      );
      if (!trigger) return false;
      if (trigger.getAttribute('aria-expanded') !== 'true') trigger.click();
      return true;
    };
    if (expand()) return;
    const observer = new MutationObserver(() => {
      if (expand()) observer.disconnect();
    });
    observer.observe(node, { childList: true, subtree: true });
    return { destroy: () => observer.disconnect() };
  }
  const notificationHistory = $derived(
    interruptedRequest
      ? [
          {
            id: 'ownership-human',
            role: 'user' as const,
            timestamp: '2026-11-06T12:00:00Z',
            contentBlocks: [{ type: 'text' as const, text: 'These are not my real workspaces.' }],
          },
          {
            id: 'ownership-hook',
            role: 'user' as const,
            timestamp: '2026-11-06T12:00:01Z',
            metadata: { type: 'hook_wake', hookId: 'ownership-check', hookName: 'Workspace check' },
            contentBlocks: [{ type: 'text' as const, text: 'Check finished.' }],
          },
          {
            id: 'ownership-agent',
            role: 'user' as const,
            timestamp: '2026-11-06T12:00:02Z',
            metadata: {
              type: 'agent_message',
              fromAgentId: 'ownership-helper',
              fromAgentName: 'Workspace helper',
            },
            contentBlocks: [{ type: 'text' as const, text: 'Workspace report.' }],
          },
          {
            id: 'ownership-answer',
            role: 'assistant' as const,
            timestamp: '2026-11-06T12:00:03Z',
            contentBlocks: [{ type: 'text' as const, text: 'Your real workspaces are open now.' }],
          },
        ]
      : coalescedUpdates
        ? createCoalescedUpdateHistory()
        : olderUpdates
          ? createOlderUpdateHistory()
          : notificationPhase
            ? createNotificationWorkHistory(notificationPhase === 'pending')
            : undefined,
  );
  const workHistory = $derived(
    workDurationMs === undefined
      ? undefined
      : workInterrupted
        ? createInterruptedWorkHistory(workDurationMs, workToolCount)
        : workLive
          ? createLiveWorkHistory(workToolCount)
          : createCompletedWorkHistory(workDurationMs, workToolCount),
  );
  const previousGetQueue = appClient.agents.getQueue;
  appClient.agents.getQueue = async (agentId, workspaceId) =>
    agentId === 'chat-panel-operational-agent'
      ? selectAgentQueueMessages.select(store.state, agentId, workspaceId)
      : previousGetQueue.call(appClient.agents, agentId, workspaceId);
  onDestroy(() => {
    appClient.agents.getQueue = previousGetQueue;
  });
</script>

{#if events || taskEvents || continuations || workHistory || notificationHistory}
  <div use:expandWork bind:clientWidth={previewWidth} class="w-full min-w-0 max-w-full">
    <ChatPanelOperationalGeometryHost
      width={props.width ?? previewWidth}
      height={740}
      transcriptReady
      initializeStore={false}
      fullTranscript={props.raw ?? false}
      liveMessages={notificationHistory ?? (workLive ? workHistory : undefined)}
      liveStreaming={olderUpdates || coalescedUpdates || interruptedRequest
        ? false
        : workLive || notificationHistory
          ? true
          : undefined}
      cardSeamMessages={notificationHistory ??
        (taskEvents
          ? taskEventHistory
          : (workHistory ?? (continuations ? condensedResponseHistory : condensedEventHistory)))}
      queueMessages={taskEvents || continuations || workHistory || notificationHistory
        ? []
        : condensedEventQueue}
    />
  </div>
{:else}
  <CondensedTranscriptHost {...props} initializeStore={false} />
{/if}
