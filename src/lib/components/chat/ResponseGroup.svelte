<!--
  ResponseGroup.svelte

  A collapsible group UI component that renders named sections in agent responses.
  Shows a sleek, minimal trigger row with summary stats (tool calls, text, agents)
  and tool category icons when collapsed.
  Auto-expands while streaming and auto-collapses when done, with user toggle override.
-->
<script lang="ts">
  import Fa from 'svelte-fa';
  import type { Snippet } from 'svelte';
  import { onDestroy, untrack } from 'svelte';
  import type { ImmediateMotionConfig as TransitionConfig, SpringTierName } from '$lib/motion';
  import type { ContentBlock } from '$shared/types';
  import { getContentBlockText } from '$shared/utils/content-block-helpers';
  import { m } from '$shared/paraglide/messages.js';
  import CylinderScroller from './CylinderScroller.svelte';
  import InlineMarkdownSnippet from './InlineMarkdownSnippet.svelte';
  import { getResponseGroupPreviewBlock } from './response-group-blocks';
  import { faArrowsInLineVertical, faArrowsOutLineVertical } from '$lib/icons/phosphor-icons';
  import {
    OPERATIONAL_GROUP_CONTENT_CLASS,
    REQUEST_OPERATIONAL_GUTTER_CLASS,
    CHAT_OPERATIONAL_ICON_CLASS,
    getOperationalGroupContentSpacingClass,
    OPERATIONAL_PRIMARY_CLASS,
    OPERATIONAL_SECONDARY_CLASS,
  } from './operational-disclosure-row';
  import ChatOperationalRow from './ChatOperationalRow.svelte';
  import WorkActivitySummary from './WorkActivitySummary.svelte';
  import { safeDisclosureTransition } from './disclosure-motion';
  import { groupDisclosureId } from './chat-search-disclosure';
  import { formatSalientDuration, formatInteger } from '$lib/i18n/format';
  import type { CollapsedRunCounts } from '$lib/utils/messageParser';
  import { IntentMarkLoader } from '$lib/components/ui/indicators';

  interface Props {
    summaryContent?: Snippet<[string]>;
    /** Names what live work answers, after its elapsed time (a running update's sender). */
    activityDetail?: string;
    headerAdmitted?: boolean;
    headerHeight?: number;
    saved?: {
      expanded?: boolean;
      searchOwnsExpansion?: boolean;
      override?: 'automatic' | 'expanded-live' | 'expanded-completed' | 'collapsed';
      activityStartedAt?: number;
      activityDurationMs?: number;
    };
    name: string;
    isStreaming?: boolean;
    isTerminal?: boolean;
    /** True when the owning message is the conversation's final assistant message. */
    isLastConversationMessage?: boolean;
    children?: Snippet;
    /** Share this disclosure with source messages rendered by the response owner. */
    externalContent?: boolean;
    externalDetailsId?: string;
    contentElement?: HTMLElement;
    onExpandedChange?: (expanded: boolean) => void;
    blocks?: ContentBlock[];
    reasoningPhase?: boolean;
    /** Counts for a collapsed run of tool calls and thinking steps; replaces the name. */
    collapsedRun?: CollapsedRunCounts;
    turnActivity?: boolean;
    wakeActivity?: { preview?: string };
    activityStartedAt?: number;
    activityDurationMs?: number;
    forceExpanded?: boolean;
    /** Monotonic counter; incrementing requests one-shot expansion even after a manual collapse. */
    expandRequest?: number;
    adjacentOperationalRow?: boolean;
    searchPath?: string;
    class?: string;
  }

  let {
    summaryContent,
    activityDetail = '',
    headerAdmitted = true,
    headerHeight = 28,
    saved,
    name,
    isStreaming = false,
    isTerminal: isTerminalProp = false,
    isLastConversationMessage = false,
    children,
    externalContent = false,
    externalDetailsId,
    contentElement,
    onExpandedChange,
    blocks,
    reasoningPhase = false,
    collapsedRun,
    turnActivity = false,
    wakeActivity,
    activityStartedAt,
    activityDurationMs,
    forceExpanded = false,
    expandRequest = 0,
    adjacentOperationalRow = false,
    searchPath,
    class: className = '',
  }: Props = $props();

  const hasPreview = $derived((blocks?.length ?? 0) > 0);
  const ordinaryWork = $derived(turnActivity && !wakeActivity);
  // A collapsed tool run is a summary by design: it never auto-expands as the
  // final group of a message.
  const isTerminal = $derived(isTerminalProp && !collapsedRun && !turnActivity);
  // svelte-ignore state_referenced_locally -- intentional initial seed; the streaming-edge effect below manages transitions.
  let isExpanded = $state(
    (saved?.override === 'collapsed' && !saved?.searchOwnsExpansion
      ? false
      : forceExpanded || saved?.expanded) ??
      (!turnActivity &&
        ((isStreaming && !hasPreview) ||
          (!isStreaming && isTerminal && isLastConversationMessage))),
  );
  let isClosing = $state(false);
  let isInitialized = false;
  // svelte-ignore state_referenced_locally -- retain the initial disclosure choice.
  let desiredExpanded = isExpanded;
  let prevStreaming = false;
  let prevTerminal = false;
  let collapseTimer: ReturnType<typeof setTimeout> | null = null;
  let now = $state(Date.now());
  let observedLive = false;
  const activityClock = untrack(() => {
    const startedAt = saved?.activityStartedAt ?? Date.now();
    if (saved && turnActivity) saved.activityStartedAt = startedAt;
    return { startedAt, durationMs: saved?.activityDurationMs };
  });
  let finalElapsed = $state<number | undefined>(activityClock.durationMs);
  const fallbackStartedAt = activityClock.startedAt;
  const startedAt = $derived(
    typeof activityStartedAt === 'number' && Number.isFinite(activityStartedAt)
      ? activityStartedAt
      : fallbackStartedAt,
  );
  $effect(() => {
    if (!turnActivity) return;
    if (!isStreaming) {
      if (observedLive) {
        finalElapsed = Math.max(0, Date.now() - startedAt);
        if (saved) saved.activityDurationMs = finalElapsed;
      }
      return;
    }
    observedLive = true;
    now = Date.now();
    const interval = setInterval(() => {
      now = Date.now();
    }, 1000);
    return () => clearInterval(interval);
  });
  const elapsed = $derived(
    isStreaming
      ? Math.max(0, now - startedAt)
      : typeof activityDurationMs === 'number' && Number.isFinite(activityDurationMs)
        ? Math.max(0, activityDurationMs)
        : finalElapsed,
  );
  const elapsedLabel = $derived(
    elapsed === undefined ? '' : formatSalientDuration(elapsed, { rounding: 'nearest' }),
  );
  const workedLabel = $derived(typeof elapsed === 'number' && elapsed >= 1000 ? elapsedLabel : '');
  let contentEl: HTMLElement | undefined = $state();
  // An outro can be reversed after the other branch replaces its row window.
  // A fresh identity prevents Svelte from reviving a retired child attachment.
  const childLifetime = $derived({ expanded: isExpanded });
  let triggerEl: HTMLButtonElement | null = $state(null);
  const instanceId = $props.id();
  const detailsId = $derived(externalDetailsId ?? `response-group-details-${instanceId}`);
  const wakePreviewId = `${instanceId}-wake-preview`;
  // svelte-ignore state_referenced_locally -- search ownership survives disposable row mounts.
  let searchOwnsExpansion = saved?.searchOwnsExpansion ?? false;
  // svelte-ignore state_referenced_locally -- retained state seeds this disposable group.
  let disclosureOverride: 'automatic' | 'expanded-live' | 'expanded-completed' | 'collapsed' =
    saved?.override ?? 'automatic';

  function setExpanded(nextExpanded: boolean) {
    desiredExpanded = nextExpanded;
    if (saved) {
      saved.expanded = nextExpanded;
      saved.searchOwnsExpansion = searchOwnsExpansion;
      saved.override = disclosureOverride;
    }
    if (!nextExpanded && (contentElement ?? contentEl)?.contains(document.activeElement)) {
      triggerEl?.focus({ preventScroll: true });
    }
    onExpandedChange?.(nextExpanded);
    if (nextExpanded) {
      isClosing = false;
      isExpanded = true;
      return;
    }

    if (!isExpanded) return;
    isClosing = true;
  }

  // Two-phase collapse: `isClosing` renders first so the details body is
  // inert and hidden from assistive tech before its outro starts, then this
  // effect flips `isExpanded` in the following batch. A synchronous flush
  // would do the same ordering, but `setExpanded` also runs from the
  // streaming-edge effect below, and a `flushSync` inside an effect body
  // nulls the outer batch mid-traversal (sveltejs/svelte#18546).
  $effect(() => {
    if (isClosing) isExpanded = false;
  });

  function clearCollapseTimer() {
    if (!collapseTimer) return;
    clearTimeout(collapseTimer);
    collapseTimer = null;
  }

  function scheduleCollapse() {
    clearCollapseTimer();
    if (disclosureOverride === 'collapsed' || !desiredExpanded) return;
    collapseTimer = setTimeout(() => {
      setExpanded(false);
      collapseTimer = null;
    }, 800);
  }

  // svelte-ignore state_referenced_locally -- same-policy remounts retain the reader's choice.
  let previousForceExpanded = forceExpanded;
  // svelte-ignore state_referenced_locally -- one-shot requests only fire on increments after mount.
  let previousExpandRequest = expandRequest;

  $effect(() => {
    const currentlyStreaming = isStreaming;
    const currentlyTerminal = isTerminal;
    const currentlyHasPreview = hasPreview;
    const requestedExpansion =
      (forceExpanded && !previousForceExpanded) || expandRequest > previousExpandRequest;
    previousForceExpanded = forceExpanded;
    previousExpandRequest = expandRequest;
    if (requestedExpansion) {
      clearCollapseTimer();
      searchOwnsExpansion = false;
      disclosureOverride = 'automatic';
      setExpanded(true);
    }
    if (forceExpanded) {
      if (!searchOwnsExpansion && disclosureOverride !== 'collapsed') setExpanded(true);
      return;
    }
    if (turnActivity) return;
    if (!isInitialized) {
      isInitialized = true;
      desiredExpanded = isExpanded;
      prevStreaming = currentlyStreaming;
      prevTerminal = currentlyTerminal;
      if (searchOwnsExpansion) return;
      if (currentlyStreaming && currentlyHasPreview && disclosureOverride === 'automatic') {
        setExpanded(false);
      } else if (!currentlyStreaming && disclosureOverride === 'automatic') {
        // A terminal group of the conversation's final assistant message keeps
        // its completed expansion across remounts (message finalization,
        // reload); everything else in history mounts collapsed.
        setExpanded(currentlyTerminal && isLastConversationMessage);
      }
      return;
    }

    if (currentlyStreaming) {
      if (!prevStreaming) searchOwnsExpansion = false;
      if (!prevStreaming && disclosureOverride === 'expanded-completed') {
        disclosureOverride = 'automatic';
      }
      if (disclosureOverride === 'automatic') setExpanded(!currentlyHasPreview);
      clearCollapseTimer();
    } else if (prevStreaming && !currentlyStreaming) {
      if (currentlyTerminal) {
        clearCollapseTimer();
        if (disclosureOverride !== 'collapsed') setExpanded(true);
      } else {
        scheduleCollapse();
      }
    } else if (prevTerminal && !currentlyTerminal) {
      scheduleCollapse();
    } else if (!prevTerminal && currentlyTerminal) {
      clearCollapseTimer();
    } else if (
      !searchOwnsExpansion &&
      disclosureOverride !== 'expanded-completed' &&
      !currentlyTerminal
    ) {
      setExpanded(false);
    }
    prevStreaming = currentlyStreaming;
    prevTerminal = currentlyTerminal;
  });

  onDestroy(() => {
    clearCollapseTimer();
    if (saved) {
      saved.expanded = desiredExpanded;
      saved.searchOwnsExpansion = searchOwnsExpansion;
      saved.override = disclosureOverride;
    }
  });

  function toggle() {
    clearCollapseTimer();

    searchOwnsExpansion = false;
    const nextExpanded = !desiredExpanded;
    disclosureOverride = nextExpanded
      ? isStreaming
        ? 'expanded-live'
        : 'expanded-completed'
      : 'collapsed';
    setExpanded(nextExpanded);
  }

  function expandForSearch() {
    if (desiredExpanded) return;
    clearCollapseTimer();
    searchOwnsExpansion = true;
    setExpanded(true);
  }

  function restoreSearchExpansion() {
    if (!searchOwnsExpansion) return;
    searchOwnsExpansion = false;
    if (isStreaming && disclosureOverride === 'automatic') {
      setExpanded(!hasPreview);
      return;
    }
    setExpanded(false);
  }

  // Keep the collapsed row to one inert, current inline summary.
  // Keep normal named groups to one inline summary. Reasoning phases match the
  // standard reasoning disclosure and reveal their description only when open.
  const textSnippet = $derived.by(() => {
    if (reasoningPhase || collapsedRun) return '';
    const previewBlock = getResponseGroupPreviewBlock(blocks);
    return previewBlock ? getContentBlockText(previewBlock).trim() : '';
  });
  function collapsedRunLabel({ tools, thinking }: CollapsedRunCounts): string {
    const toolsLabel =
      tools === 1
        ? m.chat_responseGroup_collapsedRunTools_one()
        : m.chat_responseGroup_collapsedRunTools_many({ count: formatInteger(tools) });
    const thinkingLabel =
      thinking === 1
        ? m.chat_responseGroup_collapsedRunThinking_one()
        : m.chat_responseGroup_collapsedRunThinking_many({ count: formatInteger(thinking) });
    if (thinking === 0) return toolsLabel;
    if (tools === 0) return thinkingLabel;
    return m.chat_responseGroup_collapsedRunSummary_label({
      tools: toolsLabel,
      thinking: thinkingLabel,
    });
  }
  // Work resumed after a failure, interruption or model switch has no saved
  // duration. Name what the row holds instead of a bare "Worked".
  const untimedWorkLabel = $derived.by(() => {
    if (!turnActivity || wakeActivity || isStreaming || workedLabel) return '';
    const counts: CollapsedRunCounts = { tools: 0, thinking: 0 };
    const visit = (list: readonly ContentBlock[] | undefined) => {
      for (const block of list ?? []) {
        if (block.type === 'tool_use') counts.tools += 1;
        else if (block.type === 'thinking' && getContentBlockText(block).trim())
          counts.thinking += 1;
        else if ((block as { type: string }).type === 'content_group')
          visit((block as { children?: ContentBlock[] }).children);
      }
    };
    visit(blocks);
    return counts.tools + counts.thinking > 0 ? collapsedRunLabel(counts) : '';
  });
  const displayName = $derived(
    turnActivity
      ? wakeActivity
        ? isExpanded
          ? m.workspace_activityPreview_showLess_label()
          : m.workspace_activityPreview_showMore_label()
        : isStreaming
          ? m.chat_turnActivity_working_label()
          : workedLabel
            ? m.chat_turnActivity_workedFor_label()
            : untimedWorkLabel || m.chat_turnActivity_worked_label()
      : collapsedRun
        ? collapsedRunLabel(collapsedRun)
        : reasoningPhase
          ? name.trim() ||
            (isStreaming
              ? m.chat_thinkingBlock_thinking_label()
              : m.chat_thinkingBlock_reasoning_label())
          : name,
  );
  const accessibleSummary = $derived(
    turnActivity
      ? [
          displayName,
          wakeActivity && isStreaming ? m.chat_turnActivity_working_label() : '',
          elapsedLabel,
          activityDetail,
        ]
          .filter(Boolean)
          .join(' ')
      : textSnippet
        ? `${displayName}: ${textSnippet}`
        : displayName,
  );
  const mutedToolSummary = $derived(Boolean(collapsedRun) && !isExpanded);
  const groupContentClass = $derived(
    `${OPERATIONAL_GROUP_CONTENT_CLASS} ${getOperationalGroupContentSpacingClass(blocks)}`,
  );

  // Disclosure motion for the streaming preview. When the preview leaves
  // because the group expanded, the details body mounts in the same tick with
  // its own disclosure intro — skip the preview outro so two containers never
  // animate height against the followed bottom at once. The terminal
  // stream-end auto-expand needs its own gate: the outro config is captured
  // during the template flush, before the streaming-edge effect flips
  // isExpanded, so mirror that effect's decision from the already-updated
  // props instead.
  function previewTransition(
    node: Element,
    params: { tier?: SpringTierName; y?: number } = {},
    options: { direction?: 'in' | 'out' | 'both' } = {},
  ): TransitionConfig {
    if (isExpanded || (!isStreaming && isTerminal && disclosureOverride !== 'collapsed')) {
      return { duration: 0 };
    }
    return safeDisclosureTransition(node, params, options);
  }
