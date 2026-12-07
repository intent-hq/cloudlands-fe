<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';
  import { setupPreviewProviders } from '$lib/components/settings/provider-selector.preview';
  import { setDelegatedCounts } from '$store/renderer/slices/workspace-agents/workspace-agents-slice';
  import { store } from '$store/renderer/store';

  const workspaceId = 'preview-resume-cost';
  const agentId = 'preview-resume-cost-agent';

  /** Providers for the model picker, and the delegated counts behind "children still running". */
  function handOffSetup(childrenRunning: boolean) {
    return () => {
      const restoreProviders = setupPreviewProviders();
      store.dispatch(
        setDelegatedCounts(
          workspaceId,
          childrenRunning
            ? { running: 1, byParent: { [agentId]: { running: 1, total: 2 } } }
            : null,
        ),
      );
      return () => {
        store.dispatch(setDelegatedCounts(workspaceId, null));
        restoreProviders();
      };
    };
  }

  interface Props {
    static?: boolean;
    view?: 'prompt' | 'hand-off' | 'composer' | 'composer-popover';
    canCompact?: boolean;
    canHandOff?: boolean;
  }

  export const preview = definePreview<Props>({
    id: 'resume-cost',
    title: 'Resume cost',
    defaultState: 'prompt',
    states: {
      prompt: { props: { static: true, view: 'prompt' } },
      'prompt-not-compactable': { props: { static: true, view: 'prompt', canCompact: false } },
      'prompt-delegated': { props: { static: true, view: 'prompt', canHandOff: false } },
      'hand-off': { props: { static: true, view: 'hand-off' }, setup: handOffSetup(false) },
      'hand-off-children-running': {
        props: { static: true, view: 'hand-off' },
        setup: handOffSetup(true),
      },
      composer: { props: { view: 'composer' } },
      'composer-popover': { props: { static: true, view: 'composer-popover' } },
    },
  });
</script>

<script lang="ts">
  import type { AgentSession } from '$shared/types/agent-session';
  import ContextUsageIndicator from './components/ContextUsageIndicator.svelte';
  import HandOffAgentModal from './components/HandOffAgentModal.svelte';
  import ResumeCostPrompt from './components/ResumeCostPrompt.svelte';
  import { buildHandOffKickoff } from './utils/hand-off';

  let {
    static: staticPosition = false,
    view = 'prompt',
    canCompact = true,
    canHandOff = true,
  }: Props = $props();

  const NOW = Date.parse('2026-12-06T12:00:00Z');
  const agent = {
    id: agentId,
    name: 'Backend Dev',
    workspaceId,
    provider: 'codex',
    model: 'gpt-5.5',
    reasoningEffort: 'high',
  } as AgentSession;

  // i18n-ignore (sample agent-facing kickoff fixture)
  const kickoff = buildHandOffKickoff({
    agentId: agent.id,
    agentName: agent.name,
    userMessages: [
      'Fix the flaky login test and open a PR.',
      'Also cover the expired-session path.',
    ],
    lastResponse: 'Opened PR #412 with the fix and a regression test. Waiting for CI.',
    taskNoteId: 'task-login-flake',
    prMonitors: [{ repo: 'acme/app', prNumber: 412, title: 'Fix flaky login test' }],
    hooks: [{ name: 'Wait for CI', nextRunAt: '2026-12-06T12:10:00Z' }],
  });

  const usage = (minutesAgo: number, expiredMinutesAgo: number, used: number) => ({
    used,
    size: 1_000_000,
    updatedAt: new Date(NOW - minutesAgo * 60_000).toISOString(),
    cacheExpiresAt: new Date(NOW - expiredMinutesAgo * 60_000).toISOString(),
  });
</script>

{#if view === 'prompt'}
  <ResumeCostPrompt
    open
    static={staticPosition}
    agentName={agent.name}
    info={{
      agentId: agent.id,
      usedTokens: 352_000,
      sizeTokens: 1_000_000,
      idleMs: 3 * 60 * 60 * 1000,
      canCompact,
      canHandOff,
    }}
    onChoice={() => {}}
  />
{:else if view === 'hand-off'}
  <HandOffAgentModal
    open
    static={staticPosition}
    {workspaceId}
    {agent}
    {kickoff}
    draft="Pick up where you left off and finish the PR."
  />
{:else if view === 'composer-popover'}
  <div class="flex w-full flex-col items-end gap-4 bg-background p-6 text-foreground">
    <ContextUsageIndicator
      usage={usage(180, 120, 352_000)}
      thresholdTokens={200_000}
      cacheStateSupported
      canCompact
      canHandOff
      onCompact={() => {}}
      onHandOff={() => {}}
      open
      {staticPosition}
      portal={false}
      now={() => NOW}
    />
  </div>
{:else}
  <div class="flex w-full items-center gap-4 bg-background p-4 text-foreground">
    <ContextUsageIndicator
      usage={usage(10, -50, 318_000)}
      thresholdTokens={200_000}
      cacheStateSupported
      canCompact
      canHandOff
      onCompact={() => {}}
      onHandOff={() => {}}
      now={() => NOW}
    />
    <ContextUsageIndicator
      usage={usage(180, 120, 352_000)}
      thresholdTokens={200_000}
      cacheStateSupported
      canCompact
      canHandOff
      onCompact={() => {}}
      onHandOff={() => {}}
      now={() => NOW}
    />
    <ContextUsageIndicator
      usage={usage(10, -50, 780_000)}
      thresholdTokens={200_000}
      cacheStateSupported
      canCompact
      canHandOff
      onCompact={() => {}}
      onHandOff={() => {}}
      now={() => NOW}
    />
    <ContextUsageIndicator
      usage={usage(10, -50, 940_000)}
      thresholdTokens={200_000}
      cacheStateSupported
      canCompact
      canHandOff
      onCompact={() => {}}
      onHandOff={() => {}}
      now={() => NOW}
    />
  </div>
{/if}
