<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';

  export const preview = definePreview({
    id: 'sidebar-list-rows',
    title: 'Expanded sidebar list rows',
    defaultState: 'regular',
    states: {
      regular: { props: { cardWidth: 320 } },
      narrow: { props: { cardWidth: 240 } },
      'agent-bins': { props: { cardWidth: 320, agentBins: true } },
      'agent-orphaned-bin': { props: { cardWidth: 320, agentBins: true, orphanedBin: true } },
      'agent-pinned': { props: { cardWidth: 320, pinnedAgents: true } },
    },
  });
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import {
    AgentStatus,
    ContentType,
    NoteVisibility,
    type AgentSession,
    type Note,
  } from '$shared/types';
  import { AgentId, NoteId, WorkspaceId } from '$shared/types/branded-ids';
  import { store } from '$store/renderer/store';
  import { setSkills } from '$store/renderer/slices/skills/skills-slice';
  import { workspaceCatalogReceived } from '$store/renderer/slices/provider-catalog/provider-catalog-slice';
  import {
    bulkUpsertSessions,
    removeSession,
  } from '$store/renderer/slices/agent-session/agent-session-slice';
  import type { FlattenedFileNode } from '$store/renderer/slices/file-explorer/file-explorer-types';
  import NotesPanel from './sidebar/NotesPanel.svelte';
  import ContextItemRow from './sidebar/ContextItemRow.svelte';
  import SkillsSection from './sidebar/SkillsSection.svelte';
  import McpServersSection from './sidebar/McpServersSection.svelte';
  import WorkspaceAgentsList from './WorkspaceAgentsList.svelte';
  import SidebarBrowserRows from './SidebarBrowserRows.svelte';
  import WorkspaceShellList from './WorkspaceShellList.svelte';
  import VirtualizedFileTree from '../file-explorer/VirtualizedFileTree.svelte';
  import { LIST_LABELS_WORKSPACE, setupListLabelsPreview } from './list-labels.preview-fixtures';

  // `agentBins`: the Agents card renders the collapsed Delegated / Background /
  // Retired bins from daemon-served counts (`scopeCounts` + `retiredCount`).
  // `orphanedBin`: the daemon also served `delegatedCounts` with `orphaned`, so
  // the first agent shows its collapsed per-parent group and the Delegated bin
  // counts only the orphaned row.
  // `pinnedAgents`: the first two agents are pinned (`AgentLite.pinned`), so
  // they list first with the pinned divider below them.
  let {
    cardWidth = 320,
    agentBins = false,
    orphanedBin = false,
    pinnedAgents = false,
  }: {
    cardWidth?: number;
    agentBins?: boolean;
    orphanedBin?: boolean;
    pinnedAgents?: boolean;
  } = $props();
  const timestamp = '2026-09-16T00:00:00.000Z';
  const notes = [
    {
      id: NoteId('row-plan'),
      title: 'Implementation plan',
      content: '- [ ] [Keyboard navigation](intent://local/task/row-task)',
    },
    {
      id: NoteId('row-task'),
      title: 'Keyboard navigation',
      parentId: NoteId('row-plan'),
      metadata: { task: { status: 'in_progress' as const } },
    },
    {
      id: NoteId('row-reference'),
      title: 'Reference notes with a deliberately long title for truncation',
    },
  ].map<Note>((note) => ({
    workspaceId: WorkspaceId(LIST_LABELS_WORKSPACE),
    content: '',
    contentType: ContentType.Markdown,
    tags: [],
    isPinned: false,
    isArchived: false,
    visibility: NoteVisibility.Workspace,
    createdAt: timestamp,
    updatedAt: timestamp,
    ...note,
  }));
  const agentNames = pinnedAgents
    ? [
        'Release coordinator',
        'Pinned docs reviewer',
        'Interface reviewer',
        'A deliberately long implementation agent name',
      ]
    : ['Interface reviewer', 'A deliberately long implementation agent name'];
  const agents: AgentSession[] = agentNames.map((name, index): AgentSession => ({
    id: AgentId(`sidebar-row-agent-${index}`),
    workspaceId: WorkspaceId(LIST_LABELS_WORKSPACE),
    backendSessionId: AgentId(`sidebar-row-session-${index}`),
    name,
    status: AgentStatus.Idle,
    messages: [],
    createdAt: timestamp,
    updatedAt: timestamp,
    ...(pinnedAgents ? { pinned: index < 2 } : {}),
  }));
  let openedNote = $state('');
  let selectedAgentId = $state<string | null>(null);
  let selectedFile = $state('');
  let openedBrowser = $state('');
  let expanded = $state(true);
  const flattenedNodes = $derived<FlattenedFileNode[]>([
    {
      node: {
        name: 'src',
        path: '/sample/src',
        type: 'directory',
        children: ['/sample/src/sidebar-layout.ts'],
      },
      depth: 0,
      isExpanded: expanded,
      isLoading: false,
    },
    ...(expanded
      ? [
          {
            node: {
              name: 'sidebar-layout.ts',
              path: '/sample/src/sidebar-layout.ts',
              type: 'file' as const,
              children: [],
            },
            depth: 1,
            isExpanded: false,
            isLoading: false,
          },
        ]
      : []),
    {
      node: {
        name: 'A-long-reference-document.md',
        path: '/sample/A-long-reference-document.md',
        type: 'file',
        children: [],
      },
      depth: 0,
      isExpanded: false,
      isLoading: false,
    },
  ]);
  onMount(() => {
    const dispose = setupListLabelsPreview(false);
    store.dispatch(bulkUpsertSessions(agents));
    store.dispatch(
      setSkills(LIST_LABELS_WORKSPACE, [
        { name: 'Interface craft', description: 'Reusable guidance', location: '', scope: 'user' },
        {
          name: 'Project conventions',
          description: 'Local guidance',
          location: '',
          scope: 'project',
        },
      ]),
    );
    const previousCatalog = store.state.providerCatalog.byWorkspaceId?.[LIST_LABELS_WORKSPACE] ?? {
      catalog: { providers: [] },
      settings: [],
      specialists: [],
      readiness: {},
    };
    store.dispatch(
      workspaceCatalogReceived(
        LIST_LABELS_WORKSPACE,
        {
          ...previousCatalog,
          mcpServers: [{ name: 'Local reference tools', type: 'stdio', command: 'echo fixture' }],
        },
        store.state.providerCatalog.workspaceEpoch ?? 0,
      ),
    );
    return () => {
      agents.forEach((agent) => store.dispatch(removeSession(agent.id)));
      store.dispatch(setSkills(LIST_LABELS_WORKSPACE, []));
      store.dispatch(
        workspaceCatalogReceived(
          LIST_LABELS_WORKSPACE,
          previousCatalog,
          store.state.providerCatalog.workspaceEpoch ?? 0,
        ),
      );
      dispose();
    };
  });
