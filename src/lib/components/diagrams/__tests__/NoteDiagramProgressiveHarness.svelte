<script lang="ts">
  import NoteWithComments from '$lib/components/workspace/NoteWithComments.svelte';
  import { Button } from '$lib/components/ui/button';
  import { WorkspaceStatus, type Workspace } from '$shared/types';
  import { WorkspaceId } from '$shared/types/branded-ids';
  import {
    CUSTOM_WORKBENCH_CASES,
    DIAGRAM_WORKBENCH_CASES,
    type DiagramWorkbenchCaseId,
  } from '../diagram-workbench.preview-fixtures';

  interface Props {
    noteId?: string;
    editable?: boolean;
  }

  let { noteId = 'diagram-examples-24', editable = false }: Props = $props();

  let activeNote = $state<'gallery' | 'short' | 'second-diagrams'>('gallery');

  const workspace: Workspace = {
    id: WorkspaceId('diagram-progressive-ct'),
    title: 'Diagram progressive test',
    branch: 'test',
    changesets: [],
    timeline: [],
    conversationInfo: [],
    status: WorkspaceStatus.Active,
    createdAt: '2026-10-19T00:00:00.000Z',
    updatedAt: '2026-10-19T00:00:00.000Z',
  };

  const MERMAID_IDS: readonly DiagramWorkbenchCaseId[] = [
    'mermaid-flow',
    'mermaid-sequence',
    'mermaid-sequence-simple',
    'mermaid-sequence-alt',
    'mermaid-sequence-loop',
    'mermaid-sequence-note',
    'mermaid-state',
    'mermaid-class',
    'mermaid-entity-relationship',
    'mermaid-groups',
    'mermaid-nested-groups',
    'mermaid-dense-graph',
  ];

  const CUSTOM_IDS = [
    'custom-architecture',
    'custom-sequence',
    'custom-state-machine',
    'custom-data-flow',
    'custom-flowchart',
    'custom-network',
    'custom-timeline',
    'custom-dependency-graph',
    'custom-walkthrough',
    'custom-bindings',
    'custom-service-boundaries',
    'custom-delivery-walkthrough',
  ] as const;

  // Build the 24-section gallery note (12 Mermaid + 12 custom interleaved)
  // matching the #4772 profiling workload.
  const sections: string[] = ['# Diagram Examples Gallery\n\nIntro paragraph before the gallery.'];
  for (let i = 0; i < 12; i++) {
    const mermaidCase = DIAGRAM_WORKBENCH_CASES[MERMAID_IDS[i]];
    if (mermaidCase.kind === 'mermaid') {
      sections.push(
        `## Section ${i * 2 + 1}: ${mermaidCase.title}\n\n${mermaidCase.description}\n\n\`\`\`mermaid\n${mermaidCase.source}\n\`\`\``,
      );
    }
    const customCase = CUSTOM_WORKBENCH_CASES[CUSTOM_IDS[i]];
    sections.push(
      `## Section ${i * 2 + 2}: ${customCase.title}\n\n${customCase.description}\n\n\`\`\`diagram\n${JSON.stringify(customCase.diagram)}\n\`\`\``,
    );
  }
  const GALLERY_CONTENT = sections.join('\n\n');
  const ALTERNATE_CONTENT = '# Short Note\n\nSwitched away cleanly with no diagrams.';
  const secondMermaid = DIAGRAM_WORKBENCH_CASES['mermaid-state'];
  const secondCustom = CUSTOM_WORKBENCH_CASES['custom-timeline'];
  const SECOND_DIAGRAMS_CONTENT = [
    '# Second Diagram Note\n\nVerifies ProseMirror NodeView reuse across diagram-bearing notes.',
    secondMermaid.kind === 'mermaid'
      ? `## State Diagram\n\n\`\`\`mermaid\n${secondMermaid.source}\n\`\`\``
      : '',
    `## Timeline Diagram\n\n\`\`\`diagram\n${JSON.stringify(secondCustom.diagram)}\n\`\`\``,
  ]
    .filter(Boolean)
    .join('\n\n');

  let currentNoteId = $derived(
    activeNote === 'gallery'
      ? noteId
      : activeNote === 'short'
        ? `${noteId}-alt`
        : `${noteId}-second`,
  );
  let currentContent = $derived(
    activeNote === 'gallery'
      ? GALLERY_CONTENT
      : activeNote === 'short'
        ? ALTERNATE_CONTENT
        : SECOND_DIAGRAMS_CONTENT,
  );
</script>

<div class="progressive-host" data-testid="progressive-host">
  <div class="toolbar">
    <Button data-testid="switch-note" onclick={() => (activeNote = 'short')}>
      Switch to short note
    </Button>
    <Button data-testid="switch-diagram-note" onclick={() => (activeNote = 'second-diagrams')}>
      Switch to second diagram note
    </Button>
  </div>
  <div class="note-frame" data-testid="note-frame">
    <NoteWithComments
      {workspace}
      noteId={currentNoteId}
      content={currentContent}
      {editable}
      showComments={false}
      showSuggestions={false}
      isPanelFocused={true}
    />
  </div>
</div>

<style>
  .progressive-host {
    display: flex;
    flex-direction: column;
    width: 900px;
    height: 760px;
    background: hsl(var(--background));
  }

  .toolbar {
    display: flex;
    gap: 8px;
    padding: 8px;
  }

  .note-frame {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
</style>
