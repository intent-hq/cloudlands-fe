<script lang="ts">
  import { truncatedTitle } from '$lib/actions/observe-overflow';
  import { openAssistantAgentFromEvent } from '$lib/utils/assistant-agent-link';
  import { isTextEntryTarget } from '$lib/utils/text-entry';
  import { CHAT_OPERATIONAL_ICON_CLASS } from './operational-disclosure-row';
  /**
   * AgentSubscriptions Component
   *
   * Footer for what an agent is currently waiting on: one collapsible
   * "Waiting for N agents" section containing every unique watched agent,
   * followed by a brief "Woken up" indicator when a subscription fires.
   *
   * All subscription data comes from Redux selectors (populated by the
   * agent-subscription-ui read saga). No IPC listeners or polling live in
   * this component; short panel-focus retries are owned and cancelled here.
   */
  import { crispOut, springIn } from '$lib/motion';
  import { safeDisclosureTransition } from './disclosure-motion';
  import * as Tooltip from '$lib/components/ui/tooltip';
  import { Button } from '$lib/components/ui/button';
  import {
    faBolt,
    faChevronDown,
    faHourglass,
    faXmark,
    faStop,
    faCircleCheck,
  } from '@fortawesome/free-solid-svg-icons';
  import Fa from 'svelte-fa';
  import { createLogger } from '$lib/utils/client-logger';
  import { onDestroy, onMount, tick, untrack } from 'svelte';
  import { writable } from 'svelte/store';
  import AgentCard from './AgentCard.svelte';
  import AgentAvatarWithState from '$features/agent/components/agent-avatar/AgentAvatarWithState.svelte';
  import { getAgentAvatarStateLabel } from '$features/agent/components/agent-avatar/avatar-state-label';
  import { uniqueAgentIds } from './delegation-ordering';
  import { selectWorkspaceById } from '$store/renderer/slices/workspace/workspace-selectors';
  import { m } from '$shared/paraglide/messages.js';
  import { formatInteger } from '$lib/i18n/format';
  import {
    selectAgentHistoryMessages,
    selectAgentSessionsById,
  } from '$store/renderer/slices/agent-session/agent-session-selectors';
  import AgentAvatarStack, {
    type AgentAvatarStackItem,
  } from '$features/agent/components/agent-avatar/AgentAvatarStack.svelte';
  import { getAvatarStateForSession } from '$features/agent/components/agent-avatar/avatar-state';
  import { isAgentRunningState, toAgentRuntimeStateInput } from '$shared/utils/agent-runtime-state';
  import type { AgentSession, WorkspaceTask } from '$shared/types';
  import {
    selectWorkspaceTasks,
    selectWorkspaceTasksInitialized,
    selectWorkspaceTasksState,
  } from '$store/renderer/slices/workspace-tasks/workspace-tasks-selectors';
  import {
    acquireWorkspaceTasksDemand,
    releaseWorkspaceTasksDemand,
  } from '$store/renderer/slices/workspace-tasks/workspace-tasks-slice';
  import type { TaskProgressItem } from './workspace-task-fallback';
  import {
    createAgentTaskProgressDeriver,
    type AgentTaskProgressInput,
  } from './agent-task-progress-derivation';
  import { retainedChatTranscriptsSet } from '$store/renderer/slices/chat-state/chat-state-slice';
  import { selectTranscriptSnapshotMeta } from '$store/renderer/slices/chat-state/chat-state-selectors';

  import {
    selectAgentSubscriptions,
    selectAgentSubscriptionLane,
    selectAgentSubscriptionStatuses,
    selectDelegationGroups,
    selectWokenUpInfo,
    selectWaitingState,
    selectSubscriptionSnapshotStatus,
  } from '$store/renderer/slices/agent-subscription-ui/agent-subscription-ui-selectors';
  import { requestSubscriptionFetch } from '$store/renderer/slices/agent-subscription-ui/agent-subscription-ui-slice';
  import {
    agentMutationUiConsumed,
    agentMutationUiReleased,
    agentMutationUiRequested,
  } from '$store/renderer/slices/agent-mutation-ui/agent-mutation-ui-slice';
  import { selectAgentMutationUi } from '$store/renderer/slices/agent-mutation-ui/agent-mutation-ui-selectors';
  import type { DelegationGroupStatus } from '$store/renderer/slices/agent-subscription-ui/agent-subscription-ui-types';
  import {
    safeSubscriptionRowTransition,
    safeSubscriptionSlide,
    SUBSCRIPTION_CARD_CONTAINMENT_CLASS,
    SUBSCRIPTION_CARD_SURFACE_CLASS,
    SUBSCRIPTION_CHEVRON_CLASS,
    SUBSCRIPTION_CHEVRON_SIZE_CLASS,
    SUBSCRIPTION_DISCLOSURE_ROW_CLASS,
    SUBSCRIPTION_ICON_CLASS,
    SUBSCRIPTION_INSET_ROW_DIVIDER_CLASS,
    SUBSCRIPTION_INSET_TOP_DIVIDER_CLASS,
    SUBSCRIPTION_LEADING_COLUMN_CLASS,
    SUBSCRIPTION_LEADING_CONTENT_CLASS,
    SUBSCRIPTION_ROW_GEOMETRY_CLASS,
    SUBSCRIPTION_ROW_TYPOGRAPHY_CLASS,
    SUBSCRIPTION_TRAILING_CONTROLS_CLASS,
  } from './subscription-disclosure';
  import { store as appStore } from '$store/renderer/store';
  import { openAgentTabRequested } from '$store/renderer/slices/app-layout/app-layout-slice';
  import { selectCurrentWorkspaceTabId } from '$store/renderer/slices/tab-state/tab-state-selectors';
  import { openAndShowWorkspace } from '$lib/utils/show-workspace';
  import { findSourcePanelId } from '$lib/utils/workspace-navigation';
  import { isCmdClickModifier } from '$shared/utils/link-helpers';
  import { dispatchWindowEvent } from '$lib/utils/window-events';
  import { useWatchTray } from './watch-tray-context';
  import WatchPill from './WatchPill.svelte';
  import {
    getEventSubscriptionsExpanded,
    getFinishedAgentsExpanded,
    getWaitingAgentsExpanded,
    setEventSubscriptionsExpanded,
    setFinishedAgentsExpanded,
    setWaitingAgentsExpanded,
  } from './agent-subscriptions-view-state';

  const logger = createLogger('AgentSubscriptions');
  const WAITING_AGENT_DISCLOSURE_THRESHOLD = 6;

  function createPropStore<T>(read: () => T) {
    return writable(read());
  }

  function timestampMillis(timestamp?: string | Date): number {
    if (!timestamp) return 0;
    const parsed = timestamp instanceof Date ? timestamp.getTime() : Date.parse(timestamp);
    return Number.isNaN(parsed) ? 0 : parsed;
  }

  interface Props {
    workspaceId: string;
    agentId: string;
    compact?: boolean;
    embedded?: boolean;
    plainList?: boolean;
    visible?: boolean;
    /** Whether the owning chat and surrounding disclosure are displayed. */
    isActive?: boolean;
    count?: number;
    participantAgentIds?: string[];
    participantAvatarItems?: AgentAvatarStackItem[];
    /** Static rows for daemon-free catalog and visual-test previews. */
    isolatedPreview?: {
      agents: Array<{
        id: string;
        name: string;
        finished?: boolean;
        taskProgress?: TaskProgressItem[];
      }>;
      initiallyExpanded?: boolean;
    };
    /** Promote the cohort disclosure to the sole header in an agent-only parent card. */
    forceWaitingHeader?: boolean;
    /**
     * This header is the card's own header (agent-only card), so it opens and closes
     * with the card's "Subscribed to N events" header: one choice for the agent.
     */
    sharesCardDisclosure?: boolean;
  }

  let {
    workspaceId,
    agentId,
    compact = false,
    isActive = true,
    embedded = false,
    plainList = false,
    visible = $bindable(false),
    count = $bindable(0),
    participantAgentIds = $bindable([]),
    participantAvatarItems = $bindable([]),
    isolatedPreview,
    forceWaitingHeader = false,
    sharesCardDisclosure = false,
  }: Props = $props();
  const tray = useWatchTray();
  const componentId = $props.id();
  const waitingAgentListId = `waiting-agent-list-${componentId}`;
  const finishedAgentListId = `finished-agent-list-${componentId}`;

  // ── Redux selectors (called at component init time) ──────────────────

  // Writable stores mirror prop values so Redux selectors re-evaluate
  // when workspaceId or agentId changes.
  const workspaceIdStore = createPropStore(() => workspaceId);
  const agentIdStore = createPropStore(() => agentId);
  const mutationConsumerId = crypto.randomUUID();
  const mutation$ = selectAgentMutationUi(workspaceIdStore, mutationConsumerId);
  $effect(() => {
    const wsId = workspaceId;
    void agentId;
    return () => appStore.dispatch(agentMutationUiReleased(wsId, mutationConsumerId));
  });
  $effect(() => {
    const outcome = $mutation$;
    if (!outcome || outcome.workspaceId !== workspaceId || outcome.status === 'pending') return;
    appStore.dispatch(agentMutationUiConsumed(workspaceId, mutationConsumerId, outcome.requestId));
  });
  const currentWorkspaceTabId$ = selectCurrentWorkspaceTabId();
  $effect(() => {
    workspaceIdStore.set(workspaceId);
  });
  $effect(() => {
    agentIdStore.set(agentId);
  });

  // Request an initial fetch of subscription data so the UI is populated
  // even if no IPC events have arrived yet (e.g. switching to an agent
  // that is already waiting on delegated agents).
  let lastFetchKey: string | null = null;
  $effect(() => {
    if (isolatedPreview) return;
    if (!workspaceId || !agentId) return;
    const nextKey = `${workspaceId}::${agentId}`;
    if (nextKey === lastFetchKey) return;
    lastFetchKey = nextKey;
    untrack(() => appStore.dispatch(requestSubscriptionFetch(workspaceId, agentId, true)));
  });

  const workspaceById = selectWorkspaceById(workspaceIdStore);
  const resolvedWorkspace = $derived($workspaceById ?? null);

  const subs$ = selectAgentSubscriptions(workspaceIdStore, agentIdStore);
  const subscriptionLane$ = selectAgentSubscriptionLane(workspaceIdStore, agentIdStore);
  const groups$ = selectDelegationGroups(workspaceIdStore, agentIdStore);
  const agentStatuses$ = selectAgentSubscriptionStatuses(workspaceIdStore, agentIdStore);
  const wokenUpInfo$ = selectWokenUpInfo(workspaceIdStore, agentIdStore);
  const waitingState$ = selectWaitingState(workspaceIdStore, agentIdStore);
  const snapshotStatus$ = selectSubscriptionSnapshotStatus(workspaceIdStore, agentIdStore);

  // ── Derived display values ───────────────────────────────────────────

  // Deduplicate repeated snapshots by group id while retaining daemon group order.
  const uniqueDelegationGroups = $derived.by(() => {
    const groupsById = new Map<string, DelegationGroupStatus>();
    for (const group of $groups$) {
      if (group.awaitMode === 'all') groupsById.set(group.groupId, group);
    }
    return Array.from(groupsById.values());
  });

  interface WaitingAgentRow {
    agentId: string;
    agentName?: string;
    fixtureFinished?: boolean;
    fixtureTaskProgress?: TaskProgressItem[];
    cancelSubscriptionId?: string;
    cancelGroupId?: string;
  }

  // One deterministic list: ungrouped watches by source time, then delegation
  // groups in daemon order. Grouped subscription rows are a fallback only when
  // their group snapshot has not arrived yet. The first source owns cancel
  // routing; later duplicate references never add another visible row.
  const waitingAgentRows = $derived.by(() => {
    if (isolatedPreview) {
      return isolatedPreview.agents.map((agent) => ({
        agentId: agent.id,
        agentName: agent.name,
        fixtureFinished: agent.finished,
        fixtureTaskProgress: agent.taskProgress,
      }));
    }
    const rows: WaitingAgentRow[] = [];
    const rowsByAgentId = new Map<string, WaitingAgentRow>();
    const add = (agentId: string, source: Omit<WaitingAgentRow, 'agentId'>) => {
      if (!agentId || rowsByAgentId.has(agentId)) return;
      const row = { agentId, ...source };
      rowsByAgentId.set(agentId, row);
      rows.push(row);
    };
    const subscriptions = [...$subs$].sort(
      (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
    );
    for (const sub of subscriptions) {
      if (sub.delegationGroup?.awaitMode === 'all') continue;
      for (const actorId of uniqueAgentIds(sub.actorIds || [])) {
        add(actorId, { cancelSubscriptionId: sub.id });
      }
    }
    const knownGroupIds = new Set<string>();
    for (const group of uniqueDelegationGroups) {
      knownGroupIds.add(group.groupId);
      for (const expectedAgentId of uniqueAgentIds(group.expectedAgentIds)) {
        add(expectedAgentId, { cancelGroupId: group.groupId });
      }
    }
    for (const sub of subscriptions) {
      const group = sub.delegationGroup;
      if (group?.awaitMode !== 'all' || knownGroupIds.has(group.groupId)) continue;
      for (const expectedAgentId of uniqueAgentIds(group.expectedAgentIds)) {
        add(expectedAgentId, { cancelGroupId: group.groupId });
      }
    }
    return rows;
  });

  // The participant ID set changes independently from the session map. Bridge
  // immutable Redux snapshots into local rune state so derived avatar items
  // invalidate when Redux replaces a session.
  let rendererState = $state.raw(appStore.state);
  const unsubscribeRendererState = appStore.getReadableState().subscribe((state) => {
    rendererState = state;
  });
  onDestroy(unsubscribeRendererState);
  // Agents that have finished (completed or deleted) across delegation groups
  const completedAgentIdSet = $derived.by(() => {
    if (isolatedPreview) {
      return new Set(
        isolatedPreview.agents.filter((agent) => agent.finished).map((agent) => agent.id),
      );
    }
    const ids = new Set<string>();
    for (const group of $groups$) {
      for (const id of group.completedAgentIds) ids.add(id);
      for (const id of group.deletedAgentIds) ids.add(id);
      for (const [id, status] of Object.entries(group.agentStatuses)) {
        if (status === 'completed') ids.add(id);
      }
    }
    for (const [id, status] of Object.entries($agentStatuses$)) {
      if (status === 'completed') ids.add(id);
    }
    return ids;
  });
  // Whether the agent's live session shows a running turn right now. Uses the
  // same session→runtime-input mapping as getAvatarStateForSession so a row's
  // grouping always agrees with the state its avatar renders.
  function isSessionRunning(session: AgentSession | undefined): boolean {
    if (!session) return false;
    return isAgentRunningState(toAgentRuntimeStateInput(session));
  }
  // Effective finished set: delegation-group completion lists never un-complete
  // when an agent is re-woken by a message, so an agent whose live session
  // shows a running turn is treated as active again — same precedent as the
  // completed-vs-running deferral in getAvatarState. It returns to finished on
  // its own once the new turn settles.
  const finishedAgentIdSet = $derived.by(() => {
    if (isolatedPreview) return completedAgentIdSet;
    const agentSessionsById = selectAgentSessionsById.select(rendererState);
    const ids = new Set<string>();
    for (const id of completedAgentIdSet) {
      if (isSessionRunning(agentSessionsById[id])) continue;
      ids.add(id);
    }
    return ids;
  });
  function getHeaderStackItems(rows: readonly WaitingAgentRow[]): AgentAvatarStackItem[] {
    const agentSessionsById = selectAgentSessionsById.select(rendererState);
    return rows.map((row): AgentAvatarStackItem => {
      const session = agentSessionsById[row.agentId];
      return {
        key: row.agentId,
        agentId: row.agentId,
        specialist: session?.metadata?.specialist ?? session?.agentMetadata?.specialist ?? null,
        state: getAvatarStateForSession(session, {
          isCompleted: finishedAgentIdSet.has(row.agentId),
        }),
      };
    });
  }

  // Semantic grouping priority order:
  // 1. attention-required (blocker/discussion)
  // 2. active work (responding/active/processing)
  // 3. idle/waiting
  // 4. terminal (completed/cancelled/deleted/failed)
  function getSemanticPriority(
    agentId: string,
    agentSessionsById: Readonly<Record<string, AgentSession>>,
  ): number {
    const session = agentSessionsById[agentId];
    if (!session) return 2; // Default to idle tier

    // Check attention requests first
    if (session.attentionRequestKind === 'blocker') return 0;
    if (session.attentionRequestKind === 'discussion') return 1;

    // Terminal states
    if (finishedAgentIdSet.has(agentId)) return 4;

    // Active work
    if (isSessionRunning(session)) return 2;

    // Idle/waiting
    return 3;
  }

  const activeAgentRows = $derived.by(() => {
    const agentSessionsById = selectAgentSessionsById.select(rendererState);
    const nonTerminal = waitingAgentRows.filter((row) => !finishedAgentIdSet.has(row.agentId));
    // Stable semantic sort: group by priority, preserve source order within each group
    // Build index map for stable tie-breaking
    const sourceIndexMap = new Map<string, number>();
    waitingAgentRows.forEach((row, idx) => sourceIndexMap.set(row.agentId, idx));

    return nonTerminal.slice().sort((a, b) => {
      const aPriority = getSemanticPriority(a.agentId, agentSessionsById);
      const bPriority = getSemanticPriority(b.agentId, agentSessionsById);
      if (aPriority !== bPriority) return aPriority - bPriority;
      // Preserve source order within same priority group (stable tie)
      const aIndex = sourceIndexMap.get(a.agentId) ?? 0;
      const bIndex = sourceIndexMap.get(b.agentId) ?? 0;
      return aIndex - bIndex;
    });
  });

  const finishedAgentRows = $derived.by(() => {
    const agentSessionsById = selectAgentSessionsById.select(rendererState);
    return waitingAgentRows
      .filter((row) => finishedAgentIdSet.has(row.agentId))
      .sort((a, b) => {
        const aTimestamp = timestampMillis(agentSessionsById[a.agentId]?.updatedAt);
        const bTimestamp = timestampMillis(agentSessionsById[b.agentId]?.updatedAt);
        return bTimestamp - aTimestamp || a.agentId.localeCompare(b.agentId);
      });
  });
  const deriveTaskProgressByAgentId = createAgentTaskProgressDeriver();
  let taskStateReference: object | undefined;
  let stableWorkspaceTasks: readonly WorkspaceTask[] = [];
  const taskProgressByAgentId = $derived.by(() => {
    if (isolatedPreview) {
      deriveTaskProgressByAgentId([]);
      return Object.fromEntries(
        waitingAgentRows.map((row) => [row.agentId, row.fixtureTaskProgress ?? []]),
      );
    }
    const state = rendererState;
    if (!state.workspaceTasks) return deriveTaskProgressByAgentId([]);
    const sessionsById = selectAgentSessionsById.select(state);
    const initialized = selectWorkspaceTasksInitialized.select(state, workspaceId);
    const nextTaskStateReference = selectWorkspaceTasksState.select(state, workspaceId);
    if (nextTaskStateReference !== taskStateReference) {
      taskStateReference = nextTaskStateReference;
      stableWorkspaceTasks = selectWorkspaceTasks.select(state, workspaceId);
    }
    const derivationInputs: AgentTaskProgressInput[] = [];
    for (const row of waitingAgentRows) {
      const session = sessionsById[row.agentId];
      if (!session) continue;
      derivationInputs.push({
        agentId: row.agentId,
        initialized,
        tasks: stableWorkspaceTasks,
        session,
        historyMessages: selectAgentHistoryMessages.select(state, row.agentId),
        liveMessages: session.messages,
        snapshotMeta: selectTranscriptSnapshotMeta.select(state, row.agentId),
      });
    }
    return deriveTaskProgressByAgentId(derivationInputs);
  });
  const shouldGroupWaitingAgents = $derived(
    forceWaitingHeader || waitingAgentRows.length > WAITING_AGENT_DISCLOSURE_THRESHOLD,
  );
  const hasActiveAgentRows = $derived(activeAgentRows.length > 0);
  const summaryAgentRows = $derived(hasActiveAgentRows ? activeAgentRows : finishedAgentRows);
  const summaryHeading = $derived.by(() => {
    const count = summaryAgentRows.length;
    if (!hasActiveAgentRows) {
      return count === 1
        ? m.chat_agentSubscriptions_finished_one({ count: formatInteger(count) })
        : m.chat_agentSubscriptions_finished_many({ count: formatInteger(count) });
    }
    return count === 1
      ? m.chat_agentSubscriptions_waitingForAgents_one({ count: formatInteger(count) })
      : m.chat_agentSubscriptions_waitingForAgents_many({ count: formatInteger(count) });
  });
  const shouldGroupFinishedAgents = $derived(
    shouldGroupWaitingAgents && hasActiveAgentRows && finishedAgentRows.length >= 2,
  );
  const ungroupedAgentRows = $derived(
    shouldGroupFinishedAgents ? activeAgentRows : [...activeAgentRows, ...finishedAgentRows],
  );
  const agentRowIdentityKey = $derived(waitingAgentRows.map((row) => row.agentId).join('\u001f'));

  const isCompleted = $derived($waitingState$ === 'completed');

  // This state intentionally survives reactive list updates.
  let waitingAgentsCollapsed: boolean = $state(true);
  let waitingDisclosureKey = $state('');
  let finishedAgentsExpanded = $state(false);
  let finishedDisclosureKey = $state('');
  let subscriptionCardElement: HTMLElement | undefined = $state();
  let lastFocusedRowControl: { agentId: string; controlIndex: number } | null = $state(null);
  let focusRestoreVersion = 0;

  function rememberFocusedRowControl(event: FocusEvent) {
    const target = event.target as HTMLElement | null;
    const owner = target?.closest<HTMLElement>('[data-subscription-motion-row][data-agent-id]');
    if (!target || !owner) return;
    const controls = Array.from(owner.querySelectorAll<HTMLElement>('button, [href], [tabindex]'));
    const controlIndex = controls.indexOf(target);
    if (controlIndex >= 0) {
      lastFocusedRowControl = { agentId: owner.dataset.agentId ?? '', controlIndex };
    }
  }

  $effect(() => {
    agentRowIdentityKey;
    const focus = untrack(() => lastFocusedRowControl);
    const version = ++focusRestoreVersion;
    if (!focus?.agentId) return;
    void tick().then(() => {
      if (version !== focusRestoreVersion || !subscriptionCardElement) return;
      const active = document.activeElement;
      if (active && active !== document.body && active !== document.documentElement) return;
      const owner = Array.from(
        subscriptionCardElement.querySelectorAll<HTMLElement>(
          '[data-subscription-motion-row][data-agent-id]',
        ),
      ).find((row) => row.dataset.agentId === focus.agentId);
      const controls = owner?.querySelectorAll<HTMLElement>('button, [href], [tabindex]');
      controls?.[focus.controlIndex]?.focus();
    });
  });

  $effect(() => {
    const nextKey = `${workspaceId}:${agentId}:${sharesCardDisclosure}`;
    if (nextKey !== waitingDisclosureKey) {
      waitingDisclosureKey = nextKey;
      waitingAgentsCollapsed = isolatedPreview
        ? !(isolatedPreview.initiallyExpanded ?? false)
        : sharesCardDisclosure
          ? !getEventSubscriptionsExpanded(workspaceId, agentId, false)
          : !getWaitingAgentsExpanded(workspaceId, agentId);
    }
    if (nextKey === finishedDisclosureKey) return;
    finishedDisclosureKey = nextKey;
    finishedAgentsExpanded = getFinishedAgentsExpanded(workspaceId, agentId);
  });

  const retainedTranscriptRows = $derived.by(() => {
    if (shouldGroupWaitingAgents && waitingAgentsCollapsed) return [];
    if (shouldGroupFinishedAgents && finishedAgentsExpanded) {
      return [...ungroupedAgentRows, ...finishedAgentRows];
    }
    return ungroupedAgentRows;
  });
  const hasDisplayedTaskConsumers = $derived(retainedTranscriptRows.length > 0);
  $effect(() => {
    if (isolatedPreview || !isActive || !workspaceId || !hasDisplayedTaskConsumers) return;
    const currentWorkspaceId = workspaceId;
    const demandId = crypto.randomUUID();
    untrack(() => appStore.dispatch(acquireWorkspaceTasksDemand(currentWorkspaceId, demandId)));
    return () => appStore.dispatch(releaseWorkspaceTasksDemand(currentWorkspaceId, demandId));
  });
  let retainedTranscriptWorkspaceId: string | null = null;
  let retainedTranscriptKey = '';
  $effect(() => {
    const nextWorkspaceId = isolatedPreview || !workspaceId ? null : workspaceId;
    const agentIds =
      nextWorkspaceId && isActive ? retainedTranscriptRows.map((row) => row.agentId) : [];
    const nextKey = nextWorkspaceId ? `${nextWorkspaceId}\u001e${agentIds.join('\u001f')}` : '';
    if (nextKey === retainedTranscriptKey) return;
    const previousWorkspaceId = retainedTranscriptWorkspaceId;
    retainedTranscriptWorkspaceId = nextWorkspaceId;
    retainedTranscriptKey = nextKey;
    untrack(() => {
      if (nextWorkspaceId) {
        appStore.dispatch(retainedChatTranscriptsSet(componentId, nextWorkspaceId, agentIds));
      } else if (previousWorkspaceId) {
        appStore.dispatch(retainedChatTranscriptsSet(componentId, previousWorkspaceId, []));
      }
    });
  });
  onDestroy(() => {
    if (!retainedTranscriptWorkspaceId) return;
    appStore.dispatch(retainedChatTranscriptsSet(componentId, retainedTranscriptWorkspaceId, []));
  });

  function toggleWaitingAgentsCollapsed() {
    waitingAgentsCollapsed = !waitingAgentsCollapsed;
    if (isolatedPreview) return;
    if (sharesCardDisclosure)
      setEventSubscriptionsExpanded(workspaceId, agentId, !waitingAgentsCollapsed);
    else setWaitingAgentsExpanded(workspaceId, agentId, !waitingAgentsCollapsed);
  }

  function toggleFinishedAgentsExpanded() {
    finishedAgentsExpanded = !finishedAgentsExpanded;
    setFinishedAgentsExpanded(workspaceId, agentId, finishedAgentsExpanded);
  }

  const showSubscriptionRow = $derived(isCompleted || waitingAgentRows.length > 0);

  $effect(() => {
    visible = isolatedPreview ? showSubscriptionRow || !!$wokenUpInfo$ : $subscriptionLane$.visible;
    count = isolatedPreview ? activeAgentRows.length : $subscriptionLane$.count;
    participantAgentIds = isolatedPreview
      ? activeAgentRows.map((row) => row.agentId)
      : $subscriptionLane$.participantAgentIds;
    participantAvatarItems = getHeaderStackItems(activeAgentRows);
  });

  // ── Button handlers ──────────────────────────────────────────────────
  // All wire calls route through the mutation saga (no IPC in the
  // component); the daemon's `agent:subscriptions-changed` event drives the
  // footer refetch, so no handler mutates the local subscription list.

  /** One-shot row stop: cancel that agent's in-flight stream (`agent.stop`). */
  function stopWatchedAgent(watchedAgentId: string) {
    if (!workspaceId) return;
    appStore.dispatch(
      agentMutationUiRequested(
        workspaceId,
        mutationConsumerId,
        crypto.randomUUID(),
        watchedAgentId,
        { kind: 'stop' },
      ),
    );
  }

  /**
   * One-shot row cancel: scoped `agent.cancelSubscriptions { subscriptionId }`
   * for the parent's completion watch on this agent. Rows sourced from a
   * merged single-agent group cancel the whole group (`{ groupId }`) instead,
   * so the daemon removes the group plus its grouped watches together.
   */
  function cancelWatch(row: WaitingAgentRow) {
    if (!workspaceId || !agentId) return;
    const scope = row.cancelSubscriptionId
      ? { subscriptionId: row.cancelSubscriptionId }
      : row.cancelGroupId
        ? { groupId: row.cancelGroupId }
        : null;
    if (!scope) {
      // Refetch race: the watch already fired/was removed between render and
      // click, so there is nothing left to cancel.
      logger.warn('No watch found to cancel', { watchedAgentId: row.agentId });
      return;
    }
    appStore.dispatch(
      agentMutationUiRequested(workspaceId, mutationConsumerId, crypto.randomUUID(), agentId, {
        kind: 'cancelSubscriptions',
        ...scope,
      }),
    );
  }

  function handleActionKeydown(event: KeyboardEvent, action: () => void) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    action();
  }

  const watchedAgentFocusTimers = new Set<ReturnType<typeof setTimeout>>();
  let watchedAgentFocusOwner: {
    workspaceId: string;
    parentAgentId: string;
    watchedAgentId: string;
  } | null = null;

  function clearWatchedAgentFocusTimers() {
    for (const timer of watchedAgentFocusTimers) clearTimeout(timer);
    watchedAgentFocusTimers.clear();
    watchedAgentFocusOwner = null;
  }

  onMount(() => {
    // A later user action supersedes the focus requested when opening a watch.
    // Capture runs before a new watch's handler schedules its own requests.
    window.addEventListener('pointerdown', clearWatchedAgentFocusTimers, true);
    window.addEventListener('keydown', clearWatchedAgentFocusTimers, true);
    return () => {
      window.removeEventListener('pointerdown', clearWatchedAgentFocusTimers, true);
      window.removeEventListener('keydown', clearWatchedAgentFocusTimers, true);
    };
  });

  function focusWatchedAgentPanel(watchedAgentId: string) {
    clearWatchedAgentFocusTimers();
    const owner = { workspaceId, parentAgentId: agentId, watchedAgentId };
    watchedAgentFocusOwner = owner;
    for (const delay of [150, 600]) {
      const timer = setTimeout(() => {
        watchedAgentFocusTimers.delete(timer);
        if (
          watchedAgentFocusOwner !== owner ||
          workspaceId !== owner.workspaceId ||
          agentId !== owner.parentAgentId ||
          selectCurrentWorkspaceTabId.select(appStore.state) !== owner.workspaceId
        ) {
          return;
        }
        // These are automatic reveal retries, not a new user focus request.
        // Preserve a Find field, composer, or other editable control the user
        // has focused since opening the watched agent (intent-hq/intent#6395).
        if (isTextEntryTarget(document.activeElement)) {
          clearWatchedAgentFocusTimers();
          return;
        }
        dispatchWindowEvent('panel:focus-content', {
          tabType: 'agent',
          agentId: owner.watchedAgentId,
          workspaceId: owner.workspaceId,
        });
        if (watchedAgentFocusTimers.size === 0) watchedAgentFocusOwner = null;
      }, delay);
      watchedAgentFocusTimers.add(timer);
    }
  }

  $effect(() => {
    const activeWorkspaceId = $currentWorkspaceTabId$;
    const currentWorkspaceId = workspaceId;
    const currentParentAgentId = agentId;
    if (
      watchedAgentFocusOwner &&
      (activeWorkspaceId !== watchedAgentFocusOwner.workspaceId ||
        currentWorkspaceId !== watchedAgentFocusOwner.workspaceId ||
        currentParentAgentId !== watchedAgentFocusOwner.parentAgentId)
    ) {
      clearWatchedAgentFocusTimers();
    }
  });

  onDestroy(() => {
    clearWatchedAgentFocusTimers();
  });

  function openWatchedAgent(event: MouseEvent | KeyboardEvent, watchedAgentId: string) {
    if (isolatedPreview) return;
    if (!workspaceId) return;
    if (openAssistantAgentFromEvent(event, workspaceId, watchedAgentId)) return;
    if (selectCurrentWorkspaceTabId.select(appStore.state) !== workspaceId) {
      void openAndShowWorkspace(workspaceId).catch((error) => {
        logger.warn('Failed to switch workspace for watched agent', { watchedAgentId, error });
      });
    }
    appStore.dispatch(
      openAgentTabRequested(workspaceId, {
        agentId: watchedAgentId,
        sourcePanelId: findSourcePanelId(event.currentTarget),
        openInAdjacentPanel: isCmdClickModifier({ event }),
      }),
    );
    focusWatchedAgentPanel(watchedAgentId);
  }
