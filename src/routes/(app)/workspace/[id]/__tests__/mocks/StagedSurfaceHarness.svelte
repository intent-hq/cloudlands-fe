<script lang="ts">
  import RetainedWorkspaceSurfaces from '../../RetainedWorkspaceSurfaces.svelte';
  import StagedSurfaceProbe from './StagedSurfaceProbe.svelte';

  let {
    activeWorkspaceId,
    openWorkspaceIds,
    workspaceEntityIds,
    mounted,
  }: {
    activeWorkspaceId: string;
    openWorkspaceIds: string[];
    workspaceEntityIds: string[];
    mounted: string[];
  } = $props();
</script>

<RetainedWorkspaceSurfaces {activeWorkspaceId} {openWorkspaceIds} {workspaceEntityIds}>
  {#snippet children(workspaceId: string, active: boolean)}
    <StagedSurfaceProbe {workspaceId} {active} {mounted} />
  {/snippet}
</RetainedWorkspaceSurfaces>
