<script lang="ts">
  import { onMount } from 'svelte';
  import { appClient } from '$lib/client';
  import { createGlobalLinkClickHandler } from '$features/navigation/link-handler';
  import LinkActionMenu from '$features/navigation/LinkActionMenu.svelte';
  import { hideLinkActionMenu } from '$features/navigation/link-action-menu-state.svelte';
  import { store as appStore } from '$store/renderer/store';
  import {
    clearWorkspaceInitializerPendingLinearPrefill,
    setWorkspaceInitializerPendingLinearPrefill,
  } from '$store/renderer/slices/workspace-initializer/workspace-initializer-slice';
  import { setShowCreateModal } from '$store/renderer/slices/sidebar-nav/sidebar-nav-slice';
  import { setLinearLinkDefaultAction } from '$store/renderer/slices/user-preferences/user-preferences-slice';
  import { WorkspaceId } from '$shared/types/branded-ids';
  import LinkTooltip from './LinkTooltip.svelte';
  import { clearLinearLinkPreviewCache } from './linear-link-preview';
  import { hideLinkTooltip } from './link-tooltip-state.svelte';

  interface Props {
    failPreview?: boolean;
  }

  let { failPreview = false }: Props = $props();

  const WORKSPACE_ID = WorkspaceId('ws-linear-ct');
  const ISSUE_URL = 'https://linear.app/acme/issue/ENG-123/dark-mode-toggle-flickers';

  let container: HTMLDivElement;

  onMount(() => {
    clearLinearLinkPreviewCache();
    appStore.dispatch(clearWorkspaceInitializerPendingLinearPrefill());
    appStore.dispatch(setShowCreateModal(false));
    appStore.dispatch(setLinearLinkDefaultAction('show-choices'));

    const originalLinearIssue = appClient.integrations.linearIssue;
    appClient.integrations.linearIssue = async (identifier) => {
      if (failPreview) throw new Error('Linear is not configured.');
      return {
        id: 'linear-123',
        identifier,
        title: 'Dark mode toggle flickers on first paint',
        url: ISSUE_URL,
        teamName: 'Engineering',
        teamKey: 'ENG',
        state: 'In Progress',
        priority: 2,
        assignee: 'Mona Octocat',
        updatedAt: '2026-01-02T14:00:00.000Z',
      };
    };

    const stop = createGlobalLinkClickHandler(container, { workspaceId: WORKSPACE_ID });

    (window as unknown as Record<string, unknown>).__linearLinkCt = {
      snapshot: () => ({
        showCreateModal: appStore.state.sidebarNav.showCreateModal,
        pendingLinearPrefill: appStore.state.workspaceInitializer.pendingLinearPrefill,
      }),
      seedPrefill: () => {
        appStore.dispatch(
          setWorkspaceInitializerPendingLinearPrefill({
            workspace: 'acme',
            identifier: 'ENG-123',
            url: ISSUE_URL,
          }),
        );
      },
    };

    return () => {
      stop();
      hideLinkTooltip();
      hideLinkActionMenu();
      clearLinearLinkPreviewCache();
      appClient.integrations.linearIssue = originalLinearIssue;
    };
  });
</script>

<LinkTooltip />
<LinkActionMenu />

<div bind:this={container} class="grid gap-6 p-16" data-workspace-surface="ws-linear-ct">
  <a data-testid="linear-issue-link" href={ISSUE_URL}>ENG-123</a>
</div>
