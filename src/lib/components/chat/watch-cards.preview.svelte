<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';
  type Props = {
    kind: 'attention' | 'queued' | 'history' | 'hooks' | 'scripts' | 'agents' | 'workers' | 'pr';
    edge?: boolean;
    messageKind?: 'script' | 'hook' | 'agent' | 'pr';
  };
  export const preview = definePreview<Props>({
    id: 'watch-cards',
    title: 'Watch detail cards',
    defaultState: 'history',
    states: {
      attention: { props: { kind: 'attention' } },
      queued: { props: { kind: 'queued' } },
      'queued-script': { props: { kind: 'queued', messageKind: 'script' } },
      'queued-hook': { props: { kind: 'queued', messageKind: 'hook' } },
      'queued-agent': { props: { kind: 'queued', messageKind: 'agent' } },
      'queued-pr': { props: { kind: 'queued', messageKind: 'pr' } },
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
  import AutomaticInputDetails from './AutomaticInputDetails.svelte';
  import { automaticInputRow } from './automatic-input-row';
  import BackgroundHooksRow from './BackgroundHooksRow.svelte';
  import MonitoredScriptsRow from './MonitoredScriptsRow.svelte';
  import AgentSubscriptions from './AgentSubscriptions.svelte';
  import AgentWorkersRow from './AgentWorkersRow.svelte';
  import PrPreview from './pr-monitors.preview.svelte';
  let { kind, edge = false, messageKind }: Props = $props();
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
  const popupMessage: AgentMessage = $derived.by(() => {
    const base = { id: 'queued-detail-preview', role: 'user' as const, timestamp };
    if (messageKind === 'agent')
      return {
        ...base,
        metadata: {
          type: 'agent_message',
          fromAgentId: 'reviewer',
          fromAgentName: 'Conversation design lead',
        },
        contentBlocks: [
          {
            type: 'text',
            text: [
              '[MESSAGE FROM AGENT Conversation design lead (reviewer)]',
              '',
              '### Review ready',
              '',
              'All source details remain available. This example is part of the authored handoff:',
              '',
              '```javascript',
              'await ws.note.read("spec");',
              '```',
            ].join('\n'),
          },
        ],
      };
    if (messageKind === 'hook')
      return {
        ...base,
        metadata: {
          type: 'hook_wake',
          hookId: 'release-hook',
          hookName: 'Wait for the release',
          reason: 'dispatched',
          hookStillActive: true,
        },
        contentBlocks: [
          {
            type: 'text',
            text: '[Background hook "Wait for the release"] Inspect ws.hook.get("release-hook"). Result: {"dispatch":true}.',
          },
        ],
      };
    if (messageKind === 'pr')
      return {
        ...base,
        metadata: { type: 'pr_monitor_wake', repo: 'intent-hq/intent', prNumber: 1207 },
        contentBlocks: [
          {
            type: 'text',
            text: '[PR monitor intent-hq/intent#1207] Read ws.pr.snapshot(1207). Result: {"transport":"review-envelope"}.',
          },
        ],
      };
    return {
      ...base,
      metadata: {
        type: 'script_monitor_wake',
        source: 'system',
        scriptId: 'build',
        scriptName: 'Check update heading controls',
        workspaceId,
        monitorId: 'build-monitor',
        runId: 'build-run',
        reason: 'finished',
        result: { outcome: 'succeeded', exitCode: 0, stoppedAt: timestamp },
      },
      contentBlocks: [
        {
          type: 'text',
          text: 'Script Check update heading controls (build) run build-run: finished. Monitoring ended. Read available output with ws.script.output("build"), verifying status.runId before and after the read against this run. Missing or changed identity means this run’s output is unavailable. Only an accepted monitor on an active run justifies waiting again. Result: {"outcome":"succeeded","exitCode":0}.',
        },
      ],
    };
  });
  const label = $derived(
    kind === 'attention'
      ? m.chat_eventSubscriptions_needsAttention_label()
      : kind === 'queued'
        ? m.chat_watchTray_updates_label()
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
  {#if messageKind}
    <WatchPill label={automaticInputRow(popupMessage).title} watchId="queued-detail-preview">
      {#snippet children()}
        <AutomaticInputDetails message={popupMessage} />
      {/snippet}
    </WatchPill>
  {:else if kind === 'pr'}<PrPreview details longTitle={edge} />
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
            ? m.chat_watchTray_updates_label()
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
