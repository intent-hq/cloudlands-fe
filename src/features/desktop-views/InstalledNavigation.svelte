<script lang="ts">
  import { activeShell } from './app-shell';
  import {
    selectInstalledViews,
    selectDesktopViewId,
  } from '$store/renderer/slices/machine-rail/machine-rail-selectors';
  import { trustedShellDigest } from '$shared/desktop-views';
  const viewId = selectDesktopViewId();
  const views = selectInstalledViews();
  import ShellSurface from './ShellSurface.svelte';
  let { workspaceId, panelId }: { workspaceId: string; panelId: string } = $props();
</script>

<ShellSurface
  pending={trustedShellDigest($views, $viewId ?? 'default') === activeShell?.digest
    ? activeShell?.pending
    : undefined}
  styles={false}
>
  {#snippet children(shell)}<shell.BenchAgentNavigation {workspaceId} {panelId} />{/snippet}
</ShellSurface>
