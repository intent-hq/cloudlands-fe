<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';
  interface Props {
    raw?: boolean;
    /** Full transcript with tool runs grouped, as main's classic view. */
    groupToolRuns?: boolean;
    /** Live work stops on its in-flight tool call. */
    workEndsInTool?: boolean;
    /** Live work arrives as several provider messages. */
    workSplit?: boolean;
    width?: number;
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
    /** A long update list to scroll. */
    manyUpdates?: boolean;
    /** An earlier update's closing answer surfaces while a newer update streams. */
    surfacedStreaming?: boolean;
    /** A group with exactly one update. */
    singleUpdate?: boolean;
    /** Two agents' reports interleaved, or one of every update kind. */
    mixedUpdates?: 'senders' | 'kinds';
    updatesExpanded?: boolean;
    /** Open the update list without opening an update. */
    updatesListOpen?: boolean;
    interruptedRequest?: boolean;
    /** A delegated agent: the parent's brief starts the transcript. */
    delegated?: boolean;
    /** A child agent's markdown report arrives as an update; the reply may still stream. */
    agentReport?: boolean | 'streaming';
    /** Scroll this far above the live end so transcript text passes under the watch tray. */
    scrolledBack?: number;
    /** Scroll this far down from the top instead. */
    scrolledDown?: number;
    /** Scroll an opened update's header this far past the top. */
    scrolledIntoUpdate?: number;
    height?: number;
    /** The reader's own prompt runs long, with paragraphs and a list. */
    longPrompt?: boolean;
    /** Open the clamped prompts. */
    promptsOpen?: boolean;
  }
  export const preview = definePreview<Props>({
    id: 'condensed-transcript',
    title: 'Condensed transcript',
    defaultState: 'three-minute-work',
    states: {
      'full-transcript': { props: { workDurationMs: 180_000, workToolCount: 6, raw: true } },
      narrow: { props: { workDurationMs: 180_000, workToolCount: 6, width: 300 } },
      events: { props: {} },
      'events-scrolled': { props: { scrolledBack: 48, height: 420 } },
      'task-updates': { props: { taskEvents: true } },
      'events-full-transcript': { props: { raw: true } },
      'one-response': { props: { continuations: true } },
      'one-response-full': { props: { continuations: true, raw: true } },
      'quick-work': { props: { workDurationMs: 8_000, workToolCount: 2 } },
      'one-minute-work': { props: { workDurationMs: 60_000, workToolCount: 4 } },
      'three-minute-work': { props: { workDurationMs: 180_000, workToolCount: 6 } },
      'expanded-work-pinned': {
        props: {
          workDurationMs: 600_000,
          workToolCount: 18,
          workExpanded: true,
          scrolledDown: 320,
          height: 640,
        },
      },
      'long-prompt': { props: { workDurationMs: 180_000, workToolCount: 6, longPrompt: true } },
      'long-prompt-open': {
        props: { workDurationMs: 180_000, workToolCount: 6, longPrompt: true, promptsOpen: true },
      },
      'expanded-work': {
        props: { workDurationMs: 600_000, workToolCount: 18, workExpanded: true },
      },
      'longer-work': { props: { workDurationMs: 600_000, workToolCount: 18 } },
      'reasoning-only-work': { props: { workDurationMs: 30_000, workToolCount: 0 } },
      'working-work': { props: { workDurationMs: 125_000, workToolCount: 4, workLive: true } },
      'working-work-classic': {
        props: {
          workDurationMs: 125_000,
          workToolCount: 4,
          workLive: true,
          workEndsInTool: true,
          raw: true,
          groupToolRuns: true,
        },
      },
      'working-work-split': {
        props: { workDurationMs: 125_000, workToolCount: 4, workLive: true, workSplit: true },
      },
      'working-work-split-open': {
        props: {
          workDurationMs: 125_000,
          workToolCount: 4,
          workLive: true,
          workSplit: true,
          workExpanded: true,
        },
      },
      'working-work-open': {
        props: { workDurationMs: 125_000, workToolCount: 4, workLive: true, workExpanded: true },
      },
      'working-work-tool': {
        props: { workDurationMs: 125_000, workToolCount: 4, workLive: true, workEndsInTool: true },
      },
      'streaming-notification-tool': {
        props: { notificationPhase: 'working', workEndsInTool: true },
      },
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
      'many-updates-open': { props: { manyUpdates: true, updatesListOpen: true } },
      'surfaced-streaming': { props: { surfacedStreaming: true } },
      'single-update': { props: { singleUpdate: true } },
      'single-update-open': { props: { singleUpdate: true, updatesListOpen: true } },
      'mixed-senders': { props: { mixedUpdates: 'senders' } },
      'mixed-senders-open': { props: { mixedUpdates: 'senders', updatesListOpen: true } },
      'update-kinds-open': { props: { mixedUpdates: 'kinds', updatesListOpen: true } },
      'coalesced-updates-open': { props: { coalescedUpdates: true, updatesListOpen: true } },
      'older-updates-open': { props: { olderUpdates: true, updatesListOpen: true } },
      'streaming-notification-open': {
        props: { notificationPhase: 'working', updatesListOpen: true },
      },
      'delegated-request': { props: { delegated: true } },
      'delegated-brief': { props: { delegated: true, scrolledDown: 0 } },
      'delegated-brief-open': { props: { delegated: true, scrolledDown: 0, promptsOpen: true } },
      'delegated-request-pinned': { props: { delegated: true, scrolledDown: 480 } },
      'delegated-request-update': {
        props: { delegated: true, updatesExpanded: true, scrolledIntoUpdate: 120 },
      },
      'delegated-request-full': { props: { delegated: true, raw: true } },
      'agent-report': { props: { agentReport: true } },
      'agent-report-open': { props: { agentReport: true, updatesExpanded: true, height: 1240 } },
      'agent-report-streaming': { props: { agentReport: 'streaming', updatesListOpen: true } },
      'agent-report-streaming-open': {
        props: { agentReport: 'streaming', updatesExpanded: true, height: 1240 },
      },
      'pending-notification-open': {
        props: { notificationPhase: 'pending', updatesListOpen: true },
      },
    },
  });
