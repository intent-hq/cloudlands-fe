<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';
  type PreviewProps = {
    estimate?: boolean;
    legacy?: boolean;
    pillCount?: number;
    details?: boolean;
    longTitle?: boolean;
    mergeRequest?: boolean;
    unavailable?: boolean;
  };
  export const preview = definePreview<PreviewProps>({
    id: 'pr-monitors',
    title: 'PR monitors — merge queue',
    defaultState: 'queued',
    states: {
      queued: { props: { estimate: true } },
      'queued-no-estimate': { props: { estimate: false } },
      'queued-older-daemon': { props: { legacy: true } },
      pills: { props: { pillCount: 2 } },
      'pills-overflow': { props: { pillCount: 7 } },
      details: { props: { details: true } },
      'details-long': { props: { details: true, longTitle: true } },
      'details-mr': { props: { details: true, mergeRequest: true } },
      'details-unavailable': { props: { details: true, unavailable: true } },
    },
  });
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import { store } from '$store/renderer/store';
  import { prMonitorsUpdated } from '$store/renderer/slices/pr-monitor/pr-monitor-slice';
  import type { PrMonitorRow } from '$features/pr-monitor/pr-monitor-service';
  import type { ReviewMonitorRow } from '$shared/types/pr-monitor';
  import { WorkspaceStatus, type Workspace } from '$shared/types';
  import { WorkspaceId } from '$shared/types/branded-ids';
  import { setWorkspaceEntity } from '$store/renderer/slices/workspace/workspace-slice';
  import { backgroundHooksUpdated } from '$store/renderer/slices/background-hooks/background-hooks-slice';
  import { scriptMonitorsUpdated } from '$store/renderer/slices/script-monitor/script-monitor-slice';
  import { setSubscriptionSnapshot } from '$store/renderer/slices/agent-subscription-ui/agent-subscription-ui-slice';
  import EventSubscriptionsCard from './EventSubscriptionsCard.svelte';
  import MonitoredPrsRow from './MonitoredPrsRow.svelte';
  import PrWatchDetails from './PrWatchDetails.svelte';
  import * as Popover from '$lib/components/ui/popover';
  import { m } from '$shared/paraglide/messages.js';
  import { formatRelativeTime } from '$lib/i18n/format';
  import { catalogNow } from '$lib/component-catalog/catalog-clock';
  import {
    keepAgentSubscriptionsViewStateInMemory,
    setExpandedPrMonitorId,
  } from './agent-subscriptions-view-state';

  let {
    estimate = true,
    legacy = false,
    pillCount = 0,
    details = false,
    longTitle = false,
    mergeRequest = false,
    unavailable = false,
  }: PreviewProps = $props();

  const workspaceId = 'preview-pr-monitors';
  const agentId = 'preview-pr-monitors-agent';

  function monitor(): PrMonitorRow {
    return {
      monitorId: 'preview-pr-monitor',
      workspaceId,
      agentId,
      repo: 'intent-hq/intentd',
      prNumber: 2534,
      state: 'active',
      pendingChanges: [],
      hasPendingChanges: false,
      createdAt: '2026-10-20T03:50:00Z',
      updatedAt: '2026-10-20T03:58:00Z',
      title:
        'fix: name the env -u NODE_OPTIONS re-run when the callback fixture refuses an injected preload',
      url: 'https://github.com/intent-hq/intentd/pull/2534',
      lastSnapshot: {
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
        approvals: { decision: 'approved', have: 1, needed: 1, changesRequested: 0 },
        threads: { unresolved: 0, resolutionRequired: true },
        isInMergeQueue: true,
        ...(legacy
          ? {}
          : {
              mergeQueue: {
                position: 2,
                queueSize: 2,
                state: 'queued',
                enqueuedAt: '2026-10-20T03:50:26Z',
                ...(estimate ? { estimatedTimeToMerge: 2254 } : {}),
              },
            }),
        rulesKnown: true,
      },
    };
  }

  keepAgentSubscriptionsViewStateInMemory(workspaceId);
  setExpandedPrMonitorId(workspaceId, agentId, 'preview-pr-monitor');
  onMount(() => {
    if (details) return;
    if (pillCount > 0) {
      store.dispatch(
        setWorkspaceEntity({
          id: WorkspaceId(workspaceId),
          title: 'PR monitor pills',
          branch: 'preview',
          path: '/preview/pr-monitors',
          changesets: [],
          timeline: [],
          conversationInfo: [],
          status: WorkspaceStatus.Active,
          createdAt: '2026-10-20T03:50:00Z',
          updatedAt: '2026-10-20T03:58:00Z',
          repositoryOwner: 'intent-hq',
          repositoryName: 'intentd',
        } as Workspace),
      );
      store.dispatch(backgroundHooksUpdated(workspaceId, []));
      store.dispatch(
        scriptMonitorsUpdated(workspaceId, { monitors: [], scripts: [], status: 'ready' }),
      );
      store.dispatch(
        setSubscriptionSnapshot(workspaceId, agentId, {
          subscriptions: [],
          eventSubscriptions: [],
          delegationGroups: [],
          agentStatuses: {},
          waitingState: 'idle',
        }),
      );
      const projects = [
        'intent-hq/intentd',
        'Team/Sub/App',
        'intent-hq/cloudlands-fe',
        'intent-hq/intent',
        'other/project',
        'intent-hq/intentd',
        'intent-hq/cloudlands-fe',
      ];
      const monitors: ReviewMonitorRow[] = Array.from({ length: pillCount }, (_, index) => {
        const repo = projects[index];
        const prNumber = 2534 + index;
        return {
          ...monitor(),
          monitorId: `preview-pr-monitor-${index}`,
          repo,
          prNumber,
          title:
            index === 1
              ? 'Keep the review attached to its original project'
              : `Review conversation update ${index + 1}`,
          hasPendingChanges: index === 1,
          pendingChanges: index === 1 ? ['new commits pushed'] : [],
          url:
            index === 1
              ? `https://forge.example/gitlab/${repo}/-/merge_requests/${prNumber}`
              : `https://github.com/${repo}/pull/${prNumber}`,
          ...(index === 1
            ? {
                resource: {
                  repository: {
                    provider: 'gitlab' as const,
                    instanceBaseUrl: 'https://forge.example/gitlab',
                    projectPath: repo,
                  },
                  kind: 'merge-request' as const,
                  number: prNumber,
                },
                monitorAvailability: { state: 'available' as const },
              }
            : {}),
        };
      });
      store.dispatch(prMonitorsUpdated(workspaceId, monitors));
    } else {
      store.dispatch(prMonitorsUpdated(workspaceId, [monitor()]));
    }
    return () => store.dispatch(prMonitorsUpdated(workspaceId, []));
  });
