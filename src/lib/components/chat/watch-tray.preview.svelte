<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';
  type Category =
    | 'prs'
    | 'hooks'
    | 'scripts'
    | 'agents'
    | 'questions'
    | 'proposals'
    | 'queued'
    | 'history';
  type Props = {
    open?: Category;
    manyAgents?: boolean;
    attention?: boolean;
    only?: Category;
    /** Only these categories, like a live chat watching one hook and many agents. */
    pair?: boolean;
    /** Pending proposals lead the tray. */
    withProposals?: boolean;
    /** Pending questions lead the tray, ahead of proposals. */
    withQuestions?: boolean;
  };
  export const preview = definePreview<Props>({
    id: 'watch-tray',
    title: 'Composer watch tray',
    defaultState: 'closed',
    states: {
      closed: { props: {} },
      prs: { props: { open: 'prs' } },
      hooks: { props: { open: 'hooks' } },
      scripts: { props: { open: 'scripts' } },
      agents: { props: { open: 'agents' } },
      queued: { props: { open: 'queued' } },
      events: { props: { open: 'history' } },
      proposals: { props: { open: 'proposals', withProposals: true } },
      'proposals-closed': { props: { withProposals: true } },
      questions: { props: { open: 'questions', withQuestions: true, withProposals: true } },
      'questions-closed': { props: { withQuestions: true, withProposals: true } },
      'agents-many': { props: { open: 'agents', manyAgents: true } },
      attention: { props: { open: 'prs', attention: true } },
      'attention-closed': { props: { attention: true } },
      single: { props: { only: 'hooks', open: 'hooks' } },
      'one-hook-many-agents': { props: { pair: true, manyAgents: true, open: 'hooks' } },
      'many-agents-pair': { props: { pair: true, manyAgents: true, open: 'agents' } },
      'single-closed': { props: { only: 'hooks' } },
    },
    captureReadiness: { selector: '[data-testid="watch-tray"]' },
  });
</script>

