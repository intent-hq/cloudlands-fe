<script lang="ts">
  import { CHAT_OPERATIONAL_ICON_CLASS } from './operational-disclosure-row';
  import { uniqueByKey } from '$lib/utils/unique-by-key';
  /**
   * MonitoredPrsRow Component
   *
   * Active PR/MR watches above the composer (PROTOCOL §6.9). Inline rows
   * disclose reported readiness and checklist details; pills open dedicated
   * details with visible navigation, fresh-check/delivery, and stop actions.
   * The leading icon shows the PR status (queued, conflict, CI failed, open)
   * with the Home PR badge's icons (`getPrStatusAppearance`), kept muted.
   * Paused checklists retain their last-check timestamp. Mutations use the
   * origin captured when controls opened and preserve management/stale guards.
   *
   * All wire traffic lives in the `prMonitor` slice + its companion read
   * saga (`pr-monitor-saga`): this component only dispatches flush/cancel
   * triggers and renders from the selector.
   */

  import Fa from 'svelte-fa';
  import {
    faArrowUpRightFromSquare,
    faArrowsRotate,
    faChevronDown,
    faCodePullRequest,
    faWindowMaximize,
    faXmark,
  } from '@fortawesome/free-solid-svg-icons';
  import { safeDisclosureTransition } from './disclosure-motion';
  import { writable } from 'svelte/store';
  import { selectWorkspaceManagementDenied } from '$store/renderer/slices/workspace/workspace-selectors';
  import { formatMergeQueueSummary } from '$lib/utils/merge-queue';
  import * as Menu from '$lib/components/ui/menu';
  import { Button } from '$lib/components/ui/button';
  import { m } from '$shared/paraglide/messages.js';
  import { formatDateTime, formatInteger, formatRelativeTime, formatTime } from '$lib/i18n/format';
  import { getPrRepoLabel } from '$lib/utils/pr-chip-label';
  import {
    getMonitorPrStatusFacts,
    getPrStatusAppearance,
    type PrStatusAppearance,
  } from '$lib/utils/pr-status-appearance';
  import { handleLink, openLinkInApp } from '$features/navigation/link-handler';
  import { readLinkSource } from '$features/navigation/link-source';
  import type { WorkspaceId } from '$shared/types/branded-ids';
  import type { ReviewMonitorRow as PrMonitorRow } from '$shared/types/pr-monitor';
  import {
    isMergeRequest,
    monitorAccessibleLabel,
    monitorUrl,
    monitorAvailabilitySummary,
    hasUnknownMonitorFacts,
    monitorNumber,
    monitorChipLabel,
    reviewMonitorTrayStatus,
  } from '$lib/utils/review-monitor-presentation';
  import { useWatchTray } from './watch-tray-context';
  import { faGitlab } from '@fortawesome/free-brands-svg-icons';
  import {
    selectAgentReviewMonitors,
    selectPrMonitorsSnapshotStatus,
  } from '$store/renderer/slices/pr-monitor/pr-monitor-selectors';
  import { selectWorkspaceById } from '$store/renderer/slices/workspace/workspace-selectors';
  import {
    cancelPrMonitorRequested,
    flushPrMonitorRequested,
  } from '$store/renderer/slices/pr-monitor/pr-monitor-slice';
  import { store as appStore } from '$store/renderer/store';
  import KebabIcon from '$lib/components/icons/KebabIcon.svelte';
  import WatchDetailsCard from './WatchDetailsCard.svelte';
  import WatchPill from './WatchPill.svelte';
  import PrWatchDetails from './PrWatchDetails.svelte';
  import {
    safeSubscriptionRowTransition,
    safeSubscriptionSlide,
    SUBSCRIPTION_CHEVRON_CLASS,
    SUBSCRIPTION_CHEVRON_SIZE_CLASS,
    SUBSCRIPTION_ICON_CLASS,
    SUBSCRIPTION_ICON_BUTTON_CLASS,
    SUBSCRIPTION_INSET_ROW_DIVIDER_CLASS,
    SUBSCRIPTION_LEADING_COLUMN_CLASS,
    SUBSCRIPTION_LEADING_CONTENT_CLASS,
    SUBSCRIPTION_ROW_GEOMETRY_CLASS,
    SUBSCRIPTION_ROW_TYPOGRAPHY_CLASS,
    SUBSCRIPTION_TRAILING_CONTROLS_CLASS,
    SUBSCRIPTION_WAKE_BODY_PADDING_CLASS,
  } from './subscription-disclosure';
  import { getExpandedPrMonitorId, setExpandedPrMonitorId } from './agent-subscriptions-view-state';

  interface Props {
    workspaceId: string;
    agentId: string;
    embedded?: boolean;
    pills?: boolean;
    visible?: boolean;
    count?: number;
  }

  let {
    workspaceId,
    agentId,
    embedded: _embedded = false,
    pills = false,
    visible = $bindable(false),
    count = $bindable(0),
  }: Props = $props();
  const tray = useWatchTray();
  let expandedMonitorId = $state<string | null>(null);
  let disclosureKey = $state('');
  // Re-evaluated periodically so an elapsed pause deadline stops rendering
  // as paused even when no wire update arrives.
  let now = $state(Date.now());

  $effect(() => {
    const id = setInterval(() => {
      now = Date.now();
    }, 30_000);
    return () => clearInterval(id);
  });

  $effect(() => {
    const nextKey = `${workspaceId}:${agentId}:${pills}`;
    if (nextKey === disclosureKey) return;
    disclosureKey = nextKey;
    expandedMonitorId = pills ? null : getExpandedPrMonitorId(workspaceId, agentId);
  });

  function toggleMonitorDetails(monitorId: string) {
    expandedMonitorId = expandedMonitorId === monitorId ? null : monitorId;
    setExpandedPrMonitorId(workspaceId, agentId, expandedMonitorId);
  }

  function setMonitorPillOpen(monitor: PrMonitorRow, open: boolean) {
    if (!open && expandedMonitorId !== monitor.monitorId) return;
    if (open) captureActionTarget(monitor);
    expandedMonitorId = open ? monitor.monitorId : null;
    setExpandedPrMonitorId(workspaceId, agentId, expandedMonitorId);
  }

  function monitorPillLabel(monitor: PrMonitorRow): string {
    return monitor.repo === workspaceRepo
      ? monitorNumber(monitor, monitor.prNumber)
      : monitorChipLabel(monitor, workspaceRepo);
  }

  // Writable stores mirror the props so the Redux selectors re-evaluate when
  // they change (selector readables are init-time only).
  const workspaceIdStore = writable('');
  const agentIdStore = writable('');
  $effect(() => {
    workspaceIdStore.set(workspaceId);
    agentIdStore.set(agentId);
  });

  const monitors$ = selectAgentReviewMonitors(workspaceIdStore, agentIdStore);
  const snapshotStatus$ = selectPrMonitorsSnapshotStatus(workspaceIdStore);
  const workspace$ = selectWorkspaceById(workspaceIdStore);
  // `prMonitor.flush` and `prMonitor.cancel` are manager-only; a guest keeps the open links.
  // Hidden only on confirmed denial, so owners keep them while authority loads.
  const managementDenied$ = selectWorkspaceManagementDenied(workspaceIdStore);

  // Only ACTIVE monitors get chips; completed rows live on the PR-list
  // surface, cancelled rows are excluded server-side.
  const activeMonitors = $derived(
    uniqueByKey(
      'MonitoredPrsRow.activeMonitors',
      $monitors$.filter((mon) => mon.state === 'active'),
      (mon) => mon.monitorId,
    ),
  );

  // A pending first read is not evidence of anything to show: staying hidden
  // keeps the footer from flashing "Loading" and vanishing on every chat open.
  // Only a failed read surfaces on its own, so the error stays discoverable.
  $effect(() => {
    visible = activeMonitors.length > 0 || $snapshotStatus$ === 'failed';
    count = activeMonitors.length;
  });

  /** `<owner>/<repo>` of the workspace, or undefined when unknown. */
  const workspaceRepo = $derived(
    $workspace$?.repositoryOwner && $workspace$?.repositoryName
      ? `${$workspace$.repositoryOwner}/${$workspace$.repositoryName}`
      : undefined,
  );

  function monitorTitle(monitor: PrMonitorRow): string {
    return (
      monitor.title ??
      (isMergeRequest(monitor)
        ? m.chat_monitoredMrs_hover_untitled_label
        : m.chat_monitoredPrs_hover_untitled_label)({
        repo: monitor.repo,
        number: String(monitor.prNumber),
      })
    );
  }

  /**
   * Summary label. The repo segment follows the shared PR-chip convention
   * (`getPrRepoLabel`): `repo` same-owner, `owner/repo` cross-owner/unknown.
   */
  function monitorLabel(monitor: PrMonitorRow): string {
    return (
      isMergeRequest(monitor)
        ? m.chat_monitoredMrs_monitoring_label
        : m.chat_monitoredPrs_monitoring_label
    )({
      repo: isMergeRequest(monitor) ? monitor.repo : getPrRepoLabel(monitor.repo, workspaceRepo),
      number: String(monitor.prNumber),
      title: monitorTitle(monitor),
    });
  }

  // Stale rows survive a lease re-acquisition for display only: their origin
  // names a released session, so control actions wait for the fresh list.
  const actionsUnavailable = $derived($snapshotStatus$ === 'stale');

  // A watch can be replaced while its controls remain open. Capture the
  // destination on open, never recover it from the current row on select.
  // A target captured from a stale row keeps its released-session origin even
  // after the fresh list lands, so it stays unusable until the controls reopen.
  let actionTarget = $state<
    (Pick<PrMonitorRow, 'workspaceId' | 'monitorId' | 'origin'> & { stale: boolean }) | null
  >(null);
  const targetActionsUnavailable = $derived(actionsUnavailable || actionTarget?.stale === true);

  function captureActionTarget(monitor: PrMonitorRow) {
    actionTarget = {
      workspaceId: monitor.workspaceId,
      monitorId: monitor.monitorId,
      origin: monitor.origin ? { ...monitor.origin } : undefined,
      stale: actionsUnavailable,
    };
  }

  function handleCheckAndFlush() {
    if (!actionTarget?.origin || targetActionsUnavailable) return;
    appStore.dispatch(
      flushPrMonitorRequested(
        actionTarget.workspaceId,
        actionTarget.monitorId,
        true,
        actionTarget.origin,
      ),
    );
  }

  function handleCancel() {
    if (!actionTarget?.origin || targetActionsUnavailable) return;
    appStore.dispatch(
      cancelPrMonitorRequested(
        actionTarget.workspaceId,
        actionTarget.monitorId,
        actionTarget.origin,
      ),
    );
  }

  /** PR URL, falling back to the canonical GitHub URL when `url` is absent. */
  function prUrl(monitor: PrMonitorRow): string {
    return monitorUrl(monitor);
  }

  let rowElement: HTMLElement | null = $state(null);

  function handleOpenInApp(monitor: PrMonitorRow) {
    // The menu is portaled, so the row tells where the action came from: a Home
    // preview enters the workspace first. The panel falls back to the external
    // browser when it cannot open.
    const { openInWorkspace, assistantLayoutId } = readLinkSource(rowElement, workspaceId);
    if (prUrl(monitor))
      void openLinkInApp(prUrl(monitor), workspaceId as WorkspaceId, {
        openInWorkspace,
        assistantLayoutId,
      });
  }

  function handleOpenExternal(monitor: PrMonitorRow) {
    if (prUrl(monitor))
      void handleLink(prUrl(monitor), {
        workspaceId: workspaceId as WorkspaceId,
        forceExternal: true,
      });
  }

  /** The rate-limit pause deadline while it is still ahead; undefined when
   * `pausedUntil` is absent, unparseable, or already elapsed. */
  function pauseDeadline(monitor: PrMonitorRow): Date | undefined {
    const until =
      monitor.pausedUntil ??
      (monitor.monitorAvailability?.state === 'backoff'
        ? monitor.monitorAvailability.retryAt
        : undefined);
    if (!until) return undefined;
    const deadline = new Date(until);
    return deadline.getTime() > now ? deadline : undefined;
  }

  /** Leading-icon status; null keeps the plain icon (MR, paused, unavailable, or no open snapshot). */
  function monitorStatus(monitor: PrMonitorRow): PrStatusAppearance | null {
    if (isMergeRequest(monitor) || pauseDeadline(monitor) || monitorAvailabilitySummary(monitor))
      return null;
    const facts = getMonitorPrStatusFacts(monitor.lastSnapshot);
    return facts ? getPrStatusAppearance(facts) : null;
  }

  function pausedSummary(monitor: PrMonitorRow, deadline: Date): string {
    const time = formatTime(deadline);
    return monitor.lastPolledAt
      ? (isMergeRequest(monitor)
          ? m.chat_monitoredMrs_status_paused
          : m.chat_monitoredPrs_status_paused)({
          time,
          lastChecked: formatRelativeTime(monitor.lastPolledAt),
        })
      : (isMergeRequest(monitor)
          ? m.chat_monitoredMrs_status_pausedUnchecked
          : m.chat_monitoredPrs_status_pausedUnchecked)({ time });
  }

  /** Marks a checklist summary as stale while paused, when its poll time is known. */
  function staleSummary(monitor: PrMonitorRow, summary: string | undefined): string | undefined {
    if (summary === undefined || !pauseDeadline(monitor) || !monitor.lastPolledAt) return summary;
    return m.chat_monitoredPrs_hover_staleAsOf({
      time: formatRelativeTime(monitor.lastPolledAt),
      summary,
    });
  }

  /** Only surface checks that still need attention; completed checks are implied by readiness. */
  function checksSummary(monitor: PrMonitorRow): string | undefined {
    const checks = monitor.lastSnapshot?.checks;
    if (!checks) return undefined;
    if (
      checks.total === null ||
      checks.failed === null ||
      checks.pending === null ||
      (monitor.lastSnapshot?.availability &&
        monitor.lastSnapshot.availability.checks !== 'available')
    )
      return m.chat_monitoredPrs_hover_checksUnknown_label();
    if (checks.total === 0) return undefined;
    if (checks.failed > 0) {
      return m.chat_monitoredPrs_hover_checksFailing_label({
        failed: formatInteger(checks.failed),
        total: formatInteger(checks.total),
      });
    }
    if (checks.pending > 0) {
      return m.chat_monitoredPrs_hover_checksPending_label({
        pending: formatInteger(checks.pending),
        total: formatInteger(checks.total),
      });
    }
    return undefined;
  }

  /** Compact approvals summary, e.g. "APPROVED (1/1 required)". */
  function approvalsSummary(monitor: PrMonitorRow): string | undefined {
    const approvals = monitor.lastSnapshot?.approvals;
    if (
      approvals &&
      (approvals.have === null ||
        (monitor.lastSnapshot?.availability &&
          monitor.lastSnapshot.availability.approvals !== 'available'))
    )
      return m.chat_monitoredPrs_hover_approvalsUnknown_label();
    if (
      !approvals ||
      approvals.have === null ||
      approvals.needed == null ||
      approvals.have >= approvals.needed
    )
      return undefined;
    if (approvals.needed > 0) {
      return m.chat_monitoredPrs_hover_approvalsRequired_label({
        have: formatInteger(approvals.have),
        needed: formatInteger(approvals.needed),
      });
    }
    return undefined;
  }

  /** Unresolved-threads summary; undefined when there are none. An absent
   * count means resolution state was unreadable — surfaced only when the
   * host requires thread resolution to merge. */
  function threadsSummary(monitor: PrMonitorRow): string | undefined {
    const threads = monitor.lastSnapshot?.threads;
    if (!threads) return undefined;
    if (
      monitor.lastSnapshot?.availability &&
      monitor.lastSnapshot.availability.discussions !== 'available'
    )
      return m.chat_monitoredPrs_hover_threadsUnknown_label();
    if (typeof threads.unresolved !== 'number') {
      return threads.resolutionRequired
        ? m.chat_monitoredPrs_hover_threadsUnknown_label()
        : undefined;
    }
    if (threads.unresolved === 0) return undefined;
    return threads.unresolved === 1
      ? m.chat_monitoredPrs_hover_threads_one()
      : m.chat_monitoredPrs_hover_threads_many({
          count: formatInteger(threads.unresolved),
        });
  }

  function inferredBlocker(monitor: PrMonitorRow): string | undefined {
    const snapshot = monitor.lastSnapshot;
    if (!snapshot) return undefined;
    if (snapshot.hasConflicts) return m.chat_monitoredPrs_blocker_conflicts();
    if (snapshot.isBehind) return m.chat_monitoredPrs_blocker_behind();
    if ((snapshot.checks.failingRequired ?? 0) > 0 || (snapshot.checks.failed ?? 0) > 0) {
      return m.chat_monitoredPrs_blocker_checksFailing();
    }
    if ((snapshot.checks.pendingRequired ?? 0) > 0) {
      return m.chat_monitoredPrs_blocker_checksPending();
    }
    if ((snapshot.approvals.changesRequested ?? 0) > 0) {
      return m.chat_monitoredPrs_blocker_changesRequested();
    }
    if (
      snapshot.approvals.needed != null &&
      snapshot.approvals.have !== null &&
      snapshot.approvals.have < snapshot.approvals.needed
    ) {
      return m.chat_monitoredPrs_blocker_approvals();
    }
    if (snapshot.threads.resolutionRequired) {
      if (typeof snapshot.threads.unresolved !== 'number') {
        return m.chat_monitoredPrs_blocker_threadsUnknown();
      }
      if (snapshot.threads.unresolved > 0) return m.chat_monitoredPrs_blocker_threads();
    }
    if (snapshot.mergeable === false || snapshot.mergeBlockedReason) {
      return m.chat_monitoredPrs_blocker_requirements();
    }
    return undefined;
  }

  function readinessSummary(monitor: PrMonitorRow): string {
    const deadline = pauseDeadline(monitor);
    if (deadline) return pausedSummary(monitor, deadline);
    const availability = monitorAvailabilitySummary(monitor);
    if (availability) return availability;
    const snapshot = monitor.lastSnapshot;
    if (snapshot?.isDraft) return m.chat_monitoredPrs_status_draft();
    if (snapshot?.state === 'open' && snapshot.isInMergeQueue) {
      const detail = formatMergeQueueSummary(snapshot.mergeQueue);
      return detail
        ? m.chat_monitoredPrs_status_mergeQueueDetail({ detail })
        : m.chat_monitoredPrs_status_mergeQueue();
    }
    const blocker = inferredBlocker(monitor);
    if (blocker) return m.chat_monitoredPrs_status_blocked({ reason: blocker });
    if (
      snapshot?.state === 'open' &&
      !hasUnknownMonitorFacts(snapshot) &&
      snapshot.mergeable === true &&
      snapshot.rulesKnown &&
      snapshot.checks.requiredKnown &&
      snapshot.approvals.needed != null
    ) {
      return m.chat_monitoredPrs_status_ready();
    }
    return m.chat_monitoredPrs_status_unknown();
  }
