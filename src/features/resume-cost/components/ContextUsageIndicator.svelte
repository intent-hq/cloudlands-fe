<script lang="ts">
  /**
   * Context usage and actions for the agent tab menu or the composer.
   */
  import { tick, untrack } from 'svelte';
  import { Button } from '$lib/components/ui/button';
  import * as Menu from '$lib/components/ui/menu';
  import * as Popover from '$lib/components/ui/popover';
  import { Tooltip } from '$lib/components/ui/tooltip';
  import { formatCompactNumber, formatNumber, formatSalientDuration } from '$lib/i18n/format';
  import { cn } from '$lib/utils';
  import { m } from '$shared/paraglide/messages.js';
  import type { AgentContextUsage } from '$shared/types/agent-session';
  import {
    computeContextUsageMetrics,
    CONTEXT_DANGER_RATIO,
    CONTEXT_WARNING_RATIO,
    type ContextUsageMetrics,
    type ContextUsageTone,
  } from '../utils/context-usage-metrics';

  const RING_RADIUS = 7.5;
  const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

  interface Props {
    placement?: 'composer' | 'menu';
    usage: AgentContextUsage | null | undefined;
    /** `agents.resumePromptThresholdTokens`: smaller contexts never show the expired cue. */
    thresholdTokens: number;
    /** `agentCompact: 1`; older daemons give no cache expiry. */
    cacheStateSupported: boolean;
    /** Whether Compact is offered in the popover. */
    canCompact?: boolean;
    /** True when the agent supports compacting, but a turn is running. */
    compactDisabled?: boolean;
    /** Whether Hand off is offered in the popover. */
    canHandOff?: boolean;
    /** Dispatches standalone `agent.compact`. */
    onCompact?: () => void | Promise<unknown>;
    /** Opens the hand-off modal with any current composer draft. */
    onHandOff?: () => void;
    /** Controlled popover open state (previews and tests). */
    open?: boolean;
    /** Render the popover inline in static layout (previews). */
    staticPosition?: boolean;
    /** Portal the popover to body (disable in static previews/tests if needed). */
    portal?: boolean;
    /** Optional local portal target for tooltips. */
    tooltipPortalTarget?: Element | string;
    /** Injected clock for previews and tests. */
    now?: () => number;
  }

  let {
    placement = 'composer',
    usage,
    thresholdTokens,
    cacheStateSupported,
    canCompact = false,
    compactDisabled = false,
    canHandOff = false,
    onCompact,
    onHandOff,
    open = $bindable(false),
    staticPosition = false,
    portal = true,
    tooltipPortalTarget,
    now = Date.now,
  }: Props = $props();

  const expiresAt = $derived(
    cacheStateSupported && usage?.cacheExpiresAt ? Date.parse(usage.cacheExpiresAt) : NaN,
  );
  // svelte-ignore state_referenced_locally -- initial clock snapshot; refreshed by the effects below
  let clock = $state(now());
  let compacting = $state(false);

  // Re-render once when the cache expires, not on a polling interval.
  $effect(() => {
    const at = expiresAt;
    const started = now();
    untrack(() => (clock = started));
    if (!Number.isFinite(at) || at <= started) return;
    const timer = setTimeout(() => (clock = now()), Math.min(at - started + 50, 2 ** 31 - 1));
    return () => clearTimeout(timer);
  });

  // Refresh the remaining cache duration whenever the popover opens.
  $effect(() => {
    if (!open) return;
    untrack(() => (clock = now()));
  });

  const metrics = $derived(
    usage
      ? computeContextUsageMetrics(usage, {
          thresholdTokens,
          cacheStateSupported,
          now: clock,
        })
      : null,
  );

  const percentLabel = $derived(
    metrics ? formatNumber(metrics.ratio, { style: 'percent', maximumFractionDigits: 0 }) : '',
  );
  const usedLabel = $derived(metrics ? formatCompactNumber(metrics.used) : '');
  const sizeLabel = $derived(
    metrics
      ? m.resumeCost_header_size_label({
          used: formatCompactNumber(metrics.used),
          size: formatCompactNumber(metrics.size),
        })
      : '',
  );
  const remainingLabel = $derived(metrics ? formatCompactNumber(metrics.remaining) : '');

  const visibleRatio = $derived(
    metrics ? (metrics.used > 0 ? Math.max(metrics.ratio, 0.02) : 0) : 0,
  );
  const strokeDashoffset = $derived(RING_CIRCUMFERENCE * (1 - visibleRatio));
  const fillPercentStyle = $derived(metrics ? `${Math.round(metrics.ratio * 1000) / 10}%` : '0%');

  const toneTextClass = (tone: ContextUsageTone) =>
    tone === 'danger' ? 'text-danger' : tone === 'warning' ? 'text-warning-ink' : 'text-foreground';

  const toneRingClass = (tone: ContextUsageTone) =>
    tone === 'danger'
      ? 'text-danger'
      : tone === 'warning'
        ? 'text-warning-ink'
        : 'text-muted-foreground';

  const toneBarClass = (tone: ContextUsageTone) =>
    tone === 'danger' ? 'bg-danger' : tone === 'warning' ? 'bg-warning' : 'bg-foreground/70';

  const noticeText = $derived.by(() => {
    if (!metrics) return null;
    if (metrics.expiredAboveThreshold) {
      return m.resumeCost_context_expiredNotice_description({ used: usedLabel });
    }
    if (metrics.ratio >= CONTEXT_DANGER_RATIO) {
      return m.resumeCost_context_criticalNotice_description();
    }
    if (metrics.ratio >= CONTEXT_WARNING_RATIO) {
      return m.resumeCost_context_highNotice_description();
    }
    return null;
  });

  const triggerTooltip = $derived(
    metrics
      ? metrics.expiredAboveThreshold
        ? m.resumeCost_context_tooltipExpired({ percent: percentLabel, size: sizeLabel })
        : m.resumeCost_context_tooltip({ percent: percentLabel, size: sizeLabel })
      : '',
  );

  const triggerAriaLabel = $derived(
    metrics
      ? metrics.expiredAboveThreshold
        ? m.resumeCost_context_triggerExpired_ariaLabel({ percent: percentLabel, size: sizeLabel })
        : m.resumeCost_context_trigger_ariaLabel({ percent: percentLabel, size: sizeLabel })
      : '',
  );

  const showActions = $derived((canCompact && !!onCompact) || (canHandOff && !!onHandOff));

  async function handleCompact() {
    if (!onCompact || compacting || compactDisabled) return;
    compacting = true;
    open = false;
    try {
      await onCompact();
    } finally {
      compacting = false;
    }
  }

  function handleHandOff() {
    if (!onHandOff) return;
    open = false;
    onHandOff();
  }
