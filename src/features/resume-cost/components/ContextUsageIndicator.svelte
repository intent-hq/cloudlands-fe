<script lang="ts">
  import { untrack } from 'svelte';
  import { Tooltip } from '$lib/components/ui/tooltip';
  import { menuItem } from '$lib/components/ui/menu';
  import { formatCompactNumber } from '$lib/i18n/format';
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
  const usedPercent = $derived(
    usage && usage.size > 0 ? Math.min(100, Math.max(0, (usage.used / usage.size) * 100)) : 0,
  );
</script>

{#if usage}
  <Tooltip
    class="w-full"
    side="bottom"
    delayDuration={300}
    content={expired ? m.resumeCost_header_expired_tooltip() : m.resumeCost_header_size_tooltip()}
  >
    <span
      class={menuItem({ class: 'py-1' })}
      role="status"
      aria-label={expired
        ? m.resumeCost_header_expired_ariaLabel({ size: sizeLabel })
        : m.resumeCost_header_size_ariaLabel({ size: sizeLabel })}
      data-testid="context-usage-indicator"
      data-cache-expired={expired || undefined}
    >
      <span
        class="first-line-icon w-(--menu-icon-size)"
        class:text-warning-ink={expired}
        aria-hidden="true"
      >
        <svg viewBox="0 0 16 16" class="size-4 -rotate-90" fill="none" stroke="currentColor">
          <circle cx="8" cy="8" r="6" stroke-width="1.5" class="opacity-30" />
          {#if usedPercent > 0}
            <circle
              cx="8"
              cy="8"
              r="6"
              pathLength="100"
              stroke-width="1.5"
              stroke-dasharray="{usedPercent} 100"
              stroke-linecap="round"
            />
          {/if}
        </svg>
      </span>
      <span class="min-w-0 tabular-nums">
        {m.resumeCost_header_size_ariaLabel({ size: sizeLabel })}
        {#if expired}
          <span class="whitespace-nowrap text-warning-ink">
            <span aria-hidden="true">·</span>
            {m.resumeCost_header_expired_label()}
          </span>
        {/if}
      </span>
    </span>
  </Tooltip>
{/if}
