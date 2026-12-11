<script lang="ts">
  import { isCmdClickModifier } from '$shared/utils/link-helpers';
  import WorkspaceHomePanelGate from '$features/workspace-home/components/WorkspaceHomePanelGate.svelte';
  import './multi-select-sidebar-transitions.css';
  import WorkspaceRelatedList from '$features/workspace-lineage/WorkspaceRelatedList.svelte';
  import {
    selectCanStartWorkspaceFrom,
    selectWorkspaceLineageRows,
    selectWorkspaceParentMissing,
  } from '$features/workspace-lineage/workspace-lineage-selectors';
  import { shouldLoadRetiredRelatives } from '$features/workspace-lineage/workspace-lineage';
  import { openNewWorkspaceFrom } from '$features/workspace-lineage/open-new-workspace-from';
  import { openRelatedWorkspace } from '$features/workspace-lineage/open-related-workspace';
  import { retiredWorkspacesOptIn } from '$lib/utils/retired-workspaces-opt-in.svelte';
  import {
    selectStagedWorkingChanges,
    selectUnstagedWorkingChanges,
  } from '$store/renderer/slices/changes/changes-selectors';
  import { getPanelLayoutManager } from '$features/layout/panel-layout-adapter';
  import {
    selectActiveTab,
    selectAllTabs,
    selectFocusedPanelId,
  } from '$store/renderer/slices/panel-layout/panel-layout-selectors';
  import OpenComboButton from '$features/external-editors/components/OpenComboButton.svelte';
  import NotesTidyUpModal from '$features/notes/components/NotesTidyUpModal.svelte';
  import {
    markNoteRead,
    refreshUnreadNotes,
  } from '$store/renderer/slices/note-read-tracking/note-read-tracking-slice';
  import {
    fetchBackgroundAgentsRequested,
    fetchDelegatedAgentsRequested,
    fetchOrphanedDelegatedAgentsRequested,
    fetchRetiredAgentsRequested,
    restoreRetiredAgentRequested,
  } from '$store/renderer/slices/workspace-agents/workspace-agents-slice';
  import {
    selectAllWorkspaceAgents,
    selectBackgroundAgentsLoaded,
    selectDelegatedAgentsLoaded,
    selectDelegatedCounts,
    selectIsLoadingAgents,
    selectIsLoadingBackgroundAgents,
    selectIsLoadingDelegatedAgents,
    selectIsLoadingOrphanedDelegatedAgents,
    selectIsLoadingRetiredAgents,
    selectLoadedDelegatedParentIds,
    selectLoadingDelegatedParentIds,
    selectOrphanedDelegatedAgentIds,
    selectOrphanedDelegatedAgentsLoaded,
    selectRetiredAgentsLoaded,
    selectRetiredCount,
    selectScopeCounts,
  } from '$store/renderer/slices/workspace-agents/workspace-agents-selectors';
  import { selectAgentIsRunning } from '$store/renderer/slices/agent-session/agent-session-selectors';
  import { cn } from '$lib/utils';
  import { scrollFade } from '$lib/actions/scroll-fade';
  import {
    locateItemInSidebarConsumed,
    openAgentTabRequested,
  } from '$store/renderer/slices/app-layout/app-layout-slice';
  import { selectPendingLocateInSidebar } from '$store/renderer/slices/app-layout/app-layout-selectors';
  import { buildWorkspacePRPresentationModel } from './sidebar/workspace-pr-presentation';
  import { selectGitRoots } from '$store/renderer/slices/git-roots/git-roots-selectors';
  import { constructPrUrl, legacyWorkspacePullRequest } from './sidebar/sidebar-changes-utils';
  import { selectReviewMonitors } from '$store/renderer/slices/pr-monitor/pr-monitor-selectors';
  import { onMount, tick, untrack, type Snippet } from 'svelte';
  import { prefersReducedMotion } from '$lib/utils/reduced-motion';
  import { writable } from 'svelte/store';
  import SidebarActionIcon from './sidebar/SidebarActionIcon.svelte';
  import CreateAgentSection from './CreateAgentSection.svelte';
  import ExpandableFileSearch from './sidebar/ExpandableFileSearch.svelte';
  import { FilesPanel, SidebarChangesPanel, isSpecNote } from './sidebar';
  import AddContextSection from './sidebar/AddContextSection.svelte';
  import ContextPanel from './sidebar/ContextPanel.svelte';
  import SidebarExpandableSearch from './sidebar/SidebarExpandableSearch.svelte';
  import SidebarHeaderAction from './sidebar/SidebarHeaderAction.svelte';
  import WorkspaceProgressCard from './sidebar/WorkspaceProgressCard.svelte';
  import WorkspacePeopleActivity from '$features/presence/components/WorkspacePeopleActivity.svelte';
  import WorkspacePeopleRoster from '$features/presence/components/WorkspacePeopleRoster.svelte';
  import { selectWorkspacePeopleInvites } from '$store/renderer/slices/workspace-share/workspace-share-selectors';
  import { selectDiscussionCanCreate } from '$store/renderer/slices/workspace-discussion/workspace-discussion-selectors';
  import WorkspaceDiscussionRow from '$features/discussions/components/WorkspaceDiscussionRow.svelte';
  import { selectWorkspacePeopleTilePeople } from '$store/renderer/slices/presence/presence-selectors';
  import { openWorkspaceDiscussion } from '$features/discussions/discussion-navigation';
  import WorkspaceTokenUsage from './sidebar/WorkspaceTokenUsage.svelte';
  import WorkspacePullRequests from './sidebar/WorkspacePullRequests.svelte';
  import WorkspaceAgentsList from './WorkspaceAgentsList.svelte';
  import WorkspaceShellList from './WorkspaceShellList.svelte';
  import SidebarSectionTabs from './sidebar/SidebarSectionTabs.svelte';
  import { getSidebarFlyout } from './sidebar/sidebar-flyout-context';
  import { scheduleLayoutRead, scheduleLayoutWrite } from '$lib/utils/layout-phases';
  import SidebarBrowserList from './SidebarBrowserList.svelte';
  import { selectEffectiveFileExplorerWorkspacePath } from '$store/renderer/slices/file-explorer/file-explorer-selectors';
  import {
    selectIsWorkspaceCollaborator,
    selectWorkspaceSavedScriptContext,
    selectWorkspaceActivePullRequest,
    selectWorkspaceById,
    selectWorkspaceItems,
  } from '$store/renderer/slices/workspace/workspace-selectors';
  import {
    selectAllNotes,
    selectNotesLoading,
  } from '$store/renderer/slices/workspace-notes/workspace-notes-selectors';
  import {
    openWorkspaceDiff,
    openWorkspaceLiveEdits,
  } from '$store/renderer/slices/workspace-navigation/workspace-navigation-slice';
  import { createTerminalRequested } from '$store/renderer/slices/terminals/terminals-slice';
  import {
    setMultiSelectSidebarSelectedTabs,
    setWorkspaceNoteExpanded,
  } from '$store/renderer/slices/sidebar-nav/sidebar-nav-slice';
  import {
    selectMultiSelectSidebarSelectedTabIds,
    selectWorkspaceCollapsedNoteIds,
    selectWorkspaceExpandedNoteIds,
  } from '$store/renderer/slices/sidebar-nav/sidebar-nav-selectors';
  import { store as appStore } from '$store/renderer/store';
  import { selectIsCollapsed } from '$store/renderer/slices/ui-layout/ui-layout-selectors';
  import {
    isSidebarTabAvailable,
    normalizeSelectedTabs,
    orderSelectedTabs,
    OWNER_ONLY_TAB_IDS,
    TAB_DEFINITIONS,
    type TabId,
  } from './multi-select-sidebar-tabs';
  import { m } from '$shared/paraglide/messages.js';
  import IntentAppLauncherButton from '$features/intent-apps/launcher/IntentAppLauncherButton.svelte';
  import { isPlainFolderWorkspace } from '$lib/utils/plain-folder-workspace';

  interface Props {
    workspaceId: string;
    active?: boolean;
    panelLayoutId?: string;
    onCreateNote?: () => void;
    onCreateFile?: (folderPath: string, fileName?: string) => void | Promise<void>;
    onFileRenamed?: (oldPath: string, newPath: string) => void;
    isNewWorkspaceSession?: boolean;
    onCreateAgent?: () => void;
    onCreateAgentWithSpecialist?: (specialistId: string | null) => void;
    onAcceptChanges?: () => void;
    class?: string;
  }

  let {
    workspaceId,
    active = true,
    panelLayoutId = workspaceId,
    onCreateNote,
    onCreateFile,
    onFileRenamed,
    onCreateAgent,
    onCreateAgentWithSpecialist,
    onAcceptChanges,
    class: className,
  }: Props = $props();

  let changesRefreshAction = $state<Snippet>();
  const collapsed$ = selectIsCollapsed();
  const flyout = getSidebarFlyout();
  const panelOnly = $derived(flyout?.collapsed ?? false);
  let measureFloatingContent = $state<(() => void) | undefined>();

  $effect(() => {
    if (!active || !panelOnly || !sidebarElement || !flyout?.open) return;
    const sidebar = sidebarElement;
    const observed = new Set<HTMLElement>();
    let observedSection: HTMLElement | undefined;
    let cancelRead: (() => void) | undefined;
    let cancelWrite: (() => void) | undefined;
    const measure = () => {
      if (cancelRead) return;
      cancelRead = scheduleLayoutRead(() => {
        cancelRead = undefined;
        const section = sidebar.querySelector<HTMLElement>('[data-sidebar-section][data-active]');
        if (!section) return;
        if (observedSection !== section) {
          mutations.disconnect();
          mutations.observe(section, { childList: true, subtree: true });
          observedSection = section;
        }
        const body = section.querySelector<HTMLElement>('[data-sidebar-section-scroll]');
        const header = section.querySelector<HTMLElement>('[data-sidebar-section-header]');
        const viewports = [...section.querySelectorAll<HTMLElement>('[data-virtual-viewport]')];
        const targets = new Set([section, ...viewports]);
        if (body) targets.add(body);
        if (header) targets.add(header);
        for (const target of observed) {
          if (!targets.has(target)) {
            observer.unobserve(target);
            observed.delete(target);
          }
        }
        for (const target of targets) {
          if (!observed.has(target)) {
            observer.observe(target);
            observed.add(target);
          }
        }
        const height = section.offsetHeight;
        const viewportHeight = viewports.reduce((sum, viewport) => sum + viewport.offsetHeight, 0);
        const chromeHeight =
          (header?.offsetHeight ?? 0) + (body?.scrollHeight ?? 0) - viewportHeight;
        const available =
          Math.max(0, flyout.maxHeight - chromeHeight) / Math.max(1, viewports.length);
        flyout.resize(height);
        cancelWrite?.();
        cancelWrite = scheduleLayoutWrite(() => {
          cancelWrite = undefined;
          const value = `${available}px`;
          if (section.style.getPropertyValue('--sidebar-virtual-max-height') !== value)
            section.style.setProperty('--sidebar-virtual-max-height', value);
        });
      });
    };
    const observer = new ResizeObserver(measure);
    const mutations = new MutationObserver((records) => {
      // Virtual row recycling does not change the viewport's measured size.
      if (
        records.some(
          ({ target }) => !(target instanceof Element && target.closest('[data-virtual-viewport]')),
        )
      )
        measure();
    });
    measureFloatingContent = measure;
    measure();
    return () => {
      observer.disconnect();
      mutations.disconnect();
      cancelRead?.();
      cancelWrite?.();
      measureFloatingContent = undefined;
    };
  });

  $effect(() => {
    activeTabId;
    flyout?.maxHeight;
    measureFloatingContent?.();
  });

  // Reactive writable store that mirrors workspaceId so Redux selectors
  // re-evaluate whenever the prop changes (called at component init time).
  // svelte-ignore state_referenced_locally - intentional initial capture; the $effect.pre below syncs later changes
  const workspaceIdStore = writable(workspaceId);
  $effect.pre(() => {
    workspaceIdStore.set(workspaceId);
  });
  const fileExplorerWorkspacePath = selectEffectiveFileExplorerWorkspacePath(workspaceIdStore);

  // Transient signal: panel tab "Reveal in Sidebar" → scroll & highlight.
  const pendingLocateInSidebar$ = selectPendingLocateInSidebar();

  const workspace = selectWorkspaceById(workspaceIdStore);
  const canCreateDiscussion$ = selectDiscussionCanCreate(workspaceIdStore);
  const activePullRequest$ = selectWorkspaceActivePullRequest(workspaceIdStore);
  const prMonitors$ = selectReviewMonitors(workspaceIdStore);
  const gitRoots$ = selectGitRoots(workspaceIdStore);
  // Every PR attributable to the workspace (branch PRs, cross-repo entries,
  // agent PR monitors), deduplicated and ordered by status priority.
  const workspacePrRows = $derived.by(() => {
    const ws = $workspace;
    if (!ws) return [];
    const workspaceRepo =
      ws.repositoryOwner && ws.repositoryName
        ? `${ws.repositoryOwner}/${ws.repositoryName}`
        : undefined;
    return buildWorkspacePRPresentationModel({
      workspacePRs: ws.pullRequests,
      activePR: $activePullRequest$ ?? ws.activePullRequest ?? legacyWorkspacePullRequest(ws),
      monitors: $prMonitors$,
      secondaryRoots: $gitRoots$,
      workspaceRepo,
      buildPrUrl: (prNumber, fallbackUrl) =>
        constructPrUrl(prNumber, ws.repositoryOwner, ws.repositoryName, fallbackUrl),
      getDisplayTitle: (pr) => pr.title,
    });
  });
  const notes = selectAllNotes(workspaceIdStore);
  const notesLoading$ = selectNotesLoading(workspaceIdStore);
  const allWorkspaceAgents = selectAllWorkspaceAgents(workspaceIdStore);
  const agentsLoading = selectIsLoadingAgents(workspaceIdStore);
  const retiredCount$ = selectRetiredCount(workspaceIdStore);
  const retiredAgentsLoaded$ = selectRetiredAgentsLoaded(workspaceIdStore);
  const loadingRetired$ = selectIsLoadingRetiredAgents(workspaceIdStore);
  const scopeCounts$ = selectScopeCounts(workspaceIdStore);
  const delegatedAgentsLoaded$ = selectDelegatedAgentsLoaded(workspaceIdStore);
  const loadingDelegated$ = selectIsLoadingDelegatedAgents(workspaceIdStore);
  const delegatedCounts$ = selectDelegatedCounts(workspaceIdStore);
  const loadedDelegatedParentIds$ = selectLoadedDelegatedParentIds(workspaceIdStore);
  const loadingDelegatedParentIds$ = selectLoadingDelegatedParentIds(workspaceIdStore);
  const orphanedDelegatedAgentsLoaded$ = selectOrphanedDelegatedAgentsLoaded(workspaceIdStore);
  const orphanedDelegatedAgentIds$ = selectOrphanedDelegatedAgentIds(workspaceIdStore);
  const loadingOrphanedDelegated$ = selectIsLoadingOrphanedDelegatedAgents(workspaceIdStore);
  const backgroundAgentsLoaded$ = selectBackgroundAgentsLoaded(workspaceIdStore);
  const loadingBackground$ = selectIsLoadingBackgroundAgents(workspaceIdStore);
  const scriptContext$ = selectWorkspaceSavedScriptContext(workspaceIdStore);
  const isCollaborator$ = selectIsWorkspaceCollaborator(workspaceIdStore);
  const isCollaborator = $derived($isCollaborator$);
  const plainFolder = $derived(isPlainFolderWorkspace($workspace));
  const presencePeople$ = selectWorkspacePeopleTilePeople(workspaceIdStore);
  const peopleInvites$ = selectWorkspacePeopleInvites(workspaceIdStore);
  const showPeople = $derived($presencePeople$.length > 0 || $peopleInvites$.length > 0);
  // Workspace lineage: the Related section shows only with a parent or children.
  const lineageRows$ = selectWorkspaceLineageRows(workspaceIdStore);
  const showRelated = $derived($lineageRows$.length > 0);
  const canStartFrom$ = selectCanStartWorkspaceFrom(workspaceIdStore);
  const allWorkspaces$ = selectWorkspaceItems();
  const parentMissing$ = selectWorkspaceParentMissing(workspaceIdStore);
  // Purged (retired) relatives are not in the live list. Only the active surface loads them,
  // while Related shows or while its parent is not loaded (a purged-only parent). Derived, so a
  // parent that loads (missing -> shown) does not count as a new activation and read again.
  const loadRetiredRelatives = $derived(
    shouldLoadRetiredRelatives({
      surfaceActive: active,
      relatedShown: showRelated,
      parentMissing: $parentMissing$,
    }),
  );
  retiredWorkspacesOptIn({
    active: () => loadRetiredRelatives,
    workspaces: () => $allWorkspaces$,
    quiet: true,
  });
  let relatedSearchQuery = $state('');
  const selectedTabIds = selectMultiSelectSidebarSelectedTabIds(workspaceIdStore);
  const panelLayoutIdStore = writable(panelLayoutId);
  $effect(() => panelLayoutIdStore.set(panelLayoutId));
  const tabAvailability = $derived({
    collaborator: isCollaborator,
    canOperateScripts: !!$scriptContext$,
    plainFolder,
    people: showPeople,
    related: showRelated,
  });
  const selectedTabs = $derived(normalizeSelectedTabs($selectedTabIds, tabAvailability));
  let agentSearchQuery = $state('');
  let contextSearchQuery = $state('');
  let tidyUpModalOpen = $state(false);
  const activeTabId = $derived(
    panelOnly && flyout?.open && flyout.tabId
      ? [...normalizeSelectedTabs([flyout.tabId], tabAvailability)][0]
      : (orderSelectedTabs(selectedTabs)[0] ?? 'agents'),
  );
  // Expanded sidebars stack every selected pane in sidebar order; collapsed previews show one.
  const visibleTabIds = $derived<string[]>(
    panelOnly ? [activeTabId] : orderSelectedTabs(selectedTabs),
  );
  const panelId = $props.id();
  let mountedTabIds = $state<string[]>([]);
  let direction = $state<'left' | 'right'>('right');
  let previousTabId = $state('');

  $effect(() => {
    const id = activeTabId;
    const missing = visibleTabIds.filter((tabId) => !mountedTabIds.includes(tabId));
    if (missing.length > 0) mountedTabIds = [...mountedTabIds, ...missing];
    if (previousTabId && previousTabId !== id) {
      const order = TAB_DEFINITIONS.map((tab) => tab.id);
      direction = order.indexOf(id) > order.indexOf(previousTabId) ? 'right' : 'left';
    }
    previousTabId = id;
  });

  const runningAgentIds = $derived(
    $allWorkspaceAgents
      .filter((agent) => selectAgentIsRunning.select(appStore.state, agent.id))
      .map((agent) => agent.id),
  );

  function persistSelectedTabs(next: Set<TabId>) {
    if (workspaceId) appStore.dispatch(setMultiSelectSidebarSelectedTabs(workspaceId, [...next]));
  }

  function createBrowser() {
    panelLayoutManager.openBrowserPanel();
  }

  function createTerminal() {
    appStore.dispatch(createTerminalRequested(workspaceId));
  }

  const stagedChanges$ = selectStagedWorkingChanges(workspaceIdStore);
  const unstagedChanges$ = selectUnstagedWorkingChanges(workspaceIdStore);
  const panelLayoutManager = $derived(getPanelLayoutManager(panelLayoutId));
  const activeTab$ = selectActiveTab(panelLayoutIdStore);
  const allPanelTabs$ = selectAllTabs(panelLayoutIdStore);
  const focusedContentType = $derived($activeTab$?.type ?? null);
  const focusedContentNoteId = $derived($activeTab$?.noteId ?? null);
  const focusedContentAgentId = $derived($activeTab$?.agentId ?? null);
  const focusedContentFilePath = $derived($activeTab$?.filePath ?? null);
  const focusedContentDiffPath = $derived($activeTab$?.diffPath ?? null);

  $effect(() => {
    workspaceId;
    agentSearchQuery = '';
    contextSearchQuery = '';
  });

  const effectiveSelectedNoteId = $derived(
    focusedContentType === 'note' ? focusedContentNoteId : null,
  );
  const effectiveSelectedAgentId = $derived(
    focusedContentType === 'agent' ? focusedContentAgentId : null,
  );
  const effectiveSelectedFile = $derived(
    focusedContentType === 'file' ? focusedContentFilePath : null,
  );
  const effectiveActiveFilePath = $derived(
    focusedContentType === 'diff' ? focusedContentDiffPath : null,
  );
  const effectiveActiveFileStaged = $derived.by(() => {
    if (!effectiveActiveFilePath) return null;
    if (
      $stagedChanges$.some(
        (change) =>
          change.file === effectiveActiveFilePath ||
          change.relativePath === effectiveActiveFilePath,
      )
    ) {
      return true;
    }
    if (
      $unstagedChanges$.some(
        (change) =>
          change.file === effectiveActiveFilePath ||
          change.relativePath === effectiveActiveFilePath,
      )
    ) {
      return false;
    }
    return null;
  });
  const effectiveIsAllChangesViewActive = $derived(focusedContentType === 'local-changes');
  const effectiveIsLiveEditsViewActive = $derived(focusedContentType === 'live-edits');

  type PaneOpenEvent = MouseEvent | KeyboardEvent;

  function isAdjacentOpen(event?: PaneOpenEvent): boolean {
    return event ? isCmdClickModifier({ event }) : false;
  }

  function handleOpenLiveEditsInPanel(event?: PaneOpenEvent) {
    const sourcePanelId = selectFocusedPanelId.select(appStore.state, panelLayoutId) ?? undefined;
    appStore.dispatch(
      openWorkspaceLiveEdits(workspaceId, {
        openInAdjacentPanel: isAdjacentOpen(event),
        sourcePanelId,
      }),
    );
  }

  function handleOpenAgentInPanel(agentId: string, event?: PaneOpenEvent) {
    if (!$allWorkspaceAgents.some((agent) => agent.id === agentId)) return;
    const sourcePanelId = selectFocusedPanelId.select(appStore.state, panelLayoutId) ?? undefined;
    const openInAdjacentPanel = isAdjacentOpen(event);
    appStore.dispatch(
      openAgentTabRequested(workspaceId, {
        agentId,
        sourcePanelId,
        panelLayoutId,
        ...(openInAdjacentPanel ? { openInAdjacentPanel: true } : {}),
      }),
    );
  }

  function handleOpenNoteInPanel(noteId: string, event?: PaneOpenEvent) {
    const note = $notes.find((n) => n.id === noteId);
    const title = note?.title || m.workspace_addContext_note_label();
    const tab = {
      type: 'note',
      title,
      closable: true,
      noteId,
      workspaceId,
    } as const;
    if (isAdjacentOpen(event)) {
      const sourcePanelId = selectFocusedPanelId.select(appStore.state, panelLayoutId) ?? undefined;
      panelLayoutManager.openTabInAdjacentOrSplit(tab, sourcePanelId, { force: true });
    } else {
      panelLayoutManager.openUserTab(tab);
    }

    // Mark note as read when opened to clear unread indicator
    appStore.dispatch(markNoteRead(workspaceId, noteId));
  }

  function handleOpenFileInPanel(filePath: string, event?: PaneOpenEvent) {
    const fileName = filePath.split('/').pop() || filePath;
    const tab = {
      type: 'file',
      title: fileName,
      closable: true,
      filePath,
      workspaceId,
    } as const;
    if (isAdjacentOpen(event)) {
      const sourcePanelId = selectFocusedPanelId.select(appStore.state, panelLayoutId) ?? undefined;
      panelLayoutManager.openTabInAdjacentOrSplit(tab, sourcePanelId, { force: true });
    } else {
      panelLayoutManager.openTab(tab);
    }
  }

  function handleOpenCodeReviewInPanel() {
    panelLayoutManager.openTab({
      type: 'code-review',
      title: m.workspace_multiSelectSidebar_codeReview_label(),
      closable: true,
      workspaceId,
    });
  }

  // File panel state
  let showOnlyChangedFiles = $state(false);
  let fileSearchQuery = $state('');
  let filesPanelRef: FilesPanel | null = $state(null);
  let agentsListRef: WorkspaceAgentsList | null = $state(null);
  let shellsListRef: WorkspaceShellList | null = $state(null);
  let filesExpandedTick = $state(0);

  const hasExpandedDirectories = $derived.by(() => {
    void filesExpandedTick;
    return filesPanelRef?.getHasExpandedDirectories() ?? false;
  });

  let sidebarElement: HTMLDivElement | null = $state(null);
  const locateHighlights = new Map<HTMLElement, ReturnType<typeof setTimeout>>();

  // Map registry sidebar tab IDs to MultiSelectTabbedSidebar tab IDs
  function mapSidebarTabId(registryTabId: string): TabId | null {
    const mapping: Record<string, TabId> = {
      notes: 'context',
      agents: 'agents',
      files: 'files',
      terminals: 'shell',
      changes: 'changes',
      browser: 'browser',
    };
    return mapping[registryTabId] ?? null;
  }

  function revealNoteAncestors(noteId: string): boolean {
    const notesById = new Map($notes.map((note) => [note.id as string, note]));
    const collapsed = new Set(selectWorkspaceCollapsedNoteIds.select(appStore.state, workspaceId));
    const expandedIds = new Set(selectWorkspaceExpandedNoteIds.select(appStore.state, workspaceId));
    const visited = new Set([noteId]);
    let note = notesById.get(noteId);
    let expanded = false;
    while (note && !isSpecNote(note.id) && note.parentId && !visited.has(note.parentId)) {
      const parentId = note.parentId;
      visited.add(parentId);
      note = notesById.get(parentId);
      if (!note) break;
      if (collapsed.has(parentId) || !expandedIds.has(parentId)) {
        appStore.dispatch(setWorkspaceNoteExpanded(workspaceId, parentId, true));
        expanded = true;
      }
    }
    return expanded;
  }

  onMount(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!active) return;
      if (e.metaKey && e.shiftKey && e.key === 'c') {
        e.preventDefault();
        const workspacePath = selectEffectiveFileExplorerWorkspacePath.select(
          appStore.state,
          workspaceId,
        );
        if (workspacePath) {
          navigator.clipboard.writeText(workspacePath);
          import('$lib/components/patterns/notify').then(({ notify }) => {
            notify.success(m.ui_openCombo_pathCopied_label());
          });
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      for (const [element, timer] of locateHighlights) {
        clearTimeout(timer);
        element.removeAttribute('data-sidebar-locate-highlight');
      }
      locateHighlights.clear();
    };
  });

  // Handle "Reveal in Sidebar" requests dispatched from panel tab context menus.
  $effect(() => {
    const pending = $pendingLocateInSidebar$;
    if (!pending || !active) return;
    if (pending.workspaceId !== workspaceId) return;

    return untrack(() => {
      const { sidebarTabId, type, noteId, filePath, agentId, terminalId, scriptId } =
        pending.target;

      // Managers may reach saved scripts through Shells; raw terminals stay owner-only.
      const targetTab = mapSidebarTabId(sidebarTabId);
      const allowed =
        !!targetTab &&
        !(
          isCollaborator &&
          OWNER_ONLY_TAB_IDS.has(targetTab) &&
          !(targetTab === 'shell' && $scriptContext$ && scriptId)
        );
      if (!targetTab || !allowed) {
        appStore.dispatch(locateItemInSidebarConsumed(workspaceId));
        return;
      }
      // Reveal adds the target pane and keeps the rest of the saved group.
      if (!selectedTabs.has(targetTab)) persistSelectedTabs(new Set([...selectedTabs, targetTab]));

      // A collapsed sidebar only shows content in the flyout; open it on the target's rail tab.
      const revealFlyout = () => {
        if (!panelOnly || !flyout) return;
        const railTab = sidebarElement
          ?.closest('[data-workspace-sidebar-shell]')
          ?.querySelector<HTMLElement>(
            `[data-workspace-sidebar-rail] [data-sidebar-section-tab="${targetTab}"]`,
          );
        if (!railTab) return;
        railTab.scrollIntoView({ block: 'nearest' });
        flyout.preview(targetTab, railTab);
      };
      revealFlyout();

      // Scroll to the item after a short delay to allow tab switch to render
      let cancelled = false;
      let cancelFileReveal: (() => void) | undefined;
      let cancelRowReveal: (() => void) | undefined;
      const isCurrent = () =>
        !cancelled &&
        active &&
        workspaceId === pending.workspaceId &&
        selectPendingLocateInSidebar.select(appStore.state) === pending;
      const timeoutId = setTimeout(async () => {
        if (!isCurrent()) return;
        // The context menu may have returned focus to the panel tab and dismissed the flyout.
        revealFlyout();
        let selector: string | null = null;

        switch (type) {
          case 'note':
            if (noteId) selector = `[data-note-id="${CSS.escape(noteId)}"]`;
            break;
          case 'file':
          case 'diff':
            if (filePath) selector = `[data-file-path="${CSS.escape(filePath)}"]`;
            break;
          case 'agent':
            if (agentId) selector = `[data-agent-id="${CSS.escape(agentId)}"]`;
            break;
          case 'terminal':
            if (scriptId) selector = `[data-sidebar-shell-script="${CSS.escape(scriptId)}"]`;
            else if (terminalId)
              selector = `[data-sidebar-shell-terminal="${CSS.escape(terminalId)}"]`;
            break;
        }

        if (type === 'note' && noteId) revealNoteAncestors(noteId);
        // Shells groups use local state, so a tick renders their newly opened rows.
        if (type === 'terminal' && shellsListRef?.revealTarget({ terminalId, scriptId })) {
          await tick();
          if (!isCurrent()) return;
        }

        const highlight = (element: HTMLElement, scroll: boolean) => {
          if (scroll)
            element.scrollIntoView({
              behavior: prefersReducedMotion() ? 'instant' : 'smooth',
              block: 'center',
            });
          // Keep focus inside the flyout so it stays open after the menu closes.
          if (panelOnly) {
            const focusTarget = element.matches('button, a[href], [tabindex]')
              ? element
              : element.querySelector<HTMLElement>('button, a[href], [tabindex]');
            focusTarget?.focus({ preventScroll: true });
          }
          // Row components own their class binding; a separate attribute survives their renders.
          const previous = locateHighlights.get(element);
          if (previous) clearTimeout(previous);
          element.setAttribute('data-sidebar-locate-highlight', 'true');
          locateHighlights.set(
            element,
            setTimeout(() => {
              element.removeAttribute('data-sidebar-locate-highlight');
              locateHighlights.delete(element);
            }, 1500),
          );
        };

        const waitForRow = (root: HTMLElement, rowSelector: string, onSettled?: () => void) => {
          let settled = false;
          const cleanup = () => {
            observer.disconnect();
            clearTimeout(deadline);
            onSettled?.();
          };
          const finish = (element: HTMLElement | null) => {
            if (settled) return;
            settled = true;
            cleanup();
            cancelRowReveal = undefined;
            if (!isCurrent()) return;
            if (element) highlight(element, true);
            appStore.dispatch(locateItemInSidebarConsumed(workspaceId));
          };
          const observer = new MutationObserver(() => {
            const element = root.querySelector<HTMLElement>(rowSelector);
            if (element) finish(element);
          });
          const deadline = setTimeout(() => finish(null), 3000);
          cancelRowReveal = () => {
            if (settled) return;
            settled = true;
            cleanup();
          };
          const existing = root.querySelector<HTMLElement>(rowSelector);
          if (existing) finish(existing);
          else observer.observe(root, { childList: true, subtree: true });
        };

        // Note collapse state comes through selector readables, which may update after tick().
        if (type === 'note' && noteId && selector && sidebarElement) {
          const contextRoot =
            sidebarElement.querySelector<HTMLElement>('[data-sidebar-section="context"]') ??
            sidebarElement;
          waitForRow(contextRoot, selector);
          return;
        }

        // Files live in a virtualized tree: wait until expansion renders the row.
        // Consuming the request reruns this effect, so it happens after the reveal settles.
        const files = filesPanelRef;
        if (type === 'file' && filePath && files) {
          cancelFileReveal = () => files.cancelReveal();
          const deadline = setTimeout(cancelFileReveal, 3000);
          void files.revealPath(filePath).then((row) => {
            clearTimeout(deadline);
            if (!isCurrent()) return;
            cancelFileReveal = undefined;
            if (row) highlight(row, false);
            appStore.dispatch(locateItemInSidebarConsumed(workspaceId));
          });
          return;
        }
        // Agents may sit in collapsed bins, lazy groups, or virtual rows: open them, then
        // wait for the row (or its lazy placeholder) to render.
        const agentsList = agentsListRef;
        const root =
          sidebarElement?.querySelector<HTMLElement>('[data-sidebar-section="agents"]') ??
          sidebarElement;
        if (type === 'agent' && agentId && agentsList && root) {
          if (!agentsList.revealAgent(agentId)) {
            appStore.dispatch(locateItemInSidebarConsumed(workspaceId));
            return;
          }
          const agentSelector = `[data-agent-id="${CSS.escape(agentId)}"], [data-lazy-agent-card="${CSS.escape(agentId)}"]`;
          waitForRow(root, agentSelector, () => agentsList.cancelReveal());
          return;
        }
        const element = selector ? sidebarElement?.querySelector<HTMLElement>(selector) : null;
        if (element) highlight(element, true);
        appStore.dispatch(locateItemInSidebarConsumed(workspaceId));
      }, 150);

      return () => {
        cancelled = true;
        clearTimeout(timeoutId);
        cancelFileReveal?.();
        cancelRowReveal?.();
        // Leaving a workspace cancels its request; a newer request must survive cleanup.
        if (selectPendingLocateInSidebar.select(appStore.state) === pending)
          appStore.dispatch(locateItemInSidebarConsumed(pending.workspaceId));
      };
    });
  });
  // Refresh unread notes — only dispatch when note data actually changes
  let lastRefreshKey: string | undefined;
  $effect(() => {
    if (workspaceId && $notes.length > 0) {
      const trackableNotes = $notes.filter((n) => !isSpecNote(n.id as string));
      const notesWithTimestamps = trackableNotes.map((n) => ({
        id: n.id as string,
        updatedAt: n.updatedAt || n.updated_at || n.createdAt || n.created_at || '',
        createdAt: n.createdAt || n.created_at,
      }));
      const refreshKey =
        workspaceId + ':' + notesWithTimestamps.map((n) => n.id + ':' + n.updatedAt).join(',');
      if (refreshKey !== lastRefreshKey) {
        lastRefreshKey = refreshKey;
        appStore.dispatch(refreshUnreadNotes(workspaceId, notesWithTimestamps));
      }
    }
  });