</script>

{#snippet ring(metrics: ContextUsageMetrics)}
  <svg
    class={cn(
      'shrink-0 -rotate-90',
      placement === 'menu' ? 'size-4' : 'size-[18px]',
      metrics.expiredAboveThreshold ? 'text-warning-ink' : toneRingClass(metrics.tone),
    )}
    viewBox="0 0 20 20"
    aria-hidden="true"
  >
    <circle
      cx="10"
      cy="10"
      r={RING_RADIUS}
      fill="none"
      stroke="currentColor"
      stroke-width="2.1"
      opacity="0.22"
    />
    <circle
      cx="10"
      cy="10"
      r={RING_RADIUS}
      fill="none"
      stroke="currentColor"
      stroke-width="2.1"
      stroke-linecap="round"
      stroke-dasharray={RING_CIRCUMFERENCE}
      stroke-dashoffset={strokeDashoffset}
      class="transition-[stroke-dashoffset] duration-(--motion-fast) ease-(--ease-standard) motion-reduce:transition-none"
    />
  </svg>
{/snippet}

{#snippet breakdown(metrics: ContextUsageMetrics)}
  <div class="flex items-baseline justify-between gap-2">
    <span class="type-caption font-medium! text-foreground">
      {m.resumeCost_context_title()}
    </span>
    <span class={cn('type-caption font-medium! tabular-nums', toneTextClass(metrics.tone))}>
      {percentLabel}
    </span>
  </div>
  <div class="h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
    <div
      class={cn(
        'h-full rounded-full transition-[width] duration-(--motion-fast) ease-(--ease-standard) motion-reduce:transition-none',
        toneBarClass(metrics.tone),
      )}
      style:width={fillPercentStyle}
    ></div>
  </div>

  <div class="flex flex-col gap-1">
    <div class="flex items-baseline justify-between gap-2 type-caption">
      <span class="text-muted-foreground">{m.resumeCost_context_used_label()}</span>
      <span class="tabular-nums text-foreground">{sizeLabel}</span>
    </div>
    <div class="flex items-baseline justify-between gap-2 type-caption">
      <span class="text-muted-foreground">{m.resumeCost_context_remaining_label()}</span>
      <span class="tabular-nums text-foreground">{remainingLabel}</span>
    </div>
    {#if metrics.cacheRemainingMs !== null}
      <div class="flex items-baseline justify-between gap-2 type-caption">
        <span class="text-muted-foreground">{m.resumeCost_context_cache_label()}</span>
        {#if metrics.cacheExpired}
          <span class="font-medium! text-warning-ink">
            {m.resumeCost_context_cacheExpired_label()}
          </span>
        {:else}
          <span class="tabular-nums text-success">
            {m.resumeCost_context_cacheWarm_label({
              duration: formatSalientDuration(metrics.cacheRemainingMs),
            })}
          </span>
        {/if}
      </div>
    {/if}
  </div>
{/snippet}

{#if metrics}
  {#if placement === 'menu'}
    <Menu.Sub bind:open>
      <Menu.SubTrigger
        aria-label={triggerAriaLabel}
        data-testid="context-usage-menu-trigger"
        data-cache-expired={metrics.expiredAboveThreshold || undefined}
      >
        {#snippet leading()}{@render ring(metrics)}{/snippet}
        <span class="min-w-0 flex-1 tabular-nums">{sizeLabel}</span>
      </Menu.SubTrigger>
      <Menu.SubContent class="w-64" data-testid="context-usage-submenu">
        <div class="flex flex-col gap-2.5 px-2.5 py-1.5">
          {@render breakdown(metrics)}
        </div>
        {#if showActions}
          <Menu.Separator />
          {#if canCompact && onCompact}
            <Menu.CommandItem
              label={m.resumeCost_context_compact_label()}
              disabled={compactDisabled || compacting}
              onSelect={handleCompact}
              data-testid="context-usage-compact"
            />
          {/if}
          {#if canHandOff && onHandOff}
            <Menu.CommandItem
              label={m.resumeCost_context_handOff_label()}
              onSelect={async () => {
                await tick();
                handleHandOff();
              }}
              data-testid="context-usage-handoff"
            />
          {/if}
        {/if}
      </Menu.SubContent>
    </Menu.Sub>
  {:else}
    <Popover.Root bind:open>
      <Tooltip
        side="top"
        delayDuration={300}
        disabled={open}
        portalTarget={tooltipPortalTarget}
        content={triggerTooltip}
      >
        <Popover.Trigger>
          {#snippet child({ props })}
            <Button
              {...props}
              variant="ghost"
              size="icon-sm"
              active={open}
              class="shrink-0"
              aria-label={triggerAriaLabel}
              aria-expanded={open}
              data-testid="context-usage-indicator"
              data-cache-expired={metrics.expiredAboveThreshold || undefined}
              data-tone={metrics.tone}
            >
              {@render ring(metrics)}
            </Button>
          {/snippet}
        </Popover.Trigger>
      </Tooltip>

      <Popover.Content
        role="dialog"
        aria-label={m.resumeCost_context_title()}
        side="top"
        align="end"
        sideOffset={6}
        {portal}
        {staticPosition}
        class="flex w-72 flex-col gap-2.5 p-3"
        data-testid="context-usage-popover"
      >
        {@render breakdown(metrics)}

        {#if noticeText}
          <p
            class={cn(
              'rounded-(--radius-small) px-2.5 py-1.5 type-caption',
              metrics.tone === 'danger'
                ? 'bg-danger-background/10 text-danger'
                : 'bg-warning/10 text-warning-ink',
            )}
            data-testid="context-usage-notice"
          >
            {noticeText}
          </p>
        {/if}

        {#if showActions}
          <div
            class={cn(
              'grid gap-1.5 pt-0.5',
              canCompact && onCompact && canHandOff && onHandOff ? 'grid-cols-2' : 'grid-cols-1',
            )}
          >
            {#if canCompact && onCompact}
              <Tooltip
                side="top"
                disabled={!compactDisabled}
                portalTarget={tooltipPortalTarget}
                content={m.resumeCost_context_compactBusy_tooltip()}
                class="w-full"
              >
                <Button
                  variant={canHandOff && onHandOff ? 'outline' : 'primary'}
                  size="sm"
                  class="w-full"
                  disabled={compactDisabled || compacting}
                  onclick={handleCompact}
                  data-testid="context-usage-compact"
                >
                  {m.resumeCost_context_compact_label()}
                </Button>
              </Tooltip>
            {/if}
            {#if canHandOff && onHandOff}
              <Button
                variant="primary"
                size="sm"
                class="w-full"
                onclick={handleHandOff}
                data-testid="context-usage-handoff"
              >
                {m.resumeCost_context_handOff_label()}
              </Button>
            {/if}
          </div>
        {/if}
      </Popover.Content>
    </Popover.Root>
  {/if}
{/if}
