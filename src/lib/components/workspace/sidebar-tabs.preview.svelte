<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';
  import type { SidebarLocateTarget } from '$store/renderer/slices/app-layout/app-layout-types';

  interface Props {
    side?: 'left' | 'right';
    active?: boolean;
    collapsed?: boolean;
    width?: number;
    height?: number;
    sidebarWidth?: number;
    items?: number;
    loading?: boolean;
    collaborator?: boolean;
    manager?: boolean;
    terminals?: number;
    locate?: SidebarLocateTarget;
    nestedNote?: boolean;
    /** Loaded delegated children nested under one top-level agent's collapsed group. */
    delegated?: number;
    delegatedParent?: number;
    /** Delays the initial file tree, as on a cold explorer. */
    treeDelay?: number;
    /** Simulated folder-expansion latency for file reveal. */
    revealDelay?: number;
    filesError?: boolean;
    initialSection?: string;
    initialSections?: string[];
    extraFiles?: number;
    scriptsState?: 'ready' | 'empty' | 'loading' | 'retry';
    navigationEnabled?: boolean;
    /** Plain-folder workspace: no git, so Changes, branch and PRs hide. */
    plainFolder?: boolean;
    /** Seeds a browser tab, which marks Browsers in use. */
    browserTab?: boolean;
    /**
     * The daemon advertises `guestBrowserTabs: 1`. With `collaborator`, the
     * guest sees the owner's agent tab as a mirror next to its own tab.
     */
    guestBrowserTabs?: boolean;
  }

  export const preview = definePreview<Props>({
    id: 'sidebar-tabs',
    title: 'Workspace sidebar tabs',
    defaultState: 'default',
    states: {
      default: { props: {} },
      'plain-folder': { props: { plainFolder: true, initialSections: ['agents', 'files'] } },
      'plain-folder-git-comparison': { props: { initialSections: ['agents', 'files'] } },
      'multiple-panes': { props: { initialSections: ['agents', 'context'] } },
      'multiple-uneven': { props: { initialSections: ['agents', 'context', 'files'], items: 1 } },
      'multiple-uneven-long': {
        props: { initialSections: ['agents', 'changes', 'files'], items: 1, extraFiles: 200 },
      },
      'multiple-short': {
        props: { initialSections: ['agents', 'context', 'files'], height: 440, items: 40 },
      },
      collapsed: { props: { collapsed: true } },
      right: { props: { side: 'right', collapsed: true } },
      narrow: { props: { width: 420, sidebarWidth: 280, collapsed: true } },
      short: { props: { height: 360 } },
      'long-content': { props: { items: 40, sidebarWidth: 280 } },
      empty: { props: { items: 0 } },
      loading: { props: { items: 0, loading: true } },
      collaborator: { props: { collaborator: true, collapsed: true } },
      'guest-browsers': {
        props: { collaborator: true, guestBrowserTabs: true, initialSections: ['browser'] },
      },
      manager: { props: { manager: true, terminals: 1, collapsed: true } },
      'files-error': { props: { filesError: true } },
      'last-section': { props: { initialSection: 'shell' } },
      'tabs-narrow': { props: { width: 360, sidebarWidth: 280 } },
      'long-files': { props: { collapsed: true, extraFiles: 200 } },
      'short-collapsed': { props: { collapsed: true, height: 360, items: 200 } },
      'empty-collapsed': { props: { collapsed: true, items: 0 } },
      'no-browser-tabs-or-shells': {
        props: { browserTab: false, scriptsState: 'empty', initialSections: ['shell', 'files'] },
      },
      'shell-empty': { props: { initialSection: 'shell', scriptsState: 'empty', terminals: 1 } },
      'shell-loading': {
        props: { initialSection: 'shell', scriptsState: 'loading' },
      },
      'shell-retry': { props: { initialSection: 'shell', scriptsState: 'retry' } },
      'reveal-nested-note': {
        props: {
          nestedNote: true,
          initialSection: 'context',
          locate: { sidebarTabId: 'notes', type: 'note', noteId: 'sidebar-preview-note-9' },
        },
      },
    },
  });
</script>

