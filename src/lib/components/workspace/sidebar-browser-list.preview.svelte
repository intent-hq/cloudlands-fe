<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';

  export const preview = definePreview({
    id: 'sidebar-browser-list',
    title: 'Sidebar browser list',
    defaultState: 'mixed',
    states: {
      mixed: { props: { width: 260, targetOpen: false, showLoadError: false } },
      'target-open': { props: { width: 260, targetOpen: true, showLoadError: false } },
      narrow: { props: { width: 200, targetOpen: false, showLoadError: false } },
      'load-error-script': { props: { width: 520, targetOpen: false, showLoadError: true } },
    },
  });
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import { AgentStatus, WorkspaceStatus, type AgentSession } from '$shared/types';
  import { AgentId, WorkspaceId } from '$shared/types/branded-ids';
  import { store } from '$store/renderer/store';
  import { startPreviewStore } from '$store/renderer/preview-store-lifecycle';
  import { admitLegacyPrincipal } from '../../../test/fixtures/principal-state';
  import {
    removeWorkspaceEntity,
    setWorkspaceEntity,
  } from '$store/renderer/slices/workspace/workspace-slice';
  import {
    bulkUpsertSessions,
    removeSession,
  } from '$store/renderer/slices/agent-session/agent-session-slice';
  import {
    clearPanelLayout,
    initializeLayout,
  } from '$store/renderer/slices/panel-layout/panel-layout-slice';
  import { removeScript, setScriptsData } from '$store/renderer/slices/scripts/scripts-slice';
  import BrowserLoadErrorOverlay from '../browser/BrowserLoadErrorOverlay.svelte';
  import SidebarBrowserList from './SidebarBrowserList.svelte';

  let {
    width = 260,
    targetOpen = false,
    showLoadError = false,
  }: { width?: number; targetOpen?: boolean; showLoadError?: boolean } = $props();

  const WORKSPACE_ID = 'sidebar-browser-list-preview';
  const AGENT_ID = AgentId('sidebar-browser-agent-1');
  const timestamp = '2026-09-16T00:00:00.000Z';

  const agent: AgentSession = {
    id: AGENT_ID,
    workspaceId: WorkspaceId(WORKSPACE_ID),
    backendSessionId: AgentId('sidebar-browser-session-1'),
    name: 'Web Layout Designer',
    status: AgentStatus.Idle,
    messages: [],
    createdAt: timestamp,
    updatedAt: timestamp,
  };

  onMount(() => {
    const dispose = startPreviewStore(store);
    admitLegacyPrincipal();
    store.dispatch(
      setWorkspaceEntity({
        id: WorkspaceId(WORKSPACE_ID),
        branch: 'preview/sidebar-browser-list',
        changesets: [],
        timeline: [],
        conversationInfo: [],
        title: 'Sidebar browser list',
        path: '/tmp/sidebar-browser-list-preview',
        status: WorkspaceStatus.Active,
        createdAt: timestamp,
        updatedAt: timestamp,
        myRole: 'owner',
        canManage: true,
      }),
    );
    store.dispatch(bulkUpsertSessions([agent]));
    store.dispatch(
      setScriptsData(WORKSPACE_ID, [
        {
          id: 'preview-dev-script',
          name: 'dev',
          workspaceId: WORKSPACE_ID,
          command: 'pnpm dev',
          mode: 'service',
          category: 'dev',
          source: 'user',
          createdAt: timestamp,
          runtime: {
            status: 'running',
            restartCount: 0,
            detectedUrl: 'http://localhost:4321',
          },
        },
      ]),
    );
    return () => {
      store.dispatch(removeScript(WORKSPACE_ID, 'preview-dev-script'));
      store.dispatch(clearPanelLayout(WORKSPACE_ID));
      store.dispatch(removeSession(AGENT_ID));
      store.dispatch(removeWorkspaceEntity(WORKSPACE_ID));
      dispose();
    };
  });

  $effect(() => {
    const visibleTabs = [
      ...(targetOpen
        ? [
            {
              id: 'tab-dev',
              type: 'browser' as const,
              title: 'dev',
              browserUrl: 'http://localhost:4321/',
              closable: true,
            },
          ]
        : []),
      {
        id: 'tab-user',
        type: 'browser' as const,
        title: 'Interface reference',
        browserUrl: 'https://example.test/reference',
        closable: true,
      },
      {
        id: 'tab-agent',
        type: 'browser' as const,
        title: 'Live preview',
        browserUrl: 'http://localhost:59865/',
        ownerAgentId: String(AGENT_ID),
        ownerAgentName: 'Web Layout Designer',
        closable: true,
      },
    ];
    store.dispatch(
      initializeLayout(WORKSPACE_ID, {
        root: { type: 'panel', panelId: 'p1' },
        panels: {
          p1: {
            id: 'p1',
            tabs: visibleTabs,
            activeTabId: visibleTabs[0]?.id ?? null,
          },
        },
        hiddenTabs: [
          {
            id: 'tab-hidden-1',
            type: 'browser',
            title: "Sam Good's personal website",
            browserUrl: 'http://localhost:59865/',
            ownerAgentId: String(AGENT_ID),
            ownerAgentName: 'Web Layout Designer',
            closable: true,
          },
          {
            id: 'tab-hidden-2',
            type: 'browser',
            title: 'A deliberately long hidden browser page title for truncation',
            browserUrl: 'https://example.test/hidden',
            ownerAgentId: String(AGENT_ID),
            ownerAgentName: 'Web Layout Designer',
            closable: true,
          },
        ],
        focusedPanelId: 'p1',
        columnCount: 1,
      }),
    );
  });
</script>

{#if showLoadError}
  <div
    class="relative h-64 overflow-hidden rounded-lg border border-border bg-background text-foreground"
    style="width: {width}px;"
  >
    <BrowserLoadErrorOverlay
      errorMessage="Cannot connect to localhost:4321. The server may not be running."
      onRetry={() => {}}
      scriptRecovery={{
        scriptId: 'preview-dev-script',
        name: 'dev',
        running: true,
        busy: false,
        onRestart: () => {},
      }}
    />
  </div>
{:else}
  <div
    class="flex flex-col gap-2 rounded-lg border border-border bg-sidebar p-3 text-foreground"
    style="width: {width}px;"
  >
    <div class="px-2 type-caption font-medium text-muted-foreground">Browsers</div>
    <SidebarBrowserList workspaceId={WORKSPACE_ID} panelLayoutId={WORKSPACE_ID} />
  </div>
{/if}
