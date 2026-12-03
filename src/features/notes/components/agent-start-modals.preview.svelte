<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';
  import { store } from '$store/renderer/store';
  import { providerModelsLoaded } from '$store/renderer/slices/provider-models/provider-models-slice';
  import { setupPreviewProviders } from '$lib/components/settings/provider-selector.preview';
  import { setupModelPickerPreviewHandler } from '../../../test/catalog-preview-ipc';
  import {
    setupStartOnPreview,
    startOnPreviewMachine,
  } from '$lib/components/workspace/initializer/start-on.preview-fixtures';

  function setupRemoteMachine() {
    const restore = setupStartOnPreview(
      [startOnPreviewMachine('d-studio', 'Mac Studio', 'connected', ['gpt-5.5', 'gpt-5.5-mini'])],
      { remoteBackend: false },
    );
    // The app's provider-models saga fills these; the trigger waits for them.
    const epoch = store.state.providerModels.clearEpoch;
    const models = [
      { value: 'gpt-5.5', label: 'GPT-5.5' },
      { value: 'gpt-5.5-mini', label: 'GPT-5.5 mini' },
    ];
    for (const id of ['codex', 'claude-code'])
      store.dispatch(providerModelsLoaded(id, { models } as never, epoch));
    return restore;
  }

  function setupPickerModels() {
    const restoreProviders = setupPreviewProviders();
    const restoreModels = setupModelPickerPreviewHandler('codex', [
      { value: 'gpt-5.5', label: 'GPT-5.5' },
      { value: 'gpt-5.5-mini', label: 'GPT-5.5 mini' },
    ]);
    return () => {
      restoreModels();
      restoreProviders();
    };
  }

  interface Props {
    modal?: 'tidy-up' | 'replace-agent' | 'replace-agent-remote';
  }

  export const preview = definePreview<Props>({
    id: 'agent-start-modals',
    title: 'Agent start modals',
    defaultState: 'tidy-up',
    states: {
      'tidy-up': { props: { modal: 'tidy-up' } },
      'replace-agent': { props: { modal: 'replace-agent' } },
      'replace-agent-remote': { props: { modal: 'replace-agent-remote' } },
    },
  });
</script>

<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import ReplaceAgentModal from '$lib/components/modals/ReplaceAgentModal.svelte';
  import { WorkspaceStatusEnum } from '$shared/types';
  import type { AgentSession } from '$shared/types/agent-session';
  import { WorkspaceId } from '$shared/types/branded-ids';
  import {
    removeWorkspaceEntity,
    setWorkspaceEntity,
  } from '$store/renderer/slices/workspace/workspace-slice';
  import { admitLegacyPrincipal } from '../../../test/fixtures/principal-state';
  import NotesTidyUpModal from './NotesTidyUpModal.svelte';

  let { modal = 'tidy-up' }: Props = $props();
  const remote = untrack(() => modal === 'replace-agent-remote');
  const previewAgent = (
    remote
      ? {
          model: 'gpt-5.5',
          provider: 'codex',
          nodeId: 'd-studio',
          nodeName: 'Mac Studio',
          placement: { target: 'remote', checkout: 'isolated' },
        }
      : { model: 'gpt-5.5', provider: 'codex' }
  ) as AgentSession;
  const workspaceId = 'agent-start-modals-preview';
  const timestamp = '2026-12-02T00:00:00.000Z';

  untrack(() => {
    admitLegacyPrincipal('owner');
    store.dispatch(
      setWorkspaceEntity({
        id: WorkspaceId(workspaceId),
        title: 'Release runbook',
        path: '/tmp/agent-start-modals-preview',
        branch: 'main',
        changesets: [],
        timeline: [],
        conversationInfo: [],
        myRole: 'owner',
        status: WorkspaceStatusEnum.Active,
        createdAt: timestamp,
        updatedAt: timestamp,
      }),
    );
  });
  onDestroy(setupPickerModels());
  if (remote) onDestroy(setupRemoteMachine());
  onDestroy(() => store.dispatch(removeWorkspaceEntity(workspaceId)));
</script>

<div class="min-h-160 w-full bg-background p-6 text-foreground">
  {#if modal === 'tidy-up'}
    <NotesTidyUpModal open static {workspaceId} />
  {:else}
    <ReplaceAgentModal
      open
      static
      agentName="Release coordinator"
      specialist="implementor"
      {workspaceId}
      agent={previewAgent}
    />
  {/if}
</div>
