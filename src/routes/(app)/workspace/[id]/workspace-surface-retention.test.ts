import { render, waitFor } from '@testing-library/svelte';
import { flushSync } from 'svelte';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  immediateMountStageScheduler,
  setMountStageScheduler,
} from '$lib/utils/staged-mount.svelte';
import RetentionHarness from './RetainedWorkspaceSurfaces.test.svelte';
import StagedSurfaceHarness from './__tests__/mocks/StagedSurfaceHarness.svelte';
import {
  createWorkspaceSurfaceRetentionState,
  reconcileWorkspaceSurfaces,
} from './workspace-surface-retention';

const workspaceIds = ['workspace-a', 'workspace-b', 'workspace-c', 'workspace-d', 'workspace-e'];

let restoreScheduler: () => void = () => {};
beforeEach(() => {
  // Evicted surfaces leave at once unless a case opts into a manual scheduler.
  restoreScheduler = setMountStageScheduler(immediateMountStageScheduler);
});
afterEach(() => restoreScheduler());

describe('workspace surface retention', () => {
  it('retains A through A → B → A without mounting unvisited workspaces', () => {
    let state = createWorkspaceSurfaceRetentionState();
    state = reconcileWorkspaceSurfaces(state, input('workspace-a'));
    const initialGeneration = generation(state, 'workspace-a');

    state = reconcileWorkspaceSurfaces(state, input('workspace-b'));
    expect(state.surfaces.map(({ workspaceId }) => workspaceId)).toEqual([
      'workspace-a',
      'workspace-b',
    ]);

    state = reconcileWorkspaceSurfaces(state, input('workspace-a'));
    expect(state.surfaces).toHaveLength(2);
    expect(generation(state, 'workspace-a')).toBe(initialGeneration);
  });

  it('keeps only the two most recently activated workspaces warm', () => {
    let state = createWorkspaceSurfaceRetentionState();
    state = reconcileWorkspaceSurfaces(state, input('workspace-a'));
    const initialGeneration = generation(state, 'workspace-a');
    state = reconcileWorkspaceSurfaces(state, input('workspace-b'));
    const evictedGeneration = generation(state, 'workspace-b');
    state = reconcileWorkspaceSurfaces(state, input('workspace-a'));
    expect(generation(state, 'workspace-a')).toBe(initialGeneration);
    state = reconcileWorkspaceSurfaces(state, input('workspace-c'));
    expect(state.surfaces.map(({ workspaceId }) => workspaceId)).toEqual([
      'workspace-a',
      'workspace-c',
    ]);

    state = reconcileWorkspaceSurfaces(state, input('workspace-b'));
    expect(state.surfaces).toHaveLength(2);
    expect(generation(state, 'workspace-b')).not.toBe(evictedGeneration);
    expect(state.surfaces.some(({ workspaceId }) => workspaceId === 'workspace-a')).toBe(false);
  });

  it('preserves browser workspace DOM across the working-set limit and releases it when closed', async () => {
    const browserWorkspaceIds = ['workspace-a', 'workspace-b', 'workspace-e'];
    const props = (id: string) => ({ ...input(id), browserWorkspaceIds });
    const view = render(RetentionHarness, { props: props('workspace-a') });
    const retainedA = view.getByRole('button', { name: 'workspace-a' });
    await view.rerender(props('workspace-b'));
    const retainedB = view.getByRole('button', { name: 'workspace-b' });

    for (const id of ['workspace-c', 'workspace-d', 'workspace-a', 'workspace-b']) {
      await view.rerender(props(id));
      expect(retainedA.isConnected).toBe(true);
      expect(retainedB.isConnected).toBe(true);
      expect(view.getAllByRole('button')).toHaveLength(1);
      expect(view.container.querySelector('[data-workspace-content="workspace-e"]')).toBeNull();
    }
    expect(view.getByRole('button', { name: 'workspace-b' })).toBe(retainedB);

    // Closing the last browser allows the old workspace to leave the warm set.
    for (const id of ['workspace-c', 'workspace-d']) {
      await view.rerender({ ...input(id), browserWorkspaceIds: ['workspace-b'] });
    }
    expect(retainedA.isConnected).toBe(false);
    expect(retainedB.isConnected).toBe(true);

    // Closing the workspace releases even a browser-pinned surface.
    await view.rerender({ ...props('workspace-c'), openWorkspaceIds: ['workspace-c'] });
    expect(retainedB.isConnected).toBe(false);
  });

  it('releases deleted browser workspaces despite their retention exemption', () => {
    const props = (id: string) => ({ ...input(id), browserWorkspaceIds: ['workspace-a'] });
    let state = reconcileWorkspaceSurfaces(
      createWorkspaceSurfaceRetentionState(),
      props('workspace-a'),
    );
    state = reconcileWorkspaceSurfaces(state, props('workspace-b'));
    state = reconcileWorkspaceSurfaces(state, {
      ...props('workspace-c'),
      workspaceEntityIds: ['workspace-b', 'workspace-c'],
    });
    expect(state.surfaces.some((surface) => surface.workspaceId === 'workspace-a')).toBe(false);
  });

  it('does not churn state when the same workspace remains active', () => {
    const state = reconcileWorkspaceSurfaces(
      createWorkspaceSurfaceRetentionState(),
      input('workspace-a'),
    );
    expect(reconcileWorkspaceSurfaces(state, input('workspace-a'))).toBe(state);
  });

  it('preserves warm DOM but remounts an evicted workspace without expanding retention', async () => {
    const view = render(RetentionHarness, { props: input('workspace-a') });
    const content = new Map<string, HTMLElement>();
    for (const workspaceId of workspaceIds.slice(0, 2)) {
      await view.rerender(input(workspaceId));
      content.set(workspaceId, view.getByRole('button', { name: workspaceId }));
    }

    for (let cycle = 0; cycle < 3; cycle++) {
      for (const workspaceId of workspaceIds.slice(0, 2)) {
        await view.rerender(input(workspaceId));
        expect(view.getByRole('button', { name: workspaceId })).toBe(content.get(workspaceId));
        expect(view.getAllByRole('button')).toHaveLength(1);
        expect(view.container.querySelectorAll('[data-retained-workspace-surface]')).toHaveLength(
          2,
        );
      }
    }

    await view.rerender(input('workspace-c'));
    expect(content.get('workspace-a')?.isConnected).toBe(false);
    expect(content.get('workspace-b')?.isConnected).toBe(true);
    expect(view.container.querySelectorAll('[data-retained-workspace-surface]')).toHaveLength(2);
    await view.rerender(input('workspace-a'));
    const remountedA = view.getByRole('button', { name: 'workspace-a' });
    expect(remountedA).not.toBe(content.get('workspace-a'));
    expect(content.get('workspace-b')?.isConnected).toBe(false);
    expect(view.container.querySelectorAll('[data-retained-workspace-surface]')).toHaveLength(2);

    await view.rerender({ ...input('workspace-a'), openWorkspaceIds: ['workspace-a'] });
    expect(view.container.querySelectorAll('[data-retained-workspace-surface]')).toHaveLength(1);
    expect(view.getByRole('button', { name: 'workspace-a' })).toBe(remountedA);
  });

  it('releases closed and deleted inactive surfaces and renews an evicted active surface', () => {
    let state = createWorkspaceSurfaceRetentionState();
    state = reconcileWorkspaceSurfaces(state, input('workspace-a'));
    state = reconcileWorkspaceSurfaces(state, input('workspace-b'));

    state = reconcileWorkspaceSurfaces(state, {
      ...input('workspace-b'),
      openWorkspaceIds: ['workspace-b'],
    });
    expect(state.surfaces.map(({ workspaceId }) => workspaceId)).toEqual(['workspace-b']);

    state = reconcileWorkspaceSurfaces(state, input('workspace-a'));
    state = reconcileWorkspaceSurfaces(state, input('workspace-b'));
    state = reconcileWorkspaceSurfaces(state, {
      ...input('workspace-b'),
      workspaceEntityIds: ['workspace-b', 'workspace-c'],
    });
    expect(state.surfaces.map(({ workspaceId }) => workspaceId)).toEqual(['workspace-b']);

    const beforeEviction = generation(state, 'workspace-b');
    state = reconcileWorkspaceSurfaces(state, {
      ...input('workspace-b'),
      workspaceEntityIds: ['workspace-a', 'workspace-c'],
    });
    expect(generation(state, 'workspace-b')).not.toBe(beforeEviction);
  });

  it('keeps the creation surface instance through its real-ID handoff', () => {
    let state = createWorkspaceSurfaceRetentionState();
    state = reconcileWorkspaceSurfaces(state, input('new'));
    const generationBeforeHandoff = generation(state, 'new');
    state = reconcileWorkspaceSurfaces(state, input('optimistic-workspace-a'));
    expect(generation(state, 'optimistic-workspace-a')).toBe(generationBeforeHandoff);
    state = reconcileWorkspaceSurfaces(state, input('workspace-a'));
    expect(generation(state, 'workspace-a')).toBe(generationBeforeHandoff);
  });

  it('drops a creation surface instead of duplicating an already-retained destination', () => {
    let state = createWorkspaceSurfaceRetentionState();
    state = reconcileWorkspaceSurfaces(state, input('workspace-a'));
    const retainedGeneration = generation(state, 'workspace-a');
    state = reconcileWorkspaceSurfaces(state, input('new'));
    state = reconcileWorkspaceSurfaces(state, input('workspace-a'));

    expect(state.surfaces.map(({ workspaceId }) => workspaceId)).toEqual(['workspace-a']);
    expect(generation(state, 'workspace-a')).toBe(retainedGeneration);
  });

  it('isolates inactive content from accessibility and focus while preserving the retained DOM', async () => {
    const view = render(RetentionHarness, {
      props: input('workspace-a'),
    });
    await waitFor(() =>
      expect(view.container.querySelectorAll('[data-retained-workspace-surface]')).toHaveLength(1),
    );
    const retainedA = view.getByRole('button', { name: 'workspace-a' });
    retainedA.focus();

    await view.rerender(input('workspace-b'));
    await waitFor(() =>
      expect(view.container.querySelectorAll('[data-retained-workspace-surface]')).toHaveLength(2),
    );
    const inactiveA = view.container.querySelector<HTMLElement>(
      '[data-retained-workspace-surface="workspace-a"]',
    );
    expect(inactiveA?.contains(retainedA)).toBe(true);
    expect(view.queryByRole('button', { name: 'workspace-a' })).toBeNull();
    expect((inactiveA as HTMLElement & { inert: boolean }).inert).toBe(true);
    expect(inactiveA?.getAttribute('aria-hidden')).toBe('true');
    expect(document.activeElement).not.toBe(retainedA);

    await view.rerender(input('workspace-a'));
    await waitFor(() => expect(inactiveA?.getAttribute('aria-hidden')).toBe('false'));
    expect((inactiveA as HTMLElement & { inert: boolean }).inert).toBe(false);
    expect(view.getByRole('button', { name: 'workspace-a' })).toBe(retainedA);
  });

  it('blurs focus inside the deactivating surface before inert applies', async () => {
    const view = render(RetentionHarness, {
      props: input('workspace-a'),
    });
    await waitFor(() =>
      expect(view.container.querySelectorAll('[data-retained-workspace-surface]')).toHaveLength(1),
    );
    const retainedA = view.getByRole('button', { name: 'workspace-a' });
    const surfaceA = view.container.querySelector<HTMLElement & { inert: boolean }>(
      '[data-retained-workspace-surface="workspace-a"]',
    )!;
    retainedA.focus();
    expect(document.activeElement).toBe(retainedA);
    expect(surfaceA.inert).toBe(false);

    // Flipping `inert` while a descendant holds focus makes the browser blur
    // it synchronously inside the template effect, where widgets that write
    // $state on blur (e.g. TipTap) throw state_unsafe_mutation — so the blur
    // must land before the surface's `inert` attribute updates.
    let surfaceInertAtBlur: boolean | null = null;
    retainedA.addEventListener('blur', () => {
      surfaceInertAtBlur = surfaceA.inert;
    });

    await view.rerender(input('workspace-b'));

    expect(document.activeElement).not.toBe(retainedA);
    expect(surfaceInertAtBlur).toBe(false);
    expect(surfaceA.inert).toBe(true);
  });
});

