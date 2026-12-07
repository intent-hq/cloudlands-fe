<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import LinkActionMenu from '$features/navigation/LinkActionMenu.svelte';
  import { hideLinkActionMenu } from '$features/navigation/link-action-menu-state.svelte';
  import { TerminalAdapter } from '../TerminalAdapter';
  import type { TerminalsClient } from '$lib/client';
  import { store } from '$store/renderer/store';
  import { ROOT_WORKSPACE_ID, WorkspaceId } from '$shared/types/branded-ids';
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
    setTerminalLinkDefaultAction,
  } from '$store/renderer/slices/user-preferences/user-preferences-slice';
  import { setShowCreateModal } from '$store/renderer/slices/sidebar-nav/sidebar-nav-slice';
  import { clearWorkspaceInitializerPendingGitHubPrefill } from '$store/renderer/slices/workspace-initializer/workspace-initializer-slice';
  import type {
    GithubLinkDefaultAction,
    TerminalLinkDefaultAction,
  } from '$shared/utils/link-helpers';
  import { installMockElectronBridge } from '../../../test/ct-mock-electron-bridge';
  import { registerMockIpcHandler, unregisterMockIpcHandler } from '$shared/ipc-mock-router';
  import { admitLegacyPrincipal } from '../../../test/fixtures/principal-state';
  import { principalReceived } from '$store/renderer/slices/principal/principal-slice';

  let {
    workspaceId = 'ws-terminal',
    panelId = 'panel-terminal',
    buffer = '',
    githubLinkDefaultAction = 'show-choices',
    terminalLinkDefaultAction = 'show-choices',
  }: {
    workspaceId?: string;
    panelId?: string;
    buffer?: string;
    githubLinkDefaultAction?: GithubLinkDefaultAction;
    terminalLinkDefaultAction?: TerminalLinkDefaultAction;
  } = $props();

  let terminalHost: HTMLDivElement;
  let adapter: TerminalAdapter | null = null;
  let ready = $state(false);

  const external: unknown[] = [];
  const resolvedUrls: unknown[] = [];
  const previousBridge = typeof window !== 'undefined' ? window.electronAPI : undefined;

  function makeWorkspace(id: WorkspaceId, title: string): Workspace {
    const timestamp = '2026-12-06T00:00:00Z';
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

  let stopSagas: Array<() => void> = [];

  onMount(async () => {
    const ownerId = WorkspaceId('ws-terminal');
    const originId = WorkspaceId('ws-origin');
    const termId = 'pty-test-1';

    installMockElectronBridge({
      'workspace.findByPullRequest': () => ({
        workspaces: [
          {
            id: originId,
            title: 'Original PR Workspace',
            archived: false,
            linkedAt: '2026-12-05T12:00:00Z',
          },
          {
            id: ownerId,
            title: 'Current Terminal Workspace',
            archived: false,
            linkedAt: '2026-12-06T00:00:00Z',
          },
        ],
      }),
    });
    registerMockIpcHandler('shell:openExternal', (payload) => {
      external.push(payload);
    });
    registerMockIpcHandler('browser:resolve-url', (payload) => {
      resolvedUrls.push(payload);
      const { url } = payload as { url: string };
      if (url.includes('daemon.localhost')) {
        return { url: 'http://127.0.0.1:5988/', rewritten: true, requestedUrl: url };
      }
      if (url.includes('localhost:5173')) {
        return { url: 'http://127.0.0.1:45173/', rewritten: true, requestedUrl: url };
      }
      return { url, rewritten: false };
    });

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
    store.dispatch(setTerminalLinkDefaultAction(terminalLinkDefaultAction));
    store.dispatch(setShowCreateModal(false));
    store.dispatch(clearWorkspaceInitializerPendingGitHubPrefill());
    store.dispatch(
      setWorkspaceEntity(makeWorkspace(ownerId, 'Current Terminal Workspace'), {
        detailRead: true,
      }),
    );
    store.dispatch(
      setWorkspaceEntity(makeWorkspace(originId, 'Original PR Workspace'), { detailRead: true }),
    );

    for (const id of [ownerId, originId]) {
      const pid = id === ownerId ? panelId : `panel-${id}`;
      const tabId = `tab-${id}`;
      store.dispatch(
        initializeLayout(id, {
          root: { type: 'panel', panelId: pid },
          focusedPanelId: pid,
          canvasWidth: 1000,
          panels: {
            [pid]: {
              id: pid,
              activeTabId: tabId,
              tabs: [
                {
                  id: tabId,
                  type: 'terminal',
                  terminalId: termId,
                  title: 'Terminal',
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

    const fakeTerminals: TerminalsClient = {
      list: async () => ({
        terminals: [{ id: termId, name: 'Shell', isConnected: true, isExecuting: true }],
        daemonBootId: 'boot-ct',
      }),
      create: async () => ({ success: true, id: termId }),
      write: async () => ({ success: true }),
      resize: async () => ({ success: true }),
      kill: async () => ({ success: true }),
      getBuffer: async () => buffer,
      output: async () => buffer,
      subscribeEvents: () => () => {},
      subscribe: () => () => {},
    };

    adapter = new TerminalAdapter({
      workspaceId: workspaceId === ROOT_WORKSPACE_ID ? ROOT_WORKSPACE_ID : workspaceId,
      terminalId: termId,
      container: terminalHost,
      appClient: { terminals: fakeTerminals },
    });

    await adapter.initialize(false);
    // Flush xterm's async write queue, then wait one paint before marking ready.
    const xtermInstance = (
      adapter as unknown as { xterm: { write(data: string, cb?: () => void): void } }
    ).xterm;
    await new Promise<void>((resolve) => xtermInstance.write('', resolve));
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

    (window as unknown as Record<string, unknown>).__terminalLinkClickTest = {
      cellPoint(row: number, col: number) {
        const screen = terminalHost.querySelector('.xterm-screen');
        if (!screen) throw new Error('xterm-screen not mounted');
        const rect = screen.getBoundingClientRect();
        const xterm = (adapter as unknown as { xterm: { cols: number; rows: number } }).xterm;
        const cellW = rect.width / xterm.cols;
        const cellH = rect.height / xterm.rows;
        return {
          x: rect.left + (col + 0.5) * cellW,
          y: rect.top + (row + 0.5) * cellH,
        };
      },
      snapshot() {
        return JSON.parse(
          JSON.stringify({
            external,
            resolvedUrls,
            layout: selectPanelLayoutWorkspace.select(store.state, ownerId),
            pendingGitHubPrefill: store.state.workspaceInitializer.pendingGitHubPrefill,
            showCreateModal: store.state.sidebarNav.showCreateModal,
            pathname: window.location.pathname,
            openWorkspaceTabs: store.state.tabState.openTabs,
            isTextareaFocused:
              document.activeElement?.classList.contains('xterm-helper-textarea') ?? false,
          }),
        );
      },
    };

    ready = true;
  });

  onDestroy(() => {
    hideLinkActionMenu();
    adapter?.dispose({ killPty: false });
    adapter = null;
    for (const stop of stopSagas) stop();
    stopSagas = [];
    unregisterMockIpcHandler('shell:openExternal');
    unregisterMockIpcHandler('browser:resolve-url');
    if (typeof window !== 'undefined') {
      delete (window as unknown as Record<string, unknown>).__terminalLinkClickTest;
      if (previousBridge) {
        window.electronAPI = previousBridge;
      } else {
        delete (window as Partial<Window>).electronAPI;
      }
    }
  });
</script>

<LinkActionMenu />

<div
  class="bg-background text-foreground p-4"
  data-terminal-link-harness
  data-ready={ready}
  data-panel-id={panelId || undefined}
  style="width: 820px; height: 420px;"
>
  <div
    bind:this={terminalHost}
    class="h-full w-full overflow-hidden rounded border border-border"
  ></div>
</div>
