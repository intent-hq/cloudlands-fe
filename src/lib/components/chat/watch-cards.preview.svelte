<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';
  type Props = {
    kind: 'attention' | 'queued' | 'history' | 'hooks' | 'scripts' | 'agents' | 'workers' | 'pr';
    edge?: boolean;
  };
  export const preview = definePreview<Props>({
    id: 'watch-cards',
    title: 'Watch detail cards',
    defaultState: 'history',
    states: {
      attention: { props: { kind: 'attention' } },
      queued: { props: { kind: 'queued' } },
      history: { props: { kind: 'history' } },
      hooks: { props: { kind: 'hooks' } },
      scripts: { props: { kind: 'scripts' } },
      agents: { props: { kind: 'agents' } },
      workers: { props: { kind: 'workers' } },
      pr: { props: { kind: 'pr' } },
      'pr-long': { props: { kind: 'pr', edge: true } },
      'agents-many': { props: { kind: 'agents', edge: true } },
      'history-long': { props: { kind: 'history', edge: true } },
      'hooks-error': { props: { kind: 'hooks', edge: true } },
      'scripts-loading': { props: { kind: 'scripts', edge: true } },
      'workers-error': { props: { kind: 'workers', edge: true } },
    },
    captureReadiness: { selector: '[data-testid="watch-details-card"]' },
  });
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import { provideStaticOverlay } from '$lib/contexts/static-overlay-context.svelte';
  import { catalogNow } from '$lib/component-catalog/catalog-clock';
  import { store } from '$store/renderer/store';
  import { backgroundHooksUpdated } from '$store/renderer/slices/background-hooks/background-hooks-slice';
  import { scriptMonitorsUpdated } from '$store/renderer/slices/script-monitor/script-monitor-slice';
  import { agentWorkersUpdated } from '$store/renderer/slices/agent-workers/agent-workers-slice';
  import { m } from '$shared/paraglide/messages.js';
  import AgentAvatarStack from '$features/agent/components/agent-avatar/AgentAvatarStack.svelte';
  import type { AgentMessage } from '$shared/types';
  import WatchPill from './WatchPill.svelte';
  import WatchDetailsCard from './WatchDetailsCard.svelte';
  import AutomaticEventDetail from './AutomaticEventDetail.svelte';
  import BackgroundHooksRow from './BackgroundHooksRow.svelte';
  import MonitoredScriptsRow from './MonitoredScriptsRow.svelte';
  import AgentSubscriptions from './AgentSubscriptions.svelte';
  import AgentWorkersRow from './AgentWorkersRow.svelte';
  import PrPreview from './pr-monitors.preview.svelte';
  let { kind, edge = false }: Props = $props();
  provideStaticOverlay(() => true);
  const previewAgents = $derived(
    Array.from({ length: edge ? 8 : 1 }, (_, index) => ({
      id: `reviewer-${index}`,
      name: [
        'Review changes',
        'Check accessibility',
        'Inspect keyboard navigation',
        'Review release notes',
        'Review long subscription names and narrow layouts',
        'Check background hooks',
        'Check scripts',
        'Review integration',
      ][index],
    })),
  );
  const workspaceId = 'watch-cards-preview';
  const agentId = 'watch-cards-agent';
  const timestamp = new Date(catalogNow()).toISOString();
  const expiresAt = new Date(catalogNow() + 600_000).toISOString();
  const monitor = {
    monitorId: 'preview-script',
    workspaceId,
    agentId,
    scriptId: 'build',
    runId: 'build-run',
    scriptName: 'Build application',
    mode: 'command' as const,
    createdAt: timestamp,
    expiresAt,
    state: 'active' as const,
  };
  const archiveMessage: AgentMessage = {
    id: 'archive-notice',
    role: 'user',
    timestamp,
    contentBlocks: [
      {
        type: 'text',
        text: `[SYSTEM NOTICE] This workspace was archived and has since been unarchived. While it was archived, these background watches were cancelled and were NOT resumed: PR monitor intent-hq/cloudlands-fe #1162, PR monitor ${edge ? 'a-team-with-a-long-name/application-with-a-long-name #1207' : 'intent-hq/intentd #1207'}. If a condition still matters, re-arm it: ws.pr.monitor re-registers a PR.`,
      },
    ],
  };
  const label = $derived(
    kind === 'attention'
      ? m.chat_eventSubscriptions_needsAttention_label()
      : kind === 'queued'
        ? m.chat_failureRecovery_queued_label()
        : kind === 'agents'
          ? edge
            ? m.chat_agentSubscriptions_waitingForAgents_many({ count: '8' })
            : m.chat_agentSubscriptions_waitingForAgents_one({ count: '1' })
          : kind === 'workers'
            ? m.chat_agentWorkers_heading_label()
            : m.chat_watchDetails_history_label(),
  );
  onMount(() => {
    store.dispatch(
      backgroundHooksUpdated(workspaceId, [
        {
          hookId: 'preview-hook',
          workspaceId,
          agentId,
          name: 'Wait for release',
          state: 'scheduled',
          createdAt: timestamp,
          expiresAt,
          nextRunAt: expiresAt,
          runCount: 3,
          delayMs: 60_000,
          ...(edge
            ? {
                lastError:
                  'The release service could not be reached. The next scheduled check will try again.',
              }
            : {}),
        },
      ]),
    );
    store.dispatch(
      scriptMonitorsUpdated(workspaceId, {
        status: 'ready',
        monitors: [monitor],
        scripts: [
          {
            id: 'build',
            workspaceId,
            name: 'Build application',
            command: 'pnpm build',
            source: 'user',
            mode: 'command',
            createdAt: timestamp,
            runtime: { status: 'running', runId: 'build-run', restartCount: 0 },
          },
        ],
        ...(edge ? {} : { details: { 'preview-script': monitor } }),
      }),
    );
    store.dispatch(
      agentWorkersUpdated(
        workspaceId,
        agentId,
        edge
          ? { status: 'failed' }
          : {
              status: 'ready',
              receivedAt: catalogNow(),
              snapshot: {
                workspaceId,
                agentId,
                provider: 'claude',
                acpSessionId: null,
                connectionGeneration: null,
                support: { status: 'supported' },
                continuity: 'continuous',
                asOf: catalogNow(),
                truncated: false,
                workers: [
                  {
                    identity: {
                      workspaceId,
                      agentId,
                      provider: 'claude',
                      acpSessionId: 'session',
                      connectionGeneration: '1',
                      asyncTaskId: 'worker',
                    },
                    name: 'Build application',
                    taskType: 'shell',
                    canStop: true,
                    firstObservedAt: catalogNow() - 60_000,
                    observedAt: catalogNow(),
                    providerState: 'running',
                    source: 'provider',
                    cause: 'unavailable',
                    exitEvidence: { kind: 'unknown' },
                    status: 'running',
                  },
                ],
              },
            },
      ),
    );
  });
  function openCard(node: HTMLElement) {
    const observer = new MutationObserver(open);
    function open() {
      const button = node.querySelector<HTMLButtonElement>('[data-testid="watch-pill"]');
      if (button) {
        observer.disconnect();
        if (button.dataset.state !== 'open') button.click();
      }
    }
    observer.observe(node, { childList: true, subtree: true });
    open();
    return { destroy: () => observer.disconnect() };
  }
