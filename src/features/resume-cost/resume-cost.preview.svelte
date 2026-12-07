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
    view?: 'prompt' | 'hand-off';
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
    },
  });
</script>

<script lang="ts">
  import type { AgentSession } from '$shared/types/agent-session';
  import HandOffAgentModal from './components/HandOffAgentModal.svelte';
  import ResumeCostPrompt from './components/ResumeCostPrompt.svelte';
  import { buildHandOffKickoff } from './utils/hand-off';

  let {
    static: staticPosition = false,
    view = 'prompt',
    canCompact = true,
    canHandOff = true,
  }: Props = $props();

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
{:else}
  <HandOffAgentModal
    open
    static={staticPosition}
    {workspaceId}
    {agent}
    {kickoff}
    draft="Pick up where you left off and finish the PR."
  />
{/if}
