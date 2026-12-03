<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';
  type Scenario = 'states' | 'plain';
  type PreviewProps = { scenario?: Scenario };
  export const preview = definePreview<PreviewProps>({
    id: 'pr-status-icons',
    title: 'PR status icons — chat footer and Home badge',
    defaultState: 'states',
    states: {
      states: { props: { scenario: 'states' } },
      plain: { props: { scenario: 'plain' } },
    },
  });
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import { store } from '$store/renderer/store';
  import { prMonitorsUpdated } from '$store/renderer/slices/pr-monitor/pr-monitor-slice';
  import type { PrMonitorRow, PrMonitorSnapshot } from '$shared/types/pr-monitor';
  import { PREVIEW_FIXTURE_TIMESTAMPS } from '$lib/component-catalog/preview-fixtures';
  import {
    PullRequestStatus,
    WorkspaceStatus,
    type PullRequestInfo,
    type Workspace,
  } from '$shared/types';
  import { WorkspaceId } from '$shared/types/branded-ids';
  import HomeWorkspacePullBadge from '$features/home/HomeWorkspacePullBadge.svelte';
  import EventSubscriptionsCard from './EventSubscriptionsCard.svelte';
  import MonitoredPrsRow from './MonitoredPrsRow.svelte';
  import { keepAgentSubscriptionsViewStateInMemory } from './agent-subscriptions-view-state';

  let { scenario = 'states' }: PreviewProps = $props();

  const workspaceId = 'preview-pr-status-icons';
  const agentId = 'preview-pr-status-icons-agent';

  const healthy: PrMonitorSnapshot = {
    state: 'open',
    isDraft: false,
    hasConflicts: false,
    isBehind: false,
    mergeable: true,
    checks: {
      total: 12,
      passed: 12,
      failed: 0,
      pending: 0,
      failingRequired: 0,
      pendingRequired: 0,
      requiredKnown: true,
    },
    approvals: { decision: 'APPROVED', have: 1, needed: 1, changesRequested: 0 },
    threads: { unresolved: 0, resolutionRequired: true },
    rulesKnown: true,
  };

  function monitor(
    prNumber: number,
    title: string,
    snapshot: Partial<PrMonitorSnapshot> | undefined,
    overrides: Partial<PrMonitorRow> = {},
  ): PrMonitorRow {
    return {
      monitorId: `preview-pr-status-${prNumber}`,
      workspaceId,
      agentId,
      repo: 'intent-hq/intentd',
      prNumber,
      state: 'active',
      pendingChanges: [],
      hasPendingChanges: false,
      createdAt: PREVIEW_FIXTURE_TIMESTAMPS.createdAt,
      updatedAt: PREVIEW_FIXTURE_TIMESTAMPS.updatedAt,
      title,
      url: `https://github.com/intent-hq/intentd/pull/${prNumber}`,
      lastSnapshot: snapshot ? { ...healthy, ...snapshot } : undefined,
      ...overrides,
    };
  }

  const monitors: Record<Scenario, PrMonitorRow[]> = {
    states: [
      monitor(2534, 'fix: name the env -u NODE_OPTIONS re-run', {}),
      monitor(2541, 'fix: retry forge reads after 502', { isInMergeQueue: true }),
      monitor(2550, 'docs: record the footer status icon', { hasConflicts: true }),
      monitor(2562, 'feat: PR status icon in chat footer', {
        checks: { ...healthy.checks, passed: 11, failed: 1, failingRequired: 1 },
      }),
    ],
    plain: [
      monitor(2570, 'wip: monitor pause copy', { isDraft: true }),
      monitor(
        2581,
        'chore: paused by a forge rate limit',
        { hasConflicts: true },
        { pausedUntil: '2999-01-01T00:00:00Z', lastPolledAt: PREVIEW_FIXTURE_TIMESTAMPS.updatedAt },
      ),
      monitor(2590, 'chore: waiting for the first poll', undefined),
    ],
  };

  function pull(number: number, overrides: Partial<PullRequestInfo> = {}): PullRequestInfo {
    return {
      id: `preview-pr-${number}`,
      number,
      url: `https://github.com/intent-hq/intentd/pull/${number}`,
      title: `Preview pull request ${number}`,
      status: PullRequestStatus.Open,
      ...PREVIEW_FIXTURE_TIMESTAMPS,
      ...overrides,
    };
  }

  function workspace(id: string, pullRequest: PullRequestInfo): Workspace {
    return {
      id: WorkspaceId(id),
      title: id,
      branch: id,
      status: WorkspaceStatus.Active,
      changesets: [],
      timeline: [],
      conversationInfo: [],
      pullRequests: [pullRequest],
      ...PREVIEW_FIXTURE_TIMESTAMPS,
    };
  }

  const badges: Record<Scenario, Workspace[]> = {
    states: [
      workspace('preview-badge-open', pull(2534)),
      workspace('preview-badge-queued', pull(2541, { isInMergeQueue: true })),
      workspace('preview-badge-conflict', pull(2550, { mergeableState: 'dirty' })),
      workspace(
        'preview-badge-ci-failed',
        pull(2562, { ciStatus: { total: 12, passed: 11, failed: 1, pending: 0 } }),
      ),
    ],
    plain: [workspace('preview-badge-draft', pull(2570, { isDraft: true }))],
  };

  keepAgentSubscriptionsViewStateInMemory(workspaceId);
  onMount(() => () => store.dispatch(prMonitorsUpdated(workspaceId, [])));
  $effect(() => {
    store.dispatch(prMonitorsUpdated(workspaceId, monitors[scenario]));
  });
</script>

<div
  class="flex w-full flex-col gap-4 bg-background text-foreground"
  data-testid="pr-status-icons-preview"
>
  <EventSubscriptionsCard
    {workspaceId}
    {agentId}
    isolatedPreview={{ count: monitors[scenario].length, initiallyExpanded: true }}
    suppressTopGap
  >
    {#snippet previewContent()}<MonitoredPrsRow {workspaceId} {agentId} />{/snippet}
  </EventSubscriptionsCard>
  <div class="flex flex-wrap items-center gap-2 px-3" data-testid="pr-status-icons-home-badges">
    {#each badges[scenario] as item (item.id)}
      <HomeWorkspacePullBadge workspace={item} />
    {/each}
  </div>
</div>
