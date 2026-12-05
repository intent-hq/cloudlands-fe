<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';

  type Scene = 'edit' | 'create' | 'clear' | 'raw';

  interface Props {
    state?: Scene;
  }

  const scene = (state: Scene) => ({ props: { state } });
  export const preview = definePreview<Props>({
    id: 'rpc-call-proposal',
    title: 'Assistant RPC proposal card (global instructions diff)',
    defaultState: 'edit',
    states: {
      edit: scene('edit'),
      create: scene('create'),
      clear: scene('clear'),
      raw: scene('raw'),
    },
  });
</script>

<script lang="ts">
  import { untrack } from 'svelte';
  import type { RpcCallProposal } from '$shared/types/proposal';
  import RpcCallProposalCard from './RpcCallProposalCard.svelte';

  let { state: current = 'edit' }: Props = $props();
  const s = untrack(() => current);

  const existingInstructions = [
    'Always show screenshots when generating UI.',
    'Keep responses concise and use plain English.',
    'Prefer bun over npm when installing packages.',
  ].join('\n');

  const editedInstructions = [
    'Always show screenshots when generating UI.',
    'Keep responses concise and use plain English.',
    'Prefer pnpm over npm when installing packages.',
    'Run type-checking before opening a pull request.',
  ].join('\n');

  function makeProposal(sceneName: Scene): RpcCallProposal {
    if (sceneName === 'create') {
      return {
        kind: 'rpc-call',
        applyToolCallId: 'rpc-preview-create',
        preview: {
          title: 'Update global instructions',
          summary: 'On Mac Studio.',
          applyLabel: 'Approve',
        },
        payload: {
          operation: 'rpc.call',
          proposalId: 'rpc-preview-create',
          calls: [
            {
              index: 0,
              backend: { id: 'local', name: 'Mac Studio', local: true },
              method: 'rules.update',
              class: 'mutating',
              summary: 'Updates a rules file.',
              params: {
                workspaceId: 'global',
                ruleType: 'base-system-prompt',
                content: existingInstructions,
                enabled: true,
              },
              diff: {
                fileName: 'Global instructions',
                language: 'markdown',
                oldContent: '',
                newContent: existingInstructions,
              },
            },
          ],
        },
      };
    }

    if (sceneName === 'clear') {
      return {
        kind: 'rpc-call',
        applyToolCallId: 'rpc-preview-clear',
        preview: {
          title: 'Clear global instructions',
          summary: 'On Mac Studio.',
          applyLabel: 'Approve',
        },
        payload: {
          operation: 'rpc.call',
          proposalId: 'rpc-preview-clear',
          calls: [
            {
              index: 0,
              backend: { id: 'local', name: 'Mac Studio', local: true },
              method: 'rules.update',
              class: 'mutating',
              summary: 'Updates a rules file.',
              params: {
                workspaceId: 'global',
                ruleType: 'base-system-prompt',
                content: '',
                enabled: true,
              },
              diff: {
                fileName: 'Global instructions',
                language: 'markdown',
                oldContent: existingInstructions,
                newContent: '',
              },
            },
          ],
        },
      };
    }

    if (sceneName === 'raw') {
      return {
        kind: 'rpc-call',
        applyToolCallId: 'rpc-preview-raw',
        preview: {
          title: 'Archive stale workspace',
          summary: 'On Mac Studio.',
          applyLabel: 'Approve',
        },
        payload: {
          operation: 'rpc.call',
          proposalId: 'rpc-preview-raw',
          calls: [
            {
              index: 0,
              backend: { id: 'local', name: 'Mac Studio', local: true },
              method: 'workspace.archive',
              class: 'mutating',
              summary: 'Archives a workspace.',
              params: { workspaceId: 'stale-workspace' },
            },
          ],
        },
      };
    }

    return {
      kind: 'rpc-call',
      applyToolCallId: 'rpc-preview-edit',
      preview: {
        title: 'Update global instructions',
        summary: 'On Mac Studio.',
        applyLabel: 'Approve',
      },
      payload: {
        operation: 'rpc.call',
        proposalId: 'rpc-preview-edit',
        calls: [
          {
            index: 0,
            backend: { id: 'local', name: 'Mac Studio', local: true },
            method: 'rules.update',
            class: 'mutating',
            summary: 'Updates a rules file.',
            params: {
              workspaceId: 'global',
              ruleType: 'base-system-prompt',
              content: editedInstructions,
              enabled: true,
            },
            diff: {
              fileName: 'Global instructions',
              language: 'markdown',
              oldContent: existingInstructions,
              newContent: editedInstructions,
            },
          },
        ],
      },
    };
  }

  const proposal = makeProposal(s);
</script>

<div class="max-w-160 p-4">
  <RpcCallProposalCard
    {proposal}
    onResolve={async (decision) => ({
      success: true,
      proposalId: proposal.payload.proposalId,
      outcome: decision === 'approve' ? 'applied' : 'dismissed',
      items: [],
    })}
  />
</div>
