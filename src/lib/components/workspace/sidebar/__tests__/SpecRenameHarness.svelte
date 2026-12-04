<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { writable } from 'svelte/store';
  import { store } from '$store/renderer/store';
  import {
    ContentType,
    NoteVisibility,
    WorkspaceStatus,
    createWorkspaceId,
    type AgentMessage,
    type Note,
    type Workspace,
  } from '$shared/types';
  import { NoteId, WorkspaceId } from '$shared/types/branded-ids';
  import { loadWorkspaceNotesSucceeded } from '$store/renderer/slices/workspace-notes/workspace-notes-slice';
  import { selectAllNotes } from '$store/renderer/slices/workspace-notes/workspace-notes-selectors';
  import { notesWriteSaga } from '$store/renderer/slices/workspace-notes/sagas/notes-write-saga';
  import { Toast } from '$lib/components/ui/toast';
  import PanelTabBar from '$lib/components/layout/panel-system/PanelTabBar.svelte';
  import ChatMessage from '$lib/components/chat/ChatMessage.svelte';
  import NotesPanel from '../NotesPanel.svelte';

  let {
    workspaceId = 'spec-rename',
    specTitle = 'Spec',
  }: { workspaceId?: string; specTitle?: string } = $props();

  const timestamp = '2026-12-03T12:00:00.000Z';
  const ws = WorkspaceId(workspaceId);

  function note(id: string, title: string, extra: Partial<Note> = {}): Note {
    return {
      id: NoteId(id),
      workspaceId: ws,
      title,
      content: '',
      contentType: ContentType.Markdown,
      tags: [],
      isPinned: false,
      isArchived: false,
      visibility: NoteVisibility.Workspace,
      rev: 3,
      createdAt: timestamp,
      updatedAt: timestamp,
      ...extra,
    };
  }

  const seed = [
    note('spec', specTitle, {
      content:
        '# Plan\n\n- [x] [Write tests](intent://local/task/task-a)\n- [ ] [Ship it](intent://local/task/task-b)\n',
    }),
    note('task-a', 'Write tests', { metadata: { task: { status: 'complete' } } }),
    note('task-b', 'Ship it', { metadata: { task: { status: 'in_progress' } } }),
  ];

  const workspace = {
    id: createWorkspaceId(workspaceId),
    title: 'Spec rename',
    branch: 'main',
    status: WorkspaceStatus.Active,
    changesets: [],
    timeline: [],
    conversationInfo: [],
    createdAt: timestamp,
    updatedAt: timestamp,
    lastActivity: timestamp,
  } as unknown as Workspace;

  const message: AgentMessage = {
    id: 'spec-rename-message',
    role: 'user',
    timestamp,
    contentBlocks: [{ type: 'text', text: '[Currently viewing: Spec]\n\nPlease review the plan.' }],
  };

  const notes$ = selectAllNotes(writable(workspaceId));
  let ready = $state(false);

  onDestroy(store.runSaga(notesWriteSaga));
  onMount(() => {
    store.dispatch(loadWorkspaceNotesSucceeded([workspaceId], { [workspaceId]: seed }));
    ready = true;
  });
</script>

<Toast />
<section class="flex w-180 flex-col gap-4 bg-background p-4 text-foreground" data-spec-rename>
  {#if ready}
    <div class="w-160 overflow-hidden rounded-lg border border-border bg-card" data-tab-bar>
      <PanelTabBar
        tabs={[
          {
            id: 'spec-tab',
            type: 'note',
            title: 'Spec',
            noteId: 'spec',
            workspaceId,
            closable: true,
          },
        ]}
        activeTabId="spec-tab"
        panelId="spec-rename-panel"
        {workspaceId}
        availableCanvasWidth={640}
        isFocused
        showTabStrip
        onTabClick={() => {}}
        onTabClose={() => {}}
        onClosePanel={() => {}}
      />
    </div>
    <div class="w-75 rounded-lg border border-border bg-sidebar px-3 py-2" data-sidebar>
      <NotesPanel notes={$notes$} defaultCollapsed={false} {workspaceId} flush />
    </div>
    <div data-chat>
      <ChatMessage {message} {workspace} onEditSubmit={() => {}} />
    </div>
  {/if}
</section>
