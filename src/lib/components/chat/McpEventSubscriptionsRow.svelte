<script lang="ts">
  import { CHAT_OPERATIONAL_ICON_CLASS } from './operational-disclosure-row';
  import { uniqueByKey } from '$lib/utils/unique-by-key';
  import Fa from 'svelte-fa';
  import WatchDetailsCard from './WatchDetailsCard.svelte';
  import WatchPill from './WatchPill.svelte';
  import { faBolt, faChevronDown, faXmark } from '@fortawesome/free-solid-svg-icons';
  import { safeDisclosureTransition } from './disclosure-motion';
  import { untrack } from 'svelte';
  import { writable } from 'svelte/store';
  import { Button } from '$lib/components/ui/button';
  import { m } from '$shared/paraglide/messages.js';
  import { formatInteger, formatSalientDuration } from '$lib/i18n/format';
  import type { McpEventSubscription } from '$features/mcp-events/mcp-events-service';
  import {
    selectAgentMcpEventSubscriptions,
    selectMcpEventsSnapshotStatus,
  } from '$store/renderer/slices/mcp-events/mcp-events-selectors';
  import {
    cancelMcpEventSubscriptionRequested,
    mcpEventsSubscribeRequested,
    mcpEventsUnsubscribeRequested,
  } from '$store/renderer/slices/mcp-events/mcp-events-slice';
  import { selectMcpServersWithStatus } from '$store/renderer/slices/mcp-settings/mcp-settings-selectors';
  import { selectWorkspaceManagementDenied } from '$store/renderer/slices/workspace/workspace-selectors';
  import { store as appStore } from '$store/renderer/store';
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

  // svelte-ignore state_referenced_locally -- intentional initial snapshot for store construction.
  const workspaceIdStore = writable(workspaceId);
  // svelte-ignore state_referenced_locally -- intentional initial snapshot for store construction.
  const agentIdStore = writable(agentId);
  $effect(() => {
    workspaceIdStore.set(workspaceId);
    agentIdStore.set(agentId);
  });

  const subscriptions$ = selectAgentMcpEventSubscriptions(workspaceIdStore, agentIdStore);
  const snapshotStatus$ = selectMcpEventsSnapshotStatus(workspaceIdStore);
  const servers$ = selectMcpServersWithStatus();
  const managementDenied$ = selectWorkspaceManagementDenied(workspaceIdStore);

  $effect(() => {
    if (!workspaceId || !isActive) return;
    const currentWorkspaceId = workspaceId;
    untrack(() => appStore.dispatch(mcpEventsSubscribeRequested(currentWorkspaceId)));
    return () => {
      appStore.dispatch(mcpEventsUnsubscribeRequested(currentWorkspaceId));
    };
  });

  const serverNameById = $derived(
    new Map($servers$.map((server) => [server.id ?? server.name, server.name])),
  );

  const agentSubscriptions = $derived(
    uniqueByKey(
      'McpEventSubscriptionsRow.agentSubscriptions',
      $subscriptions$,
      (sub) => sub.subscriptionId,
    ),
  );

  $effect(() => {
    visible = agentSubscriptions.length > 0 || $snapshotStatus$ === 'failed';
    count = agentSubscriptions.length;
  });

  let expandedId = $state<string | null>(null);

  function toggleDetails(subscriptionId: string) {
    expandedId = expandedId === subscriptionId ? null : subscriptionId;
  }

  function handleCancel(sub: McpEventSubscription) {
    appStore.dispatch(cancelMcpEventSubscriptionRequested(sub.workspaceId, sub.subscriptionId));
  }

  let now = $state(Date.now());
  const hasTimed = $derived(agentSubscriptions.some((sub) => !!sub.expiresAt));
  $effect(() => {
    if (!hasTimed) return;
    now = Date.now();
    const interval = setInterval(() => {
      now = Date.now();
    }, 1000);
    return () => clearInterval(interval);
  });

  function serverLabel(sub: McpEventSubscription): string {
    return serverNameById.get(sub.serverId) ?? sub.serverId;
  }

  function modeLabel(sub: McpEventSubscription): string {
    return sub.deliveryMode === 'push'
      ? m.chat_mcpEvents_modeStream_label()
      : m.chat_mcpEvents_modePoll_label();
  }

  function expiresIn(sub: McpEventSubscription): string {
    return formatSalientDuration(new Date(sub.expiresAt).getTime() - now);
  }

  function eventCountLabel(sub: McpEventSubscription): string {
    return sub.eventCount === 1
      ? m.chat_mcpEvents_eventsCount_one({ count: formatInteger(sub.eventCount) })
      : m.chat_mcpEvents_eventsCount_many({ count: formatInteger(sub.eventCount) });
  }
