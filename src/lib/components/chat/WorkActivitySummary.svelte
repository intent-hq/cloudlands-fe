<script lang="ts">
  import Fa from 'svelte-fa';
  import { faChevronRight } from '@fortawesome/free-solid-svg-icons';

  let {
    label,
    durationLabel = '',
    expanded = false,
  }: {
    label: string;
    durationLabel?: string;
    expanded?: boolean;
  } = $props();
</script>

<!-- The owning disclosure supplies the accessible name. -->
<span
  class="inline-flex max-w-full items-center gap-1.5 align-middle text-muted-foreground/60"
  aria-hidden="true"
>
  <span class="min-w-0 truncate"
    >{label}{#if durationLabel}{' '}<span class="tabular-nums" data-testid="turn-activity-duration"
        >{durationLabel}</span
      >{/if}</span
  >
  <Fa
    icon={faChevronRight}
    size={12}
    class="size-3! shrink-0 transition-transform duration-spring-fast motion-reduce:transition-none {expanded
      ? 'rotate-90'
      : ''}"
  />
</span>
