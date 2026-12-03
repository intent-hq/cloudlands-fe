<script lang="ts">
  import { onDestroy } from 'svelte';
  import EventSubscriptionsCard from '../EventSubscriptionsCard.svelte';
  import { store } from '$store/renderer/store';
  import { startRootStoreLifecycle } from '$store/renderer/root-store-lifecycle';
  import { backgroundHooksUpdated } from '$store/renderer/slices/background-hooks/background-hooks-slice';
  import { prMonitorsUpdated } from '$store/renderer/slices/pr-monitor/pr-monitor-slice';
  import { scriptMonitorsUpdated } from '$store/renderer/slices/script-monitor/script-monitor-slice';
  import { setSubscriptionSnapshot } from '$store/renderer/slices/agent-subscription-ui/agent-subscription-ui-slice';
  import type { BackgroundHook } from '$features/hooks/background-hooks-service';
  import type { AgentMessage } from '$shared/types';

  let {
    tray = true,
    queued = false,
    history = queued,
    attention = false,
    hasWatch = true,
    manyWatches = false,
    theme,
  }: {
    tray?: boolean;
    queued?: boolean;
    history?: boolean;
    attention?: boolean;
    hasWatch?: boolean;
    manyWatches?: boolean;
    theme?: 'light' | 'dark';
  } = $props();
  $effect(() => {
    if (!theme) return;
    const root = document.documentElement;
    const wasDark = root.classList.contains('dark');
    const wasLight = root.classList.contains('light');
    root.classList.toggle('dark', theme === 'dark');
    root.classList.toggle('light', theme === 'light');
    return () => {
      root.classList.toggle('dark', wasDark);
      root.classList.toggle('light', wasLight);
    };
  });
  let attentionCleared = $state(false);
  let queueCleared = $state(false);
  let historyCleared = $state(false);
  let lastManaged = $state('');
  const notice = (id: string, text: string): AgentMessage => ({
    id,
    role: 'user',
    timestamp: '2026-11-06T12:00:00Z',
    contentBlocks: [{ type: 'text', text: `[SYSTEM NOTICE] ${text}` }],
  });
  const queuedMessages = [notice('release-result', 'Queued release result')];
  const historyMessages = [notice('release-result', 'Previous release result')];
  const workspaceId = 'watching-tray-test';
  const agentId = 'watching-agent';
  const dispose = startRootStoreLifecycle(store, { startSagas: () => [] });
  onDestroy(dispose);
  // The fixture represents an authoritative empty snapshot for the other
  // channels; a channel still loading must retain its recovery controls.
  store.dispatch(prMonitorsUpdated(workspaceId, []));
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
  const hook = (hookId: string, name: string, state: BackgroundHook['state']): BackgroundHook => ({
    hookId,
    name,
    state,
    workspaceId,
    agentId,
    createdAt: '2026-11-06T12:00:00Z',
    delayMs: 600_000,
    runCount: 0,
  });
  function publish(settled = false) {
    const active = manyWatches && !settled && hasWatch;
    store.dispatch(
      prMonitorsUpdated(
        workspaceId,
        active
          ? [1, 2, 3].map((index) => ({
              monitorId: `pr-watch-${index}`,
              workspaceId,
              agentId: index === 3 ? 'other-agent' : agentId,
              repo: 'intent-hq/intent',
              prNumber: 230 + index,
              state: 'active' as const,
              pendingChanges: [],
              hasPendingChanges: false,
              createdAt: '2026-11-06T12:00:00Z',
              updatedAt: '2026-11-06T12:00:00Z',
              origin: { backendId: 'tray-backend', sessionId: 'tray-session', workspaceId },
            }))
          : [],
      ),
    );
    const monitors = active
      ? [1, 2, 3].map((index) => ({
          monitorId: `script-watch-${index}`,
          workspaceId,
          agentId: index === 3 ? 'other-agent' : agentId,
          scriptId: `script-${index}`,
          runId: `run-${index}`,
          scriptName: `Verify release ${index}`,
          mode: 'command' as const,
          state: 'active' as const,
          createdAt: '2026-11-06T12:00:00Z',
          expiresAt: '2027-01-01T00:00:00Z',
        }))
      : [];
    store.dispatch(
      scriptMonitorsUpdated(workspaceId, {
        monitors,
        scripts: [],
        details: Object.fromEntries(monitors.map((row) => [row.monitorId, null])),
        status: 'ready',
      }),
    );
    store.dispatch(
      backgroundHooksUpdated(workspaceId, [
        hook(
          'release',
          'Check release readiness',
          settled || !hasWatch ? 'dispatched' : 'scheduled',
        ),
        ...(manyWatches && !settled && hasWatch
          ? [
              hook('hook-build', 'Watch the build result', 'scheduled'),
              hook('hook-review', 'Watch review feedback', 'running'),
            ]
          : []),
        hook('expired', 'Expired timer', 'expired'),
        { ...hook('other', 'Another conversation', 'scheduled'), agentId: 'other-agent' },
      ]),
    );
  }
  publish();
</script>

<div class="flex min-h-[34rem] w-full max-w-xl flex-col justify-end p-4">
  <EventSubscriptionsCard
    {workspaceId}
    {agentId}
    {tray}
    condensed
    suppressTopGap
    isActive={false}
    pendingCount={queued && !queueCleared ? 1 : 0}
    historyCount={history && !historyCleared ? 1 : 0}
    attention={attention && !attentionCleared}
    pendingMessages={queued && !queueCleared ? queuedMessages : []}
    historyMessages={history && !historyCleared ? historyMessages : []}
  >
    {#snippet pendingContent()}
      <p>Queued release result</p>
      <button type="button" onclick={() => (lastManaged = 'queued')}>Manage queued input</button>
    {/snippet}
    {#snippet historyContent()}
      <p>Previous release result</p>
      <button type="button" onclick={() => (lastManaged = 'history')}>Review previous event</button>
    {/snippet}
  </EventSubscriptionsCard>
  <textarea aria-label="Message draft"></textarea>
  <button type="button" onclick={() => publish(true)}>Fire watch</button>
  <button type="button" onclick={() => (attentionCleared = true)}>Clear attention</button>
  <button type="button" onclick={() => (queueCleared = true)}>Clear queued input</button>
  <button type="button" onclick={() => (historyCleared = true)}>Clear history</button>
  <output data-testid="tray-managed-action">{lastManaged}</output>
</div>