</script>

<div class="w-full min-w-0 bg-background p-4 text-foreground" use:openCard>
  {#if kind === 'pr'}<PrPreview details longTitle={edge} />
  {:else if kind === 'hooks'}<BackgroundHooksRow
      {workspaceId}
      {agentId}
      isActive={false}
      pills
      embedded
    />
  {:else if kind === 'scripts'}<MonitoredScriptsRow {workspaceId} {agentId} pills />
  {:else}
    <WatchPill {label} open attention={kind === 'attention'}>
      {#snippet leading()}{#if kind === 'agents'}<AgentAvatarStack
            items={previewAgents.map((agent) => ({
              key: agent.id,
              agentId: agent.id,
              state: 'idle' as const,
            }))}
            maxVisible={3}
            variant="compact"
          />{/if}{/snippet}
      {#snippet children()}
        <WatchDetailsCard
          title={kind === 'queued'
            ? m.chat_watchDetails_queued_description()
            : kind === 'attention'
              ? m.chat_watchDetails_notice_label()
              : label}
          subtitle={kind === 'queued'
            ? m.chat_failureRecovery_queued_label()
            : kind === 'attention'
              ? m.chat_eventSubscriptions_needsAttention_label()
              : undefined}
        >
          {#if kind === 'agents'}<AgentSubscriptions
              {workspaceId}
              {agentId}
              embedded
              plainList
              isActive={false}
              visible
              count={previewAgents.length}
              isolatedPreview={{
                agents: previewAgents,
                initiallyExpanded: true,
              }}
            />
          {:else if kind === 'workers'}<AgentWorkersRow {workspaceId} {agentId} showLoadFailure />
          {:else}<AutomaticEventDetail message={archiveMessage} />{/if}
        </WatchDetailsCard>
      {/snippet}
    </WatchPill>
  {/if}
</div>
