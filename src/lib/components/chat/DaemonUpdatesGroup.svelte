<script lang="ts">
  import { tick, untrack, type Snippet } from 'svelte';
  import type { AgentMessage } from '$shared/types';
  import type {
    CondensedUpdateHeader,
    CondensedUpdateKind,
    CondensedUpdatesItem,
  } from '$shared/types/condensed-timeline';
  import type {
    CondensedGroupHeadersView,
    CondensedGroupMessagesView,
  } from './live-request-timeline';
  import { condensedRangeKey } from '$store/renderer/slices/condensed-timeline/condensed-timeline-types';
  import Fa from 'svelte-fa';
  import {
    faBell,
    faCircleXmark,
    faCodePullRequest,
    faHourglass,
    faTerminal,
  } from '@fortawesome/free-solid-svg-icons';
  import { Button } from '$lib/components/ui/button';
  import { IntentMarkLoader } from '$lib/components/ui/indicators';
  import { cn } from '$lib/utils';
  import { truncatedTitle } from '$lib/actions/observe-overflow';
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
  import { formatUpdateSenders } from './event-wake-summary';
  import {
    CHAT_OPERATIONAL_CONTAINER_CLASS,
    CHAT_OPERATIONAL_LEADING_CLASS,
    CHAT_OPERATIONAL_ROW_CLASS,
    OPERATIONAL_GROUP_CONTENT_CLASS,
    REQUEST_OPERATIONAL_GUTTER_CLASS,
  } from './operational-disclosure-row';
  import WorkActivitySummary from './WorkActivitySummary.svelte';
  import UpdateSourceAvatar from './UpdateSourceAvatar.svelte';
  import { provideOpenedUpdateBody } from './opened-update-context';
  import { PINNED_PROMPT_BAND_CLASS } from './user-message-surface';

  interface DisclosureState {
    open?: boolean;
    expandedIds?: string[];
    searchOpenedIds?: string[];
    searchOwnsList?: boolean;
  }

  let {
    item,
    headers,
    sectionMessagesByKey,
    autoExpandSectionId,
    previewElsewhere = false,
    onOpenChange,
    onCollapse,
    onRequestHeaders,
    onLoadMoreHeaders,
    onRequestSectionMessages,
    renderSectionMessages,
    renderLivePreview,
  }: {
    item: CondensedUpdatesItem;
    headers?: CondensedGroupHeadersView;
    sectionMessagesByKey: Record<string, CondensedGroupMessagesView>;
    autoExpandSectionId?: string;
    previewElsewhere?: boolean;
    onOpenChange?: (open: boolean) => void;
    onCollapse?: (header: HTMLElement) => void;
    onRequestHeaders: () => void;
    onLoadMoreHeaders: () => void;
    onRequestSectionMessages: (startSeq: number, endSeq: number, loadMore?: boolean) => void;
    renderSectionMessages: Snippet<[CondensedUpdateHeader, AgentMessage[], boolean]>;
    renderLivePreview?: Snippet<[AgentMessage, string]>;
  } = $props();

  const panel = useOperationalPanel();
  const groupId = untrack(() => item.id);
  const key = backgroundUpdatesGroupPath(groupId);
  const saved = untrack(() => panel.state<DisclosureState>(key, () => ({})));
  provideOpenedUpdateBody();
  const id = $props.id();
  const listId = 'daemon-request-background-' + id;

  let open = $state(untrack(() => saved.open ?? false));
  let expandedIds = $state<string[]>(untrack(() => saved.expandedIds ?? []));
  $effect(() => onOpenChange?.(open));
  const searchOpenedIds = new Set<string>(untrack(() => saved.searchOpenedIds ?? []));
  let searchOwnsList = untrack(() => saved.searchOwnsList ?? false);
  let summaryRef = $state<HTMLElement | null>(null);

  function persist() {
    saved.open = open;
    saved.expandedIds = [...expandedIds];
    saved.searchOpenedIds = [...searchOpenedIds];
    saved.searchOwnsList = searchOwnsList;
  }

  // Auto-open when a seek/deep-open lands inside this collapsed updates stub.
  $effect(() => {
    const targetSectionId = autoExpandSectionId;
    if (!targetSectionId) return;
    untrack(() => {
      let changed = false;
      if (!open) {
        open = true;
        changed = true;
      }
      if (!expandedIds.includes(targetSectionId)) {
        expandedIds = [...expandedIds, targetSectionId];
        changed = true;
      }
      if (changed) persist();
    });
  });

  const single = $derived(item.visibleUpdateCount === 1 && !!item.singleSection);
  const hasLiveSection = $derived(!!item.liveSection);
  const anyFailure = $derived(item.failureCount > 0);
  const summaryMarked = $derived(hasLiveSection && !anyFailure && (open || !previewElsewhere));

  const countLabel = $derived(
    item.visibleUpdateCount === 1
      ? m.chat_request_updatesCount_one({ count: formatInteger(1) })
      : m.chat_request_updatesCount_many({ count: formatInteger(item.visibleUpdateCount) }),
  );

  const senders = $derived.by(() => {
    const labels = item.recentSenders
      .map((entry) => entry.label.trim())
      .filter((label) => label.length > 0);
    if (labels.length === 0 && item.otherSenderCount <= 0) return '';
    return formatUpdateSenders(labels, 2, item.otherSenderCount);
  });

  const listedHeaders = $derived.by((): CondensedUpdateHeader[] => {
    if (single && item.singleSection) return [item.singleSection];
    return headers?.sections ?? [];
  });
  const liveSectionListed = $derived(
    !!item.liveSection && listedHeaders.some((section) => section.id === item.liveSection?.id),
  );

  // Ensure an open group or expanded section fetches whenever its range changes
  // (e.g. a timeline_delta grows [startSeq, endSeq], transitions 1 -> 2, or
  // remounts with saved disclosure state).
  $effect(() => {
    if (!open) return;
    if (single && item.singleSection) {
      const rangeKey = condensedRangeKey(item.singleSection.startSeq, item.singleSection.endSeq);
      const msgState = sectionMessagesByKey[rangeKey];
      if (!msgState || msgState.status === 'idle') {
        onRequestSectionMessages(item.singleSection.startSeq, item.singleSection.endSeq);
      }
      return;
    }
    if (!headers || headers.status === 'idle') {
      onRequestHeaders();
    }
  });

  $effect(() => {
    if (!open || single) return;
    for (const section of listedHeaders) {
      if (!expandedIds.includes(section.id)) continue;
      const rangeKey = condensedRangeKey(section.startSeq, section.endSeq);
      const msgState = sectionMessagesByKey[rangeKey];
      if (!msgState || msgState.status === 'idle') {
        onRequestSectionMessages(section.startSeq, section.endSeq);
      }
    }
  });

  const mixedSenders = $derived(
    new Set(listedHeaders.map((section) => section.sender.label)).size > 1,
  );

  const NESTED_ROW_DIMMED =
    'opacity-60 transition-opacity duration-spring-fast group-hover/update-row:opacity-100 motion-reduce:transition-none';
  const PINNED_OFFSET = 'calc(var(--chat-pinned-prompt-height, 0px) + var(--space-2))';
  const STUCK_BAND_GAP_CLASS =
    "before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-2 before:bg-background before:content-['']";

  function iconForKind(kind: CondensedUpdateKind, failed: boolean) {
    if (failed) return faCircleXmark;
    if (kind === 'script') return faTerminal;
    if (kind === 'pr') return faCodePullRequest;
    if (kind === 'hook') return faHourglass;
    return faBell;
  }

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

  function disclosureId(sectionId: string) {
    return backgroundUpdateSectionDisclosureId(groupId, sectionId);
  }

  function expandForSearch(sectionId: string) {
    if (!expandedIds.includes(sectionId)) {
      searchOpenedIds.add(sectionId);
      expandedIds = [...expandedIds, sectionId];
    }
    if (!open) {
      searchOwnsList = true;
      open = true;
    }
    persist();
  }

  function restoreSearch(sectionId: string) {
    if (searchOpenedIds.delete(sectionId)) {
      expandedIds = expandedIds.filter((candidate) => candidate !== sectionId);
    }
    if (searchOwnsList && searchOpenedIds.size === 0) {
      open = false;
      searchOwnsList = false;
    }
    persist();
  }

  function toggleList() {
    const list = document.getElementById(listId);
    const hadFocus = !!list?.contains(document.activeElement);
    const row = summaryRef?.closest<HTMLElement>('[data-request-updates-summary]') ?? null;
    if (open) preserveStickyCollapse(row);
    open = !open;
    searchOwnsList = false;
    persist();
    if (open) {
      if (single && item.singleSection) {
        onRequestSectionMessages(item.singleSection.startSeq, item.singleSection.endSeq);
      } else {
        onRequestHeaders();
      }
    }
    if (hadFocus) void tick().then(() => summaryRef?.focus({ preventScroll: true }));
  }

  function toggleRow(section: CondensedUpdateHeader, header: HTMLElement | null) {
    const next = !expandedIds.includes(section.id);
    if (!next) preserveStickyCollapse(header);
    searchOpenedIds.delete(section.id);
    searchOwnsList = false;
    expandedIds = next
      ? [...expandedIds, section.id]
      : expandedIds.filter((candidate) => candidate !== section.id);
    persist();
    if (next) {
      onRequestSectionMessages(section.startSeq, section.endSeq);
    }
  }

  function bodyTransition(node: Element) {
    return safeDisclosureTransition(node, { tier: 'moderate' });
  }
