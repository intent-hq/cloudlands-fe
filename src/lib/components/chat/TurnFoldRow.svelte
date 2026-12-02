<!--
  The "Worked for X" row above a finished turn's final reply. The renderer
  passes the folded blocks as `details`, which open and close with the same
  disclosure motion as a tool group. A row that settles in view grows in.
-->
<script lang="ts">
  import Fa from 'svelte-fa';
  import { onDestroy, type Snippet } from 'svelte';
  import { m } from '$shared/paraglide/messages.js';
  import { formatCompactDuration } from '$lib/i18n/format';
  import { faArrowsInLineVertical, faArrowsOutLineVertical } from '$lib/icons/phosphor-icons';
  import ChatOperationalRow from './ChatOperationalRow.svelte';
  import { safeDisclosureTransition } from './disclosure-motion';
  import { useOperationalPanel } from './operational-panel.svelte';
  import {
    CHAT_OPERATIONAL_ICON_CLASS,
    OPERATIONAL_PRIMARY_CLASS,
  } from './operational-disclosure-row';
  import { TURN_FOLD_DISCLOSURE_ID } from './turn-fold';

  interface Props {
    durationMs: number | undefined;
    expanded?: boolean;
    /** Retained across row remounts (virtualized transcript). */
    saved: { expanded?: boolean; searchOwnsExpansion?: boolean };
    /** The folded blocks, rendered while the row is open. */
    details: Snippet;
    detailsClass?: string;
    /** The turn just finished in view: open on mount, then fold closed. */
    settle?: boolean;
  }

  let {
    durationMs,
    expanded = $bindable(false),
    saved,
    details,
    detailsClass = '',
    settle = false,
  }: Props = $props();

  const panel = useOperationalPanel();
  let triggerEl: HTMLButtonElement | null = $state(null);
  let contentEl: HTMLElement | undefined = $state();
  const instanceId = $props.id();
  const detailsId = `turn-fold-details-${instanceId}`;
  // Two-phase close, as in ResponseGroup: the body turns inert before its
  // outro, then `expanded` flips in the next batch.
  let isClosing = $state(false);
  $effect(() => {
    if (isClosing) expanded = false;
  });

  // svelte-ignore state_referenced_locally -- search ownership survives remounts.
  let searchOwnsExpansion = saved.searchOwnsExpansion ?? false;

  function setExpanded(next: boolean) {
    saved.expanded = next;
    saved.searchOwnsExpansion = searchOwnsExpansion;
    if (next) {
      isClosing = false;
      expanded = true;
      return;
    }
    if (!expanded) return;
    if (contentEl?.contains(document.activeElement)) triggerEl?.focus({ preventScroll: true });
    isClosing = true;
  }

  // Same pause before folding as a tool group after its stream ends.
  const SETTLE_DELAY_MS = 800;
  let settleTimer: ReturnType<typeof setTimeout> | null = null;
  let settlePending = $state(false);
  function clearSettleTimer() {
    if (settleTimer) clearTimeout(settleTimer);
    settleTimer = null;
    settlePending = false;
  }
  // svelte-ignore state_referenced_locally -- decided once, when the fold first mounts.
  const settling = settle && saved.expanded === undefined;
  if (settling) {
    expanded = true;
    settlePending = true;
    settleTimer = setTimeout(() => {
      settleTimer = null;
      settlePending = false;
      setExpanded(false);
    }, SETTLE_DELAY_MS);
  }
  onDestroy(clearSettleTimer);

  // A settling row grows in, so the work below it does not jump down a row;
  // any other mount (reload, remount) appears in place.
  function rowIntro(
    node: Element,
    params?: Parameters<typeof safeDisclosureTransition>[1],
    options?: Parameters<typeof safeDisclosureTransition>[2],
  ) {
    return settling ? safeDisclosureTransition(node, params, options) : { duration: 0 };
  }

  function toggle() {
    clearSettleTimer();
    searchOwnsExpansion = false;
    setExpanded(!expanded);
  }

  // While settling, the row reports itself closed to search, so a match inside
  // takes over the open fold and the settle timer does not close it.
  function expandForSearch() {
    const wasSettling = settlePending;
    clearSettleTimer();
    if (expanded && !wasSettling) return;
    searchOwnsExpansion = true;
    setExpanded(true);
  }

  // The folded rows render only once the operational panel sees them on screen.
  // Their own window does not resize while the details grow, so re-read the
  // geometry as the details change height, as a tool group's watched row does.
  function trackGeometry(node: HTMLElement) {
    const observer = new ResizeObserver(() => panel.refreshGeometry());
    observer.observe(node);
    return { destroy: () => observer.disconnect() };
  }

  function restoreSearchExpansion() {
    if (!searchOwnsExpansion) return;
    searchOwnsExpansion = false;
    setExpanded(false);
  }

  const label = $derived(
    durationMs === undefined
      ? m.chat_turnFold_worked_label()
      : m.chat_turnFold_workedFor_label({
          duration: formatCompactDuration(Math.max(1000, durationMs)),
        }),
  );
</script>

{#snippet leading()}
  <span class="flex" class:muted={!expanded}>
    <Fa
      icon={expanded ? faArrowsOutLineVertical : faArrowsInLineVertical}
      size={16}
      class={CHAT_OPERATIONAL_ICON_CLASS}
    />
  </span>
{/snippet}

{#snippet summary()}
  <span class="font-normal {OPERATIONAL_PRIMARY_CLASS}" class:muted={!expanded}>{label}</span>
{/snippet}

<div in:rowIntro|global>
  <ChatOperationalRow
    {leading}
    {summary}
    interactive
    showChevron={false}
    {expanded}
    searchExpanded={expanded && !settlePending}
    controls={detailsId}
    ariaLabel={label}
    title={label}
    onclick={toggle}
    bind:triggerElement={triggerEl}
    testId="turn-fold"
    disclosureTestId="turn-fold-disclosure"
    searchDisclosureId={TURN_FOLD_DISCLOSURE_ID}
    onSearchExpand={expandForSearch}
    onSearchRestore={restoreSearchExpansion}
  />
</div>
<!-- Outside the header so its intro grows only the row, not the open work. -->
{#if expanded}
  <div
    bind:this={contentEl}
    use:trackGeometry
    id={detailsId}
    class={detailsClass}
    data-operational-expanded-content
    data-response-group-motion="height-opacity-y"
    inert={isClosing}
    aria-hidden={isClosing || undefined}
    transition:safeDisclosureTransition
  >
    {@render details()}
  </div>
{/if}

<style>
  @media (prefers-contrast: no-preference) {
    .muted {
      opacity: 0.75;
    }
  }
</style>
