<script lang="ts">
  import { CHAT_OPERATIONAL_ICON_CLASS } from './operational-disclosure-row';
  import type { Snippet } from 'svelte';
  import { tick, untrack } from 'svelte';
  import { writable } from 'svelte/store';
  import { store as appStore } from '$store/renderer/store';
  import {
    prMonitorsSubscribeRequested,
    prMonitorsUnsubscribeRequested,
  } from '$store/renderer/slices/pr-monitor/pr-monitor-slice';
  import AgentSubscriptions from './AgentSubscriptions.svelte';
  import BackgroundHooksRow from './BackgroundHooksRow.svelte';
  import MonitoredScriptsRow from './MonitoredScriptsRow.svelte';
  import AgentWorkersRow from './AgentWorkersRow.svelte';
  import {
    agentWorkersSubscribeRequested,
    agentWorkersUnsubscribeRequested,
  } from '$store/renderer/slices/agent-workers/agent-workers-slice';
  import {
    selectAgentWorkerRows,
    selectAgentWorkers,
    selectAgentWorkersIncomplete,
  } from '$store/renderer/slices/agent-workers/agent-workers-selectors';
  import {
    selectAgentScriptMonitors,
    selectScriptMonitors,
  } from '$store/renderer/slices/script-monitor/script-monitor-selectors';
  import {
    scriptMonitorsSubscribeRequested,
    scriptMonitorsUnsubscribeRequested,
  } from '$store/renderer/slices/script-monitor/script-monitor-slice';
  import MonitoredPrsRow from './MonitoredPrsRow.svelte';
  import { m } from '$shared/paraglide/messages.js';
  import { formatInteger } from '$lib/i18n/format';
  import Fa from 'svelte-fa';
  import { faBell, faChevronDown, faTriangleExclamation } from '@fortawesome/free-solid-svg-icons';
  import AgentAvatarStack, {
    type AgentAvatarStackItem,
  } from '$features/agent/components/agent-avatar/AgentAvatarStack.svelte';
  import {
    SUBSCRIPTION_CARD_CONTAINMENT_CLASS,
    SUBSCRIPTION_CARD_SURFACE_CLASS,
    SUBSCRIPTION_CHEVRON_CLASS,
    SUBSCRIPTION_CHEVRON_SIZE_CLASS,
    SUBSCRIPTION_DISCLOSURE_ROW_CLASS,
    SUBSCRIPTION_ICON_CLASS,
    SUBSCRIPTION_ICON_BUTTON_CLASS,
    SUBSCRIPTION_LEADING_COLUMN_CLASS,
    SUBSCRIPTION_LEADING_CONTENT_CLASS,
    SUBSCRIPTION_TRAILING_CONTROLS_CLASS,
  } from './subscription-disclosure';
  import { Button } from '$lib/components/ui/button';
  import {
    getEventSubscriptionsExpanded,
    setEventSubscriptionsExpanded,
  } from './agent-subscriptions-view-state';
  import {
    selectBackgroundHooks,
    selectBackgroundHooksSnapshotStatus,
  } from '$store/renderer/slices/background-hooks/background-hooks-selectors';
  import {
    selectAgentReviewMonitors,
    selectPrMonitorsSnapshotStatus,
  } from '$store/renderer/slices/pr-monitor/pr-monitor-selectors';
  import { selectAgentSubscriptionLane } from '$store/renderer/slices/agent-subscription-ui/agent-subscription-ui-selectors';
  import { selectAgentSessionsById } from '$store/renderer/slices/agent-session/agent-session-selectors';
  import { getAvatarStateForSession } from '$features/agent/components/agent-avatar/avatar-state';
  import type { TaskProgressItem } from './workspace-task-fallback';

  interface Props {
    workspaceId: string;
    agentId: string;
    compact?: boolean;
    /** The surrounding transcript/preview owns the complete gap before this card. */
    suppressTopGap?: boolean;
    /** Whether the owning chat is active, independent of disclosure state. */
    isActive?: boolean;
    visible?: boolean;
    /** One waiting disclosure for live watches and queued automatic inputs. */
    condensed?: boolean;
    pendingCount?: number;
    pendingContent?: Snippet;
    historyCount?: number;
    historyContent?: Snippet;
    attention?: boolean;
    forceExpanded?: boolean;
    revealKey?: string;
    /** Static, daemon-free content used by catalog and visual-test previews. */
    isolatedPreview?: {
      count: number;
      initiallyExpanded?: boolean;
      mode?: 'generic' | 'agents' | 'mixed';
      agents?: Array<{
        id: string;
        name: string;
        finished?: boolean;
        taskProgress?: TaskProgressItem[];
      }>;
    };
    previewContent?: Snippet;
  }

  let {
    workspaceId,
    agentId,
    compact = false,
    suppressTopGap = false,
    isActive = true,
    visible = $bindable(false),
    condensed = false,
    pendingCount = 0,
    pendingContent,
    historyCount = 0,
    historyContent,
    attention = false,
    forceExpanded = false,
    revealKey,
    isolatedPreview,
    previewContent,
  }: Props = $props();
  let hooksVisible = $state(false);
  let prsVisible = $state(false);
  let hookCount = $state(0);
  let prCount = $state(0);
  let previewParticipantAvatarItems = $state<AgentAvatarStackItem[]>([]);
  let isCollapsed = $state(true);
  let desiredCollapsed = $state(true);
  let bodyIsClosing = $state(false);
  let disclosureKey = $state('');
  let lastRevealKey = $state('');
  let bodyElement: HTMLElement | undefined = $state();
  const componentId = $props.id();
  const bodyId = `event-subscriptions-body-${componentId}`;

  // The visible chat owns this lease, not the selected workspace tab or the
  // collapsible row. Chief lives outside the tab strip; collapse must not
  // interrupt its snapshot or live updates.
  $effect(() => {
    if (isolatedPreview || !workspaceId || !isActive) return;
    const currentWorkspaceId = workspaceId;
    untrack(() => appStore.dispatch(prMonitorsSubscribeRequested(currentWorkspaceId)));
    untrack(() => appStore.dispatch(scriptMonitorsSubscribeRequested(currentWorkspaceId)));
    return () => {
      appStore.dispatch(prMonitorsUnsubscribeRequested(currentWorkspaceId));
      appStore.dispatch(scriptMonitorsUnsubscribeRequested(currentWorkspaceId));
    };
  });

  // Provider background workers (§5.5b) are per agent: the visible chat holds
  // that agent's channel lease, independent of disclosure state.
  $effect(() => {
    if (isolatedPreview || !workspaceId || !agentId || !isActive) return;
    const currentWorkspaceId = workspaceId;
    const currentAgentId = agentId;
    untrack(() =>
      appStore.dispatch(agentWorkersSubscribeRequested(currentWorkspaceId, currentAgentId)),
    );
    return () => {
      appStore.dispatch(agentWorkersUnsubscribeRequested(currentWorkspaceId, currentAgentId));
    };
  });

  const workspaceIdStore = writable('');
  const agentIdStore = writable('');
  $effect(() => {
    workspaceIdStore.set(workspaceId);
    agentIdStore.set(agentId);
  });
  const hooks$ = selectBackgroundHooks(workspaceIdStore);
  const hooksStatus$ = selectBackgroundHooksSnapshotStatus(workspaceIdStore);
  const prsStatus$ = selectPrMonitorsSnapshotStatus(workspaceIdStore);
  const hooksFailed = $derived(!isolatedPreview && isActive && $hooksStatus$ === 'failed');
  const prsFailed = $derived(!isolatedPreview && isActive && $prsStatus$ === 'failed');
  const scriptMonitors$ = selectAgentScriptMonitors(workspaceIdStore, agentIdStore);
  const scriptCount = $derived($scriptMonitors$.filter((row) => row.state === 'active').length);
  const scriptPage$ = selectScriptMonitors(workspaceIdStore);
  // Only a chat the user is viewing holds the monitor lease that Retry acts on, and the
  // failure is workspace-wide: background chats stay quiet instead of all showing it.
  const scriptsFailed = $derived(!isolatedPreview && isActive && $scriptPage$.status === 'failed');
  const hasScripts = $derived(scriptCount > 0 || !!$scriptPage$.nextCursor || scriptsFailed);
  const workerRows$ = selectAgentWorkerRows(workspaceIdStore, agentIdStore);
  const workerEntry$ = selectAgentWorkers(workspaceIdStore, agentIdStore);
  const workersIncomplete$ = selectAgentWorkersIncomplete(workspaceIdStore, agentIdStore);
  const workerCount = $derived($workerRows$.length);
  const workersFailed = $derived(!isolatedPreview && isActive && $workerEntry$.status === 'failed');
  const needsAttention = $derived(
    attention || scriptsFailed || workersFailed || hooksFailed || prsFailed,
  );
  // A truncated view with no rows left still needs its "may not be listed" note.
  const workersTruncated = $derived(
    !isolatedPreview && isActive && $workerEntry$.snapshot?.truncated === true,
  );
  const hasWorkers = $derived(workerCount > 0 || workersFailed || workersTruncated);
  // "+": more script monitors may exist than this chat has read.
  // A failed, truncated or unavailable worker view cannot claim an exhaustive count (§5.5b).
  const workersPartial = $derived(!isolatedPreview && isActive && $workersIncomplete$);
  const countSuffix = $derived(
    $scriptPage$.nextCursor || scriptsFailed || workersPartial ? '+' : '',
  );
  const monitors$ = selectAgentReviewMonitors(workspaceIdStore, agentIdStore);
  const agentSubscriptionLane$ = selectAgentSubscriptionLane(workspaceIdStore, agentIdStore);
  const agentSessionsById$ = selectAgentSessionsById();
  const storedHookCount = $derived(
    $hooks$.filter(
      ({ agentId: ownerAgentId, state: hookState }) =>
        ownerAgentId === agentId && (hookState === 'scheduled' || hookState === 'running'),
    ).length,
  );
  const storedPrCount = $derived($monitors$.filter((monitor) => monitor.state === 'active').length);
  const hasHooks = $derived(storedHookCount > 0 || ((condensed || !isCollapsed) && hooksVisible));
  const hasPrs = $derived(storedPrCount > 0 || ((condensed || !isCollapsed) && prsVisible));
  const effectiveHookCount = $derived(
    storedHookCount > 0 ? storedHookCount : isCollapsed ? 0 : hookCount,
  );
  const effectivePrCount = $derived(storedPrCount > 0 ? storedPrCount : isCollapsed ? 0 : prCount);
  const storedParticipantAvatarItems = $derived(
    $agentSubscriptionLane$.participantAgentIds.map((participantAgentId): AgentAvatarStackItem => {
      const session = $agentSessionsById$[participantAgentId];
      return {
        key: participantAgentId,
        agentId: participantAgentId,
        specialist: session?.metadata?.specialist ?? session?.agentMetadata?.specialist ?? null,
        state: getAvatarStateForSession(session),
      };
    }),
  );
  const hasEventSubscriptions = $derived(
    isolatedPreview
      ? isolatedPreview.count > 0
      : $agentSubscriptionLane$.visible || hasHooks || hasPrs || hasScripts || hasWorkers,
  );
  const hasSubscriptions = $derived(
    hasEventSubscriptions || pendingCount > 0 || historyCount > 0 || needsAttention,
  );
  const totalCount = $derived(
    isolatedPreview
      ? isolatedPreview.count
      : $agentSubscriptionLane$.count +
          effectiveHookCount +
          effectivePrCount +
          scriptCount +
          workerCount,
  );
  const visibleSectionCount = $derived(
    isolatedPreview
      ? 1
      : [$agentSubscriptionLane$.visible, hasHooks, hasPrs, hasScripts, hasWorkers].filter(Boolean)
          .length,
  );
  const isSingleEvent = $derived(
    !condensed && hasEventSubscriptions && visibleSectionCount === 1 && totalCount === 1,
  );

  // Agent-only cards show "Waiting for N agents"; mixed/non-agent cards show "Subscribed to N events"
  const isAgentOnly = $derived(
    !condensed &&
      (isolatedPreview?.mode === 'agents' ||
        (!isolatedPreview &&
          $agentSubscriptionLane$.visible &&
          !hasHooks &&
          !hasPrs &&
          !hasScripts &&
          !hasWorkers)),
  );
  const agentOnlyCount = $derived(
    isolatedPreview?.mode === 'agents'
      ? (isolatedPreview.agents?.length ?? 0)
      : $agentSubscriptionLane$.count,
  );
  const collapsedStackItems = $derived(
    isolatedPreview ? previewParticipantAvatarItems : storedParticipantAvatarItems,
  );
  const bodyExpanded = $derived(forceExpanded || isSingleEvent || isAgentOnly || !isCollapsed);
  const waitingCount = $derived(totalCount + pendingCount);

  const heading = $derived.by(() => {
    if (condensed) {
      if (!hasEventSubscriptions && pendingCount === 0)
        return m.chat_eventSubscriptions_eventsHeading_label();
      return waitingCount > 0
        ? m.chat_eventSubscriptions_waitingHeading_label({
            count: formatInteger(waitingCount) + countSuffix,
          })
        : m.agentOverview_hierarchyGraph_statusWaiting_label();
    }
    if (isolatedPreview && !isAgentOnly) {
      // Preview mode: use generic subscribed language
      return totalCount === 0
        ? m.events_ipc_subscribed_description()
        : totalCount === 1
          ? m.chat_eventSubscriptions_heading_one({
              count: formatInteger(totalCount) + countSuffix,
            })
          : m.chat_eventSubscriptions_heading_many({
              count: formatInteger(totalCount) + countSuffix,
            });
    }

    if (isAgentOnly) {
      // Agent-only: "Waiting for N agents"
      return agentOnlyCount === 1
        ? m.chat_agentSubscriptions_waitingForAgents_one({ count: formatInteger(agentOnlyCount) })
        : m.chat_agentSubscriptions_waitingForAgents_many({ count: formatInteger(agentOnlyCount) });
    }

    // Mixed or non-agent: "Subscribed to N events"
    return totalCount === 0
      ? m.events_ipc_subscribed_description()
      : totalCount === 1
        ? m.chat_eventSubscriptions_heading_one({
            count: formatInteger(totalCount) + countSuffix,
          })
        : m.chat_eventSubscriptions_heading_many({
            count: formatInteger(totalCount) + countSuffix,
          });
  });

  $effect(() => {
    visible = hasSubscriptions;
  });

  $effect(() => {
    const nextKey = `${workspaceId}:${agentId}:${condensed}:${isolatedPreview?.count ?? 'live'}`;
    if (nextKey === disclosureKey) return;
    disclosureKey = nextKey;
    isCollapsed = isolatedPreview
      ? !(isolatedPreview.initiallyExpanded ?? !condensed)
      : !getEventSubscriptionsExpanded(workspaceId, agentId, !condensed);
    desiredCollapsed = isCollapsed;
    bodyIsClosing = false;
  });

  $effect(() => {
    if (!revealKey || revealKey === lastRevealKey) return;
    lastRevealKey = revealKey;
    isCollapsed = false;
    desiredCollapsed = false;
    bodyIsClosing = false;
  });

  async function toggleCollapsed(event?: MouseEvent) {
    if (forceExpanded) return;
    const nextCollapsed = !desiredCollapsed;
    desiredCollapsed = nextCollapsed;
    if (nextCollapsed && bodyElement?.contains(document.activeElement)) {
      (event?.currentTarget as HTMLElement | null)?.focus({ preventScroll: true });
    }
    if (nextCollapsed) {
      bodyIsClosing = true;
      await tick();
      if (!desiredCollapsed) return;
      isCollapsed = true;
    } else {
      isCollapsed = false;
      bodyIsClosing = false;
    }
    if (!isolatedPreview) setEventSubscriptionsExpanded(workspaceId, agentId, !nextCollapsed);
  }