<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import {
    startFileRevealPreview,
    startSidebarNavigationPreview,
  } from './sidebar-tabs.preview-fixtures';
  import type { AgentSession, FileNode } from '$shared/types';
  import { Textarea } from '$lib/components/ui/textarea';
  import { Button } from '$lib/components/ui/button';
  import WorkspaceLayout from './WorkspaceLayout.svelte';
  import MultiSelectTabbedSidebar from './MultiSelectTabbedSidebar.svelte';
  import { store } from '$store/renderer/store';
  import { startPreviewStore } from '$store/renderer/preview-store-lifecycle';
  import {
    setWorkspaceEntity,
    removeWorkspaceEntity,
    setWorkspaceHasLoaded,
  } from '$store/renderer/slices/workspace/workspace-slice';
  import { bulkUpsertSessions } from '$store/renderer/slices/agent-session/agent-session-slice';
  import {
    setAgents,
    setDelegatedCounts,
    setDelegatedParentLoaded,
    setIsLoadingAgents,
    setScopeCounts,
  } from '$store/renderer/slices/workspace-agents/workspace-agents-slice';
  import { loadWorkspaceNotesSucceeded } from '$store/renderer/slices/workspace-notes/workspace-notes-slice';
  import {
    initializeLayout,
    clearPanelLayout,
  } from '$store/renderer/slices/panel-layout/panel-layout-slice';
  import { hydrateWorkspaceSidebarUi } from '$store/renderer/slices/sidebar-nav/sidebar-nav-slice';
  import { selectActiveTab } from '$store/renderer/slices/panel-layout/panel-layout-selectors';
  import { setCollapsed } from '$store/renderer/slices/ui-layout/ui-layout-slice';
  import {
    setChangesData,
    setHasLoadedInitialData,
  } from '$store/renderer/slices/changes/changes-slice';
  import {
    setRootNode,
    setFileExplorerInitialized,
    setFileExplorerWorkspacePath,
    setFileExplorerError,
  } from '$store/renderer/slices/file-explorer/file-explorer-slice';
  import {
    setScriptsData,
    setScriptsInitialized,
    setScriptListState,
  } from '$store/renderer/slices/scripts/scripts-slice';
  import { loadWorkspaceTerminals } from '$store/renderer/slices/terminals/terminals-slice';
  import { locateItemInSidebarRequested } from '$store/renderer/slices/app-layout/app-layout-slice';
  import { principalReceived } from '$store/renderer/slices/principal/principal-slice';
  import { selectPrincipalActionContext } from '$store/renderer/slices/principal/principal-selectors';
  import { setLabsMultiplayerEnabled } from '$store/renderer/slices/user-preferences/user-preferences-slice';
  import { ChangeStage } from '$features/file-tracking/types';
  import { installChangesSummaryMocks } from './sidebar/changes-summary.preview-fixtures';
  import { admitLegacyPrincipal } from '../../../test/fixtures/principal-state';

  let {
    side = 'left',
    active = true,
    collapsed = false,
    width = 1040,
    height = 680,
    sidebarWidth = 320,
    items = 12,
    loading = false,
    collaborator = false,
    manager = false,
    terminals = 0,
    locate,
    nestedNote = false,
    revealDelay,
    treeDelay,
    delegated = 0,
    delegatedParent = 1,
    filesError = false,
    initialSection = 'overview',
    initialSections,
    extraFiles = 0,
    scriptsState = 'ready',
    browserTab = true,
    guestBrowserTabs = false,
    navigationEnabled = false,
    plainFolder = false,
  }: Props = $props();
  const workspaceId = 'sidebar-tabs-preview';
  const timestamp = '2026-10-20T12:00:00Z';
  const root = '/preview/sidebar-tabs';
  let activationCount = $state(0);
  let fileRevealCount = $state(0);
  const activeTab$ = selectActiveTab(workspaceId);
  const dispose = startPreviewStore(store, () => [
    ...(navigationEnabled ? startSidebarNavigationPreview(() => (activationCount += 1)) : []),
    ...(revealDelay === undefined
      ? []
      : [startFileRevealPreview(root, revealDelay, () => (fileRevealCount += 1))]),
  ]);
  const initialCollapsed = store.state.uiLayout.sidebarCollapsed;
  const restoreMocks = untrack(() => installChangesSummaryMocks(workspaceId, 'feat/sidebar-tabs'));
  let treeTimer: ReturnType<typeof setTimeout> | undefined;
  let draft = $state('Keep the navigation quiet and give the work room to breathe.');

  untrack(() => {
    admitLegacyPrincipal(
      collaborator || manager ? 'guest' : 'owner',
      guestBrowserTabs ? { guestBrowserTabs: 1 } : {},
    );
    if (manager) {
      store.dispatch(setLabsMultiplayerEnabled(true));
      const { context, snapshot, invalidation, presentationVersion } = store.state.principal;
      if (!context || !snapshot) throw new Error('Preview principal was not admitted');
      store.dispatch(
        principalReceived(
          { context, invalidation, presentationVersion },
          {
            ...snapshot,
            principal: {
              ...snapshot.principal,
              hostRole: 'guest',
              isAdministrator: false,
              hostMembershipRevision: 1,
            },
            capabilities: {
              ...snapshot.capabilities,
              hostMembership: true,
              workspaceGuestRoles: true,
            },
          },
        ),
      );
      store.dispatch(
        setWorkspaceHasLoaded(
          true,
          store.state.connections.windowBackendId,
          selectPrincipalActionContext.select(store.state),
        ),
      );
    }
    store.dispatch(
      setWorkspaceEntity({
        id: workspaceId,
        title: 'Refine workspace navigation',
        statusMessage: 'Making room for the work that matters.',
        taskStats: { total: 0, completed: 0, inProgress: 0 },
        ...(plainFolder
          ? { plainFolder: true, branch: '', repositoryPath: '/Users/me/Documents/Notes' }
          : {
              repositoryOwner: 'intent-hq',
              repositoryName: 'intent',
              repositoryPath: root,
              worktreePath: root,
              branch: 'feat/sidebar-tabs',
              baseRef: 'main',
            }),
        path: root,
        myRole: manager ? 'manager' : collaborator ? 'collaborator' : 'owner',
        status: 'active',
        createdAt: timestamp,
        updatedAt: timestamp,
        pullRequests: [
          {
            id: 'sidebar-preview-pr',
            number: 7434,
            title: 'Refine workspace navigation',
            url: 'https://github.com/intent-hq/intent/pull/7434',
            status: 'OPEN',
            createdAt: timestamp,
            updatedAt: timestamp,
          },
        ],
      } as never),
    );
    const names = [
      'Sidebar design',
      'Review interactions',
      'Polish motion',
      'Keyboard navigation',
      'A careful review of a very long workspace navigation and accessibility proposal',
      'Refine spacing',
    ];
    const agents = Array.from({ length: items }, (_, index) => ({
      id: `sidebar-preview-agent-${index}`,
      workspaceId,
      name: names[index % names.length],
      status: index === 0 ? 'active' : index === 2 ? 'error' : 'idle',
      isStreaming: index === 0,
      isProcessing: index === 0,
      messages: [],
      lastUserMessage: 'Make the sidebar easier to use.',
      lastAgentResponse:
        index === 0
          ? 'Refining the navigation and preserving your place.'
          : 'The changes are ready for a look.',
      createdAt: timestamp,
      updatedAt: timestamp,
    })) as unknown as AgentSession[];
    const parentId = `sidebar-preview-agent-${delegatedParent}`;
    const children = Array.from({ length: delegated }, (_, index) => ({
      id: `sidebar-preview-delegate-${index}`,
      workspaceId,
      name: `Delegate ${index + 1}`,
      parentAgentId: parentId,
      status: 'idle',
      messages: [],
      createdAt: timestamp,
      updatedAt: timestamp,
    })) as unknown as AgentSession[];
    store.dispatch(
      bulkUpsertSessions([...agents, ...children], { preserveExplicitRuntimeFlags: false }),
    );
    store.dispatch(setAgents(workspaceId, [...agents, ...children]));
    if (delegated > 0) {
      // Per-parent mode: the group renders collapsed from its count with children already loaded.
      store.dispatch(setScopeCounts(workspaceId, { topLevel: items, delegated, background: 0 }));
      store.dispatch(
        setDelegatedCounts(workspaceId, {
          running: 0,
          byParent: { [parentId]: { total: delegated, running: 0 } },
        }),
      );
      store.dispatch(setDelegatedParentLoaded(workspaceId, parentId, true));
    }
    store.dispatch(setIsLoadingAgents(workspaceId, loading));
    store.dispatch(
      loadWorkspaceNotesSucceeded([workspaceId], {
        [workspaceId]: Array.from({ length: Math.min(items, 12) }, (_, index) => ({
          id: index === 0 ? 'spec' : `sidebar-preview-note-${index}`,
          workspaceId,
          title: [
            'Spec',
            'Interaction notes',
            'Navigation sketches',
            'A long note title about keeping workspace state intact',
          ][index % 4],
          content: 'Keep navigation compact and preserve the active task.',
          contentType: 'markdown',
          tags: [],
          isPinned: index === 0,
          isArchived: false,
          parentId:
            nestedNote && (index === 8 || index === 9)
              ? `sidebar-preview-note-${index - 1}`
              : undefined,
          visibility: 'private',
          createdAt: timestamp,
          updatedAt: timestamp,
        })),
      } as never),
    );
    store.dispatch(
      initializeLayout(workspaceId, {
        root: { type: 'panel', panelId: 'sidebar-preview-panel' },
        panels: {
          'sidebar-preview-panel': {
            id: 'sidebar-preview-panel',
            tabs: [
              {
                id: 'sidebar-preview-note-tab',
                type: 'note',
                title: 'Spec',
                workspaceId,
                noteId: 'spec',
                closable: true,
              },
              ...(guestBrowserTabs
                ? [
                    {
                      // The owner's agent tab, hosted on the owner's desktop: a mirror here.
                      id: 'sidebar-preview-owner-browser',
                      type: 'browser' as const,
                      title: 'Dev server · localhost:5173',
                      workspaceId,
                      browserUrl: 'http://localhost:5173/',
                      hostClientId: 'owner-desktop',
                      ownerAgentId: 'sidebar-preview-agent-0',
                      ownerAgentName: 'Workspace navigation',
                      closable: true,
                    },
                  ]
                : []),
              ...(browserTab
                ? [
                    {
                      id: 'sidebar-preview-browser',
                      type: 'browser' as const,
                      title: 'Design reference',
                      workspaceId,
                      browserUrl: 'https://intentapp.dev',
                      closable: true,
                    },
                  ]
                : []),
            ],
            activeTabId: 'sidebar-preview-note-tab',
          },
        },
        focusedPanelId: 'sidebar-preview-panel',
      }),
    );
    store.dispatch(
      hydrateWorkspaceSidebarUi(workspaceId, {
        selectedTabIds: initialSections ?? [initialSection],
      }),
    );
    store.dispatch(setCollapsed(collapsed));
    store.dispatch(
      setChangesData(
        workspaceId,
        [
          {
            id: 'sidebar-change',
            file: 'src/Sidebar.svelte',
            relativePath: 'src/Sidebar.svelte',
            status: 'modified',
            stage: ChangeStage.Unstaged,
            stats: { additions: 42, deletions: 68 },
            attribution: { manual: true, timestamp: 0 },
          },
        ],
        false,
        1,
      ),
    );
    store.dispatch(setHasLoadedInitialData(workspaceId, true));
    store.dispatch(setFileExplorerWorkspacePath(workspaceId, root));
    const loadTree = () => {
      store.dispatch(
        setRootNode(workspaceId, {
          name: 'sidebar-tabs',
          path: root,
          type: 'directory',
          children: [
            {
              name: 'src',
              path: `${root}/src`,
              type: 'directory',
              children: [
                { name: 'Sidebar.svelte', path: `${root}/src/Sidebar.svelte`, type: 'file' },
              ],
            },
            { name: 'package.json', path: `${root}/package.json`, type: 'file' },
            { name: 'README.md', path: `${root}/README.md`, type: 'file' },
            ...Array.from({ length: extraFiles }, (_, index) => ({
              name: `file-${index}.ts`,
              path: `${root}/file-${index}.ts`,
              type: 'file',
            })),
          ],
        } as FileNode),
      );
      store.dispatch(setFileExplorerInitialized(workspaceId, true));
    };
    if (treeDelay === undefined) loadTree();
    else treeTimer = setTimeout(loadTree, treeDelay);
    if (filesError)
      store.dispatch(setFileExplorerError(workspaceId, 'The workspace files could not be loaded.'));
    store.dispatch(
      setScriptsData(
        workspaceId,
        scriptsState === 'ready'
          ? [
              {
                id: 'sidebar-dev-server',
                workspaceId,
                name: 'Preview server',
                command: 'pnpm dev',
                mode: 'service',
                purpose: 'saved',
                category: 'dev',
                source: 'user',
                createdAt: timestamp,
                runtime: { status: 'running', restartCount: 0 },
              },
            ]
          : [],
      ),
    );
    store.dispatch(
      setScriptsInitialized(workspaceId, scriptsState === 'ready' || scriptsState === 'empty'),
    );
    store.dispatch(setScriptListState(workspaceId, scriptsState === 'loading'));
    store.dispatch(
      loadWorkspaceTerminals(
        workspaceId,
        Array.from({ length: terminals }, (_, index) => ({
          id: `sidebar-preview-terminal-${index}`,
          name: index === 0 ? 'Preview terminal' : `Terminal ${index + 1}`,
          workspaceId,
          createdAt: timestamp,
        })),
        { isOpen: false, activeTerminalId: null },
        'sidebar-tabs-preview',
      ),
    );
  });

  onDestroy(() => {
    clearTimeout(treeTimer);
    restoreMocks();
    store.dispatch(setCollapsed(initialCollapsed));
    store.dispatch(clearPanelLayout(workspaceId));
    store.dispatch(removeWorkspaceEntity(workspaceId));
    dispose();
  });