</script>

<div
  bind:this={sidebarElement}
  class={cn(
    'flex h-full min-w-0 flex-col overflow-hidden',
    panelOnly ? 'bg-transparent' : 'bg-sidebar',
    className,
  )}
  data-workspace-sidebar
>
  <div
    class="shrink-0 px-4 pt-4 pb-2"
    hidden={panelOnly}
    inert={panelOnly}
    data-workspace-title-region
  >
    <WorkspaceProgressCard {workspaceId} {active} onOpenNote={handleOpenNoteInPanel} />
  </div>
  <div class="shrink-0 px-3 pb-1" hidden={$collapsed$} inert={$collapsed$} data-sidebar-navigation>
    <SidebarSectionTabs {workspaceId} {panelId} {panelLayoutId} />
  </div>
  <div
    class={cn(
      'relative flex min-h-0 flex-1 flex-col gap-2 overflow-x-hidden',
      !panelOnly && visibleTabIds.length > 1 ? 'overflow-y-auto' : 'overflow-y-hidden',
      !panelOnly && 'mx-3 mt-2 mb-3',
    )}
    data-sidebar-panels
    data-floating={panelOnly || undefined}
    data-direction={direction}
    data-stacked={visibleTabIds.length > 1 || undefined}
  >
    {#each TAB_DEFINITIONS.filter( ({ id }) => isSidebarTabAvailable(id, tabAvailability) ) as tab (tab.id)}
      {@const tabId = tab.id}
      <section
        id={`${panelId}-${tabId}`}
        role="tabpanel"
        aria-label={tab.label}
        tabindex="0"
        class="sidebar-section min-h-0 flex-1 basis-0 flex-col overflow-hidden rounded-(--radius-large) bg-selected ring-1 ring-inset ring-border/50 outline-none dark:bg-surface-4"
        style:max-height={panelOnly ? `${flyout?.maxHeight}px` : undefined}
        style:display={panelOnly || visibleTabIds.includes(tabId) ? 'flex' : 'none'}
        hidden={!panelOnly && !visibleTabIds.includes(tabId)}
        aria-hidden={!visibleTabIds.includes(tabId)}
        inert={!visibleTabIds.includes(tabId)}
        data-position={TAB_DEFINITIONS.findIndex((tab) => tab.id === tabId) <
        TAB_DEFINITIONS.findIndex((tab) => tab.id === activeTabId)
          ? 'before'
          : 'after'}
        data-sidebar-section={tabId}
        data-active={visibleTabIds.includes(tabId) || undefined}
      >
        {#if mountedTabIds.includes(tabId)}
          {#if tabId === 'changes'}
            <WorkspacePullRequests
              {workspaceId}
              active={active && visibleTabIds.includes(tabId)}
              rows={workspacePrRows}
              truncated={($workspace?.pullRequestsTotal ?? 0) >
                ($workspace?.pullRequests?.length ?? 0)}
            />
          {/if}
          {#if tab && !tab.hideHeader}
            <div class="shrink-0 px-5 pt-3 pb-2" data-sidebar-section-header>
              <h6 class="flex min-h-7 items-center gap-2 text-sm font-medium text-foreground">
                <span class="min-w-0 truncate">{tab.label}</span>
                <span class="ml-auto flex min-w-0 items-center gap-0.5">
                  {#if tabId === 'people' && $canCreateDiscussion$}
                    <SidebarHeaderAction
                      icon="plus"
                      label={m.workspace_discussion_new_title()}
                      onclick={() => openWorkspaceDiscussion(workspaceId, panelLayoutId, 'new')}
                    />
                  {:else if tabId === 'agents'}
                    <WorkspaceTokenUsage {workspaceId} />
                    <SidebarExpandableSearch
                      bind:query={agentSearchQuery}
                      active={active && visibleTabIds.includes('agents')}
                      scope="agents"
                      placeholder={m.workspace_multiSelectSidebar_searchAgents_placeholder()}
                    />
                    {#if onCreateAgent || onCreateAgentWithSpecialist}
                      <CreateAgentSection
                        onCreate={onCreateAgent}
                        onCreateWithSpecialist={onCreateAgentWithSpecialist}
                        compact
                      />
                    {/if}
                  {:else if tabId === 'context'}
                    {#if onCreateAgent}
                      <SidebarHeaderAction
                        icon="broom"
                        label={m.workspace_notesTidyUp_tooltip()}
                        data-testid="context-tidy-up-notes"
                        onclick={() => (tidyUpModalOpen = true)}
                      />
                    {/if}
                    <SidebarExpandableSearch
                      bind:query={contextSearchQuery}
                      active={active && visibleTabIds.includes('context')}
                      scope="context"
                      placeholder={m.workspace_multiSelectSidebar_searchContext_placeholder()}
                    />
                    <AddContextSection onAddNote={onCreateNote} compact />
                  {:else if tabId === 'browser'}
                    <SidebarHeaderAction
                      icon="plus"
                      label={m.menu_new_browser()}
                      onclick={createBrowser}
                    />
                  {:else if tabId === 'shell' && !isCollaborator}
                    <SidebarHeaderAction
                      icon="plus"
                      label={m.menu_new_terminal()}
                      onclick={createTerminal}
                    />
                  {:else if tabId === 'files'}
                    <ExpandableFileSearch
                      bind:query={fileSearchQuery}
                      active={active && visibleTabIds.includes('files')}
                      onKeydown={(event) => filesPanelRef?.handleSearchKeyDown(event)}
                    />
                    <SidebarHeaderAction
                      icon="plus"
                      label={m.workspace_multiSelectSidebar_newFile_tooltip()}
                      onclick={() => filesPanelRef?.startCreatingFile()}
                    />
                    <SidebarHeaderAction
                      icon="filter"
                      pressed={showOnlyChangedFiles}
                      label={showOnlyChangedFiles
                        ? m.workspace_multiSelectSidebar_showAllFiles_tooltip()
                        : m.workspace_multiSelectSidebar_showOnlyChangedFiles_tooltip()}
                      onclick={() => (showOnlyChangedFiles = !showOnlyChangedFiles)}
                    />
                    <SidebarHeaderAction
                      icon={hasExpandedDirectories ? 'collapse' : 'expand'}
                      label={hasExpandedDirectories
                        ? m.workspace_multiSelectSidebar_collapseAll_tooltip()
                        : m.workspace_multiSelectSidebar_expandAll_tooltip()}
                      onclick={async () => {
                        if (hasExpandedDirectories) {
                          filesPanelRef?.collapseAll();
                        } else {
                          await filesPanelRef?.expandAll();
                        }
                        filesExpandedTick++;
                      }}
                    />
                    <SidebarHeaderAction
                      icon="live-edits"
                      pressed={effectiveIsLiveEditsViewActive}
                      label={m.liveEdits_openFromSidebar_tooltip()}
                      data-testid="files-open-live-edits"
                      onclick={(event) => handleOpenLiveEditsInPanel(event)}
                    />
                    {#if $fileExplorerWorkspacePath}
                      <OpenComboButton
                        filePath={$fileExplorerWorkspacePath}
                        {workspaceId}
                        isDirectory
                        side="bottom"
                        variant="sidebar"
                        iconOnly
                      >
                        <SidebarActionIcon icon="open" />
                        <span class="sr-only">{m.ui_openCombo_openInApp_tooltip()}</span>
                      </OpenComboButton>
                    {/if}
                  {:else if tabId === 'changes'}
                    <SidebarHeaderAction
                      icon="live-edits"
                      pressed={effectiveIsLiveEditsViewActive}
                      label={m.liveEdits_openFromSidebar_tooltip()}
                      data-testid="changes-open-live-edits"
                      onclick={(event) => handleOpenLiveEditsInPanel(event)}
                    />
                    {@render changesRefreshAction?.()}
                  {:else if tabId === 'related'}
                    <SidebarExpandableSearch
                      bind:query={relatedSearchQuery}
                      active={active && visibleTabIds.includes('related')}
                      scope="related"
                      placeholder={m.workspace_lineage_related_search_placeholder()}
                    />
                    {#if $canStartFrom$ && $workspace}
                      <SidebarHeaderAction
                        icon="plus"
                        label={m.workspace_lineage_related_new_tooltip()}
                        onclick={() => $workspace && openNewWorkspaceFrom($workspace)}
                      />
                    {/if}
                  {/if}
                </span>
              </h6>
            </div>
          {/if}
          {#key workspaceId}
            <div
              class="min-h-0 flex-1 pb-2 {tabId === 'files' ? 'px-2' : 'px-3'} {tabId === 'files' ||
              tabId === 'changes'
                ? 'overflow-hidden'
                : 'overflow-y-auto'}"
              data-sidebar-section-scroll={tabId}
              use:scrollFade={{
                enabled: active && visibleTabIds.includes(tabId) && (!panelOnly || !!flyout?.open),
              }}
            >
              {#if tabId === 'people'}
                <WorkspacePeopleRoster people={$presencePeople$} invites={$peopleInvites$} />
                <WorkspaceDiscussionRow {workspaceId} {panelLayoutId} />
                <WorkspacePeopleActivity {workspaceId} {panelLayoutId} />
              {:else if tabId === 'agents'}
                <div class="min-w-0" data-testid="agent-panel">
                  <WorkspaceAgentsList
                    bind:this={agentsListRef}
                    agents={$allWorkspaceAgents}
                    loading={$agentsLoading}
                    searchQuery={agentSearchQuery}
                    {runningAgentIds}
                    selectedAgentId={effectiveSelectedAgentId}
                    retiredCount={$retiredCount$}
                    retiredAgentsLoaded={$retiredAgentsLoaded$}
                    loadingRetired={$loadingRetired$}
                    onLoadRetired={() => {
                      appStore.dispatch(fetchRetiredAgentsRequested(workspaceId));
                    }}
                    scopeCounts={$scopeCounts$}
                    delegatedAgentsLoaded={$delegatedAgentsLoaded$}
                    loadingDelegated={$loadingDelegated$}
                    onLoadDelegated={(parentAgentId) => {
                      appStore.dispatch(fetchDelegatedAgentsRequested(workspaceId, parentAgentId));
                    }}
                    delegatedCounts={$delegatedCounts$}
                    loadedDelegatedParentIds={$loadedDelegatedParentIds$}
                    loadingDelegatedParentIds={$loadingDelegatedParentIds$}
                    orphanedDelegatedAgentsLoaded={$orphanedDelegatedAgentsLoaded$}
                    orphanedDelegatedAgentIds={$orphanedDelegatedAgentIds$}
                    loadingOrphanedDelegated={$loadingOrphanedDelegated$}
                    onLoadOrphanedDelegated={() => {
                      appStore.dispatch(fetchOrphanedDelegatedAgentsRequested(workspaceId));
                    }}
                    backgroundAgentsLoaded={$backgroundAgentsLoaded$}
                    loadingBackground={$loadingBackground$}
                    onLoadBackground={() => {
                      appStore.dispatch(fetchBackgroundAgentsRequested(workspaceId));
                    }}
                    onSelect={({ agentId, event }) => handleOpenAgentInPanel(agentId, event)}
                    onRestoreRetired={({ agentId }) => {
                      appStore.dispatch(restoreRetiredAgentRequested(workspaceId, agentId));
                    }}
                  />
                </div>
              {:else if tabId === 'context'}
                <div class="min-w-0">
                  <ContextPanel
                    notes={$notes}
                    {workspaceId}
                    selectedNoteId={effectiveSelectedNoteId}
                    onOpenNote={handleOpenNoteInPanel}
                    onOpenAgent={handleOpenAgentInPanel}
                    {onCreateNote}
                    loading={$notesLoading$}
                    openPanelTabs={$allPanelTabs$}
                    activePanelTab={$activeTab$}
                    searchQuery={contextSearchQuery}
                    showAddSection={false}
                  />
                </div>
              {:else if tabId === 'changes'}
                <div class="flex h-full min-h-0 flex-col" data-sidebar-changes-panel>
                  <div class="min-h-0 w-full flex-1">
                    <SidebarChangesPanel
                      {workspaceId}
                      active={active && visibleTabIds.includes(tabId)}
                      onRefreshActionChange={(action) => (changesRefreshAction = action)}
                      activeFilePath={effectiveActiveFilePath}
                      activeFileStaged={effectiveActiveFileStaged}
                      isAllChangesViewActive={effectiveIsAllChangesViewActive}
                      onOpenChange={(change, event) => {
                        const sourcePanelId =
                          selectFocusedPanelId.select(appStore.state, panelLayoutId) ?? undefined;
                        appStore.dispatch(
                          openWorkspaceDiff(workspaceId, change as never, {
                            filePath: change.relativePath || change.file,
                            changeId: change.id,
                            openInAdjacentPanel: isAdjacentOpen(event),
                            sourcePanelId,
                          }),
                        );
                      }}
                      onOpenFullPanel={onAcceptChanges}
                      onOpenNote={handleOpenNoteInPanel}
                      onOpenCodeReview={handleOpenCodeReviewInPanel}
                      openPanelTabs={$allPanelTabs$}
                      activePanelTab={$activeTab$}
                    />
                  </div>
                </div>
              {:else if tabId === 'files'}
                <div class="flex h-full min-h-0 flex-col">
                  <WorkspaceHomePanelGate {workspaceId}>
                    <FilesPanel
                      bind:this={filesPanelRef}
                      {workspaceId}
                      selectedFile={effectiveSelectedFile}
                      onOpenFile={handleOpenFileInPanel}
                      {onCreateFile}
                      {onFileRenamed}
                      onSelectAgent={handleOpenAgentInPanel}
                      showOnlyChanged={showOnlyChangedFiles}
                      searchQuery={fileSearchQuery}
                    />
                  </WorkspaceHomePanelGate>
                </div>
              {:else if tabId === 'browser'}
                <SidebarBrowserList {workspaceId} {panelLayoutId} />
              {:else if tabId === 'shell'}
                <WorkspaceShellList bind:this={shellsListRef} {workspaceId} />
              {:else if tabId === 'related'}
                <WorkspaceRelatedList
                  rows={$lineageRows$}
                  searchQuery={relatedSearchQuery}
                  onOpen={(id) => void openRelatedWorkspace(id)}
                />
              {/if}
            </div>
          {/key}
        {/if}
      </section>
    {/each}
  </div>
  {#if tidyUpModalOpen && workspaceId}
    <NotesTidyUpModal bind:open={tidyUpModalOpen} {workspaceId} />
  {/if}
  {#if !panelOnly}
    <div class="-mt-2 flex shrink-0 px-2 pb-2 empty:hidden" data-sidebar-footer>
      <IntentAppLauncherButton />
    </div>
  {/if}
</div>
