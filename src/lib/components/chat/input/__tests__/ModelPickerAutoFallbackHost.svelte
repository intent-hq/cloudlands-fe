<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { AGENT_CHANNELS, PROVIDERS_CHANNELS } from '$shared/ipc/channels';
  import { registerMockIpcHandler, unregisterMockIpcHandler } from '$shared/ipc-mock-router';
  import { Toast } from '$lib/components/ui/toast';
  import { notify } from '$lib/components/patterns/notify';
  import ModelPicker from '../ModelPicker.svelte';
  import {
    AUTO_FALLBACK_MODELS_BY_PROVIDER,
    AUTO_FALLBACK_WORKSPACE_ID,
    selectPendingAutoFallbackMutations,
    setupAutoFallbackStore,
    type AutoFallbackTestMode,
    type SetModelCallRecord,
  } from './model-picker-auto-fallback.fixtures';

  let {
    mode = 'enforce-ownership',
    pickerCount = 1,
    locked = false,
  }: {
    mode?: AutoFallbackTestMode;
    pickerCount?: number;
    locked?: boolean;
  } = $props();

  const agentIds = untrack(() =>
    Array.from({ length: pickerCount }, (_, index) => `agent-fallback-${index + 1}`),
  );

  let setModelCalls = $state<SetModelCallRecord[]>([]);
  let selectedModels = $state<string[]>(agentIds.map(() => 'gpt-6.1-sol'));
  let catalogVersion = $state(0);

  const fixture = setupAutoFallbackStore(agentIds);
  const pendingMutations$ = selectPendingAutoFallbackMutations();

  const hadElectronApi = typeof window !== 'undefined' && 'electronAPI' in window;
  if (typeof window !== 'undefined' && !window.electronAPI) {
    (window as unknown as { electronAPI: Record<string, unknown> }).electronAPI = {};
  }

  registerMockIpcHandler(PROVIDERS_CHANNELS.GET_MODELS, (params) => {
    const { providerId } = params as { providerId: string };
    return { success: true, data: AUTO_FALLBACK_MODELS_BY_PROVIDER[providerId] ?? [] };
  });
  registerMockIpcHandler(AGENT_CHANNELS.SET_MODEL, (params) => {
    const call = params as { agentId: string; modelId: string; providerId?: string };
    setModelCalls = [
      ...setModelCalls,
      { agentId: call.agentId, modelId: call.modelId, providerId: call.providerId },
    ];
    if (mode === 'reject-all') {
      return {
        success: true,
        data: { success: false, error: 'agent.setModel: rejected by daemon' },
      };
    }
    const allowed = AUTO_FALLBACK_MODELS_BY_PROVIDER[call.providerId ?? ''] ?? [];
    if (!allowed.some((row) => row.value === call.modelId)) {
      return {
        success: true,
        data: {
          success: false,
          error: `agent.setModel: model ${call.modelId} does not belong to provider ${call.providerId}`,
        },
      };
    }
    return { success: true, data: { success: true, modelId: call.modelId } };
  });

  function revalidateCatalog() {
    catalogVersion += 1;
    fixture.revalidateCatalog();
  }

  let catalogRequestStatus = $state('idle');

  onDestroy(() => {
    notify.dismiss();
    unregisterMockIpcHandler(AGENT_CHANNELS.SET_MODEL);
    unregisterMockIpcHandler(PROVIDERS_CHANNELS.GET_MODELS);
    if (!hadElectronApi && typeof window !== 'undefined') {
      delete (window as unknown as { electronAPI?: unknown }).electronAPI;
    }
    fixture.dispose();
  });
</script>

<main class="min-h-96 bg-background p-6 text-foreground">
  <div class="flex flex-wrap items-center gap-3" data-testid="auto-fallback-pickers">
    {#each agentIds as agentId, index (agentId)}
      <ModelPicker
        workspaceId={AUTO_FALLBACK_WORKSPACE_ID}
        {agentId}
        selectedModel={selectedModels[index]}
        providerId="codex"
        isLocked={locked}
        updateGlobalStore
        portal={false}
        onModelChange={(next) => {
          selectedModels = selectedModels.map((value, i) => (i === index ? next : value));
        }}
      />
    {/each}
    <button type="button" data-testid="revalidate-catalog" onclick={revalidateCatalog}>
      Revalidate catalog
    </button>
    <button
      type="button"
      data-testid="start-catalog-request"
      onclick={() => {
        fixture.startCatalogRequest();
        catalogRequestStatus = 'loading';
      }}
    >
      Start catalog request
    </button>
    <button
      type="button"
      data-testid="finish-catalog-request"
      onclick={() => {
        fixture.finishCatalogRequest();
        catalogRequestStatus = 'settled';
      }}
    >
      Finish catalog request
    </button>
  </div>
  <output class="sr-only" data-testid="set-model-calls">{JSON.stringify(setModelCalls)}</output>
  <output class="sr-only" data-testid="selected-models">{JSON.stringify(selectedModels)}</output>
  <output class="sr-only" data-testid="pending-mutations">{$pendingMutations$}</output>
  <output class="sr-only" data-testid="catalog-version">{catalogVersion}</output>
  <output class="sr-only" data-testid="catalog-request">{catalogRequestStatus}</output>
</main>
<Toast />