<script lang="ts">
  import { store } from '$store/renderer/store';
  import { catalogNow } from '$lib/component-catalog/catalog-clock';
  import { backgroundHooksUpdated } from '$store/renderer/slices/background-hooks/background-hooks-slice';
  import { prMonitorsUpdated } from '$store/renderer/slices/pr-monitor/pr-monitor-slice';
  import { scriptMonitorsUpdated } from '$store/renderer/slices/script-monitor/script-monitor-slice';
  import { agentWorkersUpdated } from '$store/renderer/slices/agent-workers/agent-workers-slice';
  import { setSubscriptionSnapshot } from '$store/renderer/slices/agent-subscription-ui/agent-subscription-ui-slice';
  import { bulkUpsertSessions } from '$store/renderer/slices/agent-session/agent-session-slice';
  import type { AgentSession } from '$shared/types';
  import type { PrMonitorRow } from '$features/pr-monitor/pr-monitor-service';
  import type { AgentMessage } from '$shared/types';
  import EventSubscriptionsCard from './EventSubscriptionsCard.svelte';
  import ScrollToBottomButton from './ScrollToBottomButton.svelte';

  let {
    open,
    manyAgents = false,
    attention = false,
    only,
    pair = false,
    withProposals = false,
    withQuestions = false,
  }: Props = $props();

  const has = (category: Category) =>
    pair ? category === 'hooks' || category === 'agents' : !only || only === category;
  const workspaceId = $derived(
    `watch-tray-preview-${open ?? 'closed'}-${manyAgents}-${attention}-${only ?? 'all'}-${pair}`,
  );
  const agentId = 'watch-tray-preview-agent';
  const timestamp = new Date(catalogNow()).toISOString();
  const later = (ms: number) => new Date(catalogNow() + ms).toISOString();

  function pr(index: number, title: string, snapshot: Partial<PrMonitorRow['lastSnapshot']>) {
    return {
      monitorId: `tray-pr-${index}`,
      workspaceId,
      agentId,
      repo: 'intent-hq/cloudlands-fe',
      prNumber: 4610 + index,
      state: 'active' as const,
      pendingChanges: [],
      hasPendingChanges: false,
      createdAt: timestamp,
      updatedAt: timestamp,
      title,
      url: `https://github.com/intent-hq/cloudlands-fe/pull/${4610 + index}`,
      lastSnapshot: {
        state: 'open',
        isDraft: false,
        hasConflicts: false,
        isBehind: false,
        mergeable: true,
        rulesKnown: true,
        isInMergeQueue: false,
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
        ...snapshot,
      },
    } as PrMonitorRow;
  }

  const agentNames = [
    'Review changes',
    'Check accessibility in both themes and narrow layouts',
    'Inspect keyboard navigation',
    'Review release notes',
    'Check background hooks',
    'Verify scripts',
    'Review integration',
    'Audit motion',
  ];

  $effect(() => {
    const ws = workspaceId;
    const checks = {
      total: 12,
      passed: 9,
      failed: 0,
      pending: 3,
      failingRequired: 0,
      pendingRequired: 3,
      requiredKnown: true,
    };
    store.dispatch(
      prMonitorsUpdated(
        ws,
        has('prs')
          ? [
              pr(
                1,
                'Keep the composer draft when switching agents',
                attention
                  ? { checks: { ...checks, pending: 0, failed: 2, failingRequired: 2 } }
                  : { checks },
              ),
              pr(2, 'Fold four or more updates into a notification stack', {
                isInMergeQueue: true,
              }),
              pr(3, 'Build the category watch tray', {}),
            ]
          : [],
      ),
    );
    store.dispatch(
      backgroundHooksUpdated(
        ws,
        has('hooks')
          ? [
              {
                hookId: 'tray-hook-release',
                workspaceId: ws,
                agentId,
                name: 'Wait for the release build',
                state: 'scheduled',
                createdAt: timestamp,
                expiresAt: later(3_600_000),
                nextRunAt: later(240_000),
                runCount: 3,
                delayMs: 300_000,
              },
              ...(pair
                ? []
                : [
                    {
                      hookId: 'tray-hook-review',
                      workspaceId: ws,
                      agentId,
                      name: 'Watch review feedback',
                      state: 'running' as const,
                      createdAt: timestamp,
                      runCount: 8,
                      delayMs: 600_000,
                    },
                  ]),
            ]
          : [],
      ),
    );
    const monitor = {
      monitorId: 'tray-script',
      workspaceId: ws,
      agentId,
      scriptId: 'build',
      runId: 'build-run',
      scriptName: 'pnpm run build',
      mode: 'command' as const,
      createdAt: timestamp,
      expiresAt: later(600_000),
      state: 'active' as const,
    };
    store.dispatch(
      scriptMonitorsUpdated(ws, {
        status: 'ready',
        monitors: has('scripts') ? [monitor] : [],
        scripts: [],
      }),
    );
    const agents = has('agents') ? agentNames.slice(0, manyAgents ? 8 : 2) : [];
    store.dispatch(
      bulkUpsertSessions(
        agents.map(
          (name, index) =>
            ({
              id: `tray-agent-${index}`,
              workspaceId: ws,
              name,
              status: index % 3 === 1 ? 'idle' : 'responding',
              isActive: index % 3 !== 1,
              messages: [],
              createdAt: timestamp,
              updatedAt: timestamp,
            }) as unknown as AgentSession,
        ),
        { preserveExplicitRuntimeFlags: false },
      ),
    );
    store.dispatch(
      setSubscriptionSnapshot(ws, agentId, {
        subscriptions: agents.map((_, index) => ({
          id: `tray-subscription-${index}`,
          agentId,
          eventTypes: ['agent:idle'],
          actorIds: [`tray-agent-${index}`],
          createdAt: later(index * 1000),
          description: 'Watch completion',
        })),
        eventSubscriptions: [],
        delegationGroups: [],
        agentStatuses: Object.fromEntries(
          agents.map((_, index) => [`tray-agent-${index}`, 'responding']),
        ),
        waitingState: agents.length > 0 ? 'waiting' : 'idle',
      }),
    );
    store.dispatch(
      agentWorkersUpdated(ws, agentId, {
        status: 'ready',
        receivedAt: catalogNow(),
        snapshot: {
          workspaceId: ws,
          agentId,
          provider: 'claude',
          acpSessionId: null,
          connectionGeneration: null,
          support: { status: 'supported' },
          continuity: 'continuous',
          asOf: catalogNow(),
          truncated: false,
          workers: has('agents')
            ? [
                {
                  identity: {
                    workspaceId: ws,
                    agentId,
                    provider: 'claude',
                    acpSessionId: 'session',
                    connectionGeneration: '1',
                    asyncTaskId: 'tray-worker',
                  },
                  name: 'pnpm test:ct',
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
              ]
            : [],
        },
      }),
    );
  });

  const queuedMessages: AgentMessage[] = [
    {
      id: 'tray-queued-agent',
      role: 'user',
      timestamp: new Date(catalogNow() - 120_000).toISOString(),
      contentBlocks: [
        {
          type: 'text',
          text: '[WORKSPACE EVENTS] Child agent "T4 Multiplayer and view tools (milestone two, shared cursors and presence)" (agent-4a1b2c3d) reported.\nThe presence layer is ready for review.',
        },
      ],
    },
    {
      id: 'tray-queued-notice',
      role: 'user',
      timestamp: new Date(catalogNow() - 30_000).toISOString(),
      contentBlocks: [
        {
          type: 'text',
          text: '[SYSTEM NOTICE] The release build finished. The deploy job is waiting for approval.',
        },
      ],
    },
  ];
  const historyMessages: AgentMessage[] = [
    {
      id: 'tray-history',
      role: 'user',
      timestamp: new Date(catalogNow() - 600_000).toISOString(),
      contentBlocks: [
        { type: 'text', text: '[SYSTEM NOTICE] Review feedback arrived on the watch tray change.' },
      ],
    },
  ];

  const proposals = [
    { key: 'tray-proposal-lint', title: 'Lint intent links' },
    { key: 'tray-proposal-docs', title: 'Update the assistant app guide for the watch tray' },
  ];

  const questions = [
    { key: 'tray-question-scope', title: 'Which checks should run before the release?' },
    {
      key: 'tray-question-rollout',
      title:
        'Should the watch tray change roll out to every workspace at once, or start with the workspaces that already use the condensed conversation?',
    },
    { key: 'tray-question-owner', title: 'Who reviews the release notes?' },
  ];

  function openCategory(node: HTMLElement, category: Category | undefined) {
    if (!category) return;
    const observer = new MutationObserver(tryOpen);
    function tryOpen() {
      const button = node.querySelector<HTMLButtonElement>(
        `[data-testid="watch-tray-category"][data-watch-category="${category}"]`,
      );
      if (!button) return;
      observer.disconnect();
      if (button.getAttribute('aria-expanded') !== 'true') button.click();
    }
    observer.observe(node, { childList: true, subtree: true });
    tryOpen();
    return { destroy: () => observer.disconnect() };
  }
</script>

<div
  class="watch-tray-dock flex min-h-120 w-full min-w-0 flex-col justify-end bg-background p-4 text-foreground"
>
  {#key workspaceId}
    <div use:openCategory={open}>
      <EventSubscriptionsCard
        {workspaceId}
        {agentId}
        isActive={false}
        condensed
        tray
        suppressTopGap
        pendingCount={has('queued') ? queuedMessages.length : 0}
        pendingMessages={has('queued') ? queuedMessages : []}
        historyCount={has('history') ? historyMessages.length : 0}
        historyMessages={has('history') ? historyMessages : []}
        {attention}
        proposals={withProposals ? proposals : []}
        questions={withQuestions ? questions : []}
      />
    </div>
  {/key}
  <div class="relative">
    <!-- Like ChatPanel, the jump button steps aside while the tray is joined. -->
    <div class="jump-slot pointer-events-auto absolute bottom-full right-0 z-20 mb-3">
      <ScrollToBottomButton floating compact onclick={() => {}} />
    </div>
    <div
      class="rich-input-container h-24 rounded-(--radius-large) border border-border bg-surface-2"
    ></div>
  </div>
</div>

<style>
  .jump-slot {
    transition: opacity var(--spring-fast-exit) var(--spring-fast-ease) var(--spring-slow);
  }

  .watch-tray-dock:has(:global([data-testid='watch-tray'][data-widened='true'])) .jump-slot {
    opacity: 0;
    pointer-events: none;
    transition-delay: 0s;
  }
</style>
