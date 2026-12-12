<script lang="ts">
  import { onDestroy } from 'svelte';
  import { store } from '$store/renderer/store';
  import { admitLegacyPrincipal } from '../../../../../test/fixtures/principal-state';
  import {
    principalContextChanged,
    principalReceived,
  } from '$store/renderer/slices/principal/principal-slice';
  import {
    bulkUpsertSessions,
    clearAllSessions,
  } from '$store/renderer/slices/agent-session/agent-session-slice';
  import { AgentId, WorkspaceId } from '$shared/types/branded-ids';
  import { AgentStatus } from '$shared/types/agent.types';
  import { startRootStoreLifecycle } from '$store/renderer/root-store-lifecycle';
  import type { PanelTab } from '$store/renderer/slices/panel-layout/panel-layout-types';
  import { createPanelHeaderContext } from '$lib/components/layout/panel-system/panel-header-context.svelte';
  import PanelTabBar from '$lib/components/layout/panel-system/PanelTabBar.svelte';
  import AgentTabType from '../../AgentTabType.svelte';

  let { withSession = true }: { withSession?: boolean } = $props();

  const dispose = startRootStoreLifecycle(store, { startSagas: () => [] });
  const previousPrincipal = store.state.principal;
  admitLegacyPrincipal();
  const workspaceId = 'agent-panel-menu-ct';
  const agentId = 'agent-menu-ct';
  if (withSession) {
    store.dispatch(
      bulkUpsertSessions([
        {
          id: AgentId(agentId),
          workspaceId: WorkspaceId(workspaceId),
          backendSessionId: null,
          name: 'Menu acceptance agent',
          status: AgentStatus.Idle,
          turnInFlight: false,
          isResponding: false,
          permissionPolicy: null,
          effectivePermissionPolicy: 'allow',
          notificationsMuted: false,
          messages: [],
          createdAt: '2026-09-25T00:00:00.000Z',
          updatedAt: '2026-09-25T00:00:00.000Z',
        },
      ]),
    );
  }
  const tab: PanelTab = {
    id: 'agent-menu-tab',
    type: 'agent',
    title: 'Menu acceptance agent',
    agentId,
    closable: true,
  };
  const header = createPanelHeaderContext();
  onDestroy(() => {
    store.dispatch(clearAllSessions());
    dispose();
    store.dispatch(principalContextChanged(previousPrincipal.context));
    if (previousPrincipal.context && previousPrincipal.snapshot)
      store.dispatch(
        principalReceived(
          { context: previousPrincipal.context, invalidation: 0, presentationVersion: 0 },
          previousPrincipal.snapshot,
        ),
      );
  });
</script>

<!-- Real production snippets; no workspace record means no chat/backend lifecycle. -->
<section class="w-full overflow-hidden bg-background text-foreground">
  <PanelTabBar
    tabs={[tab]}
    activeTabId={tab.id}
    panelId="agent-menu-panel"
    {workspaceId}
    isFocused
    contentActions={header.actions.current}
  />
  <AgentTabType {tab} {workspaceId} isActive isPanelFocused />
</section>
