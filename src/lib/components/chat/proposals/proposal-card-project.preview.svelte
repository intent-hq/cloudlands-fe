<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';

  interface Props {
    /** Card width in px, like a chat column at that size. */
    column?: number;
  }

  export const preview = definePreview<Props>({
    id: 'proposal-card-project',
    title: 'Workspace proposal Project row',
    defaultState: 'narrow',
    states: {
      // A 350px chat column: repo and branch stack instead of truncating.
      narrow: { props: { column: 300 } },
      // A wide chat column keeps the one-line "repo / branch" row.
      wide: { props: { column: 560 } },
    },
  });
</script>

<script lang="ts">
  import { onDestroy } from 'svelte';
  import type { WorkspaceCreateProposal } from '$shared/types/proposal';
  import { setupStartOnPreview } from '$lib/components/workspace/initializer/start-on.preview-fixtures';
  import ProposalCard from './ProposalCard.svelte';

  let { column = 300 }: Props = $props();

  const repoPath = '/home/intent/intent/workspaces/agents-able/intent';
  const title = 'Lint intent links';
  const prompt = 'Add a frontend lint check so broken intent:// links fail CI.';
  const proposal = {
    kind: 'workspace-create',
    applyToolCallId: 'fixture-project-row',
    payload: {
      operation: 'workspace.create',
      params: { title, repositoryPath: repoPath, initialAgent: { prompt } },
    },
    preview: {
      title,
      workspaceCreate: {
        mode: 'sibling',
        title,
        initialPrompt: prompt,
        repoPath,
        branch: 'feat/condensed-agent-turns',
        specialist: null,
      },
    },
  } as WorkspaceCreateProposal;

  onDestroy(setupStartOnPreview([]));
</script>

<div class="p-4" style:width="{column}px">
  <ProposalCard {proposal} lifecycleId="fixture-project-row" />
</div>
