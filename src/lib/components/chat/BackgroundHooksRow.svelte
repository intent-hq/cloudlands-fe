<script lang="ts">
  import { CHAT_OPERATIONAL_ICON_CLASS } from './operational-disclosure-row';
  import { uniqueByKey } from '$lib/utils/unique-by-key';
  /**
   * BackgroundHooksRow Component
   *
   * Row above the chat input surfacing the active agent's background hooks
   * (PROTOCOL §5.40): one responsive card per scheduled/running hook with a
   * live time-to-next-run countdown (a component-local 1s interval ticks a
   * reactive "now" while any rendered hook carries a `nextRunAt`/`expiresAt`)
   * and a static hourglass for both live states. Card details and the
   * overflow menu offer "Run now" (`hook.runNow`),
   * "View script" (opens a workspace panel tab), and "Cancel" (`hook.cancel`).
   * Hidden entirely when the agent has no active hooks.
   *
   * All wire traffic lives in the `backgroundHooks` slice + its companion
   * read middleware (`background-hooks-read-service`): this component only
   * dispatches the subscribe/unsubscribe + run/cancel triggers and renders
   * from the selector.
   */

  import Fa from 'svelte-fa';
  import WatchDetailsCard from './WatchDetailsCard.svelte';
  import WatchPill from './WatchPill.svelte';
  import {
    faChevronDown,
    faCode,
    faHourglass,
    faPlay,
    faXmark,
  } from '@fortawesome/free-solid-svg-icons';
  import { safeDisclosureTransition } from './disclosure-motion';
  import { untrack } from 'svelte';
  import { writable } from 'svelte/store';
  import * as Menu from '$lib/components/ui/menu';
  import { Button } from '$lib/components/ui/button';
  import { getPanelLayoutManager } from '$features/layout/panel-layout-adapter';
  import { m } from '$shared/paraglide/messages.js';
  import { formatDateTime, formatInteger, formatSalientDuration } from '$lib/i18n/format';
  import type { BackgroundHook } from '$features/hooks/background-hooks-service';
  import {
    selectBackgroundHooks,
    selectBackgroundHooksSnapshotStatus,
  } from '$store/renderer/slices/background-hooks/background-hooks-selectors';
  import {
    backgroundHooksSubscribeRequested,
    backgroundHooksUnsubscribeRequested,
    cancelBackgroundHookRequested,
    runBackgroundHookRequested,
  } from '$store/renderer/slices/background-hooks/background-hooks-slice';
  import { store as appStore } from '$store/renderer/store';
  import { selectWorkspaceManagementDenied } from '$store/renderer/slices/workspace/workspace-selectors';
  import KebabIcon from '$lib/components/icons/KebabIcon.svelte';
  import {
    safeSubscriptionRowTransition,
    safeSubscriptionSlide,
    SUBSCRIPTION_CHEVRON_CLASS,
    SUBSCRIPTION_CHEVRON_SIZE_CLASS,
    SUBSCRIPTION_ICON_CLASS,
    SUBSCRIPTION_ICON_BUTTON_CLASS,
    SUBSCRIPTION_LEADING_COLUMN_CLASS,
    SUBSCRIPTION_LEADING_CONTENT_CLASS,
    SUBSCRIPTION_ROW_GEOMETRY_CLASS,
    SUBSCRIPTION_ROW_TYPOGRAPHY_CLASS,
    SUBSCRIPTION_TRAILING_CONTROLS_CLASS,
  } from './subscription-disclosure';

  interface Props {
    workspaceId: string;
    agentId: string;
    embedded?: boolean;
    pills?: boolean;
    isActive?: boolean;
    visible?: boolean;
    count?: number;
  }

  let {
    workspaceId,
    agentId,
    embedded = false,
    pills = false,
    isActive = true,
    visible = $bindable(false),
    count = $bindable(0),
  }: Props = $props();

  // Capture the initial prop in a store; the effect below keeps later changes in sync.
  // svelte-ignore state_referenced_locally -- intentional initial snapshot for store construction.
  const workspaceIdStore = writable(workspaceId);
  $effect(() => {
    workspaceIdStore.set(workspaceId);
  });

  const hooks$ = selectBackgroundHooks(workspaceIdStore);
  const snapshotStatus$ = selectBackgroundHooksSnapshotStatus(workspaceIdStore);
  // `hook.runNow` and `hook.cancel` are manager-only; a guest keeps "View script".
  // Hidden only on confirmed denial, so owners keep them while authority loads.
  const managementDenied$ = selectWorkspaceManagementDenied(workspaceIdStore);

  // Refcounted live subscription: the read middleware opens the `hook:*`
  // events.subscribe on the first subscriber and disposes on the last.
  $effect(() => {
    if (!workspaceId || !isActive) return;
    const currentWorkspaceId = workspaceId;
    untrack(() => appStore.dispatch(backgroundHooksSubscribeRequested(currentWorkspaceId)));
    return () => {
      appStore.dispatch(backgroundHooksUnsubscribeRequested(currentWorkspaceId));
    };
  });

  // Only the active agent's live hooks get chips; terminal states
  // (dispatched/evicted/cancelled) are history the row never renders.
  const agentHooks = $derived(
    uniqueByKey(
      'BackgroundHooksRow.agentHooks',
      $hooks$.filter(
        (h) => h.agentId === agentId && (h.state === 'scheduled' || h.state === 'running'),
      ),
      (h) => h.hookId,
    ),
  );

  // A pending first read is not evidence of anything to show: staying hidden
  // keeps the footer from flashing "Loading" and vanishing on every chat open.
  // Only a failed read surfaces on its own, so the error stays discoverable.
  $effect(() => {
    visible = agentHooks.length > 0 || $snapshotStatus$ === 'failed';
    count = agentHooks.length;
  });

  function handleRunNow(hook: BackgroundHook) {
    appStore.dispatch(runBackgroundHookRequested(hook.workspaceId, hook.hookId));
  }

  function handleCancel(hook: BackgroundHook) {
    appStore.dispatch(cancelBackgroundHookRequested(hook.workspaceId, hook.hookId));
  }

  let expandedHookId = $state<string | null>(null);

  function handleViewScript(hook: BackgroundHook) {
    const panelLayoutManager = getPanelLayoutManager(hook.workspaceId);
    const sourcePanelId = panelLayoutManager
      .getPanelIds()
      .find((panelId) =>
        panelLayoutManager
          .getPanel(panelId)
          ?.tabs.some((tab) => tab.type === 'agent' && tab.agentId === agentId),
      );
    panelLayoutManager.openTabInAdjacentOrSplit(
      {
        type: 'hook-script',
        title: m.chat_backgroundHooks_modal_title({ name: hook.name }),
        workspaceId: hook.workspaceId,
        hookId: hook.hookId,
        closable: true,
      },
      sourcePanelId,
    );
  }

  function toggleHookDetails(hookId: string) {
    expandedHookId = expandedHookId === hookId ? null : hookId;
  }

  // Reactive clock driving the countdown readouts: ticks once per second, but
  // only while a rendered hook has a timed target. Ephemeral UI state — the
  // actual row removal/state change still comes from `hook:*` events.
  let now = $state(Date.now());
  const hasTimedHook = $derived(agentHooks.some((h) => h.nextRunAt || h.expiresAt));
  $effect(() => {
    if (!hasTimedHook) return;
    now = Date.now();
    const interval = setInterval(() => {
      now = Date.now();
    }, 1000);
    return () => clearInterval(interval);
  });

  /**
   * Relative timing shown beside localized absolute timestamps in the inline
   * details. `formatSalientDuration` clamps negative durations to "0s".
   */
  function nextRunIn(hook: BackgroundHook): string {
    return formatSalientDuration(new Date(hook.nextRunAt!).getTime() - now);
  }

  function expiresIn(hook: BackgroundHook): string {
    return formatSalientDuration(new Date(hook.expiresAt!).getTime() - now);
  }

  function summaryStatus(hook: BackgroundHook): string {
    // `lastRunAt` records completion; run-started events carry no start timestamp.
    if (hook.state === 'running') return m.chat_backgroundHooks_running_label();
    if (!hook.nextRunAt) return m.chat_backgroundHooks_state_scheduled_label();
    return m.chat_backgroundHooks_scheduledIn({ duration: nextRunIn(hook) });
  }

  /**
   * Cadence label + value for the details grid: cron hooks show the raw UTC
   * cron expression under "Schedule", runAt hooks a localized "once at
   * <time>", and delayMs hooks keep the compact interval (defensively "—"
   * when `delayMs` is absent/0 on an unknown schedule kind).
   */
  function scheduleLabel(hook: BackgroundHook): string {
    return hook.cron || hook.runAt
      ? m.chat_backgroundHooks_details_schedule_label()
      : m.chat_backgroundHooks_details_interval_label();
  }

  function scheduleValue(hook: BackgroundHook): string {
    if (hook.cron) return hook.cron;
    if (hook.runAt) {
      return m.chat_backgroundHooks_details_onceAt_value({ time: formatDateTime(hook.runAt) });
    }
    return hook.delayMs ? formatSalientDuration(hook.delayMs) : '—';
  }
