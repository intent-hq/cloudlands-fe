<script lang="ts">
  import type { PanelState } from '$store/renderer/slices/panel-layout/panel-layout-types';
  import Panel from '../../Panel.svelte';

  let { initialPanel }: { initialPanel: PanelState } = $props();

  // svelte-ignore state_referenced_locally
  let panel = $state.raw<PanelState | undefined>(initialPanel);

  export function removePanel() {
    panel = undefined;
  }
</script>

{#if panel}
  <Panel {panel} workspaceId="workspace-1" layoutId="workspace-1" active />
{/if}