</script>

<section
  class="flex w-full flex-wrap items-start gap-4 bg-background p-4 text-foreground"
  data-sidebar-list-rows
>
  {#each ['Context', 'Agents', 'Files', 'Browsers', 'Shells'] as card}
    <section
      class="min-w-0 rounded-lg border border-border bg-sidebar pb-4"
      style:width={`${cardWidth}px`}
      data-row-card={card}
    >
      <h6 class="px-5 pb-1 pt-4 text-ui font-semibold text-foreground" data-card-heading>{card}</h6>
      {#if card === 'Context'}
        <div class="px-3">
          <NotesPanel
            {notes}
            defaultCollapsed={false}
            workspaceId={LIST_LABELS_WORKSPACE}
            flush
            selectedNoteId={openedNote}
            onOpenNote={(id) => (openedNote = id)}
          />
          <div data-context-resource>
            <ContextItemRow
              item={{
                id: 'row-link',
                type: 'browser-url',
                provider: 'browser',
                title: 'Interface reference',
                url: 'https://example.test/reference',
                createdAt: timestamp,
                updatedAt: timestamp,
              }}
              onClick={(item) => (openedNote = item.id)}
            />
          </div>
          <div data-context-skills><SkillsSection workspaceId={LIST_LABELS_WORKSPACE} /></div>
          <div data-context-mcp><McpServersSection workspaceId={LIST_LABELS_WORKSPACE} /></div>
        </div>
      {:else if card === 'Agents'}
        <div class="px-3">
          <WorkspaceAgentsList
            {agents}
            {selectedAgentId}
            scopeCounts={agentBins
              ? { topLevel: agents.length, delegated: 3, background: 2 }
              : null}
            delegatedCounts={agentBins && orphanedBin
              ? {
                  running: 1,
                  byParent: { [agents[0].id]: { total: 2, running: 1 } },
                  orphaned: { total: 1, running: 0 },
                }
              : null}
            retiredCount={agentBins ? 1 : 0}
            onSelect={({ agentId }) => (selectedAgentId = agentId)}
          />
        </div>
      {:else if card === 'Files'}
        <div class="h-32 px-2">
          <VirtualizedFileTree
            {flattenedNodes}
            {selectedFile}
            onFileSelect={(path) => (selectedFile = path)}
            onToggleDirectory={() => (expanded = !expanded)}
          />
        </div>
      {:else if card === 'Browsers'}
        <div class="px-3">
          <SidebarBrowserRows
            entries={[
              {
                tab: {
                  id: 'row-browser',
                  type: 'browser',
                  title: 'Interface reference',
                  browserUrl: 'https://example.test/reference',
                  closable: true,
                },
                panelId: 'fixture-panel',
                active: true,
                hidden: false,
                ownerAgentId: null,
                ownerName: null,
              },
              {
                tab: {
                  id: 'row-browser-hidden',
                  type: 'browser',
                  title: 'A deliberately long hidden browser page title',
                  browserUrl: 'https://example.test/hidden',
                  ownerAgentId: 'sidebar-row-agent-0',
                  ownerAgentName: 'Interface reviewer',
                  closable: true,
                },
                active: false,
                hidden: true,
                ownerAgentId: 'sidebar-row-agent-0',
                ownerName: 'Interface reviewer',
              },
            ]}
            onOpenTab={(id) => (openedBrowser = id)}
            onRestoreTab={(id) => (openedBrowser = id)}
          />
        </div>
      {:else}
        <div class="px-3"><WorkspaceShellList workspaceId={LIST_LABELS_WORKSPACE} /></div>
      {/if}
    </section>
  {/each}
  <output class="sr-only" data-row-selection
    >{JSON.stringify({ openedNote, selectedAgentId, selectedFile, openedBrowser })}</output
  >
</section>