</script>

<div
  class="w-full min-w-0 max-w-full {suppressTopGap ? 'mt-0' : 'mt-6'}"
  class:hidden={!hasSubscriptions}
  data-testid="subscription-utility-area"
  data-has-subscriptions={hasSubscriptions}
>
  <section
    class="{SUBSCRIPTION_CARD_CONTAINMENT_CLASS} {SUBSCRIPTION_CARD_SURFACE_CLASS}"
    data-conversation-layer="event-subscriptions"
    data-testid="event-subscriptions-card"
    aria-label={heading}
    data-attention={needsAttention}
  >
    {#if condensed || (!isAgentOnly && hasEventSubscriptions && !isSingleEvent)}
      <h2 data-testid="event-subscriptions-outer-header">
        <Button
          variant="plain"
          type="button"
          class="shrink whitespace-normal rounded-none border-0 text-left {SUBSCRIPTION_DISCLOSURE_ROW_CLASS} {SUBSCRIPTION_ICON_BUTTON_CLASS} focus-visible:ring-2 focus-visible:ring-inset"
          data-testid="event-subscriptions-summary"
          data-subscription-row="grouped-summary"
          aria-expanded={forceExpanded || !desiredCollapsed}
          aria-controls={bodyId}
          onclick={toggleCollapsed}
        >
          <span class="min-w-0 shrink {SUBSCRIPTION_LEADING_CONTENT_CLASS}">
            <span
              class={SUBSCRIPTION_LEADING_COLUMN_CLASS}
              data-testid="event-subscriptions-leading-column"
              aria-hidden="true"
            >
              <Fa
                icon={needsAttention ? faTriangleExclamation : faBell}
                size={16}
                class="{CHAT_OPERATIONAL_ICON_CLASS} {needsAttention
                  ? 'text-danger!'
                  : SUBSCRIPTION_ICON_CLASS}"
              />
            </span>
            <span
              class="min-w-0 truncate whitespace-nowrap {needsAttention
                ? 'text-danger!'
                : 'text-muted-foreground'}"
              data-testid="event-subscriptions-summary-title"
            >
              {heading}
              {#if needsAttention}<span class="sr-only">
                  — {m.chat_eventSubscriptions_needsAttention_label()}</span
                >{/if}
            </span>
          </span>
          {#if !bodyExpanded && collapsedStackItems.length > 0}
            <AgentAvatarStack items={collapsedStackItems} maxVisible={8} adaptive />
          {:else}
            <span class="min-w-0 flex-1" aria-hidden="true"></span>
          {/if}
          <span
            class="h-6 w-6 justify-center {SUBSCRIPTION_TRAILING_CONTROLS_CLASS}"
            data-testid="event-subscriptions-chevron"
          >
            <Fa
              icon={faChevronDown}
              size={16}
              class="{SUBSCRIPTION_CHEVRON_SIZE_CLASS} {SUBSCRIPTION_CHEVRON_CLASS} {!forceExpanded &&
              desiredCollapsed
                ? 'rotate-90'
                : ''}"
            />
          </span>
        </Button>
      </h2>
    {/if}
    {#if condensed || bodyExpanded}
      <div
        bind:this={bodyElement}
        id={bodyId}
        data-testid="event-subscriptions-body"
        data-subscription-motion="height-opacity-y"
        class={condensed ? 'max-h-[40vh] min-w-0 overflow-y-auto' : undefined}
        hidden={!bodyExpanded}
        inert={!forceExpanded && !isSingleEvent && !isAgentOnly && (bodyIsClosing || isCollapsed)}
        aria-hidden={!forceExpanded &&
          !isSingleEvent &&
          !isAgentOnly &&
          (bodyIsClosing || isCollapsed)}
      >
        {#if pendingCount > 0}
          <div class="min-w-0 max-w-full" data-testid="event-subscriptions-pending">
            {@render pendingContent?.()}
          </div>
        {/if}
        {#if historyCount > 0 && bodyExpanded}
          <div class="min-w-0 max-w-full" data-testid="event-subscriptions-history">
            {@render historyContent?.()}
          </div>
        {/if}
        {#if isolatedPreview?.mode === 'agents' || isolatedPreview?.mode === 'mixed'}
          <div
            class={isSingleEvent || isAgentOnly ? '' : 'border-t border-border'}
            data-testid="event-subscriptions-agents"
          >
            <AgentSubscriptions
              {workspaceId}
              {agentId}
              {compact}
              embedded
              forceWaitingHeader={!isSingleEvent}
              isolatedPreview={{
                agents: isolatedPreview.agents ?? [],
                initiallyExpanded: isolatedPreview.initiallyExpanded ?? true,
              }}
              bind:participantAvatarItems={previewParticipantAvatarItems}
            />
          </div>
          {#if isolatedPreview.mode === 'mixed'}
            <div class="border-t border-border" data-testid="event-subscriptions-preview">
              {@render previewContent?.()}
            </div>
          {/if}
        {:else if isolatedPreview}
          <div
            class={isSingleEvent ? '' : 'border-t border-border'}
            data-testid="event-subscriptions-preview"
          >
            {@render previewContent?.()}
          </div>
        {:else}
          <div
            class={isSingleEvent || isAgentOnly ? '' : 'border-t border-border'}
            class:hidden={!$agentSubscriptionLane$.visible}
            data-testid="event-subscriptions-agents"
          >
            <AgentSubscriptions
              {workspaceId}
              {agentId}
              {compact}
              embedded
              forceWaitingHeader={!isSingleEvent}
              isActive={isActive && $agentSubscriptionLane$.visible}
              visible={$agentSubscriptionLane$.visible}
              count={$agentSubscriptionLane$.count}
              participantAgentIds={$agentSubscriptionLane$.participantAgentIds}
              participantAvatarItems={storedParticipantAvatarItems}
            />
          </div>
          <div
            class={isSingleEvent ? '' : 'border-t border-border'}
            class:hidden={!hooksVisible}
            data-testid="event-subscriptions-hooks"
          >
            <BackgroundHooksRow
              {workspaceId}
              {agentId}
              embedded
              bind:visible={hooksVisible}
              bind:count={hookCount}
            />
          </div>
          {#if hasScripts}
            <div
              class={isSingleEvent ? '' : 'border-t border-border'}
              data-testid="event-subscriptions-scripts"
            >
              <MonitoredScriptsRow {workspaceId} {agentId} showLoadFailure={scriptsFailed} />
            </div>
          {/if}
          {#if hasWorkers}
            <div
              class={isSingleEvent ? '' : 'border-t border-border'}
              data-testid="event-subscriptions-workers"
            >
              <AgentWorkersRow {workspaceId} {agentId} showLoadFailure={workersFailed} />
            </div>
          {/if}
          <div
            class={isSingleEvent ? '' : 'border-t border-border'}
            class:hidden={!prsVisible}
            data-testid="event-subscriptions-prs"
          >
            <MonitoredPrsRow
              {workspaceId}
              {agentId}
              embedded
              bind:visible={prsVisible}
              bind:count={prCount}
            />
          </div>
        {/if}
      </div>
    {/if}
  </section>
</div>
