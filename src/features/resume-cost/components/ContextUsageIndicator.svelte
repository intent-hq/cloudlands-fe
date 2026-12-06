<script lang="ts">
  /**
   * Agent header chip (resume cost): the agent's context size, e.g. "352K /
   * 1M", from `contextUsage`. Hidden until the provider reports one. When the
   * daemon gives a cache expiry (`agentCompact: 1`), the cache has expired and
   * the context is at or above the prompt threshold, the chip adds "cache
   * expired": the next message re-sends the whole context.
   */
  import { untrack } from 'svelte';
  import { Tooltip } from '$lib/components/ui/tooltip';
  import { formatCompactNumber } from '$lib/i18n/format';
  import { cn } from '$lib/utils';
  import { m } from '$shared/paraglide/messages.js';
  import type { AgentContextUsage } from '$shared/types/agent-session';
  import { isExpiredAboveThreshold } from '../utils/resume-prompt';

  interface Props {
    usage: AgentContextUsage | null | undefined;
    /** `agents.resumePromptThresholdTokens`: smaller contexts never show "cache expired". */
    thresholdTokens: number;
    /** `agentCompact: 1`; older daemons give no cache expiry. */
    cacheStateSupported: boolean;
    /** Injected clock for previews and tests. */
    now?: () => number;
  }

  let { usage, thresholdTokens, cacheStateSupported, now = Date.now }: Props = $props();

  const expiresAt = $derived(
    cacheStateSupported && usage?.cacheExpiresAt ? Date.parse(usage.cacheExpiresAt) : NaN,
  );
  let clock = $state(now());
  // Re-render once when the cache expires, not on a polling interval.
  $effect(() => {
    const at = expiresAt;
    const started = now();
    untrack(() => (clock = started));
    if (!Number.isFinite(at) || at <= started) return;
    const timer = setTimeout(() => (clock = now()), Math.min(at - started + 50, 2 ** 31 - 1));
    return () => clearTimeout(timer);
  });

  const expired = $derived(
    cacheStateSupported && isExpiredAboveThreshold(usage, thresholdTokens, clock),
  );
  const sizeLabel = $derived(
    usage
      ? m.resumeCost_header_size_label({
          used: formatCompactNumber(usage.used),
          size: formatCompactNumber(usage.size),
        })
      : '',
  );
</script>

{#if usage}
  <Tooltip
    side="bottom"
    delayDuration={300}
    content={expired ? m.resumeCost_header_expired_tooltip() : m.resumeCost_header_size_tooltip()}
  >
    <span
      class={cn(
        'type-caption inline-flex shrink-0 items-center gap-1 whitespace-nowrap px-1.5 tabular-nums',
        expired ? 'text-warning-ink' : 'text-subtle',
      )}
      role="status"
      aria-label={expired
        ? m.resumeCost_header_expired_ariaLabel({ size: sizeLabel })
        : m.resumeCost_header_size_ariaLabel({ size: sizeLabel })}
      data-testid="context-usage-indicator"
      data-cache-expired={expired || undefined}
    >
      {sizeLabel}
      {#if expired}
        <span aria-hidden="true">·</span>
        {m.resumeCost_header_expired_label()}
      {/if}
    </span>
  </Tooltip>
{/if}
