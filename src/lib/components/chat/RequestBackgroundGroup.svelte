<script lang="ts">
  import { tick, untrack, type Snippet } from 'svelte';
  import type { AgentMessage } from '$shared/types';
  import Fa from 'svelte-fa';
  import { faBell, faCircleXmark } from '@fortawesome/free-solid-svg-icons';
  import { Button } from '$lib/components/ui/button';
  import { IntentMarkLoader } from '$lib/components/ui/indicators';
  import { cn } from '$lib/utils';
  import { uniqueByKey } from '$lib/utils/unique-by-key';
  import { truncatedTitle } from '$lib/actions/observe-overflow';
  import { getUserMessagePreviewText } from '$lib/utils/user-message-presentation';
  import { formatInteger, formatTime } from '$lib/i18n/format';
  import { m } from '$shared/paraglide/messages.js';
  import { safeDisclosureTransition } from './disclosure-motion';
  import {
    backgroundUpdateSectionDisclosureId,
    backgroundUpdatesGroupDisclosureId,
    backgroundUpdatesGroupPath,
    searchDisclosureEvents,
  } from './chat-search-disclosure';
  import { useOperationalPanel } from './operational-panel.svelte';
  import {
    formatUpdateSenders,
    getUpdateRowPresentation,
    hasAutomaticMessageFailure,
    type UpdateRowPresentationContext,
  } from './event-wake-summary';
  import {
    CHAT_OPERATIONAL_CONTAINER_CLASS,
    CHAT_OPERATIONAL_LEADING_CLASS,
    CHAT_OPERATIONAL_ROW_CLASS,
    OPERATIONAL_GROUP_CONTENT_CLASS,
    REQUEST_OPERATIONAL_GUTTER_CLASS,
  } from './operational-disclosure-row';
  import WorkActivitySummary from './WorkActivitySummary.svelte';
  import { provideOpenedUpdateBody } from './opened-update-context';
  import { PINNED_PROMPT_BAND_CLASS } from './user-message-surface';

  interface BackgroundUpdate {
    id: string;
    message: AgentMessage;
    source: string;
    title?: string;
    context?: string;
    timestamp: string;
    summary: string;
    summaryVisible?: boolean;
    messageIndex?: number;
    hasResult?: boolean;
  }
  interface DisclosureState {
    expanded?: boolean;
    expandedIds?: string[];
    open?: boolean;
    searchOpenedIds?: string[];
    searchOwnsList?: boolean;
  }

  let {
    group,
    triggerContent,
    resultContent,
    afterTrigger,
    collapsedIcon,
    collapsedSource,
    streamingId,
    streamingPreview,
    previewElsewhere = false,
    presentationContext,
    onOpenChange,
    onCollapse,
  }: {
    group: { id: string; wakes: readonly BackgroundUpdate[]; latestStatus: string };
    triggerContent?: Snippet<[BackgroundUpdate]>;
    /** The second argument holds a running update to its peek until the row opens. */
    resultContent?: Snippet<[BackgroundUpdate, boolean]>;
    afterTrigger?: Snippet<[BackgroundUpdate]>;
    collapsedIcon?: Snippet<[BackgroundUpdate]>;
    collapsedSource?: Snippet<[BackgroundUpdate]>;
    streamingId?: string;
    streamingPreview?: Snippet<[BackgroundUpdate]>;
    /** The request renders the closed row's live peek after its surfaced answers. */
    previewElsewhere?: boolean;
    presentationContext?: UpdateRowPresentationContext;
    onOpenChange?: (open: boolean) => void;
    onCollapse?: (header: HTMLElement) => void;
  } = $props();
  const panel = useOperationalPanel();
  const groupId = untrack(() => group.id);
  const key = backgroundUpdatesGroupPath(groupId);
  const saved = untrack(() => panel.state<DisclosureState>(key, () => ({})));
  provideOpenedUpdateBody();
  const id = $props.id();
  const listId = 'request-background-' + id;
  // `open` lists every update under the summary row; `expandedIds` open individual bodies.
  let open = $state(untrack(() => saved.open ?? saved.expanded ?? false));
  let expandedIds = $state(
    untrack(() => saved.expandedIds ?? (saved.expanded ? group.wakes.map((wake) => wake.id) : [])),
  );
  $effect(() => onOpenChange?.(open));
  const searchOpenedIds = new Set(saved.searchOpenedIds);
  let searchOwnsList = saved.searchOwnsList ?? false;
  let summaryRef = $state<HTMLElement | null>(null);

  const wakes = $derived(
    uniqueByKey('RequestBackgroundGroup.wakes', group.wakes, (wake) => wake.id),
  );
  const failed = (wake: BackgroundUpdate) => hasAutomaticMessageFailure(wake.message);
  // Bookkeeping updates stay out of the list unless they failed or search opened them.
  const listed = $derived(
    wakes.filter(
      (wake) => wake.summaryVisible !== false || failed(wake) || expandedIds.includes(wake.id),
    ),
  );
  const listedIds = $derived(new Set(listed.map((wake) => wake.id)));
  // One update needs no inner list: opening the row shows its body, named by the row.
  const single = $derived(listed.length === 1);
  const streamingWake = $derived(listed.find((wake) => wake.id === streamingId));
  // The summary's leading loader sets two columns for what nests under it: guides sit
  // under the mark's center and nested text starts at the summary label.
  const summaryMarked = $derived(
    !!streamingWake && !failed(streamingWake) && (open || !previewElsewhere),
  );
  const anyFailure = $derived(listed.some(failed));
  const countLabel = $derived(
    listed.length === 1
      ? m.chat_request_updatesCount_one({ count: formatInteger(1) })
      : m.chat_request_updatesCount_many({ count: formatInteger(listed.length) }),
  );
  const presented = $derived(
    new Map(
      listed.map((wake) => [wake.id, getUpdateRowPresentation(wake.message, presentationContext)]),
    ),
  );
  const senderOf = (wake: BackgroundUpdate) => presented.get(wake.id)?.sender ?? sourceLabel(wake);
  // Rows name their sender only when the group mixes senders; the summary already names one.
  const mixedSenders = $derived(new Set(listed.map(senderOf)).size > 1);
  const senders = $derived(formatUpdateSenders(listed.map(senderOf).reverse()));
  // Nested rows share the Worked row's muted work rows; failure marks keep full danger tone.
  const NESTED_ROW_DIMMED =
    'opacity-60 transition-opacity duration-spring-fast group-hover/update-row:opacity-100 motion-reduce:transition-none';
  const disclosureId = (wakeId: string) => backgroundUpdateSectionDisclosureId(groupId, wakeId);

  function sourceLabel(wake: BackgroundUpdate) {
    return (
      wake.title?.trim() ||
      wake.source.trim() ||
      getUserMessagePreviewText(wake.message)
        .trim()
        .split(/\r?\n|;\s/, 1)[0]
        .trim() ||
      m.chat_eventSubscriptions_eventsHeading_label()
    );
  }

  function persist() {
    saved.open = open;
    saved.expandedIds = [...expandedIds];
    saved.searchOpenedIds = [...searchOpenedIds];
    saved.searchOwnsList = searchOwnsList;
  }

  // Below the pinned prompt copy; an opened update's header stacks below the summary row.
  // Stuck rows clear the pinned prompt copy by one step, then stack one step apart.
  const PINNED_OFFSET = 'calc(var(--chat-pinned-prompt-height, 0px) + var(--space-2))';
  // A stuck band reaches up over the step above it, so nothing peeks between bands.
  const STUCK_BAND_GAP_CLASS =
    "before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-2 before:bg-background before:content-['']";

  // The opened summary row sticks; nested headers stack below its measured height.
  function measureSummary(node: HTMLElement) {
    const root = node.closest<HTMLElement>('[data-request-background-group]');
    if (!root || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() =>
      root.style.setProperty('--request-updates-summary-height', `${node.offsetHeight}px`),
    );
    observer.observe(node);
    return { destroy: () => observer.disconnect() };
  }

  function scrollParent(node: HTMLElement): HTMLElement | null {
    for (let parent = node.parentElement; parent; parent = parent.parentElement) {
      if (/(auto|scroll)/.test(getComputedStyle(parent).overflowY)) return parent;
    }
    return null;
  }

  function preserveStickyCollapse(header: HTMLElement | null) {
    if (!header) return;
    if (onCollapse) {
      onCollapse(header);
      return;
    }
    const container = header.parentElement;
    if (!container) return;
    const lift = header.getBoundingClientRect().top - container.getBoundingClientRect().top;
    const scroller = lift > 1 ? scrollParent(container) : null;
    if (scroller) scroller.scrollTop -= lift;
  }

  function toggleList() {
    const list = document.getElementById(listId);
    const hadFocus = !!list?.contains(document.activeElement);
    // Folding from deep in the list keeps the stuck row where the reader clicked it:
    // the group scrolls back so the row's own place lands there, then the list folds below.
    const row = summaryRef?.closest<HTMLElement>('[data-request-updates-summary]') ?? null;
    if (open) preserveStickyCollapse(row);
    open = !open;
    searchOwnsList = false;
    // A lone revealed bookkeeping update has no row of its own to fold; closing the
    // summary returns it to the hidden list.
    if (!open && single)
      expandedIds = expandedIds.filter((id) => {
        const wake = group.wakes.find((item) => item.id === id);
        return !wake || wake.summaryVisible !== false || failed(wake);
      });
    persist();
    // A focused nested row leaves with the list; focus returns to the summary row.
    if (hadFocus) void tick().then(() => summaryRef?.focus({ preventScroll: true }));
  }

  function toggleRow(wakeId: string, next: boolean, header: HTMLElement | null = null) {
    if (!next) preserveStickyCollapse(header);
    searchOpenedIds.delete(wakeId);
    // A row the reader toggles makes the list theirs; clearing search no longer closes it.
    searchOwnsList = false;
    expandedIds = next ? [...expandedIds, wakeId] : expandedIds.filter((item) => item !== wakeId);
    persist();
  }

  function bodyTransition(node: Element) {
    return safeDisclosureTransition(node, { tier: 'moderate' });
  }

  // Opening the list replaces the summary's live peek in the same tick; only
  // one container animates height against the followed bottom.
  function summaryPreviewTransition(node: Element) {
    return open ? { duration: 0 } : safeDisclosureTransition(node, { tier: 'moderate' });
  }

  function expandForSearch(wakeId: string) {
    if (!expandedIds.includes(wakeId)) {
      searchOpenedIds.add(wakeId);
      expandedIds = [...expandedIds, wakeId];
    }
    if (!open) {
      searchOwnsList = true;
      open = true;
    }
    persist();
  }

  function restoreSearch(wakeId: string) {
    if (searchOpenedIds.delete(wakeId)) expandedIds = expandedIds.filter((item) => item !== wakeId);
    if (searchOwnsList && searchOpenedIds.size === 0) {
      open = false;
      searchOwnsList = false;
    }
    persist();
  }
