<script lang="ts">
  import { isInsideOpenedUpdateBody } from './opened-update-context';
  import { untrack, type Snippet } from 'svelte';
  import type { AgentMessage, ContentBlock } from '$shared/types';
  import ResponseGroup from './ResponseGroup.svelte';
  import type { ResponseActivity } from './response-activity';
  import {
    provideResponseActivity,
    type ResponseActivityContext,
  } from './response-activity-context';
  import { useOperationalPanel } from './operational-panel.svelte';
  import { animatedHeight } from '$lib/motion';

  let {
    responseKey,
    messages,
    wakeMessage,
    activity,
    activityBlocks,
    input,
    enabled = false,
    reasoningAsText = false,
    eventsCollapsed = false,
    isStreaming = false,
    liveMessageId,
    streamingStartedAt,
    activitySticky = true,
    hideTraceOnlyControl = false,
    showLiveToolPreview = true,
    traceContent,
    summaryContent,
    onCollapse,
    children,
  }: {
    responseKey: string;
    messages: AgentMessage[];
    wakeMessage: AgentMessage | null;
    activity: ResponseActivity;
    activityBlocks: ContentBlock[];
    input: AgentMessage | null;
    enabled?: boolean;
    reasoningAsText?: boolean;
    eventsCollapsed?: boolean;
    isStreaming?: boolean;
    liveMessageId?: string;
    streamingStartedAt?: number;
    activitySticky?: boolean;
    hideTraceOnlyControl?: boolean;
    showLiveToolPreview?: boolean;
    traceContent?: Snippet;
    summaryContent?: Snippet<[string]>;
    onCollapse?: (header: HTMLElement) => void;
    children: Snippet<[ResponseActivityContext, AgentMessage[]]>;
  } = $props();

  const panel = useOperationalPanel();
  const saved = $derived(
    panel.state<{ expanded?: boolean }>(`response:${responseKey}`, () => ({})),
  );
  // Inside an opened update card the card is the disclosure: show the work with no second one.
  const flatInUpdate = untrack(() => isInsideOpenedUpdateBody());
  let expanded = $state(untrack(() => flatInUpdate || (saved.expanded ?? false)));
  // A pending reply receives its canonical source key without remounting.
  $effect(() => {
    saved.expanded = expanded;
  });
  let contentElement: HTMLElement | undefined = $state();
  let headerElement: HTMLDivElement | undefined = $state();
  const instanceId = $props.id();
  const detailsId = `conversation-response-${instanceId}`;
  const hasActivity = $derived(
    activityBlocks.length > 0 || isStreaming || traceContent !== undefined,
  );
  const view: ResponseActivityContext = {
    get flushProse() {
      return !!summaryContent;
    },
    get enabled() {
      return enabled;
    },
    get reasoningAsText() {
      return reasoningAsText;
    },
    get expanded() {
      return expanded && !eventsCollapsed;
    },
    get answerMessageId() {
      return activity.answerMessageId;
    },
    get latestToolMessageId() {
      return showLiveToolPreview ? activity.latestToolMessageId : null;
    },
    isMessageVisible(messageId) {
      return (
        !enabled || (expanded && !eventsCollapsed) || activity.visibleMessageIds.has(messageId)
      );
    },
  };
  provideResponseActivity(view);

  // This input and these source messages span only one uninterrupted stretch of work.
  const completedDuration = $derived.by(() => {
    let start = input ? new Date(input.timestamp).getTime() : NaN;
    let duration = 0;
    let known = false;
    for (const message of messages) {
      if (message.role === 'user') {
        start = new Date(message.timestamp).getTime();
      } else if (message.role === 'assistant' && !(isStreaming && message.id === liveMessageId)) {
        const end = new Date(message.timestamp).getTime();
        const elapsed = message.metadata?.duration_ms ?? end - start;
        if (typeof elapsed === 'number' && Number.isFinite(elapsed) && elapsed >= 0) {
          duration += elapsed;
          known = true;
        }
        start = end;
      }
    }
    return known ? duration : undefined;
  });
  const activityStartedAt = $derived.by(() => {
    const firstAssistant = messages.find((message) => message.role === 'assistant');
    const firstChunk = firstAssistant?.metadata?.firstChunkTime;
    const sourceStart =
      typeof firstChunk === 'number' && Number.isFinite(firstChunk)
        ? firstChunk
        : firstAssistant
          ? new Date(firstAssistant.timestamp).getTime() -
            (typeof firstAssistant.metadata?.duration_ms === 'number'
              ? firstAssistant.metadata.duration_ms
              : 0)
          : NaN;
    const liveStart =
      streamingStartedAt === undefined ? NaN : streamingStartedAt - (completedDuration ?? 0);
    // The live session clock survives remounts and is authoritative over message
    // timestamps, which can belong to a retained or delayed source snapshot.
    if (isStreaming && Number.isFinite(liveStart)) return liveStart;
    return Number.isFinite(sourceStart) ? sourceStart : undefined;
  });

  let animateResponseChange: (() => void) | undefined;
  // Work rows fade in briefly as the Worked disclosure opens, alongside the height ease.
  let revealing = $state(false);
  let revealTimer: ReturnType<typeof setTimeout> | undefined;
  function revealWork() {
    clearTimeout(revealTimer);
    revealing = true;
    revealTimer = setTimeout(() => (revealing = false), 400);
  }
  $effect(() => () => clearTimeout(revealTimer));

  function animateBody(node: HTMLElement, active: boolean) {
    let motion: ReturnType<typeof animatedHeight>;
    let observer: ResizeObserver | undefined;
    const release = () => {
      observer?.disconnect();
      if (!motion) return;
      motion.destroy?.();
      motion = undefined;
      panel.refreshGeometry();
    };
    const animate = () => {
      if (!active) return;
      // Loading, streaming and lazy hydration keep their natural flow height.
      // Only a disclosure gesture temporarily acquires height/clip ownership.
      const initialHeight = Number.parseFloat(getComputedStyle(node).height);
      release();
      observer ??=
        typeof ResizeObserver === 'undefined'
          ? undefined
          : new ResizeObserver(() => panel.refreshGeometry());
      observer?.observe(node);
      motion = animatedHeight(node, {
        open: true,
        tier: 'slow',
        content: node.firstElementChild as HTMLElement,
        initialHeight,
        onSettled: release,
      });
    };
    animateResponseChange = animate;
    return {
      update(enabled: boolean) {
        active = enabled;
        if (!active) release();
      },
      destroy: () => {
        if (animateResponseChange === animate) animateResponseChange = undefined;
        release();
      },
    };
  }
