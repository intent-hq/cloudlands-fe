<!-- The chat's status bar, working row and conversation notice, wired as ChatPanel wires them. -->
<script lang="ts">
  import { derived, readable } from 'svelte/store';
  import StreamingStatus from '$lib/components/chat/StreamingStatus.svelte';
  import { AgentStatus } from '$shared/types';
  import { selectAgentSession } from '$store/renderer/slices/agent-session/agent-session-selectors';
  import AgentPlacementNotice from '../AgentPlacementNotice.svelte';
  import AgentStatusBar from '../AgentStatusBar.svelte';
  import { agentCloudStartFailure, agentCloudWaking } from '../agent-location';
  import { selectRemoteMachine } from '../remote-machines-selectors';

  let {
    agentId,
    isProcessing = true,
    statusEvents = [],
    onStop,
  }: {
    agentId: string;
    isProcessing?: boolean;
    statusEvents?: Array<{
      phase: string;
      message: string;
      level: 'info' | 'warn' | 'error';
      timestamp: number;
    }>;
    onStop?: () => void;
  } = $props();

  // svelte-ignore state_referenced_locally
  const agent$ = selectAgentSession(readable(agentId));
  const machine$ = selectRemoteMachine(derived(agent$, (agent) => agent?.nodeId));
  const cloudWaking = $derived(agentCloudWaking($agent$, $machine$));
  const error = $derived(
    agentCloudStartFailure($agent$)
      ? null
      : $agent$?.status === AgentStatus.Error
        ? ($agent$.stopReason ?? 'failed')
        : null,
  );
</script>

{#snippet cloudWakeLine()}
  <AgentPlacementNotice {agentId} phaseLine />
{/snippet}

<div data-testid="status-bar">
  <AgentStatusBar {agentId} />
</div>
<div data-testid="working-row">
  <StreamingStatus
    {isProcessing}
    {error}
    {statusEvents}
    {onStop}
    startLine={cloudWaking ? cloudWakeLine : null}
  />
</div>
<div data-testid="conversation-notice">
  <AgentPlacementNotice {agentId} />
</div>
