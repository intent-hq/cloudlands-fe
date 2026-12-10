<script lang="ts">
  import AgentAvatar from '$features/agent/components/agent-avatar/AgentAvatar.svelte';
  import { selectAgentSession } from '$store/renderer/slices/agent-session/agent-session-selectors';

  let { agentId }: { agentId: string } = $props();

  const session$ = $derived(selectAgentSession(agentId));
  const specialist = $derived(
    $session$?.metadata?.specialist ?? $session$?.agentMetadata?.specialist ?? null,
  );
</script>

<AgentAvatar {agentId} {specialist} variant="compact" />
