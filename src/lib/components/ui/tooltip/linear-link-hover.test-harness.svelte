<script lang="ts">
  import { onMount } from 'svelte';
  import { createGlobalLinkClickHandler } from '$features/navigation/link-handler';
  import LinkActionMenu from '$features/navigation/LinkActionMenu.svelte';
  import { hideLinkActionMenu } from '$features/navigation/link-action-menu-state.svelte';
  import { store as appStore } from '$store/renderer/store';
  import { clearWorkspaceInitializerPendingLinearPrefill } from '$store/renderer/slices/workspace-initializer/workspace-initializer-slice';
  import { setShowCreateModal } from '$store/renderer/slices/sidebar-nav/sidebar-nav-slice';
  import { setLinearLinkDefaultAction } from '$store/renderer/slices/user-preferences/user-preferences-slice';
  import { WorkspaceId } from '$shared/types/branded-ids';

  const WORKSPACE_ID = WorkspaceId('ws-linear-ct');
  const ISSUE_URL = 'https://linear.app/acme/issue/ENG-123/dark-mode-toggle-flickers';

  let container: HTMLDivElement;

  onMount(() => {
    appStore.dispatch(clearWorkspaceInitializerPendingLinearPrefill());
    appStore.dispatch(setShowCreateModal(false));
    appStore.dispatch(setLinearLinkDefaultAction('show-choices'));

    const stop = createGlobalLinkClickHandler(container, { workspaceId: WORKSPACE_ID });

    (window as unknown as Record<string, unknown>).__linearLinkCt = {
      snapshot: () => ({
        showCreateModal: appStore.state.sidebarNav.showCreateModal,
        pendingLinearPrefill: appStore.state.workspaceInitializer.pendingLinearPrefill,
      }),
    };

    return () => {
      stop();
      hideLinkActionMenu();
    };
  });
</script>

<LinkActionMenu />

<div bind:this={container} class="grid gap-6 p-16" data-workspace-surface="ws-linear-ct">
  <a data-testid="linear-issue-link" href={ISSUE_URL}>ENG-123</a>
</div>
