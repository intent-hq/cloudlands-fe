<script lang="ts">
  import { activeShell } from './app-shell';
  import { selectInstalledViews } from '$store/renderer/slices/machine-rail/machine-rail-selectors';
  import { trustedShellDigest } from '$shared/desktop-views';
  const views = selectInstalledViews();
  import ShellSurface from './ShellSurface.svelte';
  let { workspaceId, panelId }: { workspaceId: string; panelId: string } = $props();
</script>

<ShellSurface
  pending={trustedShellDigest($views) === activeShell?.digest ? activeShell?.pending : undefined}
  styles={false}
>
  {#snippet children(shell)}<shell.BenchAgentNavigation {workspaceId} {panelId} />{/snippet}
</ShellSurface>
