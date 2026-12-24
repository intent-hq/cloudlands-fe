<!--
  Output of one remote agent's run of a saved script (`remoteScripts: 1`).
  Machine runs publish no `script:output` events, so the viewer reads
  `script.output { remoteAgentId }` when the run changes and, while it is
  live, again every few seconds (one read in flight at a time). Shown as
  plain text; the backend run keeps its streaming xterm viewer.
-->
<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { writable } from 'svelte/store';
  import { m } from '$shared/paraglide/messages.js';
  import { scriptOutputToLines } from '$lib/utils/script-output-text';
  import { selectScriptRetainedOutput } from '$store/renderer/slices/scripts/scripts-selectors';
  import type { ScriptRetainedOutput } from '$store/renderer/slices/scripts/scripts-types';
  import {
    scriptOutputReleased,
    scriptOutputRequested,
  } from '$store/renderer/slices/scripts/scripts-slice';
  import { store as appStore } from '$store/renderer/store';
  import {
    getCachedMachineRunScroll,
    setCachedMachineRunScroll,
    type CachedMachineRunScroll,
  } from '$lib/components/terminal/shell-scroll-cache';
  import type { ScriptMachineRun } from '../types';
  import { isLiveScriptStatus } from '../utils/script-status';

  interface Props {
    workspaceId: string;
    scriptId: string;
    run: ScriptMachineRun;
    class?: string;
  }

  /** Re-read cadence while the run is live. */
  const POLL_MS = 2_000;
  /** A read still loading after this long was discarded by the saga. */
  const STALE_READ_MS = 10_000;
  /** Distance from the bottom that still counts as following the end. */
  const BOTTOM_THRESHOLD_PX = 8;

  let { workspaceId, scriptId, run, class: className = '' }: Props = $props();

  let scrollEl: HTMLDivElement | undefined = $state();
  const initialStartedAt = untrack(() => run.runtime.startedAt ?? null);
  const initialCached = untrack(() =>
    getCachedMachineRunScroll(workspaceId, scriptId, run.remoteAgentId),
  );
  let pendingRestore: CachedMachineRunScroll | null =
    initialCached && initialCached.startedAt === initialStartedAt ? initialCached : null;
  let following = pendingRestore ? pendingRestore.following : true;
  let lastScrollTop = pendingRestore ? pendingRestore.scrollTop : 0;
  let hasAppliedInitialScroll = false;
  let lastStartedAt: string | null = initialStartedAt;
  let runGeneration = $state(0);
  let settledSnapshot = $state.raw<ScriptRetainedOutput | null>(null);

  const uid = $props.id();
  const viewerId = `machine-run-${uid}`;
  const workspaceIdStore = writable(untrack(() => workspaceId));
  const scriptIdStore = writable(untrack(() => scriptId));
  $effect(() => {
    workspaceIdStore.set(workspaceId);
    scriptIdStore.set(scriptId);
  });
  const retained$ = selectScriptRetainedOutput(workspaceIdStore, scriptIdStore, viewerId);

  // The last text read, kept while a re-read is loading so the view doesn't blank.
  let shown = $state<string | null>(null);
  $effect(() => {
    const output = $retained$;
    if (output?.status === 'available' && output.text !== undefined) {
      shown = scriptOutputToLines({
        chunks: [{ text: output.text, timestamp: '' }],
        dropped: 0,
      }).join('\n');
      settledSnapshot = output;
    } else if (output?.status === 'unavailable') {
      shown = '';
    }
  });

  /** A new request supersedes any read still in flight for this viewer. */
  function request() {
    appStore.dispatch(scriptOutputRequested(workspaceId, scriptId, viewerId, run.remoteAgentId));
  }

  // A new run state (start, exit, restart, lost) re-reads at once, even mid-read:
  // the saga discards a read whose run changed underneath it.
  const runKey = $derived(JSON.stringify(run.runtime));
  $effect(() => {
    void runKey;
    const nextStartedAt = run.runtime.startedAt ?? null;
    if (nextStartedAt !== lastStartedAt) {
      lastStartedAt = nextStartedAt;
      pendingRestore = null;
      following = true;
      lastScrollTop = 0;
      hasAppliedInitialScroll = false;
      runGeneration = untrack(() => runGeneration) + 1;
    }
    untrack(request);
  });

  function persistScroll(): void {
    setCachedMachineRunScroll(workspaceId, scriptId, run.remoteAgentId, {
      following,
      scrollTop: lastScrollTop,
      startedAt: untrack(() => run.runtime.startedAt ?? null),
    });
  }

  function handleScroll(): void {
    if (!scrollEl || !hasAppliedInitialScroll) return;
    lastScrollTop = scrollEl.scrollTop;
    const distanceFromBottom = scrollEl.scrollHeight - lastScrollTop - scrollEl.clientHeight;
    following = distanceFromBottom <= BOTTOM_THRESHOLD_PX;
    persistScroll();
  }

  $effect(() => {
    const text = shown;
    const el = scrollEl;
    void settledSnapshot;
    void runGeneration;
    if (!el || !text) return;
    if (!hasAppliedInitialScroll) {
      if (pendingRestore && !pendingRestore.following) {
        el.scrollTop = pendingRestore.scrollTop;
      } else {
        el.scrollTop = el.scrollHeight;
      }
      lastScrollTop = el.scrollTop;
      pendingRestore = null;
      hasAppliedInitialScroll = true;
      persistScroll();
    } else if (following) {
      el.scrollTop = el.scrollHeight;
      lastScrollTop = el.scrollTop;
    }
  });

  // Polls while live, skipping a tick while a read is in flight.
  $effect(() => {
    if (!isLiveScriptStatus(run.runtime.status)) return;
    const timer = setInterval(
      () => untrack(() => $retained$?.status !== 'loading' && request()),
      POLL_MS,
    );
    return () => clearInterval(timer);
  });

  // A discarded read publishes nothing; retry rather than stay on loading.
  $effect(() => {
    if ($retained$?.status !== 'loading') return;
    const timer = setTimeout(() => untrack(request), STALE_READ_MS);
    return () => clearTimeout(timer);
  });

  onDestroy(() => {
    if (hasAppliedInitialScroll) {
      persistScroll();
    }
    appStore.dispatch(scriptOutputReleased(workspaceId, scriptId, viewerId));
  });
</script>

<div
  bind:this={scrollEl}
  onscroll={handleScroll}
  class="min-h-0 overflow-auto bg-background px-3 py-2 {className}"
  data-machine-run-output={run.remoteAgentId}
>
  {#if shown}
    <pre class="whitespace-pre-wrap break-words font-mono text-xs text-foreground">{shown}</pre>
  {:else if shown === ''}
    <p class="type-caption text-muted-foreground">{m.scripts_remote_noOutput_label()}</p>
  {/if}
</div>