</script>

<div data-response-activity-id={enabled ? responseKey : undefined} class="min-w-0">
  {#if enabled && hasActivity && !flatInUpdate}
    <div
      bind:this={headerElement}
      hidden={eventsCollapsed ||
        (hideTraceOnlyControl &&
          messages.length > 0 &&
          activityBlocks.length === 0 &&
          !isStreaming)}
      class={summaryContent
        ? 'pb-1'
        : wakeMessage
          ? 'bg-transparent pt-1 pb-4'
          : activitySticky && expanded
            ? 'sticky z-40 bg-linear-to-b from-background from-75% to-transparent pt-1 pb-2.5'
            : expanded
              ? 'bg-transparent pt-1 pb-2.5'
              : 'bg-transparent pt-1 pb-4'}
      style:top={wakeMessage || !activitySticky || !expanded
        ? undefined
        : 'var(--request-prompt-height, max(0px, calc(var(--chat-pinned-prompt-height, 0px) - var(--space-2))))'}
    >
      {#if wakeMessage}{@render children(view, [wakeMessage])}{/if}
      <ResponseGroup
        {summaryContent}
        name=""
        turnActivity
        wakeActivity={wakeMessage
          ? { preview: activity.wakeReplyPreviews.get(wakeMessage.id) }
          : undefined}
        {isStreaming}
        blocks={activityBlocks}
        {saved}
        {activityStartedAt}
        activityDurationMs={completedDuration}
        searchPath={`response:${responseKey}`}
        externalContent
        externalDetailsId={detailsId}
        {contentElement}
        onExpandedChange={(value) => {
          if (value && !expanded) revealWork();
          if (value !== expanded) {
            if (!value && headerElement) onCollapse?.(headerElement);
            animateResponseChange?.();
          }
          expanded = value;
        }}
      />
    </div>
  {:else if wakeMessage}
    <div hidden={eventsCollapsed}>{@render children(view, [wakeMessage])}</div>
  {/if}
  <div id={detailsId} bind:this={contentElement} use:animateBody={enabled}>
    <!-- Work rows sit one step in from the Worked label so they read as its contents. -->
    <div class="flow-root [&_[data-response-work-row]]:ps-4" class:work-reveal={revealing}>
      {#if traceContent}<div hidden={!view.expanded}>{@render traceContent()}</div>{/if}
      {@render children(view, messages)}
    </div>
  </div>
</div>

<style>
  .work-reveal :global([data-response-work-row]) {
    animation: work-reveal var(--spring-slow) var(--spring-slow-ease) both;
  }

  @keyframes work-reveal {
    from {
      opacity: 0;
      transform: translateY(-0.25rem);
    }
  }
</style>
