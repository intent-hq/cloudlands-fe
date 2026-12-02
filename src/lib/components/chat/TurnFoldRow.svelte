<!--
  The "Worked for X" row above a finished turn's final reply. It only owns the
  disclosure state; the message renderer hides or shows the folded blocks.
-->
<script lang="ts">
  import Fa from 'svelte-fa';
  import { m } from '$shared/paraglide/messages.js';
  import { formatCompactDuration } from '$lib/i18n/format';
  import { faArrowsInLineVertical, faArrowsOutLineVertical } from '$lib/icons/phosphor-icons';
  import ChatOperationalRow from './ChatOperationalRow.svelte';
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
    class?: string;
  }

  let { durationMs, expanded = $bindable(false), saved, class: className = '' }: Props = $props();

  // svelte-ignore state_referenced_locally -- search ownership survives remounts.
  let searchOwnsExpansion = saved.searchOwnsExpansion ?? false;

  function setExpanded(next: boolean) {
    expanded = next;
    saved.expanded = next;
    saved.searchOwnsExpansion = searchOwnsExpansion;
  }

  function toggle() {
    searchOwnsExpansion = false;
    setExpanded(!expanded);
  }

  function expandForSearch() {
    if (expanded) return;
    searchOwnsExpansion = true;
    setExpanded(true);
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

<ChatOperationalRow
  {leading}
  {summary}
  interactive
  showChevron={false}
  {expanded}
  ariaLabel={label}
  title={label}
  onclick={toggle}
  testId="turn-fold"
  class={className}
  disclosureTestId="turn-fold-disclosure"
  searchDisclosureId={TURN_FOLD_DISCLOSURE_ID}
  onSearchExpand={expandForSearch}
  onSearchRestore={restoreSearchExpansion}
/>

<style>
  @media (prefers-contrast: no-preference) {
    .muted {
      opacity: 0.75;
    }
  }
</style>
