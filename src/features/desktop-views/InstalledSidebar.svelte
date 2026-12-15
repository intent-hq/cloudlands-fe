<script module lang="ts">
  import { shellLoader } from './trusted-runtime';
  const load = shellLoader(() => import('./sdk/frame'));
</script>

<script lang="ts">
  import type { FrameBridge } from '$shared/frame-route';
  import type { FrameBenchAction, FrameBenchSnapshot } from '$shared/types/bench';
  import ShellSurface from './ShellSurface.svelte';
  let {
    bridge,
    snapshot,
    onAction,
  }: {
    bridge?: FrameBridge;
    snapshot: FrameBenchSnapshot;
    onAction: (action: FrameBenchAction) => void;
  } = $props();
  const digest = $derived(snapshot.shellDigest);
  const pending = $derived(
    digest && bridge ? load(digest, (key) => bridge!.trustedShell(key)) : undefined,
  );
</script>

<ShellSurface {pending}>
  {#snippet children(shell)}<shell.FrameBenchSidebar {snapshot} {onAction} />{/snippet}
</ShellSurface>