</script>

{#snippet sidebar()}
  <MultiSelectTabbedSidebar
    {workspaceId}
    {active}
    onCreateNote={() => {}}
    onCreateAgent={() => {}}
  />
{/snippet}

{#snippet content()}
  <div
    class="h-full w-full min-w-0 overflow-auto rounded-tl-lg bg-background px-8 py-7 text-foreground"
    data-sidebar-preview-main
  >
    <div class="mx-auto max-w-xl">
      <p class="mb-5 text-sm text-muted-foreground">Spec</p>
      <h1 class="mb-5 text-xl font-medium tracking-tight">A little less interface.</h1>
      <p class="mb-6 text-sm leading-relaxed text-muted-foreground">
        Keep the workspace focused. Move between conversations, context, changes, and files without
        losing your place.
      </p>
      <Textarea
        bind:value={draft}
        aria-label="Workspace draft"
        class="min-h-36 resize-none bg-transparent text-sm leading-relaxed"
        data-sidebar-preview-draft
      />
      {#if locate}
        <Button
          variant="ghost"
          size="sm"
          class="mt-4"
          data-sidebar-preview-locate
          onclick={() => store.dispatch(locateItemInSidebarRequested(workspaceId, locate))}
        >
          Reveal in sidebar
        </Button>
      {/if}
    </div>
  </div>
{/snippet}

<div
  style:width={`${width}px`}
  style:height={`${height}px`}
  class="overflow-hidden bg-sidebar"
  data-sidebar-tabs-preview
  data-sidebar-activation-count={activationCount}
  data-sidebar-file-reveal-count={fileRevealCount}
  data-sidebar-destination-type={$activeTab$?.type}
  data-sidebar-destination-id={$activeTab$?.agentId ?? $activeTab$?.noteId ?? $activeTab$?.id}
>
  <WorkspaceLayout
    {workspaceId}
    {sidebar}
    {content}
    sidebarSide={side}
    sidebarDefaultWidth={sidebarWidth}
    sidebarMinWidth={280}
    sidebarStorageKey={`workspace-left-panel-width:${workspaceId}-${side}-${sidebarWidth}`}
    sidebarExpandedStorageKey={`workspace-left-panel-expanded-width:${workspaceId}`}
  />
</div>
