<script lang="ts">
  /**
   * Usage Stats Overlay
   *
   * Full-screen overlay (blurs + dims the app behind) showing agentic usage
   * stats fetched via `stats.getUsage`. Header: 24H · Month · Year mode pill
   * plus a period dropdown (hidden in 24H mode — Spec D11). Card bodies are
   * placeholder slots filled in by follow-up tasks.
   *
   * The wire call lives in the stats read-service middleware; this component
   * only dispatches `loadUsageStatsRequested` and reads the `stats` slice.
   */
  import { fade } from '$lib/motion';
  import { registerWindowScrim } from '$lib/utils/window-scrim';
  import { Button } from '$lib/components/ui/button';
  import { Select } from '$lib/components/ui/select';
  import Fa from 'svelte-fa';
  import { faChevronDown, faDownload, faXmark } from '@fortawesome/free-solid-svg-icons';
  import AgentPassportCard from './AgentPassportCard.svelte';
  import ModelsCard from './ModelsCard.svelte';
  import ProvidersCard from './ProvidersCard.svelte';
  import TokensByHourCard from './TokensByHourCard.svelte';
  import TokensByMonthCard from './TokensByMonthCard.svelte';
  import CodeWrittenCard from './CodeWrittenCard.svelte';
  import ToolCallsCard from './ToolCallsCard.svelte';
  import AgentTeamCard from './AgentTeamCard.svelte';
  import ActivityStreakCard from './ActivityStreakCard.svelte';
  import {
    STATS_MODES,
    defaultPeriodKey,
    localTzOffsetMinutes,
    periodLabel,
    periodOptions,
    shortLabel,
    type StatsMode,
  } from './stats-period';
  import { selectStatsOverlayOpen } from '$store/renderer/slices/sidebar-nav/sidebar-nav-selectors';
  import { setStatsOverlayOpen } from '$store/renderer/slices/sidebar-nav/sidebar-nav-slice';
  import {
    selectStatsData,
    selectStatsError,
    selectStatsLoading,
    selectStatsMode,
    selectStatsPeriodKey,
  } from '$store/renderer/slices/stats/stats-selectors';
  import { loadUsageStatsRequested } from '$store/renderer/slices/stats/stats-slice';
  import { store as appStore } from '$store/renderer/store';
  import { m } from '$shared/paraglide/messages.js';
  import {
    exportCardPng,
    exportFileName,
    exportPeriodKey,
    type StatsCardName,
  } from './stats-export';
  import { withoutCachedTokens } from './stats-format';

  const isOpen$ = selectStatsOverlayOpen();
  const mode$ = selectStatsMode();
  const periodKey$ = selectStatsPeriodKey();
  const loading$ = selectStatsLoading();
  const error$ = selectStatsError();
  const data$ = selectStatsData();

  let dropdownOpen = $state(false);
  let showCached = $state(false);
  let backdropElement = $state<HTMLElement | null>(null);

  // Released as soon as the overlay starts closing, not once its fade finishes.
  $effect(() => {
    if (!$isOpen$ || !backdropElement) return;
    return registerWindowScrim(backdropElement);
  });
  const cardData = $derived($data$ && !showCached ? withoutCachedTokens($data$) : $data$);

  const available = $derived($data$?.availablePeriods ?? { months: [], years: [] });
  const options = $derived(periodOptions($mode$, available));
  const cardLabel = $derived(shortLabel($mode$, $periodKey$ ?? ''));
  // "YYYY" of the selected period — the byMonth cells always span that year.
  const yearKey = $derived(($periodKey$ ?? '').slice(0, 4));

  function load(mode: StatsMode, key: string | undefined) {
    appStore.dispatch(loadUsageStatsRequested(mode, key ?? null, localTzOffsetMinutes()));
  }

  function setMode(nextMode: StatsMode) {
    dropdownOpen = false;
    load(nextMode, defaultPeriodKey(nextMode, available));
  }

  function pickPeriod(key: string) {
    dropdownOpen = false;
    load($mode$, key);
  }

  function close() {
    appStore.dispatch(setStatsOverlayOpen(false));
  }

  // Initial fetch each time the overlay opens (default = current month).
  let wasOpen = false;
  $effect(() => {
    const open = $isOpen$;
    if (open && !wasOpen) {
      dropdownOpen = false;
      load('month', defaultPeriodKey('month', { months: [], years: [] }));
    }
    wasOpen = open;
  });

  function handleKeydown(event: KeyboardEvent) {
    if (!$isOpen$ || event.defaultPrevented) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      if (dropdownOpen) {
        dropdownOpen = false;
      } else {
        close();
      }
    }
  }

  // Hover-to-export PNG (1080×1920). Failure is surfaced non-fatally via a
  // toast + console — the overlay never crashes on a render error.
  async function exportCard(button: HTMLElement, card: StatsCardName) {
    // Resolve via the stable card slot, not `parentElement`: Button wraps its
    // element in a `display: contents` div, so the parent is never the slot.
    const node = button
      .closest('[data-stats-card-slot]')
      ?.querySelector<HTMLElement>(`[data-stats-card="${card}"]`);
    if (!node) return;
    const fileName = exportFileName(card, exportPeriodKey($mode$, $periodKey$));
    try {
      await exportCardPng(node, fileName);
    } catch (error) {
      console.error('stats PNG export failed', error);
      const { notify } = await import('$lib/components/patterns/notify');
      notify.error(m.stats_overlay_exportFailed_error(), {
        description: error instanceof Error ? error.message : String(error),
      });
    }
  }