</script>

{#snippet originalTrigger(wake: BackgroundUpdate)}
  <section class="min-w-0 space-y-1" aria-label={m.chat_request_trigger_label()} data-update-input>
    {#if triggerContent}
      {@render triggerContent(wake)}
    {:else}
      <p class="type-body break-words text-muted-foreground">{wake.summary}</p>
    {/if}
  </section>
{/snippet}

{#snippet summaryStatus()}
  {#if streamingWake && !failed(streamingWake)}
    <!-- The Working cylinder's in-flight slot: a 14px mark in a 20px box, dimmed with the row. -->
    <span
      class="-ms-0.5 flex size-4 shrink-0 items-center justify-center opacity-60 transition-opacity duration-spring-fast group-hover/work-summary:opacity-100 motion-reduce:transition-none"
      ><IntentMarkLoader size={14} /></span
    >
  {/if}
{/snippet}

<div
  class={cn(OPERATIONAL_GROUP_CONTENT_CLASS, REQUEST_OPERATIONAL_GUTTER_CLASS, 'mt-6 w-full')}
  hidden={listed.length === 0}
  data-request-background-group={group.id}
  data-chat-search-disclosure-id={backgroundUpdatesGroupDisclosureId(groupId)}
  data-chat-search-expanded={open && group.wakes.every((wake) => expandedIds.includes(wake.id))}
  use:searchDisclosureEvents={{
    onExpand: () => {
      for (const wake of group.wakes) expandForSearch(wake.id);
    },
    onRestore: () => {
      for (const wake of group.wakes) restoreSearch(wake.id);
    },
  }}
>
  <!-- Search and message links can reveal an update the closed list does not mount. -->
  {#each wakes.filter((wake) => !open || !listedIds.has(wake.id)) as wake (wake.id)}
    <div
      hidden
      data-chat-search-disclosure-id={disclosureId(wake.id)}
      data-chat-search-expanded={false}
      use:searchDisclosureEvents={{
        onExpand: () => expandForSearch(wake.id),
        onRestore: () => restoreSearch(wake.id),
      }}
    ></div>
  {/each}
  <div
    class={cn(
      'flex h-7 min-w-0 items-center px-3',
      open && `sticky z-30 ${PINNED_PROMPT_BAND_CLASS} ${STUCK_BAND_GAP_CLASS}`,
    )}
    style:top={open ? PINNED_OFFSET : undefined}
    use:measureSummary
    data-request-updates-summary
    data-request-updates-summary-sticky={open ? '' : undefined}
  >
    <Button
      bind:ref={summaryRef}
      variant="plain"
      wrapContent={false}
      class="type-body h-7 min-w-7 max-w-full justify-start text-left font-normal focus-visible:underline focus-visible:underline-offset-2"
      aria-expanded={open}
      aria-controls={listId}
      aria-busy={streamingWake ? true : undefined}
      aria-label={[
        countLabel,
        senders,
        streamingWake ? m.chat_turnActivity_working_label() : '',
        anyFailure ? m.chat_failureRecovery_recorded_one() : '',
      ]
        .filter(Boolean)
        .join(', ')}
      onclick={toggleList}
      data-testid="request-background-more-toggle"
    >
      <WorkActivitySummary
        label={countLabel}
        detail={senders}
        expanded={open}
        leading={summaryMarked ? summaryStatus : undefined}
      />
    </Button>
  </div>
  {#if streamingWake}
    <span class="sr-only" role="status" aria-label={m.ui_spinner_loading_ariaLabel()}
      >{m.chat_turnActivity_working_label()}</span
    >
  {/if}
  {#if streamingWake && streamingPreview && !open && !previewElsewhere}
    <!-- Spaced like the Working row's cylinder; the reply's own work rows carry its inset. -->
    <div class={CHAT_OPERATIONAL_CONTAINER_CLASS} out:summaryPreviewTransition>
      <div
        class="min-w-0 pt-2.5 empty:hidden"
        data-operational-preview-content
        data-testid="request-background-streaming-preview"
      >
        {@render streamingPreview(streamingWake)}
      </div>
    </div>
  {/if}
  {#if open}
    <div
      id={listId}
      class={summaryMarked
        ? 'min-w-0 [--chat-operational-leading-gap:0.25rem] [--chat-operational-row-inline-padding:0.5rem]'
        : 'min-w-0'}
      transition:safeDisclosureTransition
      onintroend={() => panel.refreshGeometry()}
    >
      {#each listed as wake (wake.id)}
        {@const expanded = single || expandedIds.includes(wake.id)}
        {@const streaming = wake.id === streamingId}
        {@const hasResult = !!resultContent && (!!wake.hasResult || streaming)}
        {@const peeking = streaming && !expanded && !!resultContent}
        {@const contentId = 'request-background-content-' + id + '-' + wake.id}
        {@const titleId = 'request-background-title-' + id + '-' + wake.id}
        {@const kindId = 'request-background-kind-' + id + '-' + wake.id}
        {@const preview = presented.get(wake.id)?.preview}
        {@const sender = senderOf(wake)}
        {@const continued =
          mixedSenders &&
          !!preview &&
          preview.toLocaleLowerCase().startsWith(sender.toLocaleLowerCase() + ' ')}
        <section
          class="relative min-w-0"
          aria-labelledby={expanded && !single ? kindId + ' ' + titleId : undefined}
          aria-label={single ? sourceLabel(wake) : undefined}
          data-request-background-update={wake.id}
          data-request-background-item={expanded ? '' : undefined}
          data-chat-search-disclosure-id={disclosureId(wake.id)}
          data-chat-search-expanded={expanded}
          use:searchDisclosureEvents={{
            onExpand: () => expandForSearch(wake.id),
            onRestore: () => restoreSearch(wake.id),
          }}
        >
          {#if expanded && !single}<span id={kindId} class="sr-only"
              >{hasResult ? m.chat_request_result_label() : m.chat_request_trigger_label()}</span
            >{/if}
          {#if !single}
            <header
              class={expanded
                ? `sticky z-20 min-w-0 pb-2 ${PINNED_PROMPT_BAND_CLASS} ${STUCK_BAND_GAP_CLASS}`
                : 'min-w-0'}
              style:top={expanded
                ? `calc(${PINNED_OFFSET} + var(--request-updates-summary-height, 0px) + var(--space-2))`
                : undefined}
            >
              <h3
                class="min-w-0"
                id={titleId}
                aria-label={preview ? [sender, preview].join(': ') : sourceLabel(wake)}
              >
                <Button
                  variant="plain"
                  class={cn(
                    CHAT_OPERATIONAL_ROW_CLASS,
                    'group/update-row text-left text-muted-foreground focus-visible:underline focus-visible:underline-offset-2 focus:not-focus-visible:outline-none focus:not-focus-visible:ring-0',
                  )}
                  wrapContent={false}
                  aria-expanded={expanded}
                  aria-busy={streaming || undefined}
                  aria-controls={contentId}
                  aria-label={[
                    ...new Set(
                      [
                        preview ? sender : wake.source.trim() || sourceLabel(wake),
                        preview,
                        wake.context,
                        wake.summary,
                        failed(wake) ? m.chat_failureRecovery_recorded_one() : '',
                      ].filter(Boolean),
                    ),
                  ].join(', ')}
                  onclick={(event) =>
                    toggleRow(
                      wake.id,
                      !expanded,
                      (event.currentTarget as HTMLElement).closest<HTMLElement>('header'),
                    )}
                  data-testid="request-background-toggle"
                >
                  <span
                    class={cn(CHAT_OPERATIONAL_LEADING_CLASS, !failed(wake) && NESTED_ROW_DIMMED)}
                    aria-hidden="true"
                  >
                    {#if streaming && !failed(wake)}<IntentMarkLoader
                        size={16}
                      />{:else if collapsedIcon}{@render collapsedIcon(wake)}{:else}<span
                        class="inline-flex {failed(wake) ? 'text-danger' : ''}"
                        ><Fa icon={failed(wake) ? faCircleXmark : faBell} size={16} /></span
                      >{/if}
                  </span>
                  <span
                    class="@container flex min-w-0 items-center gap-2 {NESTED_ROW_DIMMED}"
                    data-operational-summary
                    data-testid="request-background-source"
                  >
                    {#if preview}
                      <!-- The update's own first line. A mixed group names each sender where the
                         row has room; narrower rows leave that to the icon and the summary. -->
                      <span class="flex min-w-0 flex-1 items-baseline gap-1.5">
                        {#if mixedSenders}<span
                            class="hidden min-w-0 max-w-[35%] shrink-0 truncate @sm:block"
                            data-testid="request-background-sender"
                            use:truncatedTitle={sender}>{sender}</span
                          >{#if !continued}<span
                              class="hidden shrink-0 @sm:inline"
                              aria-hidden="true">·</span
                            >{/if}{/if}
                        <span
                          class="min-w-0 flex-1 truncate"
                          data-testid="request-background-preview"
                          use:truncatedTitle={preview}
                          >{#if continued}<span class="@sm:hidden">{sender}{' '}</span>{preview
                              .slice(sender.length)
                              .trimStart()}{:else}{preview}{/if}</span
                        >
                      </span>
                    {:else}<span class="min-w-0 truncate">
                        {#if !expanded && collapsedSource && wake.source.trim()}
                          {@render collapsedSource(wake)}
                        {:else}
                          <span class="block truncate" use:truncatedTitle={sourceLabel(wake)}
                            >{sourceLabel(wake)}</span
                          >
                        {/if}
                      </span>{/if}
                    {#if streaming && failed(wake)}<span
                        class="inline-flex shrink-0"
                        aria-hidden="true"><IntentMarkLoader size={14} /></span
                      >{/if}
                  </span>
                  <span
                    class="type-body shrink-0 whitespace-nowrap tabular-nums {NESTED_ROW_DIMMED}"
                    data-testid="request-background-trigger"
                  >
                    <time datetime={wake.timestamp}>{formatTime(wake.timestamp)}</time>
                  </span>
                </Button>
              </h3>
            </header>
          {/if}
          <!-- A running update peeks at its newest work; opening eases the same body to full height. -->
          <div id={contentId}>
            {#if expanded || peeking}
              <!-- Nested sender lines keep the body size inside an opened update. -->
              <div
                class:single-update-body={single}
                class:marked={summaryMarked}
                class="min-w-0 space-y-2 pt-1 pb-3 pr-3 {single
                  ? 'pl-3'
                  : summaryMarked
                    ? 'pl-8'
                    : 'pl-10'} [&_[data-testid=agent-message-disclosure-header]]:[--text-caption-line-height:var(--text-body-line-height)] [&_[data-testid=agent-message-disclosure-header]]:[--text-caption-size:var(--text-body-size)]"
                transition:bodyTransition
                onintroend={() => panel.refreshGeometry()}
              >
                <div
                  class="min-w-0 space-y-1"
                  data-message-id={wake.message.id}
                  data-message-role="event"
                  data-message-index={wake.messageIndex}
                >
                  {#if !resultContent || !(wake.hasResult || streaming)}
                    {@render originalTrigger(wake)}
                  {/if}
                  {#if afterTrigger && !peeking}{@render afterTrigger(wake)}{/if}
                  {#if hasResult}
                    <div
                      class="min-w-0"
                      data-testid={peeking
                        ? 'request-background-streaming-preview'
                        : 'request-background-result'}
                    >
                      {@render resultContent!(wake, peeking)}
                    </div>
                  {/if}
                </div>
              </div>
            {/if}
          </div>
        </section>
      {/each}
    </div>
  {/if}
</div>

<style>
  /*
   * A single update opens straight into its body, so its incoming message hangs
   * from the Worked row's guide (icon center, text one step in) in the muted tone;
   * the agent's own reply keeps the prose edge.
   */
  .single-update-body :global(:is([data-response-trace='update'], [data-update-input])) {
    position: relative;
    padding-inline-start: 1.625rem;
    color: hsl(var(--muted-foreground));
  }

  .single-update-body :global(:is([data-response-trace='update'], [data-update-input])::before) {
    position: absolute;
    inset-block: 0;
    left: 0.625rem;
    width: 1px;
    background: hsl(var(--border));
    content: '';
    pointer-events: none;
    transform: translateX(-50%);
  }

  .single-update-body
    :global(
      :is([data-response-trace='update'], [data-update-input])
        :is(.markdown-viewer, .markdown-content, .streaming-text)
    ) {
    color: hsl(var(--muted-foreground));
  }

  /* Under a loader-led summary: guide under the mark's center, text at the label. */
  .single-update-body.marked :global(:is([data-response-trace='update'], [data-update-input])) {
    padding-inline-start: 1.25rem;
  }

  .single-update-body.marked
    :global(:is([data-response-trace='update'], [data-update-input])::before) {
    left: 0.375rem;
  }
</style>
