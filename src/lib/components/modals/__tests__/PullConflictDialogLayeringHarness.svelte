<script lang="ts">
  import type { InstalledEditor } from '$store/renderer/slices/external-editors/external-editors-slice';
  import { Button } from '$lib/components/ui/button';
  import NewSpaceModal from '../NewSpaceModal.svelte';
  import PullConflictDialog from '../PullConflictDialog.svelte';

  interface Props {
    stackedOverNewSpaceModal?: boolean;
  }

  let { stackedOverNewSpaceModal = false }: Props = $props();

  let newSpaceOpen = $state(stackedOverNewSpaceModal);
  let conflictOpen = $state(!stackedOverNewSpaceModal);
  let conflictDismisses = $state(0);
  let newSpaceDismisses = $state(0);
  let createWorkspaceClicks = $state(0);

  const editors: InstalledEditor[] = [
    {
      id: 'vscode',
      name: 'VS Code',
      shortLabel: 'VS Code',
      appName: 'Visual Studio Code',
      category: 'ide',
      handlerType: 'vscode',
      priority: 1,
      installed: true,
    },
    {
      id: 'cursor',
      name: 'Cursor',
      shortLabel: 'Cursor',
      appName: 'Cursor',
      category: 'ide',
      handlerType: 'generic',
      priority: 2,
      installed: true,
    },
  ];
</script>

{#if stackedOverNewSpaceModal}
  <NewSpaceModal bind:open={newSpaceOpen} onClose={() => (newSpaceDismisses += 1)}>
    {#snippet initializer()}
      <div class="py-4">
        <Button variant="outline" onclick={() => (conflictOpen = true)}
          >Trigger pull conflict</Button
        >
      </div>
    {/snippet}
  </NewSpaceModal>
{/if}

<PullConflictDialog
  bind:open={conflictOpen}
  staticData={{ editors }}
  error="CONFLICT (content): Merge conflict in src/app.ts"
  repoPath="/tmp/example"
  branchName="main"
  onCreateWorkspace={() => {
    createWorkspaceClicks += 1;
  }}
  onCancel={() => {
    conflictDismisses += 1;
  }}
/>

<output data-testid="conflict-dismisses">{conflictDismisses}</output>
<output data-testid="new-space-dismisses">{newSpaceDismisses}</output>
<output data-testid="create-workspace-clicks">{createWorkspaceClicks}</output>
