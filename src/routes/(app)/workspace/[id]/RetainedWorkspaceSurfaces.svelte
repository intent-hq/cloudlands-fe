<script lang="ts">
  import { onDestroy, untrack, type Snippet } from 'svelte';
  import { queueStagedTask } from '$lib/utils/staged-mount.svelte';
  import {
    createWorkspaceSurfaceRetentionState,
    reconcileWorkspaceSurfaces,
    type WorkspaceSurfaceRetentionState,
  } from './workspace-surface-retention';

  type RetainedWorkspaceSurface = WorkspaceSurfaceRetentionState['surfaces'][number];

  let {
    activeWorkspaceId,
    openWorkspaceIds,
    workspaceEntityIds,
    browserWorkspaceIds = [],
    children,
  }: {
    activeWorkspaceId: string;
    openWorkspaceIds: readonly string[];
    workspaceEntityIds: readonly string[];
    browserWorkspaceIds?: readonly string[];
    children: Snippet<[workspaceId: string, active: boolean]>;
  } = $props();

  let retention = $state(
    untrack(() =>
      reconcileWorkspaceSurfaces(createWorkspaceSurfaceRetentionState(), {
        activeWorkspaceId,
        openWorkspaceIds,
        workspaceEntityIds,
        browserWorkspaceIds,
      }),
    ),
  );
  let surfacesRef = $state.raw<HTMLDivElement | null>(null);
  // Surfaces dropped only to respect the retention cap stay mounted (hidden and
  // inert like any inactive surface) until a queued task tears them down, so
  // their teardown does not run inside the switch's input event.
  let evictingSurfaces = $state.raw<readonly RetainedWorkspaceSurface[]>([]);
  let evictionQueued = false;
  let cancelEviction: (() => void) | null = null;
  const renderedSurfaces = $derived(
    evictingSurfaces.length === 0
      ? retention.surfaces
      : [...retention.surfaces, ...evictingSurfaces],
  );

  function deferEviction(dropped: readonly RetainedWorkspaceSurface[]) {
    const retainedIds = new Set(retention.surfaces.map((surface) => surface.workspaceId));
    const open = new Set(openWorkspaceIds);
    const entities = new Set(workspaceEntityIds);
    // Closed tabs, deleted workspaces and surfaces the switch re-created leave
    // at once; only cap evictions of still-open workspaces linger.
    const canLinger = (surface: RetainedWorkspaceSurface) =>
      !retainedIds.has(surface.workspaceId) &&
      open.has(surface.workspaceId) &&
      entities.has(surface.workspaceId);
    const kept = evictingSurfaces.filter(canLinger);
    const lingering = dropped.filter(canLinger);
    if (lingering.length > 0 || kept.length !== evictingSurfaces.length) {
      evictingSurfaces = [...kept, ...lingering];
    }
    if (evictingSurfaces.length === 0 || evictionQueued) return;
    evictionQueued = true;
    const cancel = queueStagedTask(() => {
      evictionQueued = false;
      cancelEviction = null;
      evictingSurfaces = [];
    });
    // A synchronous scheduler may already have run the task.
    if (evictionQueued) cancelEviction = cancel;
  }

  onDestroy(() => cancelEviction?.());

  // Reconcile before updating visibility so a cold destination joins the same
  // render pass instead of leaving every existing surface hidden until an effect.
  $effect.pre(() => {
    const current = untrack(() => retention);
    const next = reconcileWorkspaceSurfaces(current, {
      activeWorkspaceId,
      openWorkspaceIds,
      workspaceEntityIds,
      browserWorkspaceIds,
    });
    if (next !== current) {
      const nextGenerations = new Set(next.surfaces.map((surface) => surface.generation));
      const dropped = current.surfaces.filter(
        (surface) => !nextGenerations.has(surface.generation),
      );
      retention = next;
      untrack(() => deferEviction(dropped));
    } else if (untrack(() => evictingSurfaces.length) > 0) {
      // Closing a lingering workspace's tab or deleting it leaves retention
      // unchanged; release its surface now instead of at the queued teardown.
      untrack(() => deferEviction([]));
    }
  });

  // Release focus before a workspace switch flips `inert` on the deactivating
  // surface. Flipping `inert` while a descendant holds focus makes the browser
  // blur it synchronously inside the template effect, where widgets that write
  // $state on blur (e.g. TipTap) throw state_unsafe_mutation. `$effect.pre`
  // runs before the DOM attributes update, so the blur lands first.
  $effect.pre(() => {
    const activeId = activeWorkspaceId;
    if (typeof document === 'undefined' || !surfacesRef) return;
    const focusedElement = document.activeElement;
    if (!(focusedElement instanceof HTMLElement) || !surfacesRef.contains(focusedElement)) return;
    const focusedSurface = focusedElement.closest<HTMLElement>('[data-retained-workspace-surface]');
    if (focusedSurface && focusedSurface.dataset.retainedWorkspaceSurface !== activeId) {
      focusedElement.blur();
    }
  });
</script>

<div
  class="relative h-full min-h-0 w-full"
  data-retained-workspace-surfaces
  bind:this={surfacesRef}
>
  {#each renderedSurfaces as surface (surface.generation)}
    {@const isActive = surface.workspaceId === activeWorkspaceId}
    <div
      class="absolute inset-0"
      class:opacity-0={!isActive}
      class:pointer-events-none={!isActive}
      inert={!isActive}
      aria-hidden={!isActive}
      data-retained-workspace-surface={surface.workspaceId}
      data-retained-workspace-active={isActive}
      data-retained-workspace-generation={surface.generation}
      data-retained-workspace-evicting={evictingSurfaces.includes(surface) || undefined}
    >
      <!-- Keep retained browser guests in-viewport and paintable for background
           capture. display:none suspends painting; inert still isolates focus. -->
      {@render children(surface.workspaceId, isActive)}
    </div>
  {/each}
</div>
