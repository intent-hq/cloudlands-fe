<script lang="ts">
  import { uniqueByKey } from '$lib/utils/unique-by-key';
  /**
   * ContextPanel - Enhanced sidebar panel for context items
   *
   * Displays notes with their linked context items (Linear issues, GitHub issues, etc.)
   * nested underneath. Includes the AddContextSection for adding new items.
   * Also displays user-defined MCP servers with per-workspace toggles.
   */
  import type { ContextItem, ContextProvider } from '$features/context/types';

  import {
    initContextForWorkspace,
    addContextItem,
    removeContextItem,
  } from '$store/renderer/slices/context/context-slice';
  import { downloadNoteMarkdownRequested } from '$store/renderer/slices/workspace-notes/workspace-notes-slice';
  import { selectTopLevelContextItems } from '$store/renderer/slices/context/context-selectors';
  import { selectWorkspaceContextAttachments } from '$store/renderer/slices/context/context-selectors';
  import { selectWorkspaceById } from '$store/renderer/slices/workspace/workspace-selectors';
  import ContextAttachmentsSection from '$features/context/components/ContextAttachmentsSection.svelte';
  import { v4 as uuidv4 } from 'uuid';
  import { getPanelLayoutManager } from '$features/layout/panel-layout-adapter';
  import {
    selectActiveTab,
    getPanelTabOpenState,
  } from '$store/renderer/slices/panel-layout/panel-layout-selectors';
  import type { PanelTab } from '$store/renderer/slices/panel-layout/panel-layout-types';
  import { handleLink } from '$features/navigation/link-handler';
  import { writable } from 'svelte/store';
  import { store as appStore } from '$store/renderer/store';
  import type { IssueSelectionData } from '$lib/components/workspace/initializer/IssueSuggestions.svelte';
  import { createLogger } from '$lib/utils/client-logger';
  import type { Note } from '$shared/types';
  import AddContextSection from './AddContextSection.svelte';
  import ContextItemRow from './ContextItemRow.svelte';
  import McpServersSection from './McpServersSection.svelte';
  import SkillsSection from './SkillsSection.svelte';
  import NotesPanel from './NotesPanel.svelte';
  import WorkspaceStatusImage from './WorkspaceStatusImage.svelte';
  import { ContextPickerModal } from './context-picker';
  import { ListEmpty } from '$lib/components/ui/list';
  import { filterContextItems, filterContextNotes } from './sidebar-search';
  import { m } from '$shared/paraglide/messages.js';

  const logger = createLogger('ContextPanel');

  interface Props {
    notes: Note[];
    workspaceId: string;
    selectedNoteId?: string | null;
    onOpenNote?: (noteId: string, event?: MouseEvent | KeyboardEvent) => void;
    onOpenAgent?: (agentId: string, event?: MouseEvent | KeyboardEvent) => void;
    onReorderNotes?: (noteIds: string[]) => void;
    onCreateNote?: () => void;
    loading?: boolean;
    showAddSection?: boolean;
    class?: string;
    openPanelTabs?: PanelTab[];
    activePanelTab?: PanelTab | null;
    searchQuery?: string;
  }

  let {
    notes = [],
    workspaceId,
    selectedNoteId = null,
    onOpenNote,
    onOpenAgent,
    onReorderNotes,
    onCreateNote,
    loading = false,
    showAddSection = true,
    class: className,
    openPanelTabs = [],
    activePanelTab,
    searchQuery = '',
  }: Props = $props();

  // Picker modal state (legacy - for ContextPickerModal)
  let pickerOpen = $state(false);
  let pickerProvider = $state<ContextProvider>('linear');

  // Initialize context store for this workspace
  let lastInitWorkspaceId: string | undefined;
  $effect(() => {
    if (workspaceId && workspaceId !== lastInitWorkspaceId) {
      lastInitWorkspaceId = workspaceId;
      appStore.dispatch(initContextForWorkspace(workspaceId));
    }
  });

  // Reactive writable store that mirrors workspaceId for Redux selectors
  // svelte-ignore state_referenced_locally - intentional initial capture; the $effect below syncs later changes
  const workspaceIdStore = writable(workspaceId);
  $effect(() => {
    workspaceIdStore.set(workspaceId);
  });

  // Get context items that aren't linked to any note
  const topLevelItems$ = selectTopLevelContextItems(workspaceIdStore);
  const contextAttachments$ = selectWorkspaceContextAttachments(workspaceIdStore);
  const workspace$ = selectWorkspaceById(workspaceIdStore);
  const filteredNotes = $derived(filterContextNotes(notes, searchQuery));
  const filteredTopLevelItems = $derived(filterContextItems($topLevelItems$, searchQuery));
  const hasActiveSearch = $derived(Boolean(searchQuery.trim()));
  const hasSearchResults = $derived(filteredNotes.length > 0 || filteredTopLevelItems.length > 0);

  /**
   * Helper to create a fully-formed ContextItem with id + timestamps,
   * then dispatch it to the store. Returns the new item (with id).
   */
  function dispatchAddItem(
    itemData: Omit<ContextItem, 'id' | 'createdAt' | 'updatedAt'>,
  ): ContextItem {
    const now = new Date().toISOString();
    const newItem: ContextItem = {
      ...itemData,
      id: uuidv4(),
      createdAt: now,
      updatedAt: now,
    } as ContextItem;
    appStore.dispatch(addContextItem(workspaceId, newItem));
    return newItem;
  }

  // Use reactive selector subscription for focused tab to track which context item is open
  const activeTab$ = selectActiveTab(workspaceIdStore);
  const focusedContextItemId = $derived($activeTab$?.contextItemId ?? null);

  // Check if a context item is currently active (open in the focused panel)
  // Uses context item ID for unique matching instead of URL
  function isItemActive(item: ContextItem): boolean {
    if (!focusedContextItemId) return false;
    return focusedContextItemId === item.id;
  }

  function getItemPanelState(item: ContextItem) {
    if (item.type === 'note' && 'noteId' in item) {
      return getPanelTabOpenState(openPanelTabs, activePanelTab, workspaceId, {
        type: 'note',
        noteId: item.noteId,
        workspaceId,
      });
    }
    return getPanelTabOpenState(openPanelTabs, activePanelTab, workspaceId, {
      type: 'browser',
      contextItemId: item.id,
      browserUrl: item.url,
      workspaceId,
    });
  }

  // Handle opening URLs in external browser (explicit "Open in Browser" action)
  function handleExternalOpen(item: ContextItem) {
    if (item.url) {
      handleLink(item.url, {
        workspaceId: workspaceId as import('$shared/types/branded-ids').WorkspaceId,
        forceExternal: true,
      });
    }
  }

  // Handle clicking a context item
  function handleContextItemClick(item: ContextItem) {
    if (item.type === 'note' && 'noteId' in item) {
      onOpenNote?.(item.noteId);
    } else if (item.type === 'browser-url' && item.url) {
      // Open browser URLs in a panel, pass context item ID so URL updates sync back
      const layoutManager = getPanelLayoutManager(workspaceId);
      layoutManager.openBrowserPanel(item.url, item.id);
    } else if (item.url) {
      // Open other context items (Linear, GitHub, Sentry) in embedded browser panel
      handleLink(item.url, {
        workspaceId: workspaceId as import('$shared/types/branded-ids').WorkspaceId,
      });
    }
  }

  // Handle item selection from picker
  function handlePickerSelect(item: {
    type: string;
    title: string;
    url: string;
    identifier: string;
    metadata?: Record<string, unknown>;
  }) {
    logger.info('Context item selected', { item });

    // Add to context store based on type - use type assertion to satisfy discriminated union
    if (item.type === 'linear-issue') {
      dispatchAddItem({
        type: 'linear-issue',
        provider: 'linear',
        title: item.title,
        url: item.url,
        identifier: item.identifier,
        teamKey: (item.metadata?.teamKey as string) || undefined,
        teamName: (item.metadata?.teamName as string) || undefined,
      } as Omit<
        import('$features/context/types').LinearIssueContextItem,
        'id' | 'createdAt' | 'updatedAt'
      >);
    } else if (item.type === 'sentry-issue') {
      dispatchAddItem({
        type: 'sentry-issue',
        provider: 'sentry',
        title: item.title,
        url: item.url,
        shortId: item.identifier,
        project: (item.metadata?.project as string) || undefined,
      } as Omit<
        import('$features/context/types').SentryIssueContextItem,
        'id' | 'createdAt' | 'updatedAt'
      >);
    } else if (item.type === 'browser-url') {
      dispatchAddItem({
        type: 'browser-url',
        provider: 'browser',
        title: item.title,
        url: item.url,
      } as Omit<
        import('$features/context/types').BrowserUrlContextItem,
        'id' | 'createdAt' | 'updatedAt'
      >);
    }
  }

  // Handle integration picker selection (from IssueSuggestions)
  function handleIntegrationSelect(_text: string, metadata?: IssueSelectionData) {
    if (!metadata) return;

    logger.info('Integration item selected', { metadata });

    if (metadata.type === 'linear') {
      dispatchAddItem({
        type: 'linear-issue',
        provider: 'linear',
        title: metadata.title,
        url: metadata.url || '',
        identifier: metadata.identifier,
        teamKey: metadata.teamKey,
      } as Omit<
        import('$features/context/types').LinearIssueContextItem,
        'id' | 'createdAt' | 'updatedAt'
      >);
    } else if (metadata.type === 'github') {
      // Parse identifier format: "owner/repo#number"
      const match = metadata.identifier.match(/^(.+?)#(\d+)$/);
      const repo = match?.[1] || metadata.identifier;
      const number = match ? parseInt(match[2], 10) : 0;

      dispatchAddItem({
        type: 'github-issue',
        provider: 'github',
        title: metadata.title,
        url: metadata.url || '',
        repo,
        number,
      } as Omit<
        import('$features/context/types').GitHubIssueContextItem,
        'id' | 'createdAt' | 'updatedAt'
      >);
    } else if (metadata.type === 'sentry') {
      dispatchAddItem({
        type: 'sentry-issue',
        provider: 'sentry',
        title: metadata.title,
        url: metadata.url || '',
        shortId: metadata.identifier,
        project: metadata.projectName,
      } as Omit<
        import('$features/context/types').SentryIssueContextItem,
        'id' | 'createdAt' | 'updatedAt'
      >);
    } else if (metadata.type === 'browser') {
      dispatchAddItem({
        type: 'browser-url',
        provider: 'browser',
        title: metadata.title,
        url: metadata.url || metadata.identifier,
      } as Omit<
        import('$features/context/types').BrowserUrlContextItem,
        'id' | 'createdAt' | 'updatedAt'
      >);
    }
  }

  // Reference to the add context button for positioning the picker
  let addContextAnchor: HTMLDivElement | undefined = $state();
</script>

<!-- Context Picker Modal (legacy) -->
<ContextPickerModal
  provider={pickerProvider}
  {workspaceId}
  isOpen={pickerOpen}
  onClose={() => (pickerOpen = false)}
  onSelect={handlePickerSelect}
/>

<div class="flex min-w-0 flex-col h-full {className ?? ''}">
  <!-- Add Context Section -->
  {#if showAddSection}
    <div bind:this={addContextAnchor} class="mb-1.5">
      <AddContextSection
        onAddNote={onCreateNote}
        onSelectIntegration={handleIntegrationSelect}
        onOpenBrowser={() => {
          const defaultUrl = 'about:blank';
          // Add to context store and get the new item ID
          const contextItem = dispatchAddItem({
            type: 'browser-url',
            provider: 'browser',
            title: 'Browser',
            url: defaultUrl,
          } as Omit<
            import('$features/context/types').BrowserUrlContextItem,
            'id' | 'createdAt' | 'updatedAt'
          >);
          // Open browser panel with context item ID for URL sync
          const layoutManager = getPanelLayoutManager(workspaceId);
          layoutManager.openBrowserPanel(defaultUrl, contextItem.id);
        }}
      />
    </div>
  {/if}

  <!-- Notes Panel with context items integrated -->
  <div class="flex-1 min-h-0 min-w-0 overflow-auto">
    <NotesPanel
      notes={filteredNotes}
      {workspaceId}
      {selectedNoteId}
      {onOpenNote}
      {onOpenAgent}
      {onReorderNotes}
      onCreateNote={undefined}
      {loading}
      flush
      defaultCollapsed={!hasActiveSearch}
    />

    {#if !hasActiveSearch}
      <WorkspaceStatusImage {workspaceId} assetId={$workspace$?.statusImageAssetId} />
    {/if}

    <!-- Standalone context items (rendered in same list flow) -->
    {#if filteredTopLevelItems.length > 0}
      {#each uniqueByKey('ContextPanel.filteredTopLevelItems', filteredTopLevelItems, (item) => item.id) as item (item.id)}
        {@const panelState = getItemPanelState(item)}
        <ContextItemRow
          {item}
          isActive={panelState.isActive || isItemActive(item)}
          onClick={handleContextItemClick}
          onExternalOpen={handleExternalOpen}
          onDownloadNote={(noteId) =>
            appStore.dispatch(downloadNoteMarkdownRequested(workspaceId, noteId))}
          onDelete={(item) => appStore.dispatch(removeContextItem(workspaceId, item.id))}
        />
      {/each}
    {/if}

    {#if hasActiveSearch && !loading && !hasSearchResults}
      <ListEmpty
        message={m.workspace_contextPanel_noSearchResults_label()}
        class="min-h-14 px-2 py-3 text-muted-foreground"
        role="status"
        aria-live="polite"
      />
    {:else if !hasActiveSearch}
      <!-- MCP Servers Section -->
      <McpServersSection {workspaceId} />

      <!-- Skills Section -->
      <SkillsSection {workspaceId} />
      <ContextAttachmentsSection {workspaceId} attachments={$contextAttachments$} />
    {/if}
  </div>
</div>
