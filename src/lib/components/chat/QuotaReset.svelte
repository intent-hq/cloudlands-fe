<!-- @catalog-exempt: rendered in the failure-notices preview -->
<script lang="ts">
  import * as Tooltip from '$lib/components/ui/tooltip';

  let { warning, resetAt, inset }: { warning: string; resetAt: number; inset: string } = $props();
  let now = $state(Date.now());
  const remaining = $derived(resetAt - now);
  const date = $derived(new Date(resetAt));

  $effect(() => {
    if (remaining <= 0) return;
    const timer = setTimeout(() => (now = Date.now()), Math.min(60000, resetAt - Date.now()));
    return () => clearTimeout(timer);
  });

  function duration(milliseconds: number) {
    const minutes = Math.floor(milliseconds / 60000);
    if (minutes < 1) return '<1m';
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return [h && `${h}h`, m && `${m}m`].filter(Boolean).join('');
  }
</script>

<div class={inset} data-assistant-prose="quota">
  {warning}
  {#if remaining <= 0}
    Quota reset at <time datetime={date.toISOString()}>{date.toLocaleString()}</time>.
  {:else}
    <Tooltip.Provider>
      <Tooltip.Root>
        <Tooltip.Trigger>
          {#snippet child({ props })}
            <time {...props} datetime={date.toISOString()} class="tabular-nums">
              Resets in {duration(remaining)}.</time
            >
          {/snippet}
        </Tooltip.Trigger>
        <Tooltip.Content side="bottom">{date.toLocaleString()}</Tooltip.Content>
      </Tooltip.Root>
    </Tooltip.Provider>
  {/if}
</div>
