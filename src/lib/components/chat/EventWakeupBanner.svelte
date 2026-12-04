<script lang="ts">
  import { isInsideOpenedUpdateBody } from './opened-update-context';
  import { openAssistantAgentFromEvent } from '$lib/utils/assistant-agent-link';
  import { truncatedTitle } from '$lib/actions/observe-overflow';
  import { readAdvisoryWake, advisoryActivityLabel, advisoryStatusLabel } from './advisory-wake';
  import { CHAT_OPERATIONAL_ICON_CLASS } from './operational-disclosure-row';
  /**
   * EventWakeupBanner Component
   *
   * Shows a sleek divider when an agent is woken up from an event subscription.
   * Displays the event types in a compact, centered divider format (similar to DateSeparator).
   * Can optionally show full event details in an expandable format.
   */
  import { faBell, faChevronDown, faRotate } from '@fortawesome/free-solid-svg-icons';
  import Fa from 'svelte-fa';
  import { Button } from '$lib/components/ui/button';
  import { onDestroy } from 'svelte';
  import { safeDisclosureTransition } from './disclosure-motion';
  import { getActivityLabel } from '$features/events/activity-labels';
  import type { WorkspaceEvent } from '$features/events/types';
  import InlineAgentAvatar from './InlineAgentAvatar.svelte';
  import AgentAvatarStack, {
    type AgentAvatarStackItem,
  } from '$features/agent/components/agent-avatar/AgentAvatarStack.svelte';
  import {
    categorizeEventTypes,
    firstNonEmptyString,
    getTaskEventPresentation,
    parseLegacyEventLine,
    type TaskEventPresentation,
  } from './event-wake-summary';
  import TaskEventDetail from './TaskEventDetail.svelte';
  import { looksLikeAgentId } from '$shared/utils/agent-name-utils';
  import { selectAgentSession } from '$store/renderer/slices/agent-session/agent-session-selectors';
  import {
    SUBSCRIPTION_CARD_CONTAINMENT_CLASS,
    SUBSCRIPTION_CARD_SURFACE_CLASS,
    SUBSCRIPTION_CHEVRON_CLASS,
    SUBSCRIPTION_CHEVRON_SIZE_CLASS,
    SUBSCRIPTION_DISCLOSURE_ROW_CLASS,
    WAKE_INLINE_DISCLOSURE_ROW_CLASS,
    SUBSCRIPTION_ICON_CLASS,
    SUBSCRIPTION_LEADING_COLUMN_CLASS,
    SUBSCRIPTION_WAKE_BODY_PADDING_CLASS,
    EVENT_WAKEUP_IN_THREAD_SPACING_CLASS,
    safeSubscriptionRowTransition,
    safeSubscriptionSlide,
  } from './subscription-disclosure';
  import type { Workspace } from '$shared/types';
  import { m } from '$shared/paraglide/messages.js';
  import { formatDateTime, formatInteger } from '$lib/i18n/format';
  import { store as appStore } from '$store/renderer/store';
  import { openAgentTabRequested } from '$store/renderer/slices/app-layout/app-layout-slice';
  import { findSourcePanelId } from '$lib/utils/workspace-navigation';
  import MarkdownViewer from '$lib/components/markdown/MarkdownViewer.svelte';
  import { openWorkspaceFile } from '$store/renderer/slices/workspace-navigation/workspace-navigation-slice';
  import { canOpenAgentPath } from './agent-path-actions';

  interface EventData {
    type: string;
    data: Record<string, unknown>;
    timestamp: string;
    actor?: { type?: string; name?: string };
  }

  interface EventMetadata {
    type: 'event_notification';
    eventCount: number;
    eventTypes: string[];
    events?: EventData[]; // Raw event data including completionReport for agent:idle events
  }

  interface Props {
    metadata: EventMetadata;
    /** If true, renders as a full-width divider. Otherwise renders inline. */
    asDivider?: boolean;
    /** Keep the disclosure flat when it is already inside a card surface. */
    embedded?: boolean;
    /** A quiet summary for a delivered wake in the conversation. */
    subtle?: boolean;
    /** Task details share the owning trigger's disclosure in condensed conversations. */
    integrated?: boolean;
    /** Use the compact transcript rhythm for the card's external top gap. */
    compact?: boolean;
    /**
     * Drop the divider card's external top margin when the preceding
     * batched-delivery gap already owns the seam.
     */
    suppressTopGap?: boolean;
    /** The raw event message text to parse and display */
    messageText?: string;
    /** Whether to show the summary row (default: true) */
    showSummary?: boolean;
    /** Whether to show agent cards (default: true) */
    showAgentCards?: boolean;
    /** Optional workspace for scoping AgentCard subscriptions (prevents cross-workspace bleed) */
    workspace?: Workspace | null;
    /** Render only the compact pinned summary; activation returns to the source card. */
    onPinnedActivate?: () => void;
  }

  let {
    metadata,
    asDivider = false,
    embedded = false,
    subtle = false,
    integrated = false,
    compact: _compact = false,
    suppressTopGap = false,
    messageText = '',
    showSummary = true,
    showAgentCards = true,
    workspace = null,
    onPinnedActivate,
  }: Props = $props();

  const advisoryWake = $derived(readAdvisoryWake(metadata));
  const componentId = $props.id();
  const detailsId = `${componentId}-event-wakeup-details`;
  let detailsOpen = $state(false);
  const bodyOnly = isInsideOpenedUpdateBody();
  // Task summaries and task details belong to the condensed conversation only.
  const condensedLayout = $derived(subtle || integrated || bodyOnly);

  // Bridge immutable Redux snapshots into local rune state so the derived
  // labels re-resolve agent names when a session lands after the banner
  // renders (e.g. async session load).
  let rendererState = $state.raw(appStore.state);
  const unsubscribeRendererState = appStore.getReadableState().subscribe((state) => {
    rendererState = state;
  });
  onDestroy(unsubscribeRendererState);

  /**
   * Best display name for an event's agent: the payload's name field, else a
   * live agent-session store lookup by agentId — never an id-shaped value.
   * Undefined when unresolvable so callers fall back to generic labels.
   */
  function resolveAgentName(data: Record<string, unknown>): string | undefined {
    const wireName = firstNonEmptyString(data.agentName, data.name);
    if (wireName && !looksLikeAgentId(wireName)) return wireName;
    const agentId = firstNonEmptyString(data.agentId);
    const stored = agentId ? selectAgentSession.select(rendererState, agentId)?.name : undefined;
    return stored && !looksLikeAgentId(stored) ? stored : undefined;
  }

  function localizedActivityLabel(type: string, data: Record<string, unknown>): string {
    const task = condensedLayout ? getTaskEventPresentation(type, data) : null;
    if (task) return task.summary;
    const name = resolveAgentName(data);
    if (type === 'agent:idle' && advisoryWake) return advisoryActivityLabel(name, advisoryWake);
    if (name) {
      if (type === 'agent:idle') {
        return m.events_activity_nameFinished_label({ name });
      }
      if (type === 'agent:reportToParent') {
        return m.events_activity_nameSentMessage_label({ name });
      }
      if (type === 'agent:completed') return m.events_activity_nameCompleted_label({ name });
      if (type === 'agent:failed') return m.events_activity_nameFailed_label({ name });
      if (type === 'agent:created')
        return m.events_activity_createdAgentName_label({ agentName: name });
      if (type === 'agent:status-changed') {
        const status = firstNonEmptyString(data.status, data.newStatus);
        if (
          [
            'waiting',
            'waiting_for_input',
            'discussion_needed',
            'blocked',
            'review_required',
          ].includes(status ?? '')
        ) {
          return m.events_activity_nameIsWaiting_label({ name });
        }
        if (status === 'failed' || status === 'error') {
          return m.events_activity_nameEncounteredError_label({ name });
        }
      }
    }

    // Strip id-shaped name fields so getActivityLabel's generators fall back
    // to their generic labels instead of rendering a raw agent id.
    const safeData: Record<string, unknown> = { ...data };
    for (const field of ['agentName', 'name'] as const) {
      const value = safeData[field];
      if (typeof value === 'string' && looksLikeAgentId(value)) delete safeData[field];
    }
    return getActivityLabel({
      id: '',
      workspaceId: workspace?.id ? String(workspace.id) : '',
      timestamp: '',
      type: type as WorkspaceEvent['type'],
      actor: { type: 'agent', name },
      data: safeData,
    });
  }

  function joinActivityLabels(labels: string[]): string {
    return labels.reduce((summary, label) =>
      summary ? m.chat_eventWakeup_summaryJoin_label({ first: summary, second: label }) : label,
    );
  }

  // Describe small wakes in daemon order. Large bursts remain count-only.
  const friendlySummary = $derived.by((): string => {
    const types = metadata?.eventTypes || [];
    const structured = Array.isArray(metadata?.events) ? metadata.events : [];
    const legacy =
      structured.length === 0
        ? parsedEvents.map((event) => ({
            type: event.type,
            data: { agentId: event.agentId, agentName: event.agentName },
          }))
        : [];
    const events =
      structured.length > 0
        ? structured
        : legacy.length > 0
          ? legacy
          : types.map((type) => ({ type, data: {} }));
    const count = metadata?.eventCount || events.length;

    if (count >= 5) {
      return m.chat_eventWakeup_eventCount_many({ count: formatInteger(count) });
    }
    if (events.length === 0) return m.chat_eventWakeup_subscriptionUpdate_label();

    const labels: string[] = [];
    const seen = new Set<string>();
    for (const event of events) {
      const label = localizedActivityLabel(event.type, event.data);
      if (!seen.has(label)) {
        seen.add(label);
        labels.push(label);
      }
    }
    return labels.length > 0
      ? joinActivityLabels(labels)
      : count === 1
        ? m.chat_eventWakeup_eventCount_one({ count: formatInteger(count) })
        : m.chat_eventWakeup_eventCount_many({ count: formatInteger(count) });
  });

  const agentSummaryRoles = $derived.by((): { name: string; status: string } | null => {
    if (!subtle && (metadata?.eventCount ?? 0) !== 1) return null;
    const events = metadata?.events?.length
      ? metadata.events
      : subtle
        ? parsedEvents.map((event) => ({
            type: event.type,
            data: { agentId: event.agentId, agentName: event.agentName },
          }))
        : [];
    const event = events[0];
    if (
      !event ||
      events.some((entry) => entry.type !== 'agent:idle' && entry.type !== 'agent:reportToParent')
    ) {
      return null;
    }
    const data = 'data' in event ? event.data : event;
    const name = resolveAgentName(data);
    if (!name) return null;
    const identity = firstNonEmptyString(data.agentId) ?? name;
    if (
      events.some(
        (entry) =>
          (firstNonEmptyString(entry.data.agentId) ?? resolveAgentName(entry.data)) !== identity,
      )
    )
      return null;
    return {
      name,
      status: events.some((entry) => entry.type === 'agent:idle')
        ? advisoryWake
          ? advisoryStatusLabel(advisoryWake)
          : m.events_activity_partFinished_label().trim()
        : m.chat_msgAttribution_sentMessage_after(),
    };
  });

  // Parse event details from message text
  interface ParsedEvent {
    type: string;
    agentId?: string;
    agentName?: string;
    completionReport?: string;
    lastResponseSummary?: string;
  }

  interface EventDetail {
    key: string;
    type: string;
    agentId?: string;
    label: string;
    agentName?: string;
    datetime?: string;
    timestamp?: string;
    summary?: string;
    taskEvent?: TaskEventPresentation;
    actorName?: string;
  }

  function eventTypeLabel(type: string): string {
    if (type === 'agent:idle')
      return advisoryWake
        ? m.chat_advisoryWake_agentWaitingType_label()
        : m.chat_eventWakeup_agentFinished_label();
    if (type === 'agent:reportToParent') return m.events_activity_partFinished_label().trim();
    if (type === 'agent:created') return m.chat_eventWakeup_newAgent_label();
    return categorizeEventTypes([type])[0] ?? type;
  }

  function isAgentIdentityEvent(type: string): boolean {
    return type === 'agent:idle' || type === 'agent:reportToParent' || type === 'agent:created';
  }

  function isAgentCompletionEvent(type: string): boolean {
    return type === 'agent:idle' || type === 'agent:reportToParent';
  }

  function agentStatusLabel(type: string): string {
    if (type === 'agent:idle' && advisoryWake) return advisoryStatusLabel(advisoryWake);
    return type === 'agent:reportToParent'
      ? m.chat_msgAttribution_sentMessage_after()
      : m.events_activity_partFinished_label().trim();
  }

  const eventDetails = $derived.by((): EventDetail[] => {
    if (!Array.isArray(metadata?.events)) return [];
    const occurrences = new Map<string, number>();

    // Preserve daemon order and duplicates: each entry represents a distinct trigger.
    return metadata.events.flatMap((event) => {
      if (!event || typeof event.type !== 'string') return [];
      const data =
        event.data && typeof event.data === 'object' && !Array.isArray(event.data)
          ? event.data
          : {};
      const datetime = typeof event.timestamp === 'string' ? event.timestamp : undefined;
      const timestamp = datetime ? formatDateTime(datetime) : '';
      const agentId = firstNonEmptyString(data.agentId);
      const summary = firstNonEmptyString(
        data.completionReport,
        data.report,
        data.lastResponseSummary,
      );
      const identity = `${event.type}:${datetime ?? ''}:${agentId ?? ''}:${summary ?? ''}`;
      const occurrence = occurrences.get(identity) ?? 0;
      occurrences.set(identity, occurrence + 1);
      return [
        {
          key: `${identity}:${occurrence}`,
          type: event.type,
          agentId,
          label: eventTypeLabel(event.type),
          agentName: resolveAgentName(data),
          datetime,
          timestamp: timestamp || undefined,
          summary,
          taskEvent: condensedLayout
            ? (getTaskEventPresentation(event.type, data) ?? undefined)
            : undefined,
          actorName:
            event.type === 'task:status-changed' &&
            (event.actor?.type === 'user' || event.actor?.type === 'agent') &&
            event.actor.name &&
            !looksLikeAgentId(event.actor.name)
              ? event.actor.name
              : undefined,
        },
      ];
    });
  });

  const integratedDetails = $derived(
    integrated && eventDetails.length > 0 && eventDetails.every((event) => !!event.taskEvent),
  );

  const legacyEventTypes = $derived(
    eventDetails.length === 0 && Array.isArray(metadata?.eventTypes)
      ? metadata.eventTypes.filter((type): type is string => typeof type === 'string')
      : [],
  );

  const parsedEvents = $derived.by((): ParsedEvent[] => {
    // First, try to use events from metadata (preferred - has completionReport and lastResponseSummary)
    if (metadata?.events && metadata.events.length > 0) {
      return metadata.events.map((event) => {
        const data = event.data as Record<string, unknown>;
        return {
          type: event.type,
          agentId: data.agentId as string | undefined,
          agentName: resolveAgentName(data),
          completionReport: firstNonEmptyString(data.completionReport, data.report),
          lastResponseSummary: data.lastResponseSummary as string | undefined,
        };
      });
    }

    // Fallback: parse from message text (legacy support)
    if (!messageText) return [];

    const events: ParsedEvent[] = [];
    const lines = messageText.split('\n');

    for (const line of lines) {
      // Match numbered event line: "1. [agent:idle] ..."
      const eventMatch = line.match(/^\d+\.\s*\[([^\]]+)\]\s*(.+)$/);
      if (eventMatch) {
        const { agentId, agentName } = parseLegacyEventLine(eventMatch[2]);
        events.push({
          type: eventMatch[1],
          agentId,
          agentName,
        });
      }
    }

    return events;
  });

  // Get agent events with IDs for displaying cards
  // IMPORTANT: Deduplicate by agentId to prevent each_key_duplicate errors
  // Later events for the same agent override earlier ones (matching parseAgentEvents behavior)
  const agentEvents = $derived.by(() => {
    const agentMap = new Map<
      string,
      {
        type: string;
        agentId: string;
        agentName?: string;
        completionReport?: string;
        lastResponseSummary?: string;
      }
    >();

    for (const e of parsedEvents) {
      if (e.agentId && isAgentIdentityEvent(e.type)) {
        // Later events override earlier ones for the same agent
        agentMap.set(e.agentId, {
          type: e.type,
          agentId: e.agentId,
          agentName: e.agentName,
          completionReport: e.completionReport,
          lastResponseSummary: e.lastResponseSummary,
        });
      }
    }

    return Array.from(agentMap.values());
  });
  const agentEventsById = $derived(new Map(agentEvents.map((event) => [event.agentId, event])));
  const agentEventStackItems = $derived(
    agentEvents.map((event): AgentAvatarStackItem => ({
      key: event.agentId,
      agentId: event.agentId,
    })),
  );

  function usesHeaderAgentIdentity(event: EventDetail): boolean {
    return (
      showAgentCards &&
      !!event.agentId &&
      isAgentIdentityEvent(event.type) &&
      agentEvents.some((agentEvent) => agentEvent.agentId === event.agentId)
    );
  }

  const displayEventDetails = $derived(
    eventDetails.filter(
      (event) => !usesHeaderAgentIdentity(event) || !!event.summary || !!event.timestamp,
    ),
  );
  // An opened update shows each authored report once: the daemon repeats a report on
  // the report event and on the idle event that follows it.
  const bodyEventDetails = $derived.by((): EventDetail[] => {
    if (!bodyOnly) return displayEventDetails;
    const shown = new Set<string>();
    return displayEventDetails.filter((event) => {
      if (event.taskEvent) return true;
      const report = event.summary?.trim();
      if (!report || shown.has(report)) return false;
      shown.add(report);
      return true;
    });
  });
  const displayLegacyEventTypes = $derived(
    legacyEventTypes.filter(
      (type) => !(showAgentCards && agentEvents.length > 0 && isAgentIdentityEvent(type)),
    ),
  );

  function openReportFile(
    agentId: string | undefined,
    path: string,
    options?: { line?: number; openInAdjacentPanel?: boolean; sourcePanelId?: string },
  ) {
    if (!workspace?.id || !canOpenAgentPath(appStore.state, agentId)) return;
    appStore.dispatch(
      openWorkspaceFile(String(workspace.id), path, {
        line: options?.line,
        openInAdjacentPanel: options?.openInAdjacentPanel ?? false,
        sourcePanelId: options?.sourcePanelId,
      }),
    );
  }

  function openAgent(event: MouseEvent, agentId: string) {
    event.stopPropagation();
    if (onPinnedActivate) {
      onPinnedActivate();
      return;
    }
    if (!workspace?.id) return;
    if (openAssistantAgentFromEvent(event, String(workspace.id), agentId)) return;
    appStore.dispatch(
      openAgentTabRequested(String(workspace.id), {
        agentId,
        sourcePanelId: findSourcePanelId(event.target),
        openInAdjacentPanel: event.metaKey || event.ctrlKey,
      }),
    );
  }
