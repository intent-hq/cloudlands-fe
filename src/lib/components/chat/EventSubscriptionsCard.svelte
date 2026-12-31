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
  import McpEventSubscriptionsRow from './McpEventSubscriptionsRow.svelte';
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
  import { formatCompactRelativeTime, formatInteger } from '$lib/i18n/format';
  import Fa from 'svelte-fa';
  import {
    faBell,
    faChevronDown,
    faCodePullRequest,
    faHourglass,
    faTerminal,
    faTriangleExclamation,
    faXmark,
  } from '@fortawesome/free-solid-svg-icons';
  import type { AgentMessage, Workspace } from '$shared/types';
  import AutomaticInputDetails from './AutomaticInputDetails.svelte';
  import UpdateSourceAvatar from './UpdateSourceAvatar.svelte';
  import WatchPill from './WatchPill.svelte';
  import { automaticInputRow } from './automatic-input-row';
  import { hasAutomaticMessageFailure } from './event-wake-summary';
  import { getAgentMessageAttribution } from '$lib/utils/agent-message-attribution';
  import AgentAvatarStack, {
    type AgentAvatarStackItem,
  } from '$features/agent/components/agent-avatar/AgentAvatarStack.svelte';
  import {
    safeSubscriptionSlide,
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
  import WatchTray, { type WatchTrayCategory } from './WatchTray.svelte';
  import { reviewMonitorTrayStatus } from '$lib/utils/review-monitor-presentation';
  import {
    getEventSubscriptionsExpanded,
    setEventSubscriptionsExpanded,
  } from './agent-subscriptions-view-state';
  import {
    selectBackgroundHooks,
    selectBackgroundHooksSnapshotStatus,
  } from '$store/renderer/slices/background-hooks/background-hooks-selectors';
  import {
    selectMcpEventSubscriptions,
    selectMcpEventsSnapshotStatus,
  } from '$store/renderer/slices/mcp-events/mcp-events-selectors';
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
    /** Quiet live watch disclosure for the composer footer. */
    tray?: boolean;
    pendingCount?: number;
    pendingContent?: Snippet;
    /** Queued automatic inputs; the tray lists one row per input. */
    pendingMessages?: AgentMessage[];
    historyCount?: number;
    historyContent?: Snippet;
    /** Past automatic inputs; the tray lists one row per input. */
    historyMessages?: AgentMessage[];
    workspace?: Workspace | null;
    /** The jump-to-latest button shares the tray row; keep the resting tray clear of it. */
    reserveEnd?: boolean;
    /**
     * Proposals waiting for the user's decision; the tray lists one row per proposal.
     * A dismissed one keeps its row, with Undo, until it can no longer be undone.
     */
    proposals?: Array<{ key: string; title: string; dismissed?: boolean }>;
    /** Bring a listed proposal's card into view. */
    onRevealProposal?: (key: string) => void;
    /** Dismiss a listed proposal, the way its card does. */
    onDismissProposal?: (key: string) => void;
    onUndoDismissProposal?: (key: string) => void;
    /** Pending questions answered in the transcript; the tray lists one row per question. */
    questions?: Array<{ key: string; title: string }>;
    /** Bring the pending questions into view. */
    onRevealQuestions?: (key: string) => void;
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
    tray = false,
    pendingCount = 0,
    pendingContent,
    pendingMessages,
    historyCount = 0,
    historyContent,
    historyMessages,
    workspace,
    reserveEnd = true,
    proposals = [],
    onRevealProposal,
    onDismissProposal,
    onUndoDismissProposal,
    questions = [],
    onRevealQuestions,
    attention = false,
    forceExpanded = false,
    revealKey,
    isolatedPreview,
    previewContent,
  }: Props = $props();
  const grouped = $derived(condensed || tray);
  let hooksVisible = $state(false);
  let mcpEventsVisible = $state(false);
  let prsVisible = $state(false);
  let hookCount = $state(0);
  let mcpEventCount = $state(0);
  let prCount = $state(0);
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
  const mcpEvents$ = selectMcpEventSubscriptions(workspaceIdStore);
  const mcpEventsStatus$ = selectMcpEventsSnapshotStatus(workspaceIdStore);
  const prsStatus$ = selectPrMonitorsSnapshotStatus(workspaceIdStore);
  const hooksFailed = $derived(!isolatedPreview && isActive && $hooksStatus$ === 'failed');
  const mcpEventsFailed = $derived(!isolatedPreview && isActive && $mcpEventsStatus$ === 'failed');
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
  // The full transcript card reports load failures inside each row.
  const needsAttention = $derived(
    grouped &&
      (attention || scriptsFailed || workersFailed || hooksFailed || mcpEventsFailed || prsFailed),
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
  const storedHooks = $derived(
    $hooks$.filter(
      ({ agentId: ownerAgentId, state: hookState }) =>
        ownerAgentId === agentId && (hookState === 'scheduled' || hookState === 'running'),
    ),
  );
  const storedMcpEvents = $derived(
    $mcpEvents$.filter(
      ({ agentId: ownerAgentId, state: subState }) =>
        ownerAgentId === agentId && subState === 'active',
    ),
  );
  const storedHookCount = $derived(storedHooks.length);
  const storedMcpEventCount = $derived(storedMcpEvents.length);
  const storedPrCount = $derived($monitors$.filter((monitor) => monitor.state === 'active').length);
  const hasHooks = $derived(storedHookCount > 0 || ((grouped || !isCollapsed) && hooksVisible));
  const hasMcpEvents = $derived(
    storedMcpEventCount > 0 || ((grouped || !isCollapsed) && mcpEventsVisible),
  );
  const hasPrs = $derived(storedPrCount > 0 || ((grouped || !isCollapsed) && prsVisible));
  const effectiveHookCount = $derived(
    storedHookCount > 0 ? storedHookCount : isCollapsed ? 0 : hookCount,
  );
  const effectiveMcpEventCount = $derived(
    storedMcpEventCount > 0 ? storedMcpEventCount : isCollapsed ? 0 : mcpEventCount,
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
      : $agentSubscriptionLane$.visible ||
          hasHooks ||
          hasMcpEvents ||
          hasPrs ||
          hasScripts ||
          hasWorkers,
  );
  const hasProposals = $derived(tray && proposals.length > 0);
  const waitingProposalCount = $derived(proposals.filter((p) => !p.dismissed).length);
  const hasQuestions = $derived(tray && questions.length > 0);
  const hasSubscriptions = $derived(
    hasEventSubscriptions ||
      (grouped && (pendingCount > 0 || historyCount > 0)) ||
      needsAttention ||
      hasProposals ||
      hasQuestions,
  );
  const totalCount = $derived(
    isolatedPreview
      ? isolatedPreview.count
      : $agentSubscriptionLane$.count +
          effectiveHookCount +
          effectiveMcpEventCount +
          effectivePrCount +
          scriptCount +
          workerCount,
  );
  const visibleSectionCount = $derived(
    isolatedPreview
      ? 1
      : [
          $agentSubscriptionLane$.visible,
          hasHooks,
          hasMcpEvents,
          hasPrs,
          hasScripts,
          hasWorkers,
        ].filter(Boolean).length,
  );
  const isSingleEvent = $derived(
    !grouped && hasEventSubscriptions && visibleSectionCount === 1 && totalCount === 1,
  );

  // Agent-only cards show "Waiting for N agents"; mixed/non-agent cards show "Subscribed to N events"
  const isAgentOnly = $derived(
    !grouped &&
      (isolatedPreview?.mode === 'agents' ||
        (!isolatedPreview &&
          $agentSubscriptionLane$.visible &&
          !hasHooks &&
          !hasMcpEvents &&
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
    isolatedPreview
      ? (isolatedPreview.agents ?? [])
          .filter((agent) => !agent.finished)
          .map((agent): AgentAvatarStackItem => {
            const session = $agentSessionsById$[agent.id];
            return {
              key: agent.id,
              agentId: agent.id,
              specialist:
                session?.metadata?.specialist ?? session?.agentMetadata?.specialist ?? null,
              state: getAvatarStateForSession(session),
            };
          })
      : storedParticipantAvatarItems,
  );
  const bodyExpanded = $derived(forceExpanded || isSingleEvent || isAgentOnly || !isCollapsed);
  const waitingCount = $derived(totalCount + pendingCount);
  const heading = $derived.by(() => {
    if (tray) {
      if (needsAttention) return m.chat_eventSubscriptions_needsAttention_label();
      if (totalCount > 0) return m.chat_request_watching_label();
      if (pendingCount > 0) return m.chat_watchTray_updates_label();
      return m.chat_eventSubscriptions_eventsHeading_label();
    }
    if (grouped) {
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

  let trayCategory = $state<string | null>(null);
  const countLabel = (count: number, suffix = '') =>
    count > 0 ? formatInteger(count) + suffix : undefined;
  const titleFor = (
    count: number,
    one: (inputs: { count: string }) => string,
    many: (inputs: { count: string }) => string,
    suffix = '',
  ) =>
    count > 0
      ? (count === 1 && !suffix ? one : many)({ count: formatInteger(count) + suffix })
      : undefined;
  const trayCategories = $derived.by((): WatchTrayCategory[] => {
    if (isolatedPreview)
      return [
        ...decisionCategories(),
        {
          id: 'preview',
          label: m.chat_request_watching_label(),
          count: countLabel(isolatedPreview.count),
          visible: hasEventSubscriptions,
          content: previewRows,
        },
        ...queueAndHistory(),
      ];
    return [
      ...decisionCategories(),
      {
        id: 'prs',
        label: m.chat_watchTray_prs_label(),
        count: countLabel(storedPrCount || prCount),
        attention:
          prsFailed ||
          $monitors$.some(
            (monitor) => monitor.state === 'active' && reviewMonitorTrayStatus(monitor).attention,
          ),
        visible: hasPrs || prsFailed,
        title: titleFor(
          storedPrCount || prCount,
          m.chat_watchTray_prsTitle_one,
          m.chat_watchTray_prsTitle_many,
        ),
        content: prRows,
      },
      {
        id: 'hooks',
        label: m.chat_watchTray_hooks_label(),
        count: countLabel(storedHookCount || hookCount),
        attention: hooksFailed || storedHooks.some((hook) => !!hook.lastError),
        visible: hasHooks || hooksFailed,
        title: titleFor(
          storedHookCount || hookCount,
          m.chat_watchTray_hooksTitle_one,
          m.chat_watchTray_hooksTitle_many,
        ),
        content: hookRows,
      },
      {
        id: 'mcp-events',
        label: m.chat_watchTray_mcpEvents_label(),
        count: countLabel(storedMcpEventCount || mcpEventCount),
        attention: mcpEventsFailed || storedMcpEvents.some((sub) => !!sub.lastError),
        visible: hasMcpEvents || mcpEventsFailed,
        title: titleFor(
          storedMcpEventCount || mcpEventCount,
          m.chat_watchTray_mcpEventsTitle_one,
          m.chat_watchTray_mcpEventsTitle_many,
        ),
        content: mcpEventRows,
      },
      {
        id: 'scripts',
        label: m.chat_watchTray_scripts_label(),
        count: countLabel(scriptCount, $scriptPage$.nextCursor ? '+' : ''),
        attention: scriptsFailed,
        visible: hasScripts,
        title: titleFor(
          scriptCount,
          m.chat_watchTray_scriptsTitle_one,
          m.chat_watchTray_scriptsTitle_many,
          $scriptPage$.nextCursor ? '+' : '',
        ),
        content: scriptRows,
      },
      {
        id: 'agents',
        label: m.chat_watchTray_agents_label(),
        count: countLabel($agentSubscriptionLane$.count + workerCount, workersPartial ? '+' : ''),
        attention: workersFailed,
        visible: $agentSubscriptionLane$.visible || hasWorkers,
        title: titleFor(
          $agentSubscriptionLane$.count + workerCount,
          m.chat_agentSubscriptions_waitingForAgents_one,
          m.chat_agentSubscriptions_waitingForAgents_many,
          workersPartial ? '+' : '',
        ),
        content: agentRows,
      },
      ...queueAndHistory(),
    ];
  });
  // Lead the tray: each question and proposal waits for the user's decision.
  function decisionCategories(): WatchTrayCategory[] {
    return [
      {
        id: 'questions',
        label: m.chat_watchTray_questions_label(),
        count: countLabel(questions.length),
        attention: hasQuestions,
        visible: hasQuestions,
        title: titleFor(
          questions.length,
          m.chat_watchTray_questionsTitle_one,
          m.chat_watchTray_questionsTitle_many,
        ),
        content: questionRows,
      },
      {
        id: 'proposals',
        label: m.chat_watchTray_proposals_label(),
        count: countLabel(waitingProposalCount),
        attention: tray && waitingProposalCount > 0,
        visible: hasProposals,
        title: titleFor(
          waitingProposalCount,
          m.chat_watchTray_proposalsTitle_one,
          m.chat_watchTray_proposalsTitle_many,
        ),
        content: proposalRows,
      },
    ];
  }
  function queueAndHistory(): WatchTrayCategory[] {
    return [
      {
        id: 'queued',
        label: m.chat_watchTray_updates_label(),
        count: countLabel(pendingCount),
        attention: attention || !!pendingMessages?.some(hasAutomaticMessageFailure),
        visible: pendingCount > 0,
        title: titleFor(
          pendingCount,
          m.chat_watchTray_queuedTitle_one,
          m.chat_watchTray_queuedTitle_many,
        ),
        content: queuedRows,
      },
      {
        id: 'history',
        label: m.chat_eventSubscriptions_eventsHeading_label(),
        count: countLabel(historyCount),
        visible: historyCount > 0,
        title: titleFor(
          historyCount,
          m.chat_watchTray_eventsTitle_one,
          m.chat_watchTray_eventsTitle_many,
        ),
        content: historyRows,
      },
    ];
  }

  $effect(() => {
    visible = hasSubscriptions;
    // The parent's reset would run after this mount report; clear on unmount instead.
    return () => {
      visible = false;
    };
  });

  function loadDisclosure() {
    isCollapsed = isolatedPreview
      ? !(isolatedPreview.initiallyExpanded ?? !grouped)
      : !getEventSubscriptionsExpanded(workspaceId, agentId, !grouped);
    desiredCollapsed = isCollapsed;
    bodyIsClosing = false;
  }

  $effect(() => {
    const nextKey = `${workspaceId}:${agentId}:${grouped}:${isolatedPreview?.count ?? 'live'}`;
    if (nextKey === disclosureKey) return;
    disclosureKey = nextKey;
    loadDisclosure();
  });

  // An agent-only card's "Waiting for N agents" header saves the same choice as
  // this header, so read it again when the card turns mixed.
  let wasAgentOnly: boolean | null = null;
  $effect.pre(() => {
    const agentOnly = isAgentOnly;
    if (wasAgentOnly === true && !agentOnly && !isolatedPreview) untrack(loadDisclosure);
    wasAgentOnly = agentOnly;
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

{#snippet subscriptionContents(expanded: boolean)}
  {#if grouped && pendingCount > 0}
    <div class="min-w-0 max-w-full" data-testid="event-subscriptions-pending">
      {@render pendingContent?.()}
    </div>
  {/if}
  {#if grouped && historyCount > 0 && expanded}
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
        sharesCardDisclosure={isAgentOnly}
        isActive={isActive && expanded && !bodyIsClosing && $agentSubscriptionLane$.visible}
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
    <div
      class={isSingleEvent ? '' : 'border-t border-border'}
      class:hidden={!mcpEventsVisible}
      data-testid="event-subscriptions-mcp-events"
    >
      <McpEventSubscriptionsRow
        {workspaceId}
        {agentId}
        embedded
        bind:visible={mcpEventsVisible}
        bind:count={mcpEventCount}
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
{/snippet}

{#snippet prRows()}
  <MonitoredPrsRow
    {workspaceId}
    {agentId}
    embedded
    pills
    bind:visible={prsVisible}
    bind:count={prCount}
  />
{/snippet}
{#snippet hookRows()}
  <BackgroundHooksRow
    {workspaceId}
    {agentId}
    {isActive}
    embedded
    pills
    bind:visible={hooksVisible}
    bind:count={hookCount}
  />
{/snippet}
{#snippet mcpEventRows()}
  <McpEventSubscriptionsRow
    {workspaceId}
    {agentId}
    {isActive}
    embedded
    pills
    bind:visible={mcpEventsVisible}
    bind:count={mcpEventCount}
  />
{/snippet}
{#snippet scriptRows()}
  {#if hasScripts}
    <MonitoredScriptsRow {workspaceId} {agentId} showLoadFailure={scriptsFailed} pills />
  {/if}
{/snippet}
{#snippet agentRows()}
  {#if $agentSubscriptionLane$.visible}
    <AgentSubscriptions
      {workspaceId}
      {agentId}
      {compact}
      embedded
      plainList
      isActive={isActive && trayCategory === 'agents'}
      visible={$agentSubscriptionLane$.visible}
      count={$agentSubscriptionLane$.count}
      participantAgentIds={$agentSubscriptionLane$.participantAgentIds}
      participantAvatarItems={storedParticipantAvatarItems}
    />
  {/if}
  {#if hasWorkers}
    <AgentWorkersRow {workspaceId} {agentId} showLoadFailure={workersFailed} pills />
  {/if}
{/snippet}
{#snippet automaticRows(messages: AgentMessage[], kind: string)}
  {#each messages as message (message.id)}
    {@const row = automaticInputRow(message)}
    {@const fromAgent = getAgentMessageAttribution(message.metadata)}
    <WatchPill
      label={row.title}
      status={message.timestamp ? formatCompactRelativeTime(message.timestamp) : undefined}
      attention={hasAutomaticMessageFailure(message)}
      watchId={`${kind}-${message.id}`}
    >
      {#snippet leading()}
        {#if fromAgent}<UpdateSourceAvatar agentId={fromAgent.fromAgentId} />{:else}<Fa
            icon={row.kind === 'hook'
              ? faHourglass
              : row.kind === 'script'
                ? faTerminal
                : row.kind === 'pr'
                  ? faCodePullRequest
                  : faBell}
            size={14}
          />{/if}
      {/snippet}
      {#snippet children()}
        <AutomaticInputDetails {message} {workspace} />
      {/snippet}
    </WatchPill>
  {/each}
{/snippet}
{#snippet queuedRows()}
  {#if pendingMessages}
    {@render automaticRows(pendingMessages, 'queued')}
  {:else if pendingCount > 0}
    <div class="min-w-0 px-2" data-testid="event-subscriptions-pending">
      {@render pendingContent?.()}
    </div>
  {/if}
{/snippet}
{#snippet historyRows()}
  {#if historyMessages}
    {@render automaticRows(historyMessages, 'history')}
  {:else if historyCount > 0}
    <div class="min-w-0 px-2" data-testid="event-subscriptions-history">
      {@render historyContent?.()}
    </div>
  {/if}
{/snippet}
{#snippet proposalRows()}
  {#each proposals as proposal (proposal.key)}
    <WatchPill
      label={proposal.title}
      watchId={`proposal-${proposal.key}`}
      closesTray
      muted={proposal.dismissed}
      onclick={() => onRevealProposal?.(proposal.key)}
    >
      {#snippet action()}
        <Button
          variant="plain"
          size={proposal.dismissed ? 'sm' : 'icon-compact'}
          class="h-6 shrink-0 focus-visible:ring-1 {proposal.dismissed
            ? 'px-2 text-foreground'
            : 'w-6 text-muted-foreground hover:text-foreground'}"
          aria-label={proposal.dismissed
            ? undefined
            : m.chat_watchTray_dismissProposal_ariaLabel({ title: proposal.title })}
          data-testid={proposal.dismissed
            ? 'watch-tray-proposal-undo'
            : 'watch-tray-proposal-dismiss'}
          onclick={() =>
            proposal.dismissed
              ? onUndoDismissProposal?.(proposal.key)
              : onDismissProposal?.(proposal.key)}
        >
          {#if proposal.dismissed}{m.chat_shared_undo_label()}{:else}<Fa
              icon={faXmark}
              class="size-3"
            />{/if}
        </Button>
      {/snippet}
    </WatchPill>
  {/each}
{/snippet}
{#snippet questionRows()}
  {#each questions as question (question.key)}
    <WatchPill
      label={question.title}
      watchId={`question-${question.key}`}
      closesTray
      onclick={() => onRevealQuestions?.(question.key)}
    />
  {/each}
{/snippet}
{#snippet previewRows()}
  {@render subscriptionContents(true)}
{/snippet}

<div
  class="w-full min-w-0 max-w-full {suppressTopGap || tray ? 'mt-0' : 'mt-6'}"
  class:hidden={!hasSubscriptions}
  data-testid="subscription-utility-area"
  data-has-subscriptions={hasSubscriptions}
>
  <section
    class={tray
      ? 'w-full min-w-0 max-w-full font-family-child'
      : `${SUBSCRIPTION_CARD_CONTAINMENT_CLASS} ${SUBSCRIPTION_CARD_SURFACE_CLASS}`}
    data-watching-tray={tray}
    data-conversation-layer="event-subscriptions"
    data-testid="event-subscriptions-card"
    aria-label={heading}
    data-attention={needsAttention}
  >
    {#if tray}
      <WatchTray
        categories={trayCategories}
        ariaLabel={m.chat_request_watching_label()}
        bind:openCategory={trayCategory}
        {reserveEnd}
      />
    {:else if grouped || (!isAgentOnly && hasEventSubscriptions && !isSingleEvent)}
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
    {#if !tray && (grouped || bodyExpanded)}
      <div
        bind:this={bodyElement}
        id={bodyId}
        data-testid="event-subscriptions-body"
        data-subscription-motion="height-opacity-y"
        class={grouped ? 'max-h-[40vh] min-w-0 overflow-y-auto' : undefined}
        hidden={grouped && !bodyExpanded}
        inert={!forceExpanded && !isSingleEvent && !isAgentOnly && (bodyIsClosing || isCollapsed)}
        aria-hidden={!forceExpanded &&
          !isSingleEvent &&
          !isAgentOnly &&
          (bodyIsClosing || isCollapsed)}
        transition:safeSubscriptionSlide
      >
        {@render subscriptionContents(bodyExpanded)}
      </div>
    {/if}
  </section>
</div>