</script>

{#if pills && agentHooks.length === 0 && $snapshotStatus$ === 'failed'}
  <WatchPill label={m.chat_backgroundHooks_loadFailed_error()} watchId="hooks-error" attention>
    {#snippet children()}<WatchDetailsCard title={m.chat_backgroundHooks_loadFailed_error()}
        >{@render hookFailure()}</WatchDetailsCard
      >{/snippet}
  </WatchPill>
{:else if !pills}
  {@render hookFailure()}
{/if}
{#snippet hookFailure()}
  {#if agentHooks.length === 0 && $snapshotStatus$ === 'failed'}
    <div
      class="flex min-h-10 items-center gap-2 px-3 py-2 text-muted-foreground {SUBSCRIPTION_ROW_TYPOGRAPHY_CLASS}"
      data-testid="background-hooks-snapshot-status"
      data-snapshot-status={$snapshotStatus$}
      role="alert"
    >
      <span>{m.chat_backgroundHooks_loadFailed_error()}</span>
    </div>
  {/if}
{/snippet}

{#snippet hookRow(hook: BackgroundHook)}
  {@const detailsId = `background-hook-details-${hook.hookId}`}
  {@const titleId = `background-hook-title-${hook.hookId}`}
  <section
    class="background-hook-card min-w-0 max-w-full overflow-hidden {embedded
      ? 'background-hook-card--embedded m-0 w-full rounded-none bg-transparent shadow-none'
      : 'mx-2 my-2 rounded-lg border border-border bg-card shadow-sm'}"
    data-hook-state={hook.state}
    data-testid="background-hook-card"
    data-subscription-motion-row="hook"
    aria-labelledby={titleId}
    transition:safeSubscriptionRowTransition
  >
    <div
      class="{SUBSCRIPTION_ROW_GEOMETRY_CLASS} {SUBSCRIPTION_ROW_TYPOGRAPHY_CLASS}"
      data-testid="background-hook-summary-row"
    >
      <Button
        variant="plain"
        type="button"
        class="h-auto min-h-0 w-auto min-w-0 max-w-full flex-1 shrink justify-start overflow-hidden whitespace-nowrap rounded border-0 p-0! text-left {SUBSCRIPTION_LEADING_CONTENT_CLASS} {SUBSCRIPTION_ROW_TYPOGRAPHY_CLASS} {SUBSCRIPTION_ICON_BUTTON_CLASS} focus-visible:ring-1"
        data-testid="background-hook-summary"
        data-subscription-row="event-subscription"
        aria-expanded={expandedHookId === hook.hookId}
        aria-controls={detailsId}
        onclick={() => toggleHookDetails(hook.hookId)}
      >
        <span
          class="{SUBSCRIPTION_LEADING_COLUMN_CLASS} {SUBSCRIPTION_ICON_CLASS}"
          data-testid="background-hook-icon"
          aria-hidden="true"
        >
          <Fa icon={faHourglass} size={16} class={CHAT_OPERATIONAL_ICON_CLASS} />
        </span>
        <span
          id={titleId}
          class="min-w-0 flex-auto truncate text-muted-foreground {embedded
            ? 'font-normal'
            : 'font-medium'}"
          data-testid="background-hook-title">{hook.name}</span
        >
        <span
          class="min-w-0 shrink-[999] truncate text-muted-foreground"
          data-testid="background-hook-state">{summaryStatus(hook)}</span
        >
      </Button>
      <div
        class={SUBSCRIPTION_TRAILING_CONTROLS_CLASS}
        data-testid="background-hook-trailing-controls"
      >
        <Menu.Root>
          <Menu.Trigger>
            {#snippet child({ props })}
              <Button
                {...props}
                variant="plain"
                size="icon-xs"
                type="button"
                class="h-6 w-6 shrink-0 border-0 {SUBSCRIPTION_ICON_CLASS} {SUBSCRIPTION_ICON_BUTTON_CLASS} focus-visible:ring-1"
                data-testid="background-hook-chip"
                aria-label={m.chat_backgroundHooks_row_ariaLabel()}
              >
                <KebabIcon class="h-3 w-3" />
              </Button>
            {/snippet}
          </Menu.Trigger>
          <Menu.Content
            side="top"
            align="end"
            class="w-36"
            aria-label={m.chat_backgroundHooks_row_ariaLabel()}
          >
            {#if !$managementDenied$}
              <Menu.Item disabled={hook.state === 'running'} onSelect={() => handleRunNow(hook)}>
                <Fa icon={faPlay} class="h-2.5 w-2.5" />
                {m.chat_backgroundHooks_runNow_label()}
              </Menu.Item>
            {/if}
            <Menu.Item
              data-testid="background-hook-view-script-item"
              onSelect={() => handleViewScript(hook)}
            >
              <Fa icon={faCode} class="h-2.5 w-2.5" />
              {m.chat_backgroundHooks_viewScript_label()}
            </Menu.Item>
            {#if !$managementDenied$}
              <Menu.Separator />
              <Menu.Item onSelect={() => handleCancel(hook)}>
                <Fa icon={faXmark} class="h-2.5 w-2.5" />
                {m.chat_backgroundHooks_cancel_label()}
              </Menu.Item>
            {/if}
          </Menu.Content>
        </Menu.Root>
        <Button
          variant="plain"
          size="icon-xs"
          type="button"
          class="h-6 w-6 shrink-0 border-0 {SUBSCRIPTION_ICON_BUTTON_CLASS} focus-visible:ring-1"
          data-testid="background-hook-disclosure"
          aria-label={hook.name}
          aria-expanded={expandedHookId === hook.hookId}
          aria-controls={detailsId}
          onclick={(event) => {
            event.stopPropagation();
            toggleHookDetails(hook.hookId);
          }}
        >
          <span
            class="inline-flex h-6 w-6 shrink-0 items-center justify-center"
            data-testid="background-hook-chevron"
          >
            <Fa
              icon={faChevronDown}
              size={16}
              class="{SUBSCRIPTION_CHEVRON_SIZE_CLASS} {SUBSCRIPTION_CHEVRON_CLASS} {expandedHookId ===
              hook.hookId
                ? ''
                : 'rotate-90'}"
            />
          </span>
        </Button>
      </div>
    </div>
    {#if expandedHookId === hook.hookId}
      <div
        id={detailsId}
        class="min-w-0 overflow-hidden border-t border-border text-xs text-subtle"
        data-testid="background-hook-details"
        transition:safeSubscriptionSlide
      >
        <dl
          class="background-hook-metrics grid min-w-0 grid-cols-4"
          data-testid="background-hook-metrics"
        >
          <div class="background-hook-metric min-w-0 px-3 py-2">
            <dt class="truncate text-muted-foreground">
              {m.chat_backgroundHooks_details_nextRun_label()}
            </dt>
            <dd class="min-w-0 truncate font-medium text-foreground">
              {hook.nextRunAt ? nextRunIn(hook) : '—'}
            </dd>
          </div>
          <div class="background-hook-metric min-w-0 border-l border-border px-3 py-2">
            <dt class="truncate text-muted-foreground">
              {scheduleLabel(hook)}
            </dt>
            <dd class="min-w-0 truncate font-medium text-foreground">
              {scheduleValue(hook)}
            </dd>
          </div>
          <div class="background-hook-metric min-w-0 border-l border-border px-3 py-2">
            <dt class="truncate text-muted-foreground">
              {m.chat_backgroundHooks_details_expires_label()}
            </dt>
            <dd class="min-w-0 truncate font-medium text-foreground">
              {hook.expiresAt ? expiresIn(hook) : '—'}
            </dd>
          </div>
          <div class="background-hook-metric min-w-0 border-l border-border px-3 py-2">
            <dt class="truncate text-muted-foreground">
              {m.chat_backgroundHooks_details_runs_label()}
            </dt>
            <dd class="min-w-0 truncate font-medium text-foreground">
              {formatInteger(hook.runCount)}
            </dd>
          </div>
        </dl>
        {#if hook.lastError}<div
            class="break-words border-t border-border px-3 py-2 text-danger"
            data-testid="background-hook-last-error"
          >
            {hook.lastError}
          </div>{/if}
        {#if hook.lastLogs}
          <div class="grid gap-1 border-t border-border px-3 py-2">
            <span class="font-medium text-muted-foreground"
              >{m.chat_backgroundHooks_modal_logsTab_label()}</span
            >
            <pre
              class="background-hook-logs max-h-24 overflow-auto whitespace-pre-wrap break-words font-mono leading-snug">{hook.lastLogs}</pre>
          </div>
        {/if}
        <div
          class="flex min-w-0 flex-wrap items-center justify-end gap-1 border-t border-border px-2 py-1.5"
        >
          {#if !$managementDenied$}
            <Button
              variant="ghost-light"
              size="xs"
              disabled={hook.state === 'running'}
              data-testid="background-hook-run-now-action"
              onclick={() => handleRunNow(hook)}
            >
              <Fa icon={faPlay} class="h-2.5 w-2.5" />
              {m.chat_backgroundHooks_runNow_label()}
            </Button>
          {/if}
          <Button
            variant="ghost-light"
            size="xs"
            data-testid="background-hook-view-script-link"
            onclick={() => handleViewScript(hook)}
          >
            <Fa icon={faCode} class="h-2.5 w-2.5" />
            {m.chat_backgroundHooks_viewScript_label()}
          </Button>
          {#if !$managementDenied$}
            <Button
              variant="ghost-light"
              size="xs"
              data-testid="background-hook-cancel-action"
              onclick={() => handleCancel(hook)}
            >
              <Fa icon={faXmark} class="h-2.5 w-2.5" />
              {m.chat_backgroundHooks_cancel_label()}
            </Button>
          {/if}
        </div>
      </div>
    {/if}
  </section>
{/snippet}

{#if agentHooks.length > 0}
  <div
    class={pills ? 'contents' : 'w-full min-w-0 max-w-full'}
    role="group"
    aria-label={m.chat_backgroundHooks_row_ariaLabel()}
    data-testid="background-hooks-row"
    transition:safeDisclosureTransition={{ tier: 'moderate' }}
  >
    {#each agentHooks as hook (hook.hookId)}
      {#if pills}
        <WatchPill
          label={hook.name}
          description={summaryStatus(hook)}
          status={hook.state === 'running'
            ? m.chat_watchDetails_hookRunning_label()
            : hook.nextRunAt
              ? m.chat_watchDetails_hookRunsIn({ duration: nextRunIn(hook) })
              : m.chat_watchDetails_hookScheduled_label()}
          attention={!!hook.lastError}
          watchId={hook.hookId}
          open={expandedHookId === hook.hookId}
          onOpenChange={(open) => {
            if (open) expandedHookId = hook.hookId;
            else if (expandedHookId === hook.hookId) expandedHookId = null;
          }}
        >
          {#snippet leading()}<Fa
              icon={faHourglass}
              size={16}
              class={CHAT_OPERATIONAL_ICON_CLASS}
            />{/snippet}
          {#snippet children()}
            <WatchDetailsCard title={hook.name}>
              <div class="flex flex-wrap gap-x-3 gap-y-1">
                <span
                  >{hook.state === 'running'
                    ? m.chat_watchDetails_hookRunning_label()
                    : hook.nextRunAt
                      ? m.chat_watchDetails_hookRunsIn({ duration: nextRunIn(hook) })
                      : m.chat_watchDetails_hookScheduled_label()}</span
                >
                {#if hook.delayMs && !hook.cron && !hook.runAt}
                  <span>{m.chat_watchDetails_hookEvery({ duration: scheduleValue(hook) })}</span>
                {:else if hook.cron || hook.runAt}
                  <span class="break-words">{scheduleValue(hook)}</span>
                {/if}
                {#if hook.expiresAt}
                  <span>{m.chat_watchDetails_hookExpiresIn({ duration: expiresIn(hook) })}</span>
                {/if}
                <span
                  >{hook.runCount === 1
                    ? m.chat_watchDetails_hookRun_one({ count: formatInteger(hook.runCount) })
                    : m.chat_watchDetails_hookRun_many({
                        count: formatInteger(hook.runCount),
                      })}</span
                >
              </div>
              {#if hook.lastError}<p role="alert" class="break-words text-danger">
                  {hook.lastError}
                </p>{/if}
              {#if hook.lastLogs}<pre
                  class="type-code whitespace-pre-wrap break-all">{hook.lastLogs}</pre>{/if}
              {#snippet footer()}
                <Button
                  variant="ghost-light"
                  size="icon"
                  class="shrink-0 rounded-full"
                  aria-label={m.chat_backgroundHooks_viewScript_label()}
                  tooltip={m.chat_backgroundHooks_viewScript_label()}
                  onclick={() => handleViewScript(hook)}><Fa icon={faCode} /></Button
                >
                {#if !$managementDenied$}
                  <Button
                    variant="ghost-light"
                    size="icon"
                    class="shrink-0 rounded-full"
                    aria-label={m.chat_backgroundHooks_cancel_label()}
                    tooltip={m.chat_backgroundHooks_cancel_label()}
                    onclick={() => handleCancel(hook)}><Fa icon={faXmark} /></Button
                  >
                  <Button
                    variant="plain"
                    class="ml-auto w-auto min-w-0 rounded-full surface-inverse px-4 hover:opacity-90"
                    disabled={hook.state === 'running'}
                    onclick={() => handleRunNow(hook)}
                    >{m.chat_backgroundHooks_runNow_label()}</Button
                  >
                {/if}
              {/snippet}
            </WatchDetailsCard>
          {/snippet}
        </WatchPill>
      {:else}
        {@render hookRow(hook)}
      {/if}
    {/each}
  </div>
{/if}

<style>
  .background-hook-logs {
    font-size: 11px;
  }

  .background-hook-card {
    container-type: inline-size;
  }

  .background-hook-card--embedded {
    margin: 0;
    border-width: 0;
    border-radius: 0;
    background: transparent;
    box-shadow: none;
    width: 100%;
  }

  .background-hook-card--embedded + .background-hook-card--embedded {
    border-top: 1px solid hsl(var(--border));
  }

  @container (max-width: 32rem) {
    .background-hook-metrics {
      grid-template-columns: minmax(0, 1fr);
    }

    .background-hook-metric {
      display: grid;
      grid-template-columns: minmax(5rem, 0.8fr) minmax(0, 1fr);
      align-items: baseline;
      gap: 0.75rem;
      border-left-width: 0;
      border-top: 1px solid hsl(var(--border));
    }

    .background-hook-metric:first-child {
      border-top-width: 0;
    }

    .background-hook-metric dd {
      text-align: right;
    }
  }
</style>