</script>

{#if pills && agentSubscriptions.length === 0 && $snapshotStatus$ === 'failed'}
  <WatchPill label={m.chat_mcpEvents_loadFailed_error()} watchId="mcp-events-error" attention>
    {#snippet children()}<WatchDetailsCard title={m.chat_mcpEvents_loadFailed_error()}
        >{@render failureBanner()}</WatchDetailsCard
      >{/snippet}
  </WatchPill>
{:else if !pills}
  {@render failureBanner()}
{/if}

{#snippet failureBanner()}
  {#if agentSubscriptions.length === 0 && $snapshotStatus$ === 'failed'}
    <div
      class="flex min-h-10 items-center gap-2 px-3 py-2 text-muted-foreground {SUBSCRIPTION_ROW_TYPOGRAPHY_CLASS}"
      data-testid="mcp-events-snapshot-status"
      data-snapshot-status={$snapshotStatus$}
      role="alert"
    >
      <span>{m.chat_mcpEvents_loadFailed_error()}</span>
    </div>
  {/if}
{/snippet}

{#snippet subscriptionRow(sub: McpEventSubscription)}
  {@const detailsId = `mcp-event-details-${sub.subscriptionId}`}
  {@const titleId = `mcp-event-title-${sub.subscriptionId}`}
  {@const title = `${serverLabel(sub)} · ${sub.eventName}`}
  <section
    class="mcp-event-card min-w-0 max-w-full overflow-hidden {embedded
      ? 'mcp-event-card--embedded m-0 w-full rounded-none bg-transparent shadow-none'
      : 'mx-2 my-2 rounded-lg border border-border bg-card shadow-sm'}"
    data-delivery-mode={sub.deliveryMode}
    data-testid="mcp-event-card"
    data-subscription-motion-row="mcp-event"
    aria-labelledby={titleId}
    transition:safeSubscriptionRowTransition
  >
    <div
      class="{SUBSCRIPTION_ROW_GEOMETRY_CLASS} {SUBSCRIPTION_ROW_TYPOGRAPHY_CLASS}"
      data-testid="mcp-event-summary-row"
    >
      <Button
        variant="plain"
        type="button"
        class="h-auto min-h-0 w-auto min-w-0 max-w-full flex-1 shrink justify-start overflow-hidden whitespace-nowrap rounded border-0 p-0! text-left {SUBSCRIPTION_LEADING_CONTENT_CLASS} {SUBSCRIPTION_ROW_TYPOGRAPHY_CLASS} {SUBSCRIPTION_ICON_BUTTON_CLASS} focus-visible:ring-1"
        data-testid="mcp-event-summary"
        data-subscription-row="event-subscription"
        aria-expanded={expandedId === sub.subscriptionId}
        aria-controls={detailsId}
        onclick={() => toggleDetails(sub.subscriptionId)}
      >
        <span
          class="{SUBSCRIPTION_LEADING_COLUMN_CLASS} {SUBSCRIPTION_ICON_CLASS}"
          data-testid="mcp-event-icon"
          aria-hidden="true"
        >
          <Fa icon={faBolt} size={16} class={CHAT_OPERATIONAL_ICON_CLASS} />
        </span>
        <span
          id={titleId}
          class="min-w-0 flex-auto truncate text-muted-foreground {embedded
            ? 'font-normal'
            : 'font-medium'}"
          data-testid="mcp-event-title">{title}</span
        >
        <span
          class="min-w-0 shrink-[999] truncate text-muted-foreground"
          data-testid="mcp-event-mode">{modeLabel(sub)}</span
        >
      </Button>
      <div class={SUBSCRIPTION_TRAILING_CONTROLS_CLASS} data-testid="mcp-event-trailing-controls">
        {#if !$managementDenied$}
          <Button
            variant="plain"
            size="icon-compact"
            type="button"
            class="h-6 w-6 shrink-0 border-0 {SUBSCRIPTION_ICON_CLASS} {SUBSCRIPTION_ICON_BUTTON_CLASS} focus-visible:ring-1"
            data-testid="mcp-event-stop-button"
            aria-label={m.chat_mcpEvents_stop_label()}
            tooltip={m.chat_mcpEvents_stop_label()}
            onclick={(event) => {
              event.stopPropagation();
              handleCancel(sub);
            }}
          >
            <Fa icon={faXmark} class="h-3 w-3" />
          </Button>
        {/if}
        <Button
          variant="plain"
          size="icon-compact"
          type="button"
          class="h-6 w-6 shrink-0 border-0 {SUBSCRIPTION_ICON_BUTTON_CLASS} focus-visible:ring-1"
          data-testid="mcp-event-disclosure"
          aria-label={title}
          aria-expanded={expandedId === sub.subscriptionId}
          aria-controls={detailsId}
          onclick={(event) => {
            event.stopPropagation();
            toggleDetails(sub.subscriptionId);
          }}
        >
          <span
            class="inline-flex h-6 w-6 shrink-0 items-center justify-center"
            data-testid="mcp-event-chevron"
          >
            <Fa
              icon={faChevronDown}
              size={16}
              class="{SUBSCRIPTION_CHEVRON_SIZE_CLASS} {SUBSCRIPTION_CHEVRON_CLASS} {expandedId ===
              sub.subscriptionId
                ? ''
                : 'rotate-90'}"
            />
          </span>
        </Button>
      </div>
    </div>
    {#if expandedId === sub.subscriptionId}
      <div
        id={detailsId}
        class="min-w-0 overflow-hidden border-t border-border type-caption text-subtle"
        data-testid="mcp-event-details"
        transition:safeSubscriptionSlide
      >
        <dl class="mcp-event-metrics grid min-w-0 grid-cols-4" data-testid="mcp-event-metrics">
          <div class="mcp-event-metric min-w-0 px-3 py-2">
            <dt class="truncate text-muted-foreground">
              {m.chat_mcpEvents_details_server_label()}
            </dt>
            <dd class="min-w-0 truncate font-medium text-foreground">
              {serverLabel(sub)}
            </dd>
          </div>
          <div class="mcp-event-metric min-w-0 border-l border-border px-3 py-2">
            <dt class="truncate text-muted-foreground">
              {m.chat_mcpEvents_details_mode_label()}
            </dt>
            <dd class="min-w-0 truncate font-medium text-foreground">
              {modeLabel(sub)}
            </dd>
          </div>
          <div class="mcp-event-metric min-w-0 border-l border-border px-3 py-2">
            <dt class="truncate text-muted-foreground">
              {m.chat_mcpEvents_details_events_label()}
            </dt>
            <dd class="min-w-0 truncate font-medium text-foreground">
              {formatInteger(sub.eventCount)}
            </dd>
          </div>
          <div class="mcp-event-metric min-w-0 border-l border-border px-3 py-2">
            <dt class="truncate text-muted-foreground">
              {m.chat_mcpEvents_details_expires_label()}
            </dt>
            <dd class="min-w-0 truncate font-medium text-foreground">
              {sub.expiresAt ? expiresIn(sub) : '—'}
            </dd>
          </div>
        </dl>
        {#if sub.lastError}
          <div
            class="break-words border-t border-border px-3 py-2 text-danger"
            data-testid="mcp-event-last-error"
          >
            {sub.lastError}
          </div>
        {/if}
        {#if !$managementDenied$}
          <div
            class="flex min-w-0 flex-wrap items-center justify-end gap-1 border-t border-border px-2 py-1.5"
          >
            <Button
              variant="ghost"
              size="sm"
              data-testid="mcp-event-cancel-action"
              onclick={() => handleCancel(sub)}
            >
              <Fa icon={faXmark} class="h-2.5 w-2.5" />
              {m.chat_mcpEvents_stop_label()}
            </Button>
          </div>
        {/if}
      </div>
    {/if}
  </section>
{/snippet}

{#if agentSubscriptions.length > 0}
  <div
    class={pills ? 'contents' : 'w-full min-w-0 max-w-full'}
    role="group"
    aria-label={m.chat_mcpEvents_row_ariaLabel()}
    data-testid="mcp-events-row"
    transition:safeDisclosureTransition={{ tier: 'moderate' }}
  >
    {#each agentSubscriptions as sub (sub.subscriptionId)}
      {@const title = `${serverLabel(sub)} · ${sub.eventName}`}
      {#if pills}
        <WatchPill
          label={title}
          description={eventCountLabel(sub)}
          status={modeLabel(sub)}
          attention={!!sub.lastError}
          watchId={sub.subscriptionId}
          open={expandedId === sub.subscriptionId}
          onOpenChange={(open) => {
            if (open) expandedId = sub.subscriptionId;
            else if (expandedId === sub.subscriptionId) expandedId = null;
          }}
        >
          {#snippet leading()}<Fa
              icon={faBolt}
              size={16}
              class={CHAT_OPERATIONAL_ICON_CLASS}
            />{/snippet}
          {#snippet children()}
            <WatchDetailsCard {title}>
              <div class="flex flex-wrap gap-x-3 gap-y-1">
                <span>{modeLabel(sub)}</span>
                <span>{eventCountLabel(sub)}</span>
                {#if sub.expiresAt}
                  <span>{m.chat_mcpEvents_expiresIn_label({ duration: expiresIn(sub) })}</span>
                {/if}
              </div>
              {#if sub.lastError}
                <p role="alert" class="break-words text-danger">{sub.lastError}</p>
              {/if}
              {#snippet footer()}
                {#if !$managementDenied$}
                  <Button
                    variant="ghost"
                    size="sm"
                    class="ml-auto"
                    data-testid="mcp-event-pill-stop"
                    onclick={() => handleCancel(sub)}
                  >
                    <Fa icon={faXmark} class="h-2.5 w-2.5" />
                    {m.chat_mcpEvents_stop_label()}
                  </Button>
                {/if}
              {/snippet}
            </WatchDetailsCard>
          {/snippet}
        </WatchPill>
      {:else}
        {@render subscriptionRow(sub)}
      {/if}
    {/each}
  </div>
{/if}

<style>
  .mcp-event-card {
    container-type: inline-size;
  }

  .mcp-event-card--embedded {
    margin: 0;
    border-width: 0;
    border-radius: 0;
    background: transparent;
    box-shadow: none;
    width: 100%;
  }

  .mcp-event-card--embedded + .mcp-event-card--embedded {
    border-top: 1px solid hsl(var(--border));
  }

  @container (max-width: 32rem) {
    .mcp-event-metrics {
      grid-template-columns: minmax(0, 1fr);
    }

    .mcp-event-metric {
      display: grid;
      grid-template-columns: minmax(5rem, 0.8fr) minmax(0, 1fr);
      align-items: baseline;
      gap: 0.75rem;
      border-left-width: 0;
      border-top: 1px solid hsl(var(--border));
    }

    .mcp-event-metric:first-child {
      border-top-width: 0;
    }

    .mcp-event-metric dd {
      text-align: right;
    }
  }
</style>
