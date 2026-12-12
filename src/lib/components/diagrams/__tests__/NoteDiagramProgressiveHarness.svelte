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
    showAlternateNote?: boolean;
  }

  let { noteId = 'diagram-examples-24', showAlternateNote = false }: Props = $props();

  let activeAlternate = $state(false);
  let clickCount = $state(0);

  $effect(() => {
    activeAlternate = showAlternateNote;
  });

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
</script>

<div class="progressive-host" data-testid="progressive-host">
  <div class="toolbar">
    <Button data-testid="probe-click" onclick={() => (clickCount += 1)}>
      Probe clicks: {clickCount}
    </Button>
    <Button data-testid="switch-note" onclick={() => (activeAlternate = !activeAlternate)}>
      Switch note
    </Button>
  </div>
  <div class="note-frame" data-testid="note-frame">
    <NoteWithComments
      {workspace}
      noteId={activeAlternate ? `${noteId}-alt` : noteId}
      content={activeAlternate ? ALTERNATE_CONTENT : GALLERY_CONTENT}
      editable={false}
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
