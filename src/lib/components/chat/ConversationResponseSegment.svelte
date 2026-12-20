<script lang="ts">
  import { isInsideOpenedUpdateBody } from './opened-update-context';
  import { untrack, type Snippet } from 'svelte';
  import type { AgentMessage, ContentBlock } from '$shared/types';
  import ResponseGroup from './ResponseGroup.svelte';
  import LiveWorkClip from './LiveWorkClip.svelte';
  import type { ResponseActivity } from './response-activity';
  import {
    provideResponseActivity,
    type ResponseActivityContext,
  } from './response-activity-context';
  import { useOperationalPanel } from './operational-panel.svelte';
  import { animatedHeight } from '$lib/motion';
  import { turnWindowDurationMs } from './turn-fold';
  import { PINNED_PROMPT_BAND_CLASS } from './user-message-surface';
  import { responseDisclosurePath } from './chat-search-disclosure';

  let {
    responseKey,
    messages,
    wakeMessage,
    activity,
    activityBlocks,
    quotedMessageIds,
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
    peek = false,
    traceContent,
    summaryContent,
    activityDetail,
    hasOmittedActivity = false,
    expandRequest = 0,
    overrideDurationMs,
    onExpandChange,
    onCollapse,
    children,
  }: {
    responseKey: string;
    messages: AgentMessage[];
    wakeMessage: AgentMessage | null;
    activity: ResponseActivity;
    activityBlocks: ContentBlock[];
    quotedMessageIds?: ReadonlySet<string>;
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
    /** Hold the work to its peek, for a host that owns the disclosure (an update row). */
    peek?: boolean;
    traceContent?: Snippet;
    summaryContent?: Snippet<[string]>;
    activityDetail?: string;
    /** Daemon folded intermediate tool-only rows into `omittedActivity` (lazy-hydrated on expand). */
    hasOmittedActivity?: boolean;
    /** Monotonic counter requesting one-shot expansion when omitted reply rows hydrate. */
    expandRequest?: number;
    /** Daemon-computed reply duration covering omitted rows. */
    overrideDurationMs?: number;
    onExpandChange?: (expanded: boolean) => void;
    onCollapse?: (header: HTMLElement) => void;
    children: Snippet<[ResponseActivityContext, AgentMessage[]]>;
  } = $props();

  const panel = useOperationalPanel();
  const disclosurePath = $derived(responseDisclosurePath(responseKey));
  const saved = $derived(
    panel.state<{
      expanded?: boolean;
      searchOwnsExpansion?: boolean;
      override?: 'automatic' | 'expanded-live' | 'expanded-completed' | 'collapsed';
    }>(disclosurePath, () => ({})),
  );
  // Inside an opened update card the card is the disclosure: show the work with no second one.
  const flatInUpdate = untrack(() => isInsideOpenedUpdateBody());
  let expanded = $state(
    untrack(() =>
      flatInUpdate
        ? true
        : saved.override === 'collapsed' && !saved.searchOwnsExpansion
          ? false
          : (saved.expanded ?? false),
    ),
  );
  let lastExpandRequest = untrack(() => expandRequest);
  $effect(() => {
    if (expandRequest > lastExpandRequest) {
      lastExpandRequest = expandRequest;
      if (!expanded) {
        expanded = true;
        saved.expanded = true;
        onExpandChange?.(true);
      }
    }
  });
  // A pending reply receives its canonical source key without remounting.
  $effect(() => {
    saved.expanded = expanded;
  });
  // Pre-expanded replies (saved disclosure or flat inside an opened update)
  // must still trigger lazy omitted-activity hydration on mount/arrival.
  $effect(() => {
    if (expanded && hasOmittedActivity) {
      onExpandChange?.(true);
    }
  });
  let contentElement: HTMLElement | undefined = $state();
  let headerElement: HTMLDivElement | undefined = $state();
  const instanceId = $props.id();
  const detailsId = `conversation-response-${instanceId}`;
  const hasActivity = $derived(
    activityBlocks.length > 0 || isStreaming || traceContent !== undefined || hasOmittedActivity,
  );
  // Collapsed live work rolls its real rows through the cylinder, as a streaming tool group does.
  // Live work is one surface: collapsed, it peeks at its newest rows; expanded, it opens in place.
  const liveSurface = $derived(
    enabled &&
      isStreaming &&
      !eventsCollapsed &&
      !flatInUpdate &&
      !wakeMessage &&
      !summaryContent &&
      activityBlocks.length > 0,
  );
  const livePreview = $derived(liveSurface && !expanded);
  const preservedExpandedIds = new Set<string>();
  const preservedAnswerIds = new Set<string>();
  $effect.pre(() => {
    const quoted = quotedMessageIds;
    const currentExpanded = (expanded || livePreview) && !eventsCollapsed;
    const currentAnswerId = activity.answerMessageId;
    if (!quoted?.size) {
      preservedExpandedIds.clear();
      preservedAnswerIds.clear();
      return;
    }
    for (const id of preservedExpandedIds) {
      if (!quoted.has(id)) preservedExpandedIds.delete(id);
    }
    for (const id of preservedAnswerIds) {
      if (!quoted.has(id)) preservedAnswerIds.delete(id);
    }
    for (const message of messages) {
      if (!quoted.has(message.id)) continue;
      if (currentExpanded) preservedExpandedIds.add(message.id);
      if (message.id === currentAnswerId) preservedAnswerIds.add(message.id);
    }
  });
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
      return (expanded || livePreview) && !eventsCollapsed;
    },
    get answerMessageId() {
      return activity.answerMessageId;
    },
    get latestToolMessageId() {
      return showLiveToolPreview ? activity.latestToolMessageId : null;
    },
    isMessageVisible(messageId) {
      return (
        !enabled ||
        ((expanded || livePreview) && !eventsCollapsed) ||
        activity.visibleMessageIds.has(messageId)
      );
    },
    isExpanded(messageId) {
      if ((expanded || livePreview) && !eventsCollapsed) return true;
      return (
        !!messageId && !!quotedMessageIds?.has(messageId) && preservedExpandedIds.has(messageId)
      );
    },
    isAnswerMessage(messageId) {
      if (messageId === activity.answerMessageId) return true;
      return !!messageId && !!quotedMessageIds?.has(messageId) && preservedAnswerIds.has(messageId);
    },
  };
  provideResponseActivity(view);

  // Work counts from the latest submitted request: the last user message in this
  // stretch, else its input.
  const requestIndex = $derived(messages.findLastIndex((message) => message.role === 'user'));
  const request = $derived(requestIndex >= 0 ? messages[requestIndex] : input);
  const requestStart = $derived.by(() => {
    const start = request ? new Date(request.timestamp).getTime() : NaN;
    return Number.isFinite(start) ? start : undefined;
  });
  // When this panel first saw the request, on the renderer's clock. Retained across
  // row remounts so the live clock does not change its start.
  const requestSeenAt = $derived(
    request ? panel.state(`request-seen:${request.id}`, () => ({ at: Date.now() })).at : undefined,
  );
  // Finished work runs from the request to the daemon's latest turn end. Rows from
  // older daemons have no turn end: they sum the request's turn windows, then the
  // gaps between its message timestamps.
  const completedDuration = $derived.by(() => {
    const completed = messages
      .slice(requestIndex + 1)
      .filter(
        (message) => message.role === 'assistant' && !(isStreaming && message.id === liveMessageId),
      );
    const lastTurnEnd = Math.max(
      ...completed
        .map((message) => Date.parse(message.metadata?.turnEndedAt ?? ''))
        .filter(Number.isFinite),
    );
    if (requestStart !== undefined && Number.isFinite(lastTurnEnd))
      return Math.max(0, lastTurnEnd - requestStart);
    const windows = new Map<string, number>();
    for (const message of completed) {
      const window = turnWindowDurationMs(message.metadata);
      if (window !== undefined)
        windows.set(`${message.metadata?.turnStartedAt}|${message.metadata?.turnEndedAt}`, window);
    }
    if (windows.size > 0) return [...windows.values()].reduce((sum, window) => sum + window, 0);
    let start = requestStart ?? NaN;
    let duration = 0;
    let known = false;
    for (const message of completed) {
      const end = new Date(message.timestamp).getTime();
      const elapsed = message.metadata?.duration_ms ?? end - start;
      if (typeof elapsed === 'number' && Number.isFinite(elapsed) && elapsed >= 0) {
        duration += elapsed;
        known = true;
      }
      start = end;
    }
    return known ? duration : undefined;
  });
  const activityStartedAt = $derived.by(() => {
    // A daemon clock ahead of the renderer's stamps the request in the renderer's
    // future: the live clock then counts from when the renderer first saw it.
    // The session clock starts when the renderer first sees the stream (view load
    // for a turn already running), so it is only a fallback.
    if (requestStart !== undefined)
      return isStreaming && requestSeenAt !== undefined
        ? Math.min(requestStart, requestSeenAt)
        : requestStart;
    const liveStart =
      streamingStartedAt === undefined ? NaN : streamingStartedAt - (completedDuration ?? 0);
    if (isStreaming && Number.isFinite(liveStart)) return liveStart;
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

{#snippet workRows()}
  <!-- Shown work hangs from a guide one step in from the Worked label, as a tool group's rows do. -->
  <div
    class="flow-root"
    class:work-surface={view.expanded}
    class:flush-prose={view.flushProse}
    class:marked={!!activityDetail && isStreaming}
    class:work-reveal={revealing}
  >
    <!-- An opened update's own input is its content: it keeps the body edge, not the work guide. -->
    {#if traceContent}<div
        hidden={!view.expanded}
        data-response-trace={flatInUpdate ? 'update' : ''}
        class:update-input={flatInUpdate}
      >
        {@render traceContent()}
      </div>{/if}
    {@render children(view, messages)}
  </div>
{/snippet}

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
            ? `sticky z-40 pt-1 pb-2.5 ${PINNED_PROMPT_BAND_CLASS}`
            : expanded || livePreview
              ? 'bg-transparent pt-1 pb-2.5'
              : 'bg-transparent pt-1 pb-4'}
      style:top={wakeMessage || !activitySticky || !expanded
        ? undefined
        : 'max(0px, calc(var(--chat-pinned-prompt-height, 0px) - var(--space-2)))'}
    >
      {#if wakeMessage}{@render children(view, [wakeMessage])}{/if}
      <ResponseGroup
        {summaryContent}
        {activityDetail}
        name=""
        turnActivity
        wakeActivity={wakeMessage
          ? { preview: activity.wakeReplyPreviews.get(wakeMessage.id) }
          : undefined}
        {isStreaming}
        blocks={activityBlocks}
        {saved}
        {expandRequest}
        {activityStartedAt}
        activityDurationMs={overrideDurationMs ?? completedDuration}
        searchPath={disclosurePath}
        externalContent
        externalDetailsId={detailsId}
        {contentElement}
        onExpandedChange={(value) => {
          // Live work is already on screen as the peek; its clip eases open instead.
          if (value && !expanded && !liveSurface) revealWork();
          if (value !== expanded) {
            if (!value && headerElement) onCollapse?.(headerElement);
            if (!liveSurface) animateResponseChange?.();
          }
          expanded = value;
          onExpandChange?.(value);
        }}
      />
    </div>
  {:else if wakeMessage}
    <div hidden={eventsCollapsed}>{@render children(view, [wakeMessage])}</div>
  {/if}
  <div id={detailsId} bind:this={contentElement} use:animateBody={enabled}>
    <LiveWorkClip clipped={peek || livePreview} onSettled={() => panel.refreshGeometry()}>
      {@render workRows()}
    </LiveWorkClip>
  </div>
</div>

<style>
  /*
   * Shown work hangs from a guide at the operational icon center and clears it as a
   * group's child rows do. Whole work messages hang (notes, footers, groups); in the
   * answer's message only its work rows do, so the answer keeps the prose edge.
   */
  .work-surface
    > :global(:is([data-message-id]:not([data-response-answer-message]), [data-response-trace=''])),
  .work-surface > :global([data-response-answer-message] [data-response-work-row]) {
    position: relative;
    padding-inline-start: 1.625rem;
    color: hsl(var(--muted-foreground));
  }

  .work-surface
    > :global(
      :is([data-message-id]:not([data-response-answer-message]), [data-response-trace=''])::before
    ),
  .work-surface > :global([data-response-answer-message] [data-response-work-row]::before) {
    position: absolute;
    inset-block: 0;
    left: calc(0.75rem + 0.625rem);
    width: 1px;
    background: hsl(var(--border));
    content: '';
    pointer-events: none;
    transform: translateX(-50%);
  }

  /* Flush prose (an update's reply) still clears the guide, as inset prose does elsewhere. */
  .work-surface.flush-prose
    > :global(
      [data-message-id]:not([data-response-answer-message])
        [data-response-work-row][data-message-content-block='text']
    ) {
    padding-inline-start: 0.75rem;
  }

  /* In the answer's message the text row itself hangs, so its inset adds to the hang. */
  .work-surface.flush-prose
    > :global(
      [data-response-answer-message] [data-response-work-row][data-message-content-block='text']
    ) {
    padding-inline-start: calc(1.625rem + 0.75rem);
  }

  /*
   * A Working row led by its live mark sets two columns: the guide sits under the
   * mark's center and hung prose starts at the row's label.
   */
  .work-surface.marked
    > :global(:is([data-message-id]:not([data-response-answer-message]), [data-response-trace=''])),
  .work-surface.marked > :global([data-response-answer-message] [data-response-work-row]) {
    padding-inline-start: 1.25rem;
  }

  .work-surface.marked
    > :global(
      :is([data-message-id]:not([data-response-answer-message]), [data-response-trace=''])::before
    ),
  .work-surface.marked > :global([data-response-answer-message] [data-response-work-row]::before) {
    left: calc(0.75rem + 0.375rem);
  }

  /* The surface's guide is the only one: groups inside the work draw none of their own. */
  .work-surface :global([data-operational-expanded-guide]) {
    display: none;
  }

  /* Hanging work shares one muted tone, prose included, streaming or settled. */
  .work-surface
    > :global(
      :is([data-message-id]:not([data-response-answer-message]), [data-response-trace=''])
        :is(.markdown-viewer, .markdown-content, .streaming-text)
    ),
  .work-surface
    > :global(
      [data-response-answer-message]
        [data-response-work-row]
        :is(.markdown-viewer, .markdown-content, .streaming-text)
    ) {
    color: hsl(var(--muted-foreground));
  }

  /* The update's input sits one block gap above its reply, as markdown blocks do. */
  .update-input:not(:last-child) {
    margin-bottom: 0.75rem;
  }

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