</script>

{#snippet summaryStatus()}
  {#if hasLiveSection && !anyFailure}
    <span
      class="-ms-0.5 flex size-4 shrink-0 items-center justify-center opacity-60 transition-opacity duration-spring-fast group-hover/work-summary:opacity-100 motion-reduce:transition-none"
      ><IntentMarkLoader size={14} /></span
    >
  {/if}
{/snippet}

<div
  class={cn(OPERATIONAL_GROUP_CONTENT_CLASS, REQUEST_OPERATIONAL_GUTTER_CLASS, 'mt-6 w-full')}
  hidden={item.visibleUpdateCount === 0 && !hasLiveSection}
  data-request-background-group={item.id}
  data-daemon-updates-group=""
  data-chat-search-disclosure-id={backgroundUpdatesGroupDisclosureId(groupId)}
  data-chat-search-expanded={open &&
    listedHeaders.length > 0 &&
    listedHeaders.every((section) => single || expandedIds.includes(section.id))}
  use:searchDisclosureEvents={{
    onExpand: () => {
      if (listedHeaders.length === 0) {
        if (!open) {
          searchOwnsList = true;
          open = true;
          persist();
        }
        return;
      }
      for (const section of listedHeaders) expandForSearch(section.id);
    },
    onRestore: () => {
      if (listedHeaders.length === 0) {
        if (searchOwnsList && searchOpenedIds.size === 0) {
          open = false;
          searchOwnsList = false;
          persist();
        }
        return;
      }
      for (const section of listedHeaders) restoreSearch(section.id);
    },
  }}
>
  {#each listedHeaders.filter(() => !open) as section (section.id)}
    <div
      hidden
      data-chat-search-disclosure-id={disclosureId(section.id)}
      data-chat-search-expanded={false}
      use:searchDisclosureEvents={{
        onExpand: () => expandForSearch(section.id),
        onRestore: () => restoreSearch(section.id),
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
      aria-busy={hasLiveSection ? true : undefined}
      aria-label={[
        countLabel,
        senders,
        hasLiveSection ? m.chat_turnActivity_working_label() : '',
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

  {#if hasLiveSection && item.liveSection && renderLivePreview && !open && !previewElsewhere}
    <div class={CHAT_OPERATIONAL_CONTAINER_CLASS}>
      <div
        class="min-w-0 pt-2.5 empty:hidden"
        data-operational-preview-content
        data-testid="request-background-streaming-preview"
      >
        {@render renderLivePreview(item.liveSection.message, item.liveSection.sender.label)}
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
      {#if !single && headers?.status === 'loading' && listedHeaders.length === 0}
        <div
          class="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground"
          data-testid="daemon-updates-headers-loading"
        >
          <IntentMarkLoader size={12} />
          <span>{m.chat_chatMessage_loading_label()}</span>
        </div>
      {:else if !single && headers?.status === 'error' && listedHeaders.length === 0}
        <div
          class="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground"
          data-testid="daemon-updates-headers-error"
        >
          <span>{m.chat_shared_actionFailed_label()}</span>
          <Button
            variant="ghost"
            size="sm"
            class="h-6 px-2 text-xs"
            onclick={onRequestHeaders}
            data-testid="daemon-updates-headers-retry"
          >
            {m.chat_shared_retry_label()}
          </Button>
        </div>
      {/if}

      {#each listedHeaders as section (section.id)}
        {@const expanded = single || expandedIds.includes(section.id)}
        {@const rangeKey = condensedRangeKey(section.startSeq, section.endSeq)}
        {@const msgState = sectionMessagesByKey[rangeKey]}
        {@const sectionMessages = msgState?.messages ?? []}
        {@const isLive = item.liveSection?.id === section.id}
        {@const liveMessage = isLive ? item.liveSection?.message : undefined}
        {@const effectiveSectionMessages =
          liveMessage && !sectionMessages.some((candidate) => candidate.id === liveMessage.id)
            ? [...sectionMessages, liveMessage]
            : sectionMessages}
        {@const sender = section.sender.label}
        {@const preview = section.preview}
        <section
          class="relative min-w-0"
          data-request-background-update={section.id}
          data-request-background-item={expanded ? '' : undefined}
          data-chat-search-disclosure-id={disclosureId(section.id)}
          data-chat-search-expanded={expanded}
          use:searchDisclosureEvents={{
            onExpand: () => expandForSearch(section.id),
            onRestore: () => restoreSearch(section.id),
          }}
        >
          {#if !single}
            <header
              class={expanded
                ? `sticky z-20 min-w-0 pb-2 ${PINNED_PROMPT_BAND_CLASS} ${STUCK_BAND_GAP_CLASS}`
                : 'min-w-0'}
              style:top={expanded
                ? `calc(${PINNED_OFFSET} + var(--request-updates-summary-height, 0px) + var(--space-2))`
                : undefined}
            >
              <h3 class="min-w-0">
                <Button
                  variant="plain"
                  class={cn(
                    CHAT_OPERATIONAL_ROW_CLASS,
                    'group/update-row text-left text-muted-foreground focus-visible:underline focus-visible:underline-offset-2 focus:not-focus-visible:outline-none focus:not-focus-visible:ring-0',
                  )}
                  wrapContent={false}
                  aria-expanded={expanded}
                  aria-busy={isLive || msgState?.status === 'loading' || undefined}
                  onclick={(event) =>
                    toggleRow(
                      section,
                      (event.currentTarget as HTMLElement).closest<HTMLElement>('header'),
                    )}
                  data-testid="request-background-toggle"
                >
                  <span
                    class={cn(
                      CHAT_OPERATIONAL_LEADING_CLASS,
                      !section.hasFailure && NESTED_ROW_DIMMED,
                    )}
                    aria-hidden="true"
                  >
                    {#if isLive && !section.hasFailure}
                      <IntentMarkLoader size={16} />
                    {:else if section.sender.agentId && !section.hasFailure}
                      <UpdateSourceAvatar agentId={section.sender.agentId} />
                    {:else}
                      <span
                        class="inline-flex items-center justify-center {section.hasFailure
                          ? 'text-danger'
                          : 'text-muted-foreground'}"
                      >
                        <Fa
                          icon={iconForKind(section.kind, section.hasFailure)}
                          size={14}
                          class="size-3.5!"
                        />
                      </span>
                    {/if}
                  </span>
                  <span
                    class="@container flex min-w-0 items-center gap-2 {NESTED_ROW_DIMMED}"
                    data-operational-summary
                    data-testid="request-background-source"
                  >
                    {#if preview}
                      <span class="flex min-w-0 flex-1 items-baseline gap-1.5">
                        {#if mixedSenders && sender}
                          <span
                            class="hidden min-w-0 max-w-1/3 shrink-0 truncate @sm:block"
                            data-testid="request-background-sender"
                            use:truncatedTitle={sender}>{sender}</span
                          >
                          <span class="hidden shrink-0 @sm:inline" aria-hidden="true">·</span>
                        {/if}
                        <span
                          class="min-w-0 flex-1 truncate"
                          data-testid="request-background-preview"
                          use:truncatedTitle={preview}>{preview}</span
                        >
                      </span>
                    {:else}
                      <span class="min-w-0 truncate" use:truncatedTitle={sender}>{sender}</span>
                    {/if}
                  </span>
                  <span
                    class="type-body shrink-0 whitespace-nowrap tabular-nums {NESTED_ROW_DIMMED}"
                    data-testid="request-background-trigger"
                  >
                    {#if section.timestamp}
                      <time datetime={section.timestamp}>{formatTime(section.timestamp)}</time>
                    {/if}
                  </span>
                </Button>
              </h3>
            </header>
          {/if}

          {#if expanded}
            <div
              class:single-update-body={single}
              class="min-w-0 space-y-2 pt-1 pb-3 pr-3 {single
                ? 'pl-3'
                : summaryMarked
                  ? 'pl-8'
                  : 'pl-10'}"
              transition:bodyTransition
              onintroend={() => panel.refreshGeometry()}
            >
              {#if msgState?.status === 'loading' && sectionMessages.length === 0}
                <div
                  class="flex items-center gap-2 py-1 text-xs text-muted-foreground"
                  data-testid="daemon-update-messages-loading"
                >
                  <IntentMarkLoader size={12} />
                  <span>{m.chat_chatMessage_loading_label()}</span>
                </div>
                {#if liveMessage}
                  {@render renderSectionMessages(section, [liveMessage], true)}
                {/if}
              {:else if msgState?.status === 'error' && sectionMessages.length === 0}
                <div
                  class="flex items-center gap-2 py-1 text-xs text-muted-foreground"
                  data-testid="daemon-update-messages-error"
                >
                  <span>{m.chat_shared_actionFailed_label()}</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    class="h-6 px-2 text-xs"
                    onclick={() => onRequestSectionMessages(section.startSeq, section.endSeq)}
                    data-testid="daemon-update-messages-retry"
                  >
                    {m.chat_shared_retry_label()}
                  </Button>
                </div>
                {#if liveMessage}
                  {@render renderSectionMessages(section, [liveMessage], true)}
                {/if}
              {:else if effectiveSectionMessages.length > 0}
                {@render renderSectionMessages(section, effectiveSectionMessages, isLive)}
                {#if msgState?.status === 'error'}
                  <div
                    class="flex items-center gap-2 py-1 text-xs text-muted-foreground"
                    data-testid="daemon-update-messages-error"
                  >
                    <span>{m.chat_shared_actionFailed_label()}</span>
                    <Button
                      variant="ghost"
                      size="sm"
                      class="h-6 px-2 text-xs"
                      onclick={() =>
                        onRequestSectionMessages(
                          section.startSeq,
                          section.endSeq,
                          Boolean(msgState.nextToken),
                        )}
                      data-testid="daemon-update-messages-retry"
                    >
                      {m.chat_shared_retry_label()}
                    </Button>
                  </div>
                {:else if msgState?.nextToken}
                  <Button
                    variant="ghost"
                    size="sm"
                    class="text-xs text-muted-foreground"
                    disabled={msgState.status === 'loading'}
                    onclick={() => onRequestSectionMessages(section.startSeq, section.endSeq, true)}
                    data-testid="daemon-update-messages-load-more"
                  >
                    {msgState.status === 'loading'
                      ? m.chat_chatMessage_loading_label()
                      : m.chat_chatMessage_showMore_label()}
                  </Button>
                {/if}
              {/if}
            </div>
          {:else if isLive && liveMessage && renderLivePreview}
            <div
              class="min-w-0 pt-1 pb-3 pr-3 {summaryMarked ? 'pl-8' : 'pl-10'}"
              data-operational-preview-content
              data-testid="request-background-streaming-preview"
            >
              {@render renderLivePreview(
                liveMessage,
                section.sender.label || item.liveSection?.sender.label || '',
              )}
            </div>
          {/if}
        </section>
      {/each}

      {#if !single && headers?.status === 'error' && listedHeaders.length > 0}
        <div
          class="flex items-center gap-2 px-3 py-1 text-xs text-muted-foreground"
          data-testid="daemon-updates-headers-error"
        >
          <span>{m.chat_shared_actionFailed_label()}</span>
          <Button
            variant="ghost"
            size="sm"
            class="h-6 px-2 text-xs"
            onclick={headers.nextToken ? onLoadMoreHeaders : onRequestHeaders}
            data-testid="daemon-updates-headers-retry"
          >
            {m.chat_shared_retry_label()}
          </Button>
        </div>
      {:else if !single && headers?.nextToken}
        <div class="px-3 py-1">
          <Button
            variant="ghost"
            size="sm"
            class="text-xs text-muted-foreground"
            disabled={headers.status === 'loading'}
            onclick={onLoadMoreHeaders}
            data-testid="daemon-updates-headers-load-more"
          >
            {headers.status === 'loading'
              ? m.chat_chatMessage_loading_label()
              : m.chat_chatMessage_showMore_label()}
          </Button>
        </div>
      {/if}
      {#if !single && hasLiveSection && item.liveSection && renderLivePreview && !liveSectionListed}
        <div class={CHAT_OPERATIONAL_CONTAINER_CLASS}>
          <div
            class="min-w-0 pt-2.5 empty:hidden"
            data-operational-preview-content
            data-testid="request-background-streaming-preview"
          >
            {@render renderLivePreview(item.liveSection.message, item.liveSection.sender.label)}
          </div>
        </div>
      {/if}
    </div>
  {/if}
</div>