</script>

{#snippet leading()}
  <span
    class="flex"
    class:muted-tool-summary={mutedToolSummary}
    data-response-group-disclosure-icon
  >
    {#if wakeActivity}
      {#if isStreaming}<IntentMarkLoader size={16} />{/if}
    {:else}<Fa
        icon={isExpanded ? faArrowsOutLineVertical : faArrowsInLineVertical}
        size={16}
        class={CHAT_OPERATIONAL_ICON_CLASS}
      />{/if}
  </span>
{/snippet}

<!-- Live work that names its source carries the in-flight mark the updates row would show. -->
{#snippet liveMark()}
  <span
    class="-ms-0.5 flex size-4 shrink-0 items-center justify-center opacity-60 transition-opacity duration-spring-fast group-hover/work-summary:opacity-100 motion-reduce:transition-none"
    ><IntentMarkLoader size={14} /></span
  >
{/snippet}

{#snippet summary()}
  {#if summaryContent}
    {@render summaryContent(typeof elapsed === 'number' && elapsed >= 1000 ? elapsedLabel : '')}
  {:else if turnActivity && wakeActivity}
    <span
      class="type-caption flex w-full min-w-0 items-baseline gap-2 pl-2 text-secondary-foreground"
    >
      {#if !isExpanded && wakeActivity.preview}
        <span id={wakePreviewId} class="min-w-0 truncate" data-testid="wake-reply-preview">
          <InlineMarkdownSnippet content={wakeActivity.preview} maxVisibleCharacters={160} />
        </span>
      {/if}
      <span class="shrink-0 text-muted-foreground">{displayName}</span>
      <span class="ml-auto shrink-0 text-muted-foreground">
        {#if elapsedLabel}<span class="tabular-nums" data-testid="turn-activity-duration"
            >{elapsedLabel}</span
          >{/if}
      </span>
    </span>
  {:else if turnActivity}
    <WorkActivitySummary
      label={displayName}
      durationLabel={workedLabel}
      detail={activityDetail}
      expanded={isExpanded}
      leading={activityDetail && isStreaming ? liveMark : undefined}
    />
    <span class="sr-only" data-testid="response-group-name">
      {displayName}{#if workedLabel}{' '}{workedLabel}{/if}{#if activityDetail}{', '}{activityDetail}{/if}
    </span>
  {:else}<span
      class="font-normal {OPERATIONAL_PRIMARY_CLASS}"
      class:muted-tool-summary={mutedToolSummary}
      data-testid="response-group-name">{displayName}</span
    >{#if textSnippet && !isExpanded && (!isStreaming || !hasPreview)}<InlineMarkdownSnippet
        content={textSnippet}
        class="ml-2.5 font-normal {OPERATIONAL_SECONDARY_CLASS}"
        testId="response-group-snippet"
      />{/if}{/if}
{/snippet}

{#snippet preview()}
  <CylinderScroller isActive={isStreaming} constrained>
    <div class="relative flex flex-col gap-0" data-response-group-content>
      {#if !turnActivity}<span
          class="operational-group-guide pointer-events-none absolute inset-y-0 w-px -translate-x-1/2 bg-border"
          data-operational-expanded-guide
          aria-hidden="true"
        ></span>{/if}
      {#key childLifetime}
        {@render children?.()}
      {/key}
    </div>
  </CylinderScroller>
{/snippet}

{#snippet details()}
  <CylinderScroller isActive={isStreaming} constrained={false}>
    <div class="relative flex flex-col gap-0" data-response-group-content>
      {#if !turnActivity}<span
          class="operational-group-guide pointer-events-none absolute inset-y-0 w-px -translate-x-1/2 bg-border"
          data-operational-expanded-guide
          aria-hidden="true"
        ></span>{/if}
      {#key childLifetime}
        {@render children?.()}
      {/key}
    </div>
  </CylinderScroller>
{/snippet}

{#if headerAdmitted && turnActivity && !wakeActivity && isStreaming}
  <span role="status" aria-label={m.ui_spinner_loading_ariaLabel()} class="sr-only">
    {m.chat_turnActivity_working_label()}
  </span>
{/if}

<ChatOperationalRow
  {headerAdmitted}
  {headerHeight}
  leading={turnActivity && !wakeActivity ? undefined : leading}
  {summary}
  preview={!isExpanded && isStreaming && hasPreview && !turnActivity ? preview : undefined}
  details={!externalContent && isExpanded ? details : undefined}
  interactive
  showChevron={false}
  expanded={isExpanded}
  controls={detailsId}
  ariaLabel={summaryContent ? undefined : accessibleSummary}
  triggerClass={summaryContent
    ? 'min-h-0 focus-visible:no-underline'
    : ordinaryWork
      ? 'min-h-7 min-w-7 w-fit justify-self-start'
      : undefined}
  ariaDescribedby={wakeActivity && !isExpanded && wakeActivity.preview ? wakePreviewId : undefined}
  title={turnActivity ? '' : accessibleSummary}
  summaryTitle={turnActivity ? '' : accessibleSummary}
  onclick={toggle}
  {detailsId}
  previewClass={`${OPERATIONAL_GROUP_CONTENT_CLASS} pt-[var(--space-2)]`}
  detailsClass={groupContentClass}
  {previewTransition}
  detailsTransition={safeDisclosureTransition}
  detailsMotion="height-opacity-y"
  detailsInert={isClosing}
  detailsAriaHidden={isClosing || undefined}
  bind:triggerElement={triggerEl}
  bind:detailsElement={contentEl}
  {adjacentOperationalRow}
  streaming={isStreaming}
  testId="response-group"
  disclosureTestId="response-group-disclosure"
  summaryTestId="response-group-summary"
  class={`${className} ${summaryContent ? '[&_[data-operational-disclosure-row]]:h-auto [&_[data-operational-disclosure-row]]:px-0 [&_[data-operational-disclosure-row]]:grid-cols-1 [&_[data-operational-disclosure-row]]:gap-0' : ordinaryWork && externalContent ? REQUEST_OPERATIONAL_GUTTER_CLASS : ''} ${isExpanded && !externalContent ? 'mb-3' : ''}`}
  searchDisclosureId={searchPath ? groupDisclosureId(searchPath) : undefined}
  summarySearchPath={searchPath ? `${searchPath}:summary` : undefined}
  onSearchExpand={expandForSearch}
  onSearchRestore={restoreSearchExpansion}
/>

<style>
  @media (prefers-contrast: no-preference) {
    .muted-tool-summary {
      opacity: 0.75;
    }
  }

  .operational-group-guide {
    left: calc(var(--operational-row-inline-padding) + var(--operational-leading-half-slot-size));
  }

  :global(.operational-group-child-row) {
    padding-inline-start: calc(
      var(--operational-leading-half-slot-size) + var(--operational-leading-gap)
    );
  }
</style>
