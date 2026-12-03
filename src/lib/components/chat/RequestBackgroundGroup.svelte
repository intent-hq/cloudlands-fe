<script lang="ts">
  import { onDestroy, tick, untrack, type Snippet } from 'svelte';
  import type { AgentMessage } from '$shared/types';
  import Fa from 'svelte-fa';
  import { faBell, faCircleExclamation } from '@fortawesome/free-solid-svg-icons';
  import { Button } from '$lib/components/ui/button';
  import { IntentMarkLoader } from '$lib/components/ui/indicators';
  import { ListView } from '$lib/components/patterns/collection';
  import { cn } from '$lib/utils';
  import { truncatedTitle } from '$lib/actions/observe-overflow';
  import { getPresentedUserMessageText } from '$lib/utils/user-message-presentation';
  import { formatTime } from '$lib/i18n/format';
  import { m } from '$shared/paraglide/messages.js';
  import { animatedHeight } from '$lib/motion';
  import { spring } from '$lib/motion/springs';
  import { prefersReducedMotion } from '$lib/utils/reduced-motion';
  import { safeDisclosureTransition } from './disclosure-motion';
  import { searchDisclosureEvents } from './chat-search-disclosure';
  import { useOperationalPanel } from './operational-panel.svelte';
  import { hasAutomaticMessageFailure } from './event-wake-summary';
  import { getAutomaticUpdateSourceKey } from './automated-wake-presentation';
  // Update cards sit on the page surface with a hairline, so they stay quieter than prompts.
  const UPDATE_CARD_SURFACE_CLASS = 'rounded-lg border border-border bg-background';
  import { provideOpenedUpdateBody } from './opened-update-context';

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
    showOlder?: boolean;
    searchOpenedIds?: string[];
    searchOwnsOlder?: boolean;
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
  }: {
    group: { id: string; wakes: readonly BackgroundUpdate[]; latestStatus: string };
    triggerContent?: Snippet<[BackgroundUpdate]>;
    resultContent?: Snippet<[BackgroundUpdate]>;
    afterTrigger?: Snippet<[BackgroundUpdate]>;
    collapsedIcon?: Snippet<[BackgroundUpdate]>;
    collapsedSource?: Snippet<[BackgroundUpdate]>;
    streamingId?: string;
    streamingPreview?: Snippet<[BackgroundUpdate]>;
  } = $props();
  const panel = useOperationalPanel();
  const key = 'request-background:' + untrack(() => group.id);
  const saved = untrack(() => panel.state<DisclosureState>(key, () => ({})));
  let expandedIds = $state(
    untrack(() => saved.expandedIds ?? (saved.expanded ? group.wakes.map((wake) => wake.id) : [])),
  );
  provideOpenedUpdateBody();
  let showLessRef = $state<HTMLElement | null>(null);
  let stackRef = $state<HTMLElement | null>(null);
  let stackFrame = $state<HTMLElement | null>(null);
  let stackMotion = $state<'deal' | 'gather' | null>(null);
  let stackRun = 0;

  const STACK_HEIGHT_MOTION = ['transition-[height]', 'duration-spring-slow', 'ease-spring-slow'];

  // Cards deal out of (or gather back under) the newest card while the frame eases its height.
  async function morphStack(open: boolean, refocus: boolean) {
    const animate = !!stackFrame && !prefersReducedMotion();
    if (!open && animate) {
      stackMotion = 'gather';
      await new Promise((resolve) => setTimeout(resolve, spring.moderate.settleMs));
    }
    const from = stackFrame?.offsetHeight ?? 0;
    showOlder = open;
    searchOwnsOlder = false;
    persist();
    stackMotion = open && animate ? 'deal' : null;
    await tick();
    if (animate && stackFrame) {
      const frame = stackFrame;
      const to = frame.offsetHeight;
      frame.style.height = `${from}px`;
      void frame.offsetHeight;
      frame.classList.add(...STACK_HEIGHT_MOTION);
      frame.style.height = `${to}px`;
      const run = ++stackRun;
      const settle = () => {
        if (run !== stackRun) return;
        frame.removeEventListener('transitionend', onEnd);
        frame.classList.remove(...STACK_HEIGHT_MOTION);
        frame.style.height = '';
        if (stackMotion === 'deal') stackMotion = null;
      };
      const onEnd = (event: TransitionEvent) => {
        if (event.target === frame && event.propertyName === 'height') settle();
      };
      frame.addEventListener('transitionend', onEnd);
      setTimeout(settle, spring.slow.settleMs + 100);
    }
    if (refocus) (open ? showLessRef : stackRef)?.focus({ preventScroll: true });
  }
  let showOlder = $state(untrack(() => saved.showOlder ?? saved.expanded ?? false));
  const searchOpenedIds = new Set(saved.searchOpenedIds);
  let searchOwnsOlder = saved.searchOwnsOlder ?? false;
  const id = $props.id();
  const rows = $derived.by(() => {
    const result: Array<{ id: string; sourceKey?: string; updates: BackgroundUpdate[] }> = [];
    for (const wake of group.wakes) {
      const sourceKey = getAutomaticUpdateSourceKey(wake.message);
      const previous = result.at(-1);
      if (sourceKey && previous?.sourceKey === sourceKey) previous.updates.push(wake);
      else result.push({ id: wake.id, sourceKey, updates: [wake] });
    }
    return result;
  });
  const summaryRows = $derived(
    rows.filter((row) => row.updates.some((wake) => wake.summaryVisible !== false)),
  );
  // Two or more updates fold into a notification stack: the newest row on top,
  // with up to two layers peeking beneath it.
  const stacked = $derived(summaryRows.length > 1 && !showOlder);
  // An opened stack fans out downward from the newest card; every update keeps its card.
  const fanned = $derived(summaryRows.length > 1 && showOlder);
  const stackLayers = $derived(Math.min(2, summaryRows.length - 1));
  // A newly arriving update folds an opened stack again, so the newest card leads.
  let groupRoot = $state<HTMLElement | null>(null);
  let knownRows = untrack(() => summaryRows.length);
  $effect(() => {
    const count = summaryRows.length;
    if (count > knownRows && count > 1 && untrack(() => showOlder && !searchOwnsOlder)) {
      // Keep keyboard focus in the group when the focused row folds away.
      const hadFocus = !!groupRoot?.contains(document.activeElement);
      showOlder = false;
      persist();
      if (hadFocus)
        void tick().then(() => {
          if (!groupRoot?.contains(document.activeElement))
            stackRef?.focus({ preventScroll: true });
        });
    }
    knownRows = count;
  });
  const recentIds = $derived(new Set(summaryRows.slice(stacked ? -1 : -3).map((row) => row.id)));
  const shownRows = $derived.by(() => {
    const visible = rows.filter(
      (row) =>
        (summaryRows.includes(row) && (showOlder || recentIds.has(row.id))) ||
        row.updates.some(
          (wake) =>
            expandedIds.includes(wake.id) || (!stacked && hasAutomaticMessageFailure(wake.message)),
        ),
    );
    return visible;
  });
  const shownIndexes = $derived(
    new Map(
      shownRows.flatMap((row, index) => row.updates.map((wake) => [wake.id, index] as const)),
    ),
  );
  const rowFor = (wakeId: string) =>
    rows.find((row) => row.updates.some((wake) => wake.id === wakeId));
  const rowExpanded = (wakeId: string) =>
    rowFor(wakeId)?.updates.some((wake) => expandedIds.includes(wake.id)) ?? false;
  const disclosureId = (wakeId: string) => 'group:' + key + ':' + wakeId;

  function sourceLabel(wake: BackgroundUpdate) {
    return (
      wake.title?.trim() ||
      wake.source.trim() ||
      getPresentedUserMessageText(wake.message)
        .trim()
        .split(/\r?\n|;\s/, 1)[0]
        .trim() ||
      m.chat_eventSubscriptions_eventsHeading_label()
    );
  }

  function measurePrompt(node: HTMLElement) {
    const prompt = node
      .closest('[data-live-request-section]')
      ?.querySelector<HTMLElement>('[data-request-prompt]');
    if (!prompt) return;
    const update = () =>
      node.style.setProperty('--request-prompt-height', `${prompt.offsetHeight}px`);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(prompt);
    return { destroy: () => observer.disconnect() };
  }

  function persist() {
    saved.expandedIds = [...expandedIds];
    saved.showOlder = showOlder;
    saved.searchOpenedIds = [...searchOpenedIds];
    saved.searchOwnsOlder = searchOwnsOlder;
  }

  // A running row shows a live peek; toggling morphs from that height instead of
  // collapsing to zero and regrowing.
  const bodies = new Map<string, HTMLElement>();
  const morphs = new Map<string, ReturnType<typeof animatedHeight>>();
  let morphingIds = $state<string[]>([]);

  function registerBody(node: HTMLElement, rowId: string) {
    bodies.set(rowId, node);
    return { destroy: () => bodies.delete(rowId) };
  }

  function endMorph(rowId: string) {
    morphs.get(rowId)?.destroy?.();
    morphs.delete(rowId);
    morphingIds = morphingIds.filter((item) => item !== rowId);
  }

  function toggleRow(rowId: string, next: boolean, hasPeek: boolean) {
    const body = bodies.get(rowId);
    if (hasPeek && body?.firstElementChild) {
      const initialHeight = body.getBoundingClientRect().height;
      endMorph(rowId);
      morphingIds = [...morphingIds, rowId];
      morphs.set(
        rowId,
        animatedHeight(body, {
          open: true,
          tier: 'moderate',
          content: body.firstElementChild as HTMLElement,
          initialHeight,
          onSettled: () => endMorph(rowId),
        }),
      );
    }
    changeExpanded(rowId, next);
  }

  function rowTransition(node: Element, rowId: string) {
    return morphingIds.includes(rowId)
      ? { duration: 0 }
      : safeDisclosureTransition(node, { tier: 'moderate' });
  }

  onDestroy(() => {
    for (const rowId of [...morphs.keys()]) endMorph(rowId);
  });

  function changeExpanded(wakeId: string, next: boolean) {
    searchOpenedIds.delete(wakeId);
    const members = rowFor(wakeId)?.updates.map((wake) => wake.id) ?? [wakeId];
    for (const member of members) searchOpenedIds.delete(member);
    expandedIds = next
      ? [...expandedIds, wakeId]
      : expandedIds.filter((item) => !members.includes(item));
    persist();
  }

  function expandForSearch(wakeId: string) {
    const wasHidden = !shownIndexes.has(wakeId);
    if (!expandedIds.includes(wakeId)) {
      searchOpenedIds.add(wakeId);
      expandedIds = [...expandedIds, wakeId];
    }
    if (wasHidden) {
      searchOwnsOlder ||= !showOlder;
      showOlder = true;
    }
    persist();
  }

  function restoreSearch(wakeId: string) {
    if (searchOpenedIds.delete(wakeId)) expandedIds = expandedIds.filter((item) => item !== wakeId);
    if (searchOwnsOlder && searchOpenedIds.size === 0) {
      showOlder = false;
      searchOwnsOlder = false;
    }
    persist();
  }