function input(activeWorkspaceId: string) {
  return {
    activeWorkspaceId,
    openWorkspaceIds: workspaceIds,
    workspaceEntityIds: workspaceIds,
  };
}

function generation(
  state: ReturnType<typeof createWorkspaceSurfaceRetentionState>,
  workspaceId: string,
): number {
  const surface = state.surfaces.find((candidate) => candidate.workspaceId === workspaceId);
  if (!surface) throw new Error(`Missing retained surface for ${workspaceId}`);
  return surface.generation;
}

describe('deferred eviction of retained workspace surfaces', () => {
  function manualScheduler() {
    const queued: Array<() => void> = [];
    restoreScheduler();
    restoreScheduler = setMountStageScheduler({
      afterNextFrame: (fn) => queued.push(fn),
      nextTask: (fn) => queued.push(fn),
    });
    return {
      drain() {
        while (queued.length > 0) flushSync(queued.shift()!);
      },
    };
  }

  it('tears an evicted surface down in a queued task, hidden and inert until then', async () => {
    const stages = manualScheduler();
    const view = render(RetentionHarness, { props: input('workspace-a') });
    await view.rerender(input('workspace-b'));
    const contentA = view.container.querySelector('[data-workspace-content="workspace-a"]');

    await view.rerender(input('workspace-c'));
    const evicting = view.container.querySelector<HTMLElement>(
      '[data-retained-workspace-surface="workspace-a"]',
    );
    expect(contentA?.isConnected).toBe(true);
    expect(evicting?.dataset.retainedWorkspaceEvicting).toBe('true');
    expect(evicting?.inert).toBe(true);
    expect(evicting?.getAttribute('aria-hidden')).toBe('true');
    expect(view.getAllByRole('button')).toHaveLength(1);

    stages.drain();
    expect(contentA?.isConnected).toBe(false);
    expect(view.container.querySelectorAll('[data-retained-workspace-surface]')).toHaveLength(2);
  });

  it('remounts an evicting workspace at once when it becomes active again', async () => {
    const stages = manualScheduler();
    const view = render(RetentionHarness, { props: input('workspace-a') });
    await view.rerender(input('workspace-b'));
    await view.rerender(input('workspace-c'));
    await view.rerender(input('workspace-a'));

    const surfacesA = view.container.querySelectorAll<HTMLElement>(
      '[data-retained-workspace-surface="workspace-a"]',
    );
    expect(surfacesA).toHaveLength(1);
    expect(surfacesA[0].dataset.retainedWorkspaceActive).toBe('true');
    expect(view.getByRole('button', { name: 'workspace-a' })).toBeTruthy();
    stages.drain();
    expect(view.container.querySelectorAll('[data-retained-workspace-surface]')).toHaveLength(2);
  });

  it('releases a closed workspace at once instead of deferring it', async () => {
    manualScheduler();
    const view = render(RetentionHarness, { props: input('workspace-a') });
    await view.rerender(input('workspace-b'));
    const contentA = view.container.querySelector('[data-workspace-content="workspace-a"]');
    await view.rerender({ ...input('workspace-b'), openWorkspaceIds: ['workspace-b'] });
    expect(contentA?.isConnected).toBe(false);
  });

  it('releases an evicting surface at once when its tab closes before the teardown task', async () => {
    manualScheduler();
    const view = render(RetentionHarness, { props: input('workspace-a') });
    await view.rerender(input('workspace-b'));
    const contentA = view.container.querySelector('[data-workspace-content="workspace-a"]');
    await view.rerender(input('workspace-c'));
    expect(contentA?.isConnected).toBe(true);

    await view.rerender({
      ...input('workspace-c'),
      openWorkspaceIds: workspaceIds.filter((id) => id !== 'workspace-a'),
    });
    expect(contentA?.isConnected).toBe(false);
  });

  it('never mounts the staged sections of a surface evicted mid-staging, and stages the visible one first', async () => {
    const stages = manualScheduler();
    const mounted: string[] = [];
    const props = (activeWorkspaceId: string) => ({ ...input(activeWorkspaceId), mounted });
    const view = render(StagedSurfaceHarness, { props: props('workspace-a') });
    // Three cold switches before any stage runs: A is evicted by the cap.
    await view.rerender(props('workspace-b'));
    await view.rerender(props('workspace-c'));

    stages.drain();
    expect(mounted.slice(0, 2)).toEqual(['workspace-c:0', 'workspace-c:1']);
    expect(mounted.filter((entry) => entry.startsWith('workspace-a'))).toEqual([]);
    expect(view.container.querySelector('[data-staged-probe="workspace-a"]')).toBeNull();
    // The retained background surface still finishes once the visible one is done.
    expect(mounted).toContain('workspace-b:1');
  });
});