</script>

{#if asDivider || onPinnedActivate}
  <!-- Transcript disclosure - can show summary, agent cards, or both. -->
  <div
    class="event-wakeup-banner group/banner {SUBSCRIPTION_CARD_CONTAINMENT_CLASS} {embedded
      ? ''
      : `${subtle ? '' : SUBSCRIPTION_CARD_SURFACE_CLASS} ${suppressTopGap || onPinnedActivate ? 'mt-0' : EVENT_WAKEUP_IN_THREAD_SPACING_CLASS}`}"
    class:pointer-events-auto={!!onPinnedActivate}
    data-testid={onPinnedActivate ? 'pinned-user-prompt' : 'event-wakeup-card'}
    data-embedded={embedded}
    data-external-spacing-owner={!embedded && !suppressTopGap && !onPinnedActivate
      ? 'event-wakeup-card'
      : undefined}
    transition:safeSubscriptionSlide
  >
    <!-- Summary header and completed-agent details share one bounded surface. -->
    {#if showSummary || (showAgentCards && agentEvents.length > 0)}
      <div class="relative w-full min-w-0 max-w-full overflow-hidden">
        {#if showSummary}
          {#if !integratedDetails && !bodyOnly}
            <!-- svelte-ignore a11y_click_events_have_key_events (pinned activation lives on the sibling summary and avatar buttons) -->
            <!-- svelte-ignore a11y_no_static_element_interactions (only enlarges the pinned buttons' hit area) -->
            <div
              class={subtle ? WAKE_INLINE_DISCLOSURE_ROW_CLASS : SUBSCRIPTION_DISCLOSURE_ROW_CLASS}
              data-testid="event-wakeup-header"
              onclick={onPinnedActivate ? () => onPinnedActivate?.() : undefined}
            >
              {#if showAgentCards && agentEvents.length > 0}
                <div
                  class="flex min-w-0 shrink-0 items-center overflow-hidden"
                  data-testid="event-wakeup-avatar-stack"
                >
                  {#snippet wakeupAvatar(item: AgentAvatarStackItem)}
                    {@const event = agentEventsById.get(item.agentId)}
                    {#if event}
                      <InlineAgentAvatar
                        agentId={event.agentId}
                        agentName={event.agentName}
                        {workspace}
                        isCompleted={event.type !== 'agent:created' &&
                          !(event.type === 'agent:idle' && advisoryWake)}
                        activationLabel={onPinnedActivate
                          ? m.chat_stickyMessageHeader_scrollToPrevious_title()
                          : undefined}
                        onclick={(pointerEvent) => openAgent(pointerEvent, event.agentId)}
                      />
                    {/if}
                  {/snippet}
                  <AgentAvatarStack
                    items={agentEventStackItems}
                    maxVisible={5}
                    align="start"
                    interactive
                    variant="standard"
                    overflowTestId="event-wakeup-avatar-overflow"
                    itemContent={wakeupAvatar}
                  />
                </div>
              {:else}
                <span
                  class={SUBSCRIPTION_LEADING_COLUMN_CLASS}
                  aria-hidden="true"
                  data-testid="event-wakeup-leading-column"
                >
                  <Fa
                    icon={faBell}
                    size={subtle ? 14 : 16}
                    class="{subtle
                      ? 'size-3.5! shrink-0'
                      : CHAT_OPERATIONAL_ICON_CLASS} {SUBSCRIPTION_ICON_CLASS}"
                  />
                </span>
              {/if}
              <Button
                type="button"
                variant="plain"
                class="{subtle
                  ? 'type-caption'
                  : 'type-body'} flex min-w-0 flex-1 cursor-pointer items-center gap-2 overflow-hidden rounded border-none bg-transparent p-0 text-left font-[inherit] text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label={onPinnedActivate
                  ? m.chat_stickyMessageHeader_scrollToPrevious_title()
                  : friendlySummary}
                aria-expanded={onPinnedActivate ? undefined : detailsOpen}
                aria-controls={onPinnedActivate ? undefined : detailsId}
                onclick={(event) => {
                  if (onPinnedActivate) {
                    event.stopPropagation();
                    onPinnedActivate();
                  } else detailsOpen = !detailsOpen;
                }}
                data-testid="event-wakeup-summary"
              >
                {#if agentSummaryRoles}
                  <span
                    class="flex min-w-0 flex-1 items-baseline gap-1 overflow-hidden"
                    aria-hidden="true"
                  >
                    <strong
                      class="{subtle
                        ? 'type-caption font-medium'
                        : 'type-body font-normal'} min-w-0 truncate text-muted-foreground"
                      data-testid="event-wakeup-agent-name"
                      use:truncatedTitle={agentSummaryRoles.name}
                    >
                      {agentSummaryRoles.name}
                    </strong>
                    <span
                      class="{subtle
                        ? 'type-caption'
                        : 'type-body'} min-w-0 max-w-[70%] shrink-0 truncate font-normal text-muted-foreground"
                      data-testid="event-wakeup-status"
                      use:truncatedTitle={agentSummaryRoles.status}
                    >
                      {agentSummaryRoles.status}
                    </span>
                  </span>
                {:else}
                  <span
                    class="min-w-0 flex-1 truncate"
                    use:truncatedTitle={friendlySummary}
                    aria-hidden="true">{friendlySummary}</span
                  >
                {/if}
                {#if !subtle}<span
                    class="inline-flex h-6 w-6 shrink-0 items-center justify-center"
                    data-testid="event-wakeup-chevron-column"
                  >
                    <Fa
                      icon={faChevronDown}
                      size={16}
                      class="{SUBSCRIPTION_CHEVRON_SIZE_CLASS} {SUBSCRIPTION_CHEVRON_CLASS} {detailsOpen &&
                      !onPinnedActivate
                        ? ''
                        : 'rotate-90'}"
                    />
                  </span>{/if}
              </Button>
            </div>
          {/if}

          {#if (detailsOpen || integratedDetails || bodyOnly) && !onPinnedActivate}
            <div
              id={detailsId}
              class="w-full min-w-0 max-w-full overflow-hidden {bodyOnly
                ? ''
                : integratedDetails
                  ? 'px-3 py-1'
                  : `border-t border-border ${SUBSCRIPTION_WAKE_BODY_PADDING_CLASS}`}"
              role="region"
              aria-label={m.chat_eventWakeup_subscriptionWakeup_tooltip()}
              data-testid="event-wakeup-details"
              transition:safeSubscriptionSlide
            >
              {#if bodyEventDetails.length > 0}
                <ol class="min-w-0 {bodyOnly ? 'space-y-4' : 'space-y-2'}">
                  {#each bodyEventDetails as event (event.key)}
                    <li
                      class="min-w-0 overflow-hidden"
                      data-testid="event-wakeup-detail"
                      data-event-detail-key={event.key}
                      transition:safeSubscriptionRowTransition
                    >
                      {#if event.taskEvent}
                        <TaskEventDetail
                          taskEvent={event.taskEvent}
                          workspaceId={workspace?.id ? String(workspace.id) : undefined}
                          datetime={event.datetime}
                          actorName={event.actorName}
                        />
                      {:else}
                        {#if !usesHeaderAgentIdentity(event) && !bodyOnly}
                          <div class="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
                            {#if event.agentName && isAgentCompletionEvent(event.type)}
                              <strong
                                class="type-body min-w-0 break-words font-medium text-foreground [overflow-wrap:anywhere]"
                              >
                                {event.agentName}
                              </strong>
                              <span class="type-body font-normal text-muted-foreground">
                                {agentStatusLabel(event.type)}
                              </span>
                            {:else}
                              <span class="type-caption font-medium text-primary-ink"
                                >{event.label}</span
                              >
                              {#if event.agentName}
                                <span
                                  class="type-caption min-w-0 break-words font-normal text-muted-foreground [overflow-wrap:anywhere]"
                                >
                                  {event.agentName}
                                </span>
                              {/if}
                            {/if}
                          </div>
                        {/if}
                        {#if event.timestamp && !bodyOnly}
                          <time
                            class="type-caption mt-0.5 block w-fit tabular-nums font-normal text-subtle"
                            datetime={event.datetime}
                            data-testid="event-wakeup-timestamp"
                          >
                            {event.timestamp}
                          </time>
                        {/if}
                        {#if event.summary && bodyOnly}
                          <!-- Authored reports read like the agent's own reply. -->
                          <div class="min-w-0 max-w-full" data-testid="event-wakeup-report">
                            <MarkdownViewer
                              content={event.summary}
                              workspaceId={workspace?.id ? String(workspace.id) : undefined}
                              allowFileMedia={canOpenAgentPath(rendererState, event.agentId)}
                              canOpenFile={() => canOpenAgentPath(appStore.state, event.agentId)}
                              taskBlockRenderMode="content"
                              chatImageThumbnails
                              onFileClick={(path, options) =>
                                openReportFile(event.agentId, path, options)}
                            />
                          </div>
                        {:else if event.summary}
                          <p
                            class="type-body {bodyOnly
                              ? ''
                              : 'mt-1.5'} w-full max-w-[68ch] whitespace-pre-wrap font-normal text-foreground [overflow-wrap:anywhere]"
                            data-testid="event-wakeup-report"
                          >
                            {event.summary}
                          </p>
                        {/if}
                      {/if}
                    </li>
                  {/each}
                </ol>
              {:else if displayLegacyEventTypes.length > 0}
                <ul class="type-caption min-w-0 space-y-1 text-subtle">
                  {#each displayLegacyEventTypes as type, index (index)}
                    <li class="break-words [overflow-wrap:anywhere]">{eventTypeLabel(type)}</li>
                  {/each}
                </ul>
              {:else}
                <p class="type-caption text-subtle">
                  {(metadata?.eventCount ?? 0) === 1
                    ? m.chat_eventWakeup_triggered_one({
                        count: formatInteger(metadata?.eventCount ?? 0),
                      })
                    : m.chat_eventWakeup_triggered_many({
                        count: formatInteger(metadata?.eventCount ?? 0),
                      })}
                </p>
              {/if}
            </div>
          {/if}
        {/if}
      </div>
    {/if}
  </div>
{:else}
  <!-- Inline style - compact banner inside message -->
  <div
    class="event-wakeup-banner type-body mb-1 flex items-center gap-1.5 py-0.5 pr-2 pl-0 text-primary-ink"
    transition:safeDisclosureTransition={{ tier: 'moderate' }}
  >
    <Fa icon={faRotate} class="h-2 w-2 opacity-40" />
    <span>{friendlySummary}</span>
  </div>
{/if}