</script>

{#snippet originalTrigger(wake: BackgroundUpdate)}
  <section class="min-w-0 space-y-1" aria-label={m.chat_request_trigger_label()}>
    {#if triggerContent}
      {@render triggerContent(wake)}
    {:else}
      <p class="type-body break-words px-3 text-muted-foreground">{wake.summary}</p>
    {/if}
  </section>
{/snippet}

<div
  class={cn('@container/request-updates mt-6 min-w-0 max-w-full', 'w-full')}
  hidden={shownRows.length === 0}
  bind:this={groupRoot}
  use:measurePrompt
  data-request-background-group={group.id}
  data-chat-search-disclosure-id={'group:' + key}
  data-chat-search-expanded={group.wakes.every((wake) => rowExpanded(wake.id))}
  use:searchDisclosureEvents={{
    onExpand: () => {
      for (const wake of group.wakes) expandForSearch(wake.id);
    },
    onRestore: () => {
      for (const wake of group.wakes) restoreSearch(wake.id);
    },
  }}
>
  <!-- Search and message links can reveal a source outside the last-three summary without mounting its reply. -->
  {#each group.wakes.filter((wake) => !shownIndexes.has(wake.id) || rowFor(wake.id)?.id !== wake.id) as wake (wake.id)}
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
  <div bind:this={stackFrame} class="min-w-0" style:overflow={stackMotion ? 'clip' : undefined}>
    {#if fanned}
      <Button
        bind:ref={showLessRef}
        variant="plain"
        class="type-body mb-2 h-auto min-h-7 pl-10 pr-3 py-0.5 text-muted-foreground"
        wrapContent={false}
        aria-expanded={showOlder}
        aria-controls={'request-background-' + id}
        onclick={(event: MouseEvent) =>
          morphStack(false, document.activeElement === event.currentTarget)}
        data-testid="request-background-more-toggle"
      >
        <span>{m.workspace_activityPreview_showLess_label()}</span>
      </Button>
    {/if}
    <ListView
      id={'request-background-' + id}
      interaction="passive"
      items={shownRows}
      getKey={(wake) => wake.id}
      class={cn('space-y-1', fanned && '[&_[data-slot=list-view-item]:last-child]:z-20')}
    >
      {#snippet row({ item: row })}
        {@const wake = row.updates.at(-1)!}
        {@const expanded = rowExpanded(row.id)}
        {@const streaming = row.updates.some((update) => update.id === streamingId)}
        {@const failure = row.updates.findLast((update) =>
          hasAutomaticMessageFailure(update.message),
        )}
        {@const hasResult = !!resultContent && (!!wake.hasResult || streaming)}
        {@const previewId = 'request-background-preview-' + id + '-' + wake.id}
        {#if stacked && row.id === summaryRows.at(-1)?.id}
          <Button
            bind:ref={stackRef}
            variant="plain"
            wrapContent={false}
            class="group/stack flex h-auto w-full flex-col items-stretch gap-0 rounded-t-lg focus-visible:outline-1 focus-visible:outline-ring"
            aria-expanded="false"
            aria-controls={'request-background-' + id}
            aria-label={m.workspace_activityPreview_showMore_label()}
            onclick={(event: MouseEvent) =>
              morphStack(true, document.activeElement === event.currentTarget)}
            data-testid="request-background-more-toggle"
          >
            {#each Array.from({ length: stackLayers }, (_, layer) => layer) as layer (layer)}
              <span
                class="-mb-px block h-1.5 rounded-t-lg border border-b-0 border-border bg-background transition-[margin,height] duration-spring-moderate ease-spring-moderate group-hover/stack:mx-1 group-hover/stack:h-2.5 {layer ===
                stackLayers - 1
                  ? 'mx-2'
                  : 'mx-4 opacity-60'}"
                aria-hidden="true"
              ></span>
            {/each}
          </Button>
        {/if}
        <section
          class={expanded
            ? `relative min-w-0 ${UPDATE_CARD_SURFACE_CLASS}`
            : `relative min-w-0 py-1 ${UPDATE_CARD_SURFACE_CLASS} ${fanned && row !== shownRows.at(-1) && stackMotion ? (stackMotion === 'deal' ? 'stack-deal' : 'stack-gather') : ''}`}
          aria-labelledby={expanded
            ? 'request-background-kind-' +
              id +
              '-' +
              wake.id +
              ' request-background-title-' +
              id +
              '-' +
              wake.id
            : undefined}
          style:--stack-i={fanned ? shownRows.length - 1 - shownRows.indexOf(row) : undefined}
          data-request-background-update={wake.id}
          data-request-background-item={expanded ? '' : undefined}
          data-chat-search-disclosure-id={disclosureId(row.id)}
          data-chat-search-expanded={expanded}
          use:searchDisclosureEvents={{
            onExpand: () => expandForSearch(row.id),
            onRestore: () => restoreSearch(row.id),
          }}
        >
          {#if expanded}<span id={'request-background-kind-' + id + '-' + wake.id} class="sr-only"
              >{hasResult ? m.chat_request_result_label() : m.chat_request_trigger_label()}</span
            >{/if}
          <header
            class={expanded ? 'sticky z-40 min-w-0 rounded-t-lg bg-background pt-1' : 'min-w-0'}
            style:top={expanded
              ? 'var(--request-prompt-height, max(0px, calc(var(--chat-pinned-prompt-height, 0px) - var(--space-2))))'
              : undefined}
            data-request-background-sticky={expanded ? '' : undefined}
          >
            <h3
              class="min-w-0"
              id={'request-background-title-' + id + '-' + wake.id}
              aria-label={sourceLabel(wake)}
            >
              <Button
                variant="plain"
                class="type-body h-auto min-h-7 w-full max-w-full justify-start px-3 py-0.5 text-left font-normal text-muted-foreground focus:not-focus-visible:outline-none focus:not-focus-visible:ring-0"
                wrapContent={false}
                aria-expanded={expanded}
                aria-busy={streaming || undefined}
                aria-describedby={streaming && !expanded && streamingPreview
                  ? previewId
                  : undefined}
                aria-controls={'request-background-content-' + id + '-' + wake.id}
                aria-label={[
                  ...new Set(
                    [
                      wake.source.trim() || sourceLabel(wake),
                      wake.context,
                      wake.summary,
                      failure ? m.chat_failureRecovery_recorded_one() : '',
                    ].filter(Boolean),
                  ),
                ].join(', ')}
                onclick={() => toggleRow(row.id, !expanded, streaming && !!streamingPreview)}
                data-testid="request-background-toggle"
              >
                <span class="inline-flex w-full min-w-0 max-w-full items-center gap-2">
                  <span class="flex size-5 shrink-0 items-center justify-center" aria-hidden="true">
                    {#if streaming && !hasAutomaticMessageFailure(wake.message)}<IntentMarkLoader
                        size={14}
                      />{:else if collapsedIcon}{@render collapsedIcon(wake)}{:else}<Fa
                        icon={faBell}
                        size={14}
                        class="size-3.5!"
                      />{/if}
                  </span>
                  {#if streaming && hasAutomaticMessageFailure(wake.message)}<span
                      class="inline-flex shrink-0"
                      aria-hidden="true"><IntentMarkLoader size={14} /></span
                    >{/if}
                  <span
                    class="min-w-0 flex-1 truncate"
                    data-operational-summary
                    data-testid="request-background-source"
                  >
                    {#if !expanded && collapsedSource && wake.source.trim()}
                      {@render collapsedSource(wake)}
                    {:else}
                      <span class="block truncate" use:truncatedTitle={sourceLabel(wake)}
                        >{sourceLabel(wake)}</span
                      >
                    {/if}
                  </span>
                  {#if expanded}
                    <span
                      class="type-caption shrink-0 whitespace-nowrap tabular-nums text-muted-foreground"
                      data-testid="request-background-trigger"
                    >
                      <time datetime={wake.timestamp}>{formatTime(wake.timestamp)}</time>
                    </span>
                  {/if}
                  {#if failure && !hasAutomaticMessageFailure(wake.message)}
                    <span
                      class="inline-flex shrink-0 text-danger"
                      aria-hidden="true"
                      data-recorded-update-failure
                    >
                      <Fa icon={faCircleExclamation} size={14} class="size-3.5!" />
                    </span>
                  {/if}
                </span>
              </Button>
            </h3>
          </header>
          {#if streaming && (!expanded || !hasResult)}
            <span class="sr-only" role="status" aria-label={m.ui_spinner_loading_ariaLabel()}
              >{m.chat_turnActivity_working_label()}</span
            >
          {/if}
          <div use:registerBody={row.id}>
            <div>
              {#if streaming && !expanded && streamingPreview}
                <div
                  id={previewId}
                  class="min-w-0 pb-3 pl-10 pr-3 empty:hidden"
                  data-testid="request-background-streaming-preview"
                >
                  {@render streamingPreview(wake)}
                </div>
              {/if}
              <div id={'request-background-content-' + id + '-' + wake.id}>
                {#if expanded}
                  <!-- Nested sender lines keep the body size inside an opened update. -->
                  <div
                    class="min-w-0 space-y-2 pt-2 pb-3 pl-10 pr-3 [&_[data-testid=agent-message-disclosure-header]]:[--text-caption-line-height:var(--text-body-line-height)] [&_[data-testid=agent-message-disclosure-header]]:[--text-caption-size:var(--text-body-size)]"
                    transition:rowTransition={row.id}
                  >
                    {#each row.updates as update (update.id)}
                      <div
                        class="min-w-0 space-y-1"
                        data-message-id={update.message.id}
                        data-message-role="event"
                        data-message-index={update.messageIndex}
                      >
                        {#if !resultContent || !(update.hasResult || update.id === streamingId)}
                          {@render originalTrigger(update)}
                        {/if}
                        {#if afterTrigger}{@render afterTrigger(update)}{/if}
                        {#if resultContent && (update.hasResult || update.id === streamingId)}
                          <div class="min-w-0" data-testid="request-background-result">
                            {@render resultContent(update)}
                          </div>
                        {/if}
                      </div>
                    {/each}
                  </div>
                {/if}
              </div>
            </div>
          </div>
        </section>
      {/snippet}
    </ListView>
  </div>
</div>

<style>
  .stack-deal {
    animation: stack-deal var(--spring-slow) var(--spring-slow-ease) both;
  }

  .stack-gather {
    animation: stack-deal var(--spring-moderate) var(--spring-moderate-ease) reverse both;
  }

  @keyframes stack-deal {
    from {
      opacity: 0;
      transform: translateY(calc(var(--stack-i, 0) * 100%)) scale(0.96);
    }
    to {
      opacity: 1;
      transform: none;
    }
  }
</style>
