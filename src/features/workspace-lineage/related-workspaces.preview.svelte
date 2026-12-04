<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';

  type Scenario =
    | 'parent-children'
    | 'siblings'
    | 'children-only'
    | 'parent-only'
    | 'archived-purged'
    | 'long-titles'
    | 'search-no-match'
    | 'opened-from-related';

  interface Props {
    scenario?: Scenario;
    width?: number;
  }

  export const preview = definePreview<Props>({
    id: 'related-workspaces',
    title: 'Related workspaces sidebar section',
    defaultState: 'parent-children',
    states: {
      'parent-children': { props: { scenario: 'parent-children' } },
      siblings: { props: { scenario: 'siblings' } },
      'children-only': { props: { scenario: 'children-only' } },
      'parent-only': { props: { scenario: 'parent-only' } },
      'archived-purged': { props: { scenario: 'archived-purged' } },
      'long-titles': { props: { scenario: 'long-titles' } },
      'long-titles-narrow': { props: { scenario: 'long-titles', width: 248 } },
      'search-no-match': { props: { scenario: 'search-no-match' } },
      // Reached through a Related row: Related joins the workspace's saved Context pane.
      'opened-from-related': { props: { scenario: 'opened-from-related' } },
    },
    captureReadiness: { selector: '[data-related-preview-ready="true"]' },
  });
</script>

<script lang="ts">
  import { onDestroy, onMount, tick, untrack } from 'svelte';
  import MultiSelectTabbedSidebar from '$lib/components/workspace/MultiSelectTabbedSidebar.svelte';
  import { WorkspaceStatus, type Workspace } from '$shared/types';
  import { store } from '$store/renderer/store';
  import { setLabsRelatedWorkspacesEnabled } from '$store/renderer/slices/user-preferences/user-preferences-slice';
  import {
    removeWorkspaceEntity,
    setWorkspaceEntity,
  } from '$store/renderer/slices/workspace/workspace-slice';
  import { hydrateWorkspaceSidebarUi } from '$store/renderer/slices/sidebar-nav/sidebar-nav-slice';
  import { admitLegacyPrincipal } from '../../test/fixtures/principal-state';

  let { scenario = 'parent-children', width = 320 }: Props = $props();

  const currentId = 'related-preview-current';
  const parentId = 'related-preview-parent';
  const day = (n: number) => `2026-11-${String(n).padStart(2, '0')}T09:00:00Z`;
  let root = $state<HTMLDivElement | null>(null);
  let ready = $state(false);

  function row(id: string, title: string, created: number, extra: Partial<Workspace> = {}) {
    return {
      id,
      title,
      branch: `feat/${id}`,
      repositoryPath: '/preview/intent',
      status: WorkspaceStatus.Active,
      displayStatus: 'not_started',
      myRole: 'owner',
      changesets: [],
      timeline: [],
      conversationInfo: [],
      createdAt: day(created),
      updatedAt: day(created),
      ...extra,
    } as unknown as Workspace;
  }

  function fixture(kind: Scenario): Workspace[] {
    const long = kind === 'long-titles';
    const withParent = kind !== 'children-only';
    const parent = row(
      parentId,
      long
        ? 'Plan how workspaces started from one another are recorded, shown and navigated'
        : 'Plan workspace lineage',
      1,
      { displayStatus: 'complete' } as Partial<Workspace>,
    );
    const current = row(
      currentId,
      long
        ? 'Implement the frontend for starting a workspace from an existing one with a parent chip'
        : 'Workspace lineage frontend',
      2,
      withParent ? { parentWorkspaceId: parentId, activity: 'agent_running' } : {},
    );
    const children: Workspace[] =
      kind === 'parent-only'
        ? []
        : kind === 'archived-purged'
          ? [
              row('related-preview-a', 'Daemon: record the parent', 3, {
                parentWorkspaceId: currentId,
                attention: 'unread',
              }),
              row('related-preview-b', 'Early sidebar mockup', 4, {
                parentWorkspaceId: currentId,
                status: WorkspaceStatus.Archived,
                archived: true,
              }),
              row('related-preview-c', 'Spike: lineage graph view', 5, {
                parentWorkspaceId: currentId,
                status: WorkspaceStatus.Retired,
                archived: true,
              }),
            ]
          : [
              row(
                'related-preview-a',
                long
                  ? 'Daemon: record parentWorkspaceId on create and carry it on every workspace row'
                  : 'Daemon: record the parent',
                3,
                { parentWorkspaceId: currentId, attention: 'unread' },
              ),
              row(
                'related-preview-b',
                long
                  ? 'Related sidebar section with a tree, search and a quick way to start another'
                  : 'Related sidebar section',
                4,
                { parentWorkspaceId: currentId, activity: 'agent_running' },
              ),
            ];
    // A deleted child is never shown.
    const deleted = row('related-preview-deleted', 'Deleted experiment', 6, {
      parentWorkspaceId: currentId,
      status: WorkspaceStatus.Deleted,
    });
    // Siblings: the parent's other children, oldest first with the current workspace, so it
    // sits between an older and a newer sibling, its own children under it.
    const siblings: Workspace[] =
      kind === 'siblings'
        ? [
            row('related-preview-s1', 'Daemon: lineage capability', 1, {
              parentWorkspaceId: parentId,
              displayStatus: 'complete',
            } as Partial<Workspace>),
            row('related-preview-s2', 'Lineage design exploration', 5, {
              parentWorkspaceId: parentId,
              status: WorkspaceStatus.Archived,
              archived: true,
            }),
            // A deleted sibling is never shown.
            row('related-preview-s3', 'Deleted sibling', 4, {
              parentWorkspaceId: parentId,
              status: WorkspaceStatus.Deleted,
            }),
          ]
        : [];
    return [...(withParent ? [parent] : []), current, ...children, ...siblings, deleted];
  }

  const rows = untrack(() => fixture(scenario));
  untrack(() => {
    admitLegacyPrincipal('owner', { workspaceLineage: 1 });
    store.dispatch(setLabsRelatedWorkspacesEnabled(true));
    for (const workspace of rows) store.dispatch(setWorkspaceEntity(workspace));
    // Previews run no sagas: show the result of revealSidebarTabRequested on a saved Context pane.
    const selectedTabIds =
      scenario === 'opened-from-related' ? ['context', 'related'] : ['related'];
    store.dispatch(hydrateWorkspaceSidebarUi(currentId, { selectedTabIds }));
  });

  /** Resolve the first match of `selector` once the sidebar section has rendered it. */
  async function rendered<T extends Element>(selector: string): Promise<T | null> {
    for (let frame = 0; frame < 120; frame++) {
      const found = root?.querySelector<T>(selector);
      if (found) return found;
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    return null;
  }

  onMount(async () => {
    if (scenario === 'search-no-match') {
      (await rendered<HTMLButtonElement>('[data-sidebar-search="related"] button'))?.click();
      const input = await rendered<HTMLInputElement>(
        '[data-sidebar-search-expanded="related"] input',
      );
      if (input) {
        input.value = 'billing';
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      await rendered('[data-related-workspaces-empty]');
    } else {
      await rendered('[data-related-workspaces]');
    }
    await tick();
    ready = true;
  });

  onDestroy(() => {
    for (const workspace of rows) store.dispatch(removeWorkspaceEntity(workspace.id));
  });
</script>

<div
  bind:this={root}
  style:width="{width}px"
  style:height="420px"
  class="overflow-hidden bg-sidebar"
  data-related-preview-ready={ready}
>
  <MultiSelectTabbedSidebar workspaceId={currentId} active onCreateNote={() => {}} />
</div>