</script>

{#snippet monitorRow(monitor: PrMonitorRow)}
  {@const detailsId = `monitored-pr-details-${monitor.monitorId}`}
  {@const status = monitorStatus(monitor)}
  {@const statusId = `monitored-pr-status-${monitor.monitorId}`}
  <div
    class="overflow-hidden {SUBSCRIPTION_INSET_ROW_DIVIDER_CLASS}"
    data-monitor-state={monitor.state}
    data-monitor-paused={pauseDeadline(monitor) ? 'true' : undefined}
    data-subscription-motion-row="pr-monitor"
    role="group"
    aria-label={monitorAccessibleLabel(monitorLabel(monitor), monitor)}
    transition:safeSubscriptionRowTransition
  >
    <div
      class="{SUBSCRIPTION_ROW_GEOMETRY_CLASS} {SUBSCRIPTION_ROW_TYPOGRAPHY_CLASS}"
      data-testid="monitored-pr-summary-row"
    >
      <Button
        variant="plain"
        type="button"
        class="h-auto min-h-0 w-auto min-w-0 max-w-full flex-1 shrink justify-start overflow-hidden whitespace-nowrap rounded border-0 p-0! text-left {SUBSCRIPTION_LEADING_CONTENT_CLASS} {SUBSCRIPTION_ROW_TYPOGRAPHY_CLASS} {SUBSCRIPTION_ICON_BUTTON_CLASS} focus-visible:ring-1"
        data-testid="monitored-pr-summary"
        aria-label={monitorAccessibleLabel(monitorLabel(monitor), monitor)}
        title={isMergeRequest(monitor)
          ? monitorAccessibleLabel(monitorLabel(monitor), monitor)
          : undefined}
        data-subscription-row="pr-monitor"
        aria-expanded={expandedMonitorId === monitor.monitorId}
        aria-controls={detailsId}
        aria-describedby={status ? statusId : undefined}
        onclick={() => toggleMonitorDetails(monitor.monitorId)}
      >
        <span
          class="{SUBSCRIPTION_LEADING_COLUMN_CLASS} {SUBSCRIPTION_ICON_CLASS}"
          data-testid="monitored-pr-icon"
          data-pr-status={status?.kind}
          title={status?.label}
          aria-hidden="true"
        >
          <Fa
            icon={status?.icon ?? (isMergeRequest(monitor) ? faGitlab : faCodePullRequest)}
            size={16}
            class={CHAT_OPERATIONAL_ICON_CLASS}
          />
        </span>
        <span class="min-w-0 flex-1 truncate text-muted-foreground" data-testid="monitored-pr-label"
          >{monitorLabel(monitor)}</span
        >
      </Button>
      {#if status}
        <span id={statusId} hidden>{status.label}</span>
      {/if}
      <div
        class={SUBSCRIPTION_TRAILING_CONTROLS_CLASS}
        data-testid="monitored-pr-trailing-controls"
      >
        <Menu.Root
          onOpenChange={(open) => {
            if (open) captureActionTarget(monitor);
          }}
        >
          <Menu.Trigger>
            {#snippet child({ props })}
              <Button
                {...props}
                variant="plain"
                size="icon-xs"
                type="button"
                onclick={(event) => {
                  event.stopPropagation();
                  (props.onclick as ((event: MouseEvent) => void) | undefined)?.(event);
                }}
                class="h-6 w-6 shrink-0 border-0 {SUBSCRIPTION_ICON_CLASS} {SUBSCRIPTION_ICON_BUTTON_CLASS} focus-visible:ring-1"
                data-testid="monitored-pr-chip"
                aria-label={isMergeRequest(monitor)
                  ? monitorAccessibleLabel(monitorLabel(monitor), monitor)
                  : m.chat_monitoredPrs_row_ariaLabel()}
              >
                <KebabIcon class="h-3 w-3" />
              </Button>
            {/snippet}
          </Menu.Trigger>
          <Menu.Content
            side="top"
            align="end"
            collisionPadding={12}
            class="monitored-pr-menu-content p-0"
            aria-label={isMergeRequest(monitor)
              ? monitorAccessibleLabel(monitorLabel(monitor), monitor)
              : m.chat_monitoredPrs_row_ariaLabel()}
          >
            <div
              class="flex w-full min-w-0 flex-col p-1"
              data-testid="monitored-pr-menu"
              data-viewport-padding="12"
            >
              {#if !$managementDenied$}
                <Menu.Item
                  class="type-caption h-auto w-full min-w-0 items-start whitespace-normal py-1.5 text-left"
                  data-testid="monitored-pr-check-flush-item"
                  disabled={targetActionsUnavailable}
                  onSelect={handleCheckAndFlush}
                >
                  {#snippet leading()}<Fa icon={faArrowsRotate} />{/snippet}
                  <span class="min-w-0 break-words">
                    {m.chat_monitoredPrs_checkAndFlush_label()}
                  </span>
                </Menu.Item>
              {/if}
              <Menu.Item
                class="type-caption h-auto w-full min-w-0 items-start whitespace-normal py-1.5 text-left"
                data-testid="monitored-pr-open-in-app-item"
                disabled={!prUrl(monitor)}
                onSelect={() => handleOpenInApp(monitor)}
              >
                {#snippet leading()}<Fa icon={faWindowMaximize} />{/snippet}
                <span class="min-w-0 break-words">
                  {m.chat_monitoredPrs_openInApp_label()}
                </span>
              </Menu.Item>
              <Menu.Item
                class="type-caption h-auto w-full min-w-0 items-start whitespace-normal py-1.5 text-left"
                data-testid="monitored-pr-open-external-item"
                disabled={!prUrl(monitor)}
                onSelect={() => handleOpenExternal(monitor)}
              >
                {#snippet leading()}<Fa icon={faArrowUpRightFromSquare} />{/snippet}
                <span class="min-w-0 break-words">
                  {m.chat_monitoredPrs_openInExternalBrowser_label()}
                </span>
              </Menu.Item>
              {#if !$managementDenied$}
                <Menu.Separator />
                <Menu.Item
                  class="type-caption h-auto w-full min-w-0 items-start whitespace-normal py-1.5 text-left"
                  data-testid="monitored-pr-cancel-item"
                  disabled={targetActionsUnavailable}
                  onSelect={handleCancel}
                >
                  {#snippet leading()}<Fa icon={faXmark} />{/snippet}
                  <span class="min-w-0 break-words">
                    {m.chat_monitoredPrs_cancel_label()}
                  </span>
                </Menu.Item>
              {/if}
            </div>
          </Menu.Content>
        </Menu.Root>
        <Button
          variant="plain"
          size="icon-xs"
          type="button"
          class="h-6 w-6 shrink-0 border-0 {SUBSCRIPTION_ICON_BUTTON_CLASS} focus-visible:ring-1"
          data-testid="monitored-pr-disclosure"
          aria-label={monitorAccessibleLabel(monitorLabel(monitor), monitor)}
          aria-expanded={expandedMonitorId === monitor.monitorId}
          aria-controls={detailsId}
          onclick={(event) => {
            event.stopPropagation();
            toggleMonitorDetails(monitor.monitorId);
          }}
        >
          <span
            class="inline-flex h-6 w-6 shrink-0 items-center justify-center"
            data-testid="monitored-pr-chevron"
          >
            <Fa
              icon={faChevronDown}
              size={16}
              class="{SUBSCRIPTION_CHEVRON_SIZE_CLASS} {SUBSCRIPTION_CHEVRON_CLASS} {expandedMonitorId ===
              monitor.monitorId
                ? ''
                : 'rotate-90'}"
            />
          </span>
        </Button>
      </div>
    </div>
    {#if expandedMonitorId === monitor.monitorId}
      <div
        id={detailsId}
        class="grid gap-1 overflow-hidden text-xs text-muted-foreground {SUBSCRIPTION_WAKE_BODY_PADDING_CLASS}"
        data-testid="monitored-pr-details"
        transition:safeSubscriptionSlide
      >
        <span class="text-muted-foreground" data-testid="monitored-pr-readiness"
          >{readinessSummary(monitor)}</span
        >
        {#if !workspaceRepo || monitor.repo !== workspaceRepo}
          <!-- i18n-ignore (org/repo#number identifier, not user-facing prose) -->
          <span class="text-muted-foreground"
            >{monitor.repo}{monitorNumber(monitor, monitor.prNumber)}</span
          >
        {/if}
        {#if checksSummary(monitor)}
          <span class="text-muted-foreground">{staleSummary(monitor, checksSummary(monitor))}</span>
        {/if}
        {#if approvalsSummary(monitor)}
          <span class="text-muted-foreground"
            >{staleSummary(monitor, approvalsSummary(monitor))}</span
          >
        {/if}
        {#if threadsSummary(monitor)}
          <span class="text-muted-foreground">{staleSummary(monitor, threadsSummary(monitor))}</span
          >
        {/if}
        {#if monitor.lastChangeAt}
          <span class="text-muted-foreground">
            {m.chat_monitoredPrs_details_lastChangeAt({
              time: formatDateTime(monitor.lastChangeAt),
            })}
          </span>
        {/if}
        {#if monitor.hasPendingChanges}
          <span class="text-muted-foreground" data-testid="monitored-pr-pending">
            {monitor.pendingChanges.length === 1
              ? m.chat_monitoredPrs_hover_pending_one()
              : m.chat_monitoredPrs_hover_pending_many({
                  count: formatInteger(monitor.pendingChanges.length),
                })}
          </span>
        {/if}
      </div>
    {/if}
  </div>
{/snippet}

{#snippet snapshotFailure()}
  <div
    class="flex min-h-10 items-center gap-2 px-3 py-2 text-muted-foreground {SUBSCRIPTION_ROW_TYPOGRAPHY_CLASS}"
    data-testid="pr-monitors-snapshot-status"
    data-snapshot-status={$snapshotStatus$}
    role="alert"
  >
    <span>{m.chat_monitoredPrs_loadFailed_error()}</span>
  </div>
{/snippet}

{#if activeMonitors.length === 0 && $snapshotStatus$ === 'failed'}
  {#if pills}
    <WatchPill label={m.chat_monitoredPrs_loadFailed_error()} watchId="pr-monitors-error" attention>
      <WatchDetailsCard title={m.chat_monitoredPrs_loadFailed_error()} />
    </WatchPill>
  {:else}
    {@render snapshotFailure()}
  {/if}
{/if}

{#if activeMonitors.length > 0}
  <div
    bind:this={rowElement}
    class={pills ? 'contents' : 'w-full min-w-0 max-w-full'}
    role="group"
    aria-label={activeMonitors.every(isMergeRequest)
      ? m.chat_monitoredMrs_row_ariaLabel()
      : activeMonitors.some(isMergeRequest)
        ? m.chat_monitoredReviews_row_ariaLabel()
        : m.chat_monitoredPrs_row_ariaLabel()}
    data-testid="monitored-prs-row"
    transition:safeDisclosureTransition={{ tier: 'moderate' }}
  >
    {#each activeMonitors as monitor (monitor.monitorId)}
      {#if pills}
        {@const trayStatus = tray ? reviewMonitorTrayStatus(monitor, now) : undefined}
        <WatchPill
          label={tray ? monitorTitle(monitor) : monitorPillLabel(monitor)}
          status={trayStatus?.label}
          attention={trayStatus?.attention}
          ariaLabel={monitorAccessibleLabel(monitorLabel(monitor), monitor)}
          description={monitorAccessibleLabel(
            `${monitor.repo} ${monitorNumber(monitor, monitor.prNumber)}: ${monitorTitle(monitor)}`,
            monitor,
          )}
          watchId={monitor.monitorId}
          contentClass="w-96 rounded-(--panel-shell-radius) p-0"
          open={expandedMonitorId === monitor.monitorId}
          onOpenChange={(open) => setMonitorPillOpen(monitor, open)}
        >
          {#snippet leading()}
            {@const status = monitorStatus(monitor)}
            <Fa
              icon={status?.icon ?? (isMergeRequest(monitor) ? faGitlab : faCodePullRequest)}
              class={CHAT_OPERATIONAL_ICON_CLASS}
            />
          {/snippet}
          {#snippet trailing()}
            {#if monitor.hasPendingChanges}
              <span class="size-1.5 rounded-full bg-current opacity-60" aria-hidden="true"></span>
            {/if}
          {/snippet}
          <PrWatchDetails
            title={monitorTitle(monitor)}
            reference={`${monitor.repo} ${monitorNumber(monitor, monitor.prNumber)}`}
            mergeRequest={isMergeRequest(monitor)}
            readiness={readinessSummary(monitor)}
            checks={staleSummary(monitor, checksSummary(monitor))}
            approvals={staleSummary(monitor, approvalsSummary(monitor))}
            threads={staleSummary(monitor, threadsSummary(monitor))}
            updated={monitor.lastChangeAt
              ? m.chat_prWatchDetails_updated_label({
                  time: formatRelativeTime(monitor.lastChangeAt, { now: new Date(now) }),
                })
              : undefined}
            updatedTitle={monitor.lastChangeAt ? formatDateTime(monitor.lastChangeAt) : undefined}
            pendingCount={monitor.hasPendingChanges ? monitor.pendingChanges.length : 0}
            canManage={!$managementDenied$}
            actionsDisabled={targetActionsUnavailable || !actionTarget?.origin}
            canNavigate={!!prUrl(monitor)}
            onOpenInApp={() => handleOpenInApp(monitor)}
            onOpenExternal={() => handleOpenExternal(monitor)}
            onCheck={handleCheckAndFlush}
            onStop={handleCancel}
          />
        </WatchPill>
      {:else}
        {@render monitorRow(monitor)}
      {/if}
    {/each}
  </div>
{/if}

<style>
  :global(.monitored-pr-menu-content) {
    width: 260px;
    max-width: calc(100vw - 24px);
  }
</style>