</script>

<svelte:window onkeydown={handleKeydown} />

{#if $isOpen$}
  <!-- Backdrop: blur + dim the real app behind (design shows it at ~.22 opacity) -->
  <div
    bind:this={backdropElement}
    class="stats-backdrop fixed inset-0 z-50"
    transition:fade={{ tier: 'moderate' }}
    onclick={close}
    aria-hidden="true"
  ></div>

  <div
    class="fixed inset-0 z-50 flex flex-col items-center overflow-y-auto px-8 py-12 pointer-events-none"
    role="dialog"
    aria-modal="true"
    aria-label={m.stats_overlay_dialog_ariaLabel()}
    transition:fade={{ tier: 'moderate' }}
  >
    <!-- Close affordance -->
    <Button
      variant="secondary"
      size="icon"
      iconOnly
      class="pointer-events-auto fixed top-3 right-3 z-10"
      onclick={close}
      aria-label={m.stats_overlay_close_ariaLabel()}
    >
      <Fa icon={faXmark} size={14} />
    </Button>

    <!-- Mode pill + period dropdown. The mt-auto here pairs with the hint's mb-auto to
         center the content block when it fits the viewport, without the top-clipping
         that justify-center causes on an overflow-y-auto container. -->
    <div
      class="pointer-events-auto relative z-[3] mt-auto flex flex-wrap justify-center items-center gap-2.5"
    >
      <div class="flex gap-1 rounded-lg bg-popover p-1 text-popover-foreground shadow-sm">
        {#each STATS_MODES as entry (entry.mode)}
          <Button
            variant={$mode$ === entry.mode ? 'secondary' : 'ghost'}
            size="sm"
            aria-pressed={$mode$ === entry.mode}
            onclick={() => setMode(entry.mode)}
          >
            {entry.label}
          </Button>
        {/each}
      </div>

      {#if $mode$ !== '24h'}
        <div class="relative">
          <Select.Root value={$periodKey$ ?? ''} bind:open={dropdownOpen} onchange={pickPeriod}>
            <Select.Trigger
              variant="secondary"
              aria-label={m.stats_overlay_period_ariaLabel()}
              aria-busy={$loading$}
              class="h-8 min-w-40"
            >
              {$periodKey$ ? periodLabel($mode$, $periodKey$) : '—'}
              <span class="opacity-60" aria-hidden="true"><Fa icon={faChevronDown} size={9} /></span
              >
            </Select.Trigger>
            <Select.Content portal class="z-[60] min-w-40">
              {#each options as key (key)}
                <Select.Item value={key} label={periodLabel($mode$, key)}>
                  {periodLabel($mode$, key)}
                </Select.Item>
              {:else}
                <div class="px-2 py-1.5 type-caption text-muted-foreground" role="status">
                  {m.stats_overlay_noData_label()}
                </div>
              {/each}
            </Select.Content>
          </Select.Root>
        </div>
      {/if}

      <div class="flex rounded-lg bg-popover p-1 text-popover-foreground shadow-sm">
        <Button
          variant={showCached ? 'secondary' : 'ghost'}
          size="sm"
          aria-pressed={showCached}
          onclick={() => (showCached = !showCached)}
        >
          {m.stats_overlay_cachedTokens_label()}
        </Button>
      </div>
    </div>

    {#if $error$}
      <div
        class="pointer-events-auto mt-8 rounded-lg bg-popover p-3 text-sm text-danger"
        role="alert"
      >
        {$error$}
      </div>
    {/if}

    {#if $loading$ && !$data$}
      <p class="mt-8 rounded-lg bg-popover p-3 text-sm text-popover-foreground" role="status">
        {m.stats_overlay_loading_label()}
      </p>
    {/if}

    <!-- Card slots (each wrapped for the hover-reveal PNG export button) -->
    {#if cardData}
      <div class="pointer-events-auto mt-[30px] flex flex-wrap justify-center gap-7">
        <div class="group relative" data-stats-card-slot="passport">
          {@render exportBtn('passport')}
          <AgentPassportCard data={cardData} label={cardLabel} {showCached} />
        </div>
        <div class="group relative" data-stats-card-slot="models">
          {@render exportBtn('models')}
          <ModelsCard data={cardData} label={cardLabel} />
        </div>
        <div class="group relative" data-stats-card-slot="providers">
          {@render exportBtn('providers')}
          <ProvidersCard data={cardData} label={cardLabel} />
        </div>
        <div class="group relative" data-stats-card-slot="by-hour">
          {@render exportBtn('by-hour')}
          <TokensByHourCard data={cardData} mode={$mode$} label={cardLabel} loading={$loading$} />
        </div>
        {#if $mode$ !== '24h'}
          <!-- Tokens by Month is hidden in 24H mode (Spec D11). -->
          <div class="group relative" data-stats-card-slot="by-month">
            {@render exportBtn('by-month')}
            <TokensByMonthCard data={cardData} {yearKey} loading={$loading$} />
          </div>
        {/if}
        <div class="group relative" data-stats-card-slot="code">
          {@render exportBtn('code')}
          <CodeWrittenCard data={cardData} label={cardLabel} loading={$loading$} />
        </div>
        <div class="group relative" data-stats-card-slot="tools">
          {@render exportBtn('tools')}
          <ToolCallsCard
            data={cardData}
            label={cardLabel}
            mode={$mode$}
            periodKey={$periodKey$}
            loading={$loading$}
          />
        </div>
        <div class="group relative" data-stats-card-slot="team">
          {@render exportBtn('team')}
          <AgentTeamCard
            data={cardData}
            label={cardLabel}
            mode={$mode$}
            periodKey={$periodKey$}
            loading={$loading$}
          />
        </div>
        {#if $mode$ !== '24h'}
          <!-- Activity Streak is hidden in 24H mode, like Tokens by Month. -->
          <div class="group relative" data-stats-card-slot="streak">
            {@render exportBtn('streak')}
            <ActivityStreakCard
              data={cardData}
              activitySource={$data$}
              label={cardLabel}
              mode={$mode$}
              periodKey={$periodKey$}
              loading={$loading$}
            />
          </div>
        {/if}
      </div>

      <div
        class="mt-[26px] mb-auto rounded-full border border-border bg-popover text-muted-foreground px-3.5 py-1.5 text-xs"
      >
        {m.stats_overlay_exportHint_label()}
      </div>
    {:else}
      <div class="mb-auto"></div>
    {/if}
  </div>
{/if}

{#snippet exportBtn(card: StatsCardName)}
  <Button
    variant="secondary"
    size="sm"
    class="absolute top-3.5 right-3.5 z-[2] opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto"
    onclick={(event) => exportCard(event.currentTarget as HTMLElement, card)}
    aria-label={m.stats_overlay_exportCard_ariaLabel({ card })}
  >
    <Fa icon={faDownload} size={11} />
    {m.stats_overlay_png_label()}
  </Button>
{/snippet}

<style>
  .stats-backdrop {
    background: rgba(0, 0, 0, 0.55);
    backdrop-filter: blur(6px);
    -webkit-backdrop-filter: blur(6px);
  }
</style>
