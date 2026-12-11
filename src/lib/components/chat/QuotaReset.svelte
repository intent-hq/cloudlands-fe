<!-- @catalog-exempt: rendered in the failure-notices preview -->
<script lang="ts">
  import * as Tooltip from '$lib/components/ui/tooltip';
  import { m } from '$shared/paraglide/messages.js';

  let { warning, resetAt, inset }: { warning: string; resetAt: number; inset: string } = $props();
  let now = $state(Date.now());
  const remaining = $derived(resetAt - now);
  const date = $derived(new Date(resetAt));

  $effect(() => {
    if (remaining <= 0) return;
    const delay = remaining > 59000 ? Math.min(60000, remaining - 59000) : remaining % 1000 || 1000;
    const timer = setTimeout(() => (now = Date.now()), delay);
    return () => clearTimeout(timer);
  });

  function duration(milliseconds: number) {
    const seconds = Math.ceil(milliseconds / 1000);
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    const h = Math.floor(minutes / 60);
    const mins = minutes % 60;
    return [h && `${h}h`, mins && `${mins}m`].filter(Boolean).join('');
  }
</script>

<div class={inset} data-assistant-prose="quota">
  {warning}
  {#if remaining <= 0}
    <time datetime={date.toISOString()}
      >{m.chat_quotaReset_at({ timestamp: date.toLocaleString() })}</time
    >
  {:else}
    <Tooltip.Provider>
      <Tooltip.Root>
        <Tooltip.Trigger>
          {#snippet child({ props })}
            <time {...props} datetime={date.toISOString()} class="tabular-nums">
              {m.chat_quotaReset_in({ duration: duration(remaining) })}</time
            >
          {/snippet}
        </Tooltip.Trigger>
        <Tooltip.Content side="bottom">{date.toLocaleString()}</Tooltip.Content>
      </Tooltip.Root>
    </Tooltip.Provider>
  {/if}
</div>
