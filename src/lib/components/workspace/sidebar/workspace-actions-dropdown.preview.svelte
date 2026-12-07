<script lang="ts" module>
  import { definePreview } from '$lib/component-catalog/preview-definition';

  type Scenario = 'lineage' | 'no-lineage';

  interface Props {
    scenario?: Scenario;
  }

  export const preview = definePreview<Props>({
    id: 'workspace-actions-dropdown',
    title: 'Workspace actions dropdown',
    defaultState: 'lineage',
    states: {
      // `workspaceLineage: 1`: "New workspace from this…" leads the open section.
      lineage: { props: { scenario: 'lineage' } },
      // Older daemon: the item is hidden.
      'no-lineage': { props: { scenario: 'no-lineage' } },
    },
    captureReadiness: { selector: '[data-actions-preview-ready="true"]' },
  });
</script>

<script lang="ts">
  import { onDestroy, onMount, untrack } from 'svelte';
  import WorkspaceActionsDropdown from './WorkspaceActionsDropdown.svelte';
  import { overrideMockIpcHandler } from '$shared/ipc-mock-router';
  import { PREVIEW_FIXTURE_TIMESTAMPS } from '$lib/component-catalog/preview-fixtures';
  import { WorkspaceStatus, type Workspace } from '$shared/types';
  import { store } from '$store/renderer/store';
  import { setLabsRelatedWorkspacesEnabled } from '$store/renderer/slices/user-preferences/user-preferences-slice';
  import {
    removeWorkspaceEntity,
    setWorkspaceEntity,
  } from '$store/renderer/slices/workspace/workspace-slice';
  import { admitLegacyPrincipal } from '../../../../test/fixtures/principal-state';

  let { scenario = 'lineage' }: Props = $props();

  const workspaceId = 'actions-preview-workspace';
  let root = $state<HTMLDivElement | null>(null);
  let ready = $state(false);

  untrack(() => {
    admitLegacyPrincipal('owner', scenario === 'lineage' ? { workspaceLineage: 1 } : {});
    store.dispatch(setLabsRelatedWorkspacesEnabled(scenario === 'lineage'));
    store.dispatch(
      setWorkspaceEntity({
        id: workspaceId,
        title: 'Workspace lineage frontend',
        branch: 'feat/workspace-lineage',
        repositoryPath: '/preview/intent',
        status: WorkspaceStatus.Active,
        displayStatus: 'not_started',
        myRole: 'owner',
        changesets: [],
        timeline: [],
        conversationInfo: [],
        ...PREVIEW_FIXTURE_TIMESTAMPS,
      } as unknown as Workspace),
    );
  });
  // The menu resolves the workspace folder on open (legacy `workspace:get`).
  const restoreWorkspaceLookup = overrideMockIpcHandler('workspace:get', () => ({
    success: true,
    data: { id: workspaceId, path: '/preview/intent', status: 'active' },
  }));
  onDestroy(() => {
    restoreWorkspaceLookup();
    store.dispatch(removeWorkspaceEntity(workspaceId));
  });

  onMount(() => {
    // Open the real dropdown from its trigger; the menu renders inside the frame.
    let frame = 0;
    let pressed = false;
    let attempts = 0;
    const open = () => {
      const trigger = root?.querySelector<HTMLElement>('[data-workspace-actions-trigger]');
      if (trigger && !pressed) {
        pressed = true;
        trigger.click();
      }
      if (document.querySelector('[role="menu"]') || ++attempts > 240) {
        ready = true;
        return;
      }
      frame = requestAnimationFrame(open);
    };
    frame = requestAnimationFrame(open);
    return () => cancelAnimationFrame(frame);
  });
</script>

<div
  bind:this={root}
  class="flex h-115 w-80 justify-start bg-sidebar p-3 text-foreground"
  data-actions-preview-ready={ready}
>
  <WorkspaceActionsDropdown {workspaceId} />
</div>
