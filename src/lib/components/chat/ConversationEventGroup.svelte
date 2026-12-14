<script lang="ts">
  import { onDestroy, untrack, type Snippet } from 'svelte';
  import Fa from 'svelte-fa';
  import { faBell } from '@fortawesome/free-solid-svg-icons';
  import { m } from '$shared/paraglide/messages.js';
  import { formatInteger } from '$lib/i18n/format';
  import { animatedHeight } from '$lib/motion';
  import ChatOperationalRow from './ChatOperationalRow.svelte';
  import { CHAT_OPERATIONAL_ICON_CLASS } from './operational-disclosure-row';
  import { useOperationalPanel } from './operational-panel.svelte';
  import { groupDisclosureId, responseEventsDisclosurePath } from './chat-search-disclosure';

  let {
    responseKey,
    count,
    failureCount = 0,
    isStreaming = false,
    onCollapse,
    children,
  }: {
    responseKey: string;
    count: number;
    failureCount?: number;
    isStreaming?: boolean;
    onCollapse?: (header: HTMLElement) => void;
    children: Snippet<[collapsed: boolean]>;
  } = $props();

  const panel = useOperationalPanel();
  const stateKey = responseEventsDisclosurePath(untrack(() => responseKey));
  const saved = untrack(() =>
    panel.state<{ expanded?: boolean; searchOwnsExpansion?: boolean }>(stateKey, () => ({})),
  );
  let expanded = $state(untrack(() => saved.expanded ?? false));
  let searchOwnsExpansion = untrack(() => saved.searchOwnsExpansion ?? false);
  const grouped = $derived(count > 1);
  const collapsed = $derived(grouped && !expanded);
  const failureLabel = $derived(
    failureCount === 1
      ? m.chat_failureRecovery_recorded_one()
      : failureCount > 1
        ? m.chat_failureRecovery_recorded_many({ count: formatInteger(failureCount) })
        : '',
  );
  let headerElement: HTMLDivElement | undefined = $state();
  let contentElement: HTMLDivElement | undefined = $state();
  const instanceId = $props.id();
  const detailsId = `conversation-events-${instanceId}`;
  let motion: ReturnType<typeof animatedHeight>;
  let observer: ResizeObserver | undefined;

  function releaseMotion() {
    observer?.disconnect();
    motion?.destroy?.();
    motion = undefined;
    panel.refreshGeometry();
  }

  function changeExpanded(next: boolean, animate = false) {
    if (next !== expanded) {
      if (!next && headerElement) onCollapse?.(headerElement);
      if (animate && contentElement) {
        const initialHeight = Number.parseFloat(getComputedStyle(contentElement).height);
        releaseMotion();
        observer ??= new ResizeObserver(() => panel.refreshGeometry());
        observer.observe(contentElement);
        motion = animatedHeight(contentElement, {
          open: true,
          tier: 'moderate',
          content: contentElement.firstElementChild as HTMLElement,
          initialHeight,
          onSettled: releaseMotion,
        });
      }
      expanded = next;
    }
    saved.expanded = next;
    saved.searchOwnsExpansion = searchOwnsExpansion;
  }

  function toggle() {
    searchOwnsExpansion = false;
    changeExpanded(!expanded, true);
  }

  function expandForSearch() {
    if (expanded) return;
    searchOwnsExpansion = true;
    changeExpanded(true);
  }

  function restoreSearchExpansion() {
    if (!searchOwnsExpansion) return;
    searchOwnsExpansion = false;
    changeExpanded(false);
  }

  onDestroy(() => {
    observer?.disconnect();
    motion?.destroy?.();
  });
</script>

<div data-response-event-group={grouped ? responseKey : undefined} class="min-w-0">
  {#if grouped}
    <div bind:this={headerElement} class="bg-background py-2">
      <ChatOperationalRow
        interactive
        expanded={!collapsed}
        controls={detailsId}
        ariaLabel={[
          m.chat_eventWakeup_eventCount_many({ count: formatInteger(count) }),
          failureLabel,
          isStreaming ? m.chat_turnActivity_working_label() : '',
        ]
          .filter(Boolean)
          .join(', ')}
        title=""
        showChevron={false}
        streaming={isStreaming}
        disclosureTestId="conversation-events-toggle"
        searchDisclosureId={groupDisclosureId(stateKey)}
        onSearchExpand={expandForSearch}
        onSearchRestore={restoreSearchExpansion}
        onclick={toggle}
      >
        {#snippet leading()}
          <Fa icon={faBell} size={16} class={CHAT_OPERATIONAL_ICON_CLASS} />
        {/snippet}
        {#snippet summary()}
          <span class="flex min-w-0 items-baseline gap-2">
            <span>{m.chat_eventSubscriptions_eventsHeading_label()}</span>
            <span class="text-muted-foreground">{formatInteger(count)}</span>
            {#if failureLabel}<span
                class="min-w-0 truncate text-danger"
                data-testid="conversation-events-failures">{failureLabel}</span
              >{/if}
            <span class="ml-auto shrink-0 text-muted-foreground"
              >{collapsed
                ? m.workspace_activityPreview_showMore_label()
                : m.workspace_activityPreview_showLess_label()}</span
            >
          </span>
        {/snippet}
      </ChatOperationalRow>
    </div>
  {/if}
  <div bind:this={contentElement} id={detailsId}>
    <div class="flow-root">{@render children(collapsed)}</div>
  </div>
</div>
