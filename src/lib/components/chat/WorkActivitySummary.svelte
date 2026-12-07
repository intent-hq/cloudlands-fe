<script lang="ts">
  import type { Snippet } from 'svelte';
  import Fa from 'svelte-fa';
  import { faChevronRight } from '@fortawesome/free-solid-svg-icons';

  let {
    label,
    durationLabel = '',
    detail = '',
    expanded = false,
    status,
    leading,
  }: {
    label: string;
    durationLabel?: string;
    /** Follows the label, which then carries the row's emphasis. */
    detail?: string;
    expanded?: boolean;
    status?: Snippet;
    /** Rendered before the label, e.g. a live loader. */
    leading?: Snippet;
  } = $props();
  const DIMMED =
    'opacity-60 transition-opacity duration-spring-fast group-hover/work-summary:opacity-100 motion-reduce:transition-none';
</script>

<!-- The owning disclosure supplies the accessible name. -->
<!-- Text and chevron dim together; a status mark keeps its own tone at full strength. -->
<span
  class="group/work-summary inline-flex max-w-full items-center gap-1.5 align-middle text-muted-foreground"
  aria-hidden="true"
>
  {@render leading?.()}
  <span class="min-w-0 truncate {DIMMED}"
    ><span class={detail ? 'font-medium' : undefined}>{label}</span>{#if durationLabel}{' '}<span
        class="tabular-nums"
        data-testid="turn-activity-duration">{durationLabel}</span
      >{/if}{#if detail}{' · '}<span data-testid="turn-activity-detail">{detail}</span>{/if}</span
  >
  {@render status?.()}
  <Fa
    icon={faChevronRight}
    size={12}
    class="size-3! shrink-0 transition-[transform,opacity] duration-spring-fast motion-reduce:transition-none {DIMMED} {expanded
      ? 'rotate-90'
      : ''}"
  />
</span>
