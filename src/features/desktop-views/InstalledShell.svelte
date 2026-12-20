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
  import type { ShellProps } from './trusted-runtime';
  let {
    workspaceId = '',
    active = true,
    loading = false,
    children: content,
    showingWorkspace = $bindable(true),
  }: ShellProps = $props();
</script>

<ShellSurface
  pending={trustedShellDigest($views, $viewId ?? 'default') === activeShell?.digest
    ? activeShell?.pending
    : undefined}
>
  {#snippet children(shell)}<shell.BenchShell
      {workspaceId}
      {active}
      {loading}
      children={content}
      bind:showingWorkspace
    />{/snippet}
</ShellSurface>