</script>

<script lang="ts">
  import { onDestroy } from 'svelte';
  import { appClient } from '$lib/client';
  import { store } from '$store/renderer/store';
  import { selectAgentQueueMessages } from '$store/renderer/slices/agent-queue/agent-queue-selectors';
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
    createSurfacedStreamingHistory,
    createSingleUpdateHistory,
    createManyUpdatesHistory,
    createDelegatedRequestHistory,
    delegatedParentAgentId,
    withLongPrompt,
  } from './condensed-transcript.preview-fixtures';
  import { createAgentReportHistory } from './condensed-agent-report.preview-fixtures';
  import {
    createMixedSenderUpdateHistory,
    createUpdateKindsHistory,
  } from './update-group-readability.preview-fixtures';
  let {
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
    manyUpdates = false,
    surfacedStreaming = false,
    singleUpdate = false,
    mixedUpdates,
    updatesExpanded = false,
    updatesListOpen = false,
    interruptedRequest = false,
    delegated = false,
    agentReport = false,
    raw = false,
    groupToolRuns = false,
    workEndsInTool = false,
    workSplit = false,
    width,
    scrolledBack,
    scrolledDown,
    scrolledIntoUpdate,
    height = 740,
    longPrompt = false,
    promptsOpen = false,
  }: Props = $props();
  function openPrompts(node: HTMLElement) {
    if (!promptsOpen) return;
    const open = () => {
      const toggles = node.querySelectorAll<HTMLButtonElement>(
        '[data-testid="message-clamp-toggle"][aria-expanded="false"]',
      );
      toggles.forEach((toggle) => toggle.click());
      return toggles.length > 0;
    };
    if (open()) return;
    const observer = new MutationObserver(() => {
      if (open()) observer.disconnect();
    });
    observer.observe(node, { childList: true, subtree: true });
    return { destroy: () => observer.disconnect() };
  }
  function scrollBack(node: HTMLElement) {
    const offset = scrolledBack;
    const down = scrolledDown;
    const intoUpdate = scrolledIntoUpdate;
    if (!offset && down === undefined && intoUpdate === undefined) return;
    let frames = 0;
    let handle = requestAnimationFrame(function settle() {
      const viewport = node.querySelector<HTMLElement>(
        '[data-testid="chat-transcript-scroll-viewport"]',
      );
      // Hold the offset while the transcript finishes hydrating and anchoring to its end.
      const waiting =
        intoUpdate !== undefined &&
        !node.querySelector('[data-testid="request-background-toggle"][aria-expanded="true"]');
      if (viewport && !waiting && viewport.scrollHeight > viewport.clientHeight) {
        const opened = viewport.querySelector<HTMLElement>(
          '[data-testid="request-background-toggle"][aria-expanded="true"]',
        );
        // The header sticks, so measure its item, which scrolls with the transcript.
        const item = opened?.closest('header')?.parentElement;
        const target =
          intoUpdate !== undefined && item
            ? viewport.scrollTop +
              item.getBoundingClientRect().top -
              viewport.getBoundingClientRect().top +
              intoUpdate
            : (down ?? viewport.scrollHeight - viewport.clientHeight - (offset ?? 0));
        if (Math.abs(viewport.scrollTop - target) > 1) {
          // An upward wheel detaches the transcript from its live end, as a reader would.
          viewport.dispatchEvent(
            new WheelEvent('wheel', { deltaY: -(offset ?? 100), bubbles: true }),
          );
          viewport.scrollTop = target;
        }
        frames++;
      }
      if (frames < (intoUpdate === undefined ? 30 : 90)) handle = requestAnimationFrame(settle);
    });
    return { destroy: () => cancelAnimationFrame(handle) };
  }
  let previewWidth = $state(560);
  function expandWork(node: HTMLElement) {
    if (!workExpanded && !updatesExpanded && !updatesListOpen) return;
    const expand = () => {
      if (updatesExpanded || updatesListOpen) {
        const list = node.querySelector<HTMLButtonElement>(
          '[data-testid="request-background-more-toggle"]',
        );
        if (!list) return false;
        if (list.getAttribute('aria-expanded') !== 'true') list.click();
        if (updatesListOpen) return true;
        // The newest update opens, as a reader reaching for the latest result would.
        const trigger = [
          ...node.querySelectorAll<HTMLButtonElement>('[data-testid="request-background-toggle"]'),
        ].at(-1);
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
      : agentReport
        ? createAgentReportHistory(agentReport === 'streaming' ? 'streaming' : 'settled')
        : mixedUpdates
          ? mixedUpdates === 'senders'
            ? createMixedSenderUpdateHistory()
            : createUpdateKindsHistory()
          : delegated
            ? createDelegatedRequestHistory()
            : surfacedStreaming
              ? createSurfacedStreamingHistory()
              : singleUpdate
                ? createSingleUpdateHistory()
                : manyUpdates
                  ? createManyUpdatesHistory()
                  : coalescedUpdates
                    ? createCoalescedUpdateHistory()
                    : olderUpdates
                      ? createOlderUpdateHistory()
                      : notificationPhase
                        ? createNotificationWorkHistory(
                            notificationPhase === 'pending',
                            workEndsInTool,
                          )
                        : undefined,
  );
  const workHistory = $derived(
    workDurationMs === undefined
      ? undefined
      : workInterrupted
        ? createInterruptedWorkHistory(workDurationMs, workToolCount)
        : workLive
          ? createLiveWorkHistory(workToolCount, workEndsInTool, workSplit)
          : longPrompt
            ? withLongPrompt(createCompletedWorkHistory(workDurationMs, workToolCount))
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

<div
  use:expandWork
  use:openPrompts
  use:scrollBack
  bind:clientWidth={previewWidth}
  class="w-full min-w-0 max-w-full"
>
  <ChatPanelOperationalGeometryHost
    width={width ?? previewWidth}
    parentAgentId={delegated ? delegatedParentAgentId : undefined}
    {height}
    transcriptReady
    initializeStore={false}
    fullTranscript={raw}
    collapseToolRuns={groupToolRuns}
    liveMessages={notificationHistory ?? (workLive ? workHistory : undefined)}
    liveStreaming={olderUpdates ||
    coalescedUpdates ||
    manyUpdates ||
    singleUpdate ||
    !!mixedUpdates ||
    interruptedRequest ||
    delegated ||
    agentReport === true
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