</script>

<div
  class="w-full bg-background text-foreground {pillCount > 0 ? 'max-w-xl' : ''}"
  data-testid="pr-monitors-preview"
>
  {#if details}
    <Popover.Root open staticPosition>
      <Popover.Content
        class="max-h-none w-96 max-w-full overflow-y-auto rounded-(--panel-shell-radius) [--panel-shell-radius:calc(var(--radius-large)*1.5)] p-0"
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <PrWatchDetails
          title={longTitle
            ? 'Separate personal email preferences from workspace alerting while preserving existing subscription and unsubscribe links across every supported delivery schedule'
            : 'Separate personal email preferences from workspace alerting'}
          reference={mergeRequest ? 'Team/Sub/App !1162' : 'tracecomputing/trace #1162'}
          {mergeRequest}
          readiness={unavailable
            ? m.chat_monitoredPrs_status_restricted()
            : m.chat_monitoredPrs_status_blocked({
                reason: m.chat_monitoredPrs_blocker_checksPending(),
              })}
          checks={unavailable
            ? m.chat_monitoredPrs_hover_checksUnknown_label()
            : m.chat_monitoredPrs_hover_checksPending_label({ pending: '17', total: '37' })}
          approvals={unavailable
            ? m.chat_monitoredPrs_hover_approvalsUnknown_label()
            : m.chat_monitoredPrs_hover_approvalsRequired_label({ have: '0', needed: '1' })}
          updated={m.chat_prWatchDetails_updated_label({
            time: formatRelativeTime(new Date(catalogNow() - 120_000)),
          })}
          pendingCount={unavailable ? 0 : 2}
          canManage
          actionsDisabled={unavailable}
          canNavigate={!unavailable}
          onOpenInApp={() => {}}
          onOpenExternal={() => {}}
          onCheck={() => {}}
          onStop={() => {}}
        />
      </Popover.Content>
    </Popover.Root>
  {:else if pillCount > 0}
    <EventSubscriptionsCard
      {workspaceId}
      {agentId}
      isActive={false}
      condensed
      tray
      suppressTopGap
    />
  {:else}
    <EventSubscriptionsCard
      {workspaceId}
      {agentId}
      isolatedPreview={{ count: 1, initiallyExpanded: true }}
      suppressTopGap
    >
      {#snippet previewContent()}<MonitoredPrsRow {workspaceId} {agentId} />{/snippet}
    </EventSubscriptionsCard>
  {/if}
</div>
