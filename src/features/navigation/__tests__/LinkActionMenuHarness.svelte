<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { createGlobalLinkClickHandler, handleLink } from '$features/navigation/link-handler';
  import LinkActionMenu from '$features/navigation/LinkActionMenu.svelte';
  import { hideLinkActionMenu } from '$features/navigation/link-action-menu-state.svelte';
  import { store } from '$store/renderer/store';
  import { WorkspaceId } from '$shared/types/branded-ids';
  import { WorkspaceStatus, type Workspace } from '$shared/types';
  import { setWorkspaceEntity } from '$store/renderer/slices/workspace/workspace-slice';
  import {
    initializeLayout,
    setRestoreStatus,
  } from '$store/renderer/slices/panel-layout/panel-layout-slice';
  import { selectPanelLayoutWorkspace } from '$store/renderer/slices/panel-layout/panel-layout-selectors';
  import { panelLayoutSaga } from '$store/renderer/slices/panel-layout/sagas/panel-layout-saga';
  import { workspaceNavigationTabSaga } from '$store/renderer/slices/workspace-navigation/sagas/workspace-navigation-tab-saga';
  import {
    setGithubLinkDefaultAction,
    setLinearLinkDefaultAction,
    setTerminalLinkDefaultAction,
  } from '$store/renderer/slices/user-preferences/user-preferences-slice';
  import { setShowCreateModal } from '$store/renderer/slices/sidebar-nav/sidebar-nav-slice';
  import {
    clearWorkspaceInitializerPendingGitHubPrefill,
    clearWorkspaceInitializerPendingLinearPrefill,
  } from '$store/renderer/slices/workspace-initializer/workspace-initializer-slice';
  import type {
    GithubLinkDefaultAction,
    LinearLinkDefaultAction,
    TerminalLinkDefaultAction,
  } from '$shared/utils/link-helpers';
  import { installMockElectronBridge } from '../../../test/ct-mock-electron-bridge';
  import { registerMockIpcHandler, unregisterMockIpcHandler } from '$shared/ipc-mock-router';
  import { admitLegacyPrincipal } from '../../../test/fixtures/principal-state';
  import { principalReceived } from '$store/renderer/slices/principal/principal-slice';

  let {
    githubLinkDefaultAction = 'show-choices',
    linearLinkDefaultAction = 'show-choices',
    terminalLinkDefaultAction = 'show-choices',
  }: {
    githubLinkDefaultAction?: GithubLinkDefaultAction;
    linearLinkDefaultAction?: LinearLinkDefaultAction;
    terminalLinkDefaultAction?: TerminalLinkDefaultAction;
  } = $props();

  const WORKSPACE_ID = WorkspaceId('ws-link-ct');
  const ORIGIN_WORKSPACE_ID = WorkspaceId('ws-origin-ct');
  const PR_URL = 'https://github.com/intent-hq/cloudlands-fe/pull/5328';
  const ISSUE_URL = 'https://github.com/intent-hq/cloudlands-fe/issues/42';
  const LINEAR_URL = 'https://linear.app/acme/issue/ENG-123/remember-link-choice';
  const TERMINAL_URL = 'https://example.com/docs/getting-started';

  let container: HTMLDivElement;
  let ready = $state(false);
  const external: Array<{ url: string }> = [];
  const copied: string[] = [];
  const previousBridge = typeof window !== 'undefined' ? window.electronAPI : undefined;
  let stopSagas: Array<() => void> = [];
  let stopGlobalClick: (() => void) | undefined;
  let restoreClipboard: (() => void) | undefined;

  function makeWorkspace(id: WorkspaceId, title: string): Workspace {
    const timestamp = '2026-12-20T00:00:00Z';
    return {
      id,
      title,
      path: `/workspaces/${id}`,
      worktreePath: `/workspaces/${id}`,
      branch: `feat/${id}`,
      baseRef: 'main',
      status: WorkspaceStatus.Active,
      createdAt: timestamp,
      updatedAt: timestamp,
      initialPrompt: title,
      changesets: [],
      timeline: [],
      conversationInfo: [],
    } as Workspace;
  }

  function handleTerminalClick(event: MouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    void handleLink(TERMINAL_URL, {
      workspaceId: WORKSPACE_ID,
      event,
      showActionMenuForWebLinks: true,
    });
  }

  function handleTerminalContextMenu(event: MouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    void handleLink(TERMINAL_URL, {
      workspaceId: WORKSPACE_ID,
      event,
      showActionMenuForWebLinks: true,
      showLinkChoices: true,
    });
  }

  onMount(() => {
    installMockElectronBridge({
      'workspace.findByPullRequest': () => ({
        workspaces: [
          {
            id: ORIGIN_WORKSPACE_ID,
            title: 'Original PR Workspace',
            archived: false,
            linkedAt: '2026-12-19T12:00:00Z',
          },
          {
            id: WORKSPACE_ID,
            title: 'Current Workspace',
            archived: false,
            linkedAt: '2026-12-20T00:00:00Z',
          },
        ],
      }),
    });

    registerMockIpcHandler('shell:openExternal', (payload) => {
      external.push(payload as { url: string });
    });
    registerMockIpcHandler('browser:resolve-url', (payload) => {
      const { url } = payload as { url: string };
      return { url, rewritten: false };
    });

    const originalClipboard = navigator.clipboard;
    const mockClipboard = {
      writeText: async (text: string) => {
        copied.push(text);
      },
    };
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: mockClipboard,
    });
    restoreClipboard = () => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: originalClipboard,
      });
    };

    stopSagas = [store.runSaga(panelLayoutSaga), store.runSaga(workspaceNavigationTabSaga)];
    admitLegacyPrincipal('owner');
    const admitted = store.state.principal;
    if (admitted.context && admitted.snapshot) {
      store.dispatch(
        principalReceived(
          { context: admitted.context, invalidation: 0, presentationVersion: 0 },
          {
            ...admitted.snapshot,
            capabilities: { ...admitted.snapshot.capabilities, prWorkspaceLookup: 1 },
          },
        ),
      );
    }

    store.dispatch(setGithubLinkDefaultAction(githubLinkDefaultAction));
    store.dispatch(setLinearLinkDefaultAction(linearLinkDefaultAction));
    store.dispatch(setTerminalLinkDefaultAction(terminalLinkDefaultAction));
    store.dispatch(setShowCreateModal(false));
    store.dispatch(clearWorkspaceInitializerPendingGitHubPrefill());
    store.dispatch(clearWorkspaceInitializerPendingLinearPrefill());

    store.dispatch(
      setWorkspaceEntity(makeWorkspace(WORKSPACE_ID, 'Current Workspace'), { detailRead: true }),
    );
    store.dispatch(
      setWorkspaceEntity(makeWorkspace(ORIGIN_WORKSPACE_ID, 'Original PR Workspace'), {
        detailRead: true,
      }),
    );

    for (const id of [WORKSPACE_ID, ORIGIN_WORKSPACE_ID]) {
      const panelId = `panel-${id}`;
      const tabId = `tab-${id}`;
      store.dispatch(
        initializeLayout(id, {
          root: { type: 'panel', panelId },
          focusedPanelId: panelId,
          canvasWidth: 1000,
          panels: {
            [panelId]: {
              id: panelId,
              activeTabId: tabId,
              tabs: [
                {
                  id: tabId,
                  type: 'agent',
                  title: 'Chat',
                  workspaceId: id,
                  closable: true,
                },
              ],
            },
          },
        }),
      );
      store.dispatch(setRestoreStatus(id, 'restored'));
    }

    stopGlobalClick = createGlobalLinkClickHandler(container, { workspaceId: WORKSPACE_ID });

    (window as unknown as Record<string, unknown>).__linkActionMenuCt = {
      snapshot: () => {
        const layout = selectPanelLayoutWorkspace.select(store.state, WORKSPACE_ID);
        const browserUrls = Object.values(layout?.panels ?? {}).flatMap((panel) =>
          panel.tabs.filter((tab) => tab.type === 'browser').map((tab) => tab.browserUrl ?? ''),
        );
        return {
          githubLinkDefaultAction: store.state.userPreferences.githubLinkDefaultAction,
          linearLinkDefaultAction: store.state.userPreferences.linearLinkDefaultAction,
          terminalLinkDefaultAction: store.state.userPreferences.terminalLinkDefaultAction,
          external: [...external],
          copied: [...copied],
          showCreateModal: store.state.sidebarNav.showCreateModal,
          pendingGitHubPrefill: store.state.workspaceInitializer.pendingGitHubPrefill,
          pendingLinearPrefill: store.state.workspaceInitializer.pendingLinearPrefill,
          browserUrls,
          pathname: window.location.pathname,
        };
      },
    };

    ready = true;
  });

  onDestroy(() => {
    stopGlobalClick?.();
    for (const stop of stopSagas) stop();
    hideLinkActionMenu();
    unregisterMockIpcHandler('shell:openExternal');
    unregisterMockIpcHandler('browser:resolve-url');
    restoreClipboard?.();
    if (typeof window !== 'undefined') {
      if (previousBridge === undefined) {
        delete (window as { electronAPI?: unknown }).electronAPI;
      } else {
        window.electronAPI = previousBridge;
      }
      delete (window as unknown as Record<string, unknown>).__linkActionMenuCt;
    }
  });
</script>

<LinkActionMenu />

<div
  data-ready={ready ? 'true' : 'false'}
  data-workspace-surface={WORKSPACE_ID}
  class="flex flex-col items-start gap-4 bg-background p-12 text-foreground"
>
  <div bind:this={container} class="flex flex-col items-start gap-4">
    <a
      data-testid="github-pr-link"
      href={PR_URL}
      class="type-body text-primary-ink underline underline-offset-2"
    >
      intent-hq/cloudlands-fe#5328
    </a>
    <a
      data-testid="github-issue-link"
      href={ISSUE_URL}
      class="type-body text-primary-ink underline underline-offset-2"
    >
      intent-hq/cloudlands-fe#42
    </a>
    <a
      data-testid="linear-issue-link"
      href={LINEAR_URL}
      class="type-body text-primary-ink underline underline-offset-2"
    >
      ENG-123
    </a>
  </div>
  <a
    data-testid="terminal-web-link"
    href={TERMINAL_URL}
    class="type-code text-primary-ink underline underline-offset-2"
    onclick={handleTerminalClick}
    oncontextmenu={handleTerminalContextMenu}
  >
    {TERMINAL_URL}
  </a>
</div>
