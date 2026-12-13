<script lang="ts">
  import { onDestroy } from 'svelte';
  import type { WorkspaceId } from '$shared/types/branded-ids';
  import RetainedWorkspaceSurfaces from '../../RetainedWorkspaceSurfaces.svelte';
  import WorkspaceSurface from '../../WorkspaceSurface.svelte';
  import { makeScriptsFixture } from '../../../../../../test/fixtures/scripts';
  import { admitLegacyPrincipal } from '../../../../../../test/fixtures/principal-state';
  import { startRootStoreLifecycle } from '$store/renderer/root-store-lifecycle';
  import { store } from '$store/renderer/store';
  import { setWorkspaceEntity } from '$store/renderer/slices/workspace/workspace-slice';
  import { initializeLayout } from '$store/renderer/slices/panel-layout/panel-layout-slice';
  import {
    setActiveScriptsData,
    setScriptListState,
    setScriptsInitialized,
  } from '$store/renderer/slices/scripts/scripts-slice';
  import {
    closeTerminalOverlay,
    openTerminalOverlay,
    selectScript,
  } from '$store/renderer/slices/terminals/terminals-slice';

  const workspaceId = 'ws-vertical-shift' as WorkspaceId;
  const disposeStore = startRootStoreLifecycle(store, { startSagas: () => [] });
  admitLegacyPrincipal();

  const scripts = makeScriptsFixture().slice(0, 1);
  store.dispatch(
    setWorkspaceEntity({
      id: workspaceId,
      title: 'lull.baby',
      branch: 'shy-squirrel',
      repositoryOwner: 'intent-hq',
      repositoryName: 'intent',
      myRole: 'owner',
      canManage: true,
      path: '/tmp/ws-vertical-shift',
      status: 'active',
      createdAt: scripts[0].createdAt,
      updatedAt: scripts[0].createdAt,
    } as never),
  );
  store.dispatch(setScriptListState(workspaceId, false, undefined, true));
  store.dispatch(setActiveScriptsData(workspaceId, scripts));
  store.dispatch(setScriptsInitialized(workspaceId, true));
  store.dispatch(
    initializeLayout(workspaceId, {
      root: { type: 'panel', panelId: 'p1' },
      panels: { p1: { id: 'p1', tabs: [], activeTabId: null } },
      focusedPanelId: 'p1',
    }),
  );

  onDestroy(disposeStore);
</script>

<div class="flex h-screen w-screen flex-col overflow-clip bg-background text-foreground">
  <div class="h-9 shrink-0" data-testid="fake-titlebar">
    <!-- i18n-ignore (test fixture controls) -->
    <button
      type="button"
      data-testid="open-drawer"
      onclick={() => {
        store.dispatch(selectScript(workspaceId, scripts[0].id));
        store.dispatch(openTerminalOverlay(workspaceId));
      }}
    >
      Open drawer
    </button>
    <!-- i18n-ignore (test fixture controls) -->
    <button
      type="button"
      data-testid="close-drawer"
      onclick={() => store.dispatch(closeTerminalOverlay(workspaceId))}
    >
      Close drawer
    </button>
  </div>
  <main
    class="workspace-main flex min-h-0 min-w-0 flex-1 flex-col overflow-clip rounded-xl border border-border bg-sidebar"
    data-testid="workspace-main-shell"
  >
    <div class="flex-1 min-h-0 overflow-clip" data-testid="workspace-content-slot">
      <RetainedWorkspaceSurfaces
        activeWorkspaceId={workspaceId}
        openWorkspaceIds={[workspaceId]}
        workspaceEntityIds={[workspaceId]}
      >
        {#snippet children(retainedId: string, active: boolean)}
          <WorkspaceSurface workspaceId={retainedId} {active} />
        {/snippet}
      </RetainedWorkspaceSurfaces>
    </div>
  </main>
</div>