</script>

{#snippet oneShotActions(row: WaitingAgentRow, finished: boolean)}
  {@const watchedAgentId = row.agentId}
  {#if !isCompleted && !isolatedPreview}
    {#if !finished}
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={m.chat_agentSubscriptions_stopAgent_tooltip()}
        title={m.chat_agentSubscriptions_stopAgent_tooltip()}
        class="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded text-ghost opacity-0 transition-opacity hover:text-muted-foreground/70 focus-visible:opacity-100 group-hover/watch:opacity-100 group-focus-within/watch:opacity-100"
        data-testid="one-shot-stop"
        disabled={$mutation$?.status === 'pending' &&
          $mutation$.operation.kind === 'stop' &&
          $mutation$.agentId === watchedAgentId}
        onclick={(e) => {
          e.stopPropagation();
          void stopWatchedAgent(watchedAgentId);
        }}
      >
        <Fa icon={faStop} class="h-3.5! w-3.5!" />
      </Button>
    {/if}
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      aria-label={m.chat_agentSubscriptions_cancelWatch_tooltip()}
      title={m.chat_agentSubscriptions_cancelWatch_tooltip()}
      class="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded text-ghost opacity-0 transition-opacity hover:text-muted-foreground/70 focus-visible:opacity-100 group-hover/watch:opacity-100 group-focus-within/watch:opacity-100"
      data-testid="one-shot-cancel"
      disabled={$mutation$?.status === 'pending' &&
        $mutation$.operation.kind === 'cancelSubscriptions' &&
        $mutation$.agentId === agentId}
      onclick={(e) => {
        e.stopPropagation();
        void cancelWatch(row);
      }}
    >
      <Fa icon={faXmark} class="h-3.5! w-3.5!" />
    </Button>
  {/if}
{/snippet}

{#snippet watchedAgentRow(row: WaitingAgentRow, finished: boolean)}
  {@const watchedAgentId = row.agentId}
  <div
    class="group/watch w-full min-w-0 max-w-full overflow-hidden {SUBSCRIPTION_INSET_ROW_DIVIDER_CLASS}"
    data-agent-id={watchedAgentId}
    data-agent-task-action-reveal
    data-subscription-motion-row={finished ? 'finished' : 'waiting'}
    transition:safeSubscriptionRowTransition
  >
    {#snippet rowActions()}{@render oneShotActions(row, finished)}{/snippet}
    <AgentCard
      agentId={watchedAgentId}
      agentName={row.agentName}
      workspace={resolvedWorkspace}
      isCompleted={finished}
      taskProgress={taskProgressByAgentId[watchedAgentId] ?? []}
      taskProgressPresentation="checklist"
      headerActions={rowActions}
      inline
      inlineRowClass={SUBSCRIPTION_ROW_GEOMETRY_CLASS}
      typographyClass={SUBSCRIPTION_ROW_TYPOGRAPHY_CLASS}
      onclick={(event) => openWatchedAgent(event, watchedAgentId)}
      readOnly={!!isolatedPreview}
    />
  </div>
{/snippet}

{#if $wokenUpInfo$ && !showSubscriptionRow}
  <!-- Standalone woken-up indicator: shown only when no subscription row is active -->
  <div
    class="font-family-child {SUBSCRIPTION_DISCLOSURE_ROW_CLASS}"
    data-compact={compact}
    transition:safeDisclosureTransition={{ tier: 'moderate' }}
  >
    <Tooltip.Provider delayDuration={0}>
      <Tooltip.Root delayDuration={0}>
        <Tooltip.Trigger class="ml-auto">
          <div
            class="ml-auto min-w-0 {SUBSCRIPTION_LEADING_CONTENT_CLASS}"
            data-testid="standalone-woken-up-pill"
          >
            <span class={SUBSCRIPTION_LEADING_COLUMN_CLASS}>
              <Fa
                icon={faBolt}
                size={16}
                class="{CHAT_OPERATIONAL_ICON_CLASS} {SUBSCRIPTION_ICON_CLASS}"
              />
            </span>
            <span class="shrink-0 whitespace-nowrap"
              >{m.chat_agentSubscriptions_wokenUp_label()}</span
            >
            <span class="min-w-0 truncate whitespace-nowrap">
              {$wokenUpInfo$.eventCount === 1
                ? m.chat_agentSubscriptions_eventCount_one({
                    count: formatInteger($wokenUpInfo$.eventCount),
                  })
                : m.chat_agentSubscriptions_eventCount_many({
                    count: formatInteger($wokenUpInfo$.eventCount),
                  })}
            </span>
          </div>
        </Tooltip.Trigger>
        <Tooltip.Content side="top" class="text-xs">
          <p>{m.chat_agentSubscriptions_wokenByEvents_tooltip()}</p>
          <ul class="mt-1 text-subtle">
            {#each $wokenUpInfo$.eventTypes as eventType, i (`eventType-${i}-${eventType}`)}
              <li>• {eventType}</li>
            {/each}
          </ul>
        </Tooltip.Content>
      </Tooltip.Root>
    </Tooltip.Provider>
  </div>
{/if}

{#if !showSubscriptionRow && !$wokenUpInfo$ && $snapshotStatus$ === 'failed'}
  <div
    class="flex min-h-10 items-center gap-2 px-3 py-2 text-muted-foreground {SUBSCRIPTION_ROW_TYPOGRAPHY_CLASS}"
    data-testid="agent-subscriptions-snapshot-status"
    data-snapshot-status={$snapshotStatus$}
    role="alert"
  >
    <span>{m.chat_agentSubscriptions_loadFailed_error()}</span>
  </div>
{/if}

{#if showSubscriptionRow && plainList}
  <div class="flex min-w-0 flex-col {tray ? '' : 'gap-1'}" data-testid="one-shot-agent-list">
    {#each waitingAgentRows as row (row.agentId)}
      {@const avatar = getHeaderStackItems([row])[0]}
      {@const agentName =
        row.agentName ||
        selectAgentSessionsById.select(rendererState)[row.agentId]?.name ||
        m.chat_shared_agentName_fallback()}
      <div class="group/watch relative flex min-w-0 items-center">
        {#if tray}
          <WatchPill
            label={agentName}
            status={getAgentAvatarStateLabel(avatar.state ?? 'idle')}
            watchId={`agent-${row.agentId}`}
            onclick={(event) => openWatchedAgent(event, row.agentId)}
          >
            {#snippet leading()}<AgentAvatarWithState
                agentId={row.agentId}
                specialist={avatar.specialist}
                state={avatar.state}
                variant="standard"
              />{/snippet}
          </WatchPill>
        {:else}
          <Button
            variant="plain"
            wrapContent={false}
            class="type-body h-8 min-w-0 flex-1 shrink justify-start gap-2 rounded-sm text-left"
            data-agent-id={row.agentId}
            onclick={(event) => openWatchedAgent(event, row.agentId)}
          >
            <AgentAvatarWithState
              agentId={row.agentId}
              specialist={avatar.specialist}
              state={avatar.state}
              variant="standard"
            />
            <span class="min-w-0 flex-1 truncate text-foreground" use:truncatedTitle={agentName}
              >{agentName}</span
            >
            <span class="shrink-0 text-muted-foreground"
              >{getAgentAvatarStateLabel(avatar.state ?? 'idle')}</span
            >
          </Button>
        {/if}
        {#if !isCompleted && !isolatedPreview}
          <div
            class="pointer-events-none absolute inset-y-0 right-0 flex items-center gap-1 pl-2 opacity-0 {tray
              ? 'rounded-e-md bg-muted pe-2'
              : 'bg-popover'} transition-opacity group-focus-within/watch:pointer-events-auto group-focus-within/watch:opacity-100 group-hover/watch:pointer-events-auto group-hover/watch:opacity-100"
          >
            {@render oneShotActions(row, finishedAgentIdSet.has(row.agentId))}
          </div>
        {/if}
      </div>
    {/each}
  </div>
{:else if showSubscriptionRow}
  <div
    bind:this={subscriptionCardElement}
    class="{SUBSCRIPTION_CARD_CONTAINMENT_CLASS} {embedded ? '' : SUBSCRIPTION_CARD_SURFACE_CLASS}"
    data-conversation-layer="watched-agents"
    data-testid="agent-subscriptions-card"
    data-compact={compact}
    onfocusin={rememberFocusedRowControl}
  >
    {#if isCompleted || $wokenUpInfo$}
      <!-- Slim status row: transitional "Completed" state and/or "Woken up" indicator -->
      <div class={SUBSCRIPTION_DISCLOSURE_ROW_CLASS}>
        {#if isCompleted}
          <span
            class={SUBSCRIPTION_LEADING_COLUMN_CLASS}
            in:springIn={{ tier: 'moderate', y: 0, scale: 1 }}
            out:crispOut={{ tier: 'moderate' }}
          >
            <Fa
              icon={faCircleCheck}
              size={16}
              class="{CHAT_OPERATIONAL_ICON_CLASS} {SUBSCRIPTION_ICON_CLASS}"
            />
          </span>
          <span
            class="shrink-0 whitespace-nowrap"
            in:springIn={{ tier: 'moderate', y: 0, scale: 1 }}
            out:crispOut={{ tier: 'moderate' }}
          >
            {m.chat_agentSubscriptions_completed_label()}
          </span>
        {/if}
        {#if $wokenUpInfo$}
          {#if !isCompleted}
            <span
              class={SUBSCRIPTION_LEADING_COLUMN_CLASS}
              in:springIn={{ tier: 'moderate', y: 0, scale: 1 }}
              out:crispOut={{ tier: 'moderate' }}
            >
              <Fa
                icon={faBolt}
                size={16}
                class="{CHAT_OPERATIONAL_ICON_CLASS} {SUBSCRIPTION_ICON_CLASS}"
              />
            </span>
          {/if}
          <Tooltip.Provider delayDuration={0}>
            <Tooltip.Root delayDuration={0}>
              <Tooltip.Trigger class="ml-auto">
                <span
                  class="ml-auto inline-flex min-w-0 items-center gap-1 truncate whitespace-nowrap {SUBSCRIPTION_ROW_TYPOGRAPHY_CLASS}"
                  data-testid="status-woken-up-pill"
                  in:springIn={{ tier: 'moderate', y: 0, scale: 1 }}
                  out:crispOut={{ tier: 'moderate' }}
                >
                  {#if isCompleted}
                    <Fa
                      icon={faBolt}
                      size={16}
                      class="{CHAT_OPERATIONAL_ICON_CLASS} {SUBSCRIPTION_ICON_CLASS}"
                    />
                  {/if}
                  {m.chat_agentSubscriptions_wokenUp_label()}
                </span>
              </Tooltip.Trigger>
              <Tooltip.Content side="top" class="text-xs">
                <p>
                  {$wokenUpInfo$.eventCount === 1
                    ? m.chat_agentSubscriptions_wokenByCount_one({
                        count: formatInteger($wokenUpInfo$.eventCount),
                      })
                    : m.chat_agentSubscriptions_wokenByCount_many({
                        count: formatInteger($wokenUpInfo$.eventCount),
                      })}
                </p>
                <ul class="mt-1 text-subtle">
                  {#each $wokenUpInfo$.eventTypes as eventType, i (`eventType-${i}-${eventType}`)}
                    <li>• {eventType}</li>
                  {/each}
                </ul>
              </Tooltip.Content>
            </Tooltip.Root>
          </Tooltip.Provider>
        {/if}
      </div>
    {/if}

    <!-- One top-level waiting disclosure for every unique watched agent. -->
    {#if waitingAgentRows.length > 0}
      <div
        class="w-full min-w-0 max-w-full overflow-hidden {SUBSCRIPTION_INSET_ROW_DIVIDER_CLASS}"
        data-testid="one-shot-watches"
        transition:safeDisclosureTransition={{ tier: 'fast' }}
      >
        {#if shouldGroupWaitingAgents}
          <!-- Section header: compact waiting summary and disclosure for large lists. -->
          <div class="w-full min-w-0 max-w-full" data-testid="one-shot-header">
            <Button
              type="button"
              variant="plain"
              class="relative cursor-pointer rounded bg-transparent text-left font-[inherit] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring {SUBSCRIPTION_DISCLOSURE_ROW_CLASS}"
              data-testid="one-shot-summary-toggle"
              data-subscription-row="agent-watch"
              aria-label={summaryHeading}
              aria-expanded={!waitingAgentsCollapsed}
              aria-controls={waitingAgentListId}
              onclick={toggleWaitingAgentsCollapsed}
            >
              <span class="min-w-0 shrink {SUBSCRIPTION_LEADING_CONTENT_CLASS}">
                <span
                  class={SUBSCRIPTION_LEADING_COLUMN_CLASS}
                  data-testid="one-shot-leading-column"
                >
                  {#if hasActiveAgentRows}
                    <Fa
                      icon={faHourglass}
                      size={16}
                      class="{CHAT_OPERATIONAL_ICON_CLASS} {SUBSCRIPTION_ICON_CLASS}"
                    />
                  {:else}
                    <Fa
                      icon={faCircleCheck}
                      size={16}
                      class="{CHAT_OPERATIONAL_ICON_CLASS} {SUBSCRIPTION_ICON_CLASS}"
                    />
                  {/if}
                </span>
                <span
                  class="min-w-0 truncate whitespace-nowrap text-muted-foreground"
                  data-testid="one-shot-summary-title"
                >
                  {summaryHeading}
                </span>
              </span>
              <span class="ml-auto flex min-w-0 flex-1 items-center justify-end gap-2">
                {#if waitingAgentsCollapsed}
                  <AgentAvatarStack
                    items={getHeaderStackItems(summaryAgentRows)}
                    maxVisible={3}
                    adaptive
                  />
                {:else}
                  <span class="min-w-0 flex-1" aria-hidden="true"></span>
                {/if}
                <span
                  class="h-6 w-6 justify-center {SUBSCRIPTION_TRAILING_CONTROLS_CLASS}"
                  data-testid="one-shot-collapse-toggle"
                >
                  <Fa
                    icon={faChevronDown}
                    size={16}
                    class="{SUBSCRIPTION_CHEVRON_SIZE_CLASS} {SUBSCRIPTION_CHEVRON_CLASS} {waitingAgentsCollapsed
                      ? 'rotate-90'
                      : ''}"
                  />
                </span>
              </span>
            </Button>
          </div>
        {/if}

        <!-- Complete deduplicated list with per-agent actions. -->
        {#if !shouldGroupWaitingAgents || !waitingAgentsCollapsed}
          <div
            id={waitingAgentListId}
            class="flex w-full min-w-0 max-w-full flex-col overflow-hidden {shouldGroupWaitingAgents
              ? SUBSCRIPTION_INSET_TOP_DIVIDER_CLASS
              : ''}"
            data-testid="one-shot-agent-list"
            data-agent-list-mode={shouldGroupWaitingAgents ? 'grouped' : 'direct'}
            transition:safeSubscriptionSlide
          >
            {#each ungroupedAgentRows as row (row.agentId)}
              {@render watchedAgentRow(row, finishedAgentIdSet.has(row.agentId))}
            {/each}
            {#if shouldGroupFinishedAgents}
              <div
                class="w-full min-w-0 max-w-full overflow-hidden {SUBSCRIPTION_INSET_ROW_DIVIDER_CLASS}"
                data-testid="finished-agent-group"
              >
                <Button
                  type="button"
                  variant="plain"
                  class="cursor-pointer text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring {SUBSCRIPTION_DISCLOSURE_ROW_CLASS}"
                  data-testid="finished-agent-summary"
                  data-subscription-row="grouped-summary"
                  aria-expanded={finishedAgentsExpanded}
                  aria-controls={finishedAgentListId}
                  onclick={toggleFinishedAgentsExpanded}
                  onkeydown={(event) => handleActionKeydown(event, toggleFinishedAgentsExpanded)}
                >
                  <span
                    class={SUBSCRIPTION_LEADING_COLUMN_CLASS}
                    data-testid="finished-agent-leading-column"
                  >
                    <Fa
                      icon={faCircleCheck}
                      size={16}
                      class="{CHAT_OPERATIONAL_ICON_CLASS} {SUBSCRIPTION_ICON_CLASS}"
                    />
                  </span>
                  <span
                    class="min-w-0 flex-1 truncate whitespace-nowrap text-muted-foreground"
                    data-testid="finished-agent-summary-title"
                  >
                    {m.chat_agentSubscriptions_finished_many({
                      count: formatInteger(finishedAgentRows.length),
                    })}
                  </span>
                  <span
                    class="h-6 w-6 justify-center {SUBSCRIPTION_TRAILING_CONTROLS_CLASS}"
                    data-testid="finished-agent-chevron"
                  >
                    <Fa
                      icon={faChevronDown}
                      size={16}
                      class="{SUBSCRIPTION_CHEVRON_SIZE_CLASS} {SUBSCRIPTION_CHEVRON_CLASS} {finishedAgentsExpanded
                        ? ''
                        : 'rotate-90'}"
                    />
                  </span>
                </Button>
                {#if finishedAgentsExpanded}
                  <div
                    id={finishedAgentListId}
                    class="flex w-full min-w-0 max-w-full flex-col overflow-hidden {SUBSCRIPTION_INSET_TOP_DIVIDER_CLASS}"
                    data-testid="finished-agent-list"
                    transition:safeSubscriptionSlide
                  >
                    {#each finishedAgentRows as row (row.agentId)}
                      {@render watchedAgentRow(row, true)}
                    {/each}
                  </div>
                {/if}
              </div>
            {/if}
          </div>
        {/if}
      </div>
    {/if}
  </div>
{/if}

<style>
  @media (hover: hover) and (pointer: fine) {
    [data-agent-task-action-reveal] :global([data-row-task-action]) {
      opacity: 0;
    }

    [data-agent-task-action-reveal]:hover :global([data-row-task-action]),
    [data-agent-task-action-reveal]:focus-within :global([data-row-task-action]),
    [data-agent-task-action-reveal] :global([data-row-task-action][aria-expanded='true']) {
      opacity: 1;
    }
  }
</style>
