<script lang="ts">
  import { writable } from 'svelte/store';
  import { selectWorkspaceById } from '$store/renderer/slices/workspace/workspace-selectors';
  import type { Workspace } from '$shared/types';
  import ChatPanel from '../ChatPanel.svelte';

  let {
    workspaceId,
    agentId,
    mounted = true,
  }: { workspaceId: string; agentId: string; mounted?: boolean } = $props();

  // Mirrors a parent whose pre-effect updates a store-backed `$workspace` to
  // `undefined` in the same flush as an effect that tears down the branch
  // mounting `ChatPanel`.
  const workspaceIdStore = writable('');
  let visible = $state(true);
  $effect.pre(() => {
    workspaceIdStore.set(workspaceId);
  });
  $effect(() => {
    visible = mounted;
  });
  const workspace = selectWorkspaceById(workspaceIdStore);
</script>

{#if visible}
  <div data-testid="workspace-teardown-host">
    <ChatPanel workspace={$workspace as Workspace} {agentId} isActive />
  </div>
{/if}
