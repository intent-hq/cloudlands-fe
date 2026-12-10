<script lang="ts">
  import {
    hydrateDefaultProvider,
    setAvailableModels,
  } from '$store/renderer/slices/model/model-slice';
  import { onDestroy, untrack } from 'svelte';
  import { PROVIDERS_CHANNELS } from '$shared/ipc/channels';
  import ModelPicker from '../ModelPicker.svelte';
  import ModelSwitchConfirmDialog from '../../ModelSwitchConfirmDialog.svelte';
  import * as Dialog from '$lib/components/ui/dialog';
  import { store } from '$store/renderer/store';
  import { startRootStoreLifecycle } from '$store/renderer/root-store-lifecycle';
  import { providerCatalogLoaded } from '$store/renderer/slices/provider-catalog/provider-catalog-slice';
  import { MOCK_PROVIDER_CATALOG } from '../../../../../test/fixtures/provider-catalog.fixture';
  import { setProviderEnabled } from '$store/renderer/slices/provider-settings/provider-settings-slice';
  import {
    checkSingleProviderSuccess,
    checkAllProvidersComplete,
  } from '$store/renderer/slices/agent-availability/agent-availability-slice';
  import { providerModelsLoaded } from '$store/renderer/slices/provider-models/provider-models-slice';
  // eslint-disable-next-line themis/forbidden-component-import -- CT-only root harness starts the production owner; ModelPicker only dispatches intents
  import { modelReloadSaga } from '$store/renderer/slices/model/sagas/model-reload-saga';
  import { registerMockIpcHandler, unregisterMockIpcHandler } from '$shared/ipc-mock-router';

  let {
    placement = 'settings',
    longList = false,
    disabled = false,
    reasoningOutcome = 'accept',
    settleDelayMs = 0,
    multipleProviders = false,
    defaultProviderDisabled = false,
    confirmSwitch = false,
    diagnostic,
  }: {
    placement?: 'settings' | 'composer' | 'modal';
    longList?: boolean;
    disabled?: boolean;
    reasoningOutcome?: 'accept' | 'reject';
    settleDelayMs?: number;
    multipleProviders?: boolean;
    defaultProviderDisabled?: boolean;
    confirmSwitch?: boolean;
    diagnostic?: string;
  } = $props();
  let model = $state('reasoning-model');
  let effort = $state<string | null>(null);
  let changes = $state(0);
  let settled = $state(0);
  let modalOpen = $state(true);
  let refreshRequests = $state<unknown[]>([]);
  let switchDialog = $state<{
    fromModelLabel: string;
    toModelLabel: string;
    resolve: (confirmed: boolean) => void;
  } | null>(null);

  function confirmModelChange(
    _from: string | null | undefined,
    _to: string | null,
    labels?: { from: string; to: string; fromProviderId?: string; toProviderId?: string },
  ): Promise<boolean> {
    switchDialog?.resolve(false);
    return new Promise<boolean>((resolve) => {
      switchDialog = {
        fromModelLabel: labels?.from ?? model,
        toModelLabel: labels?.to ?? '',
        resolve,
      };
    });
  }

  function settleSwitchDialog(confirmed: boolean) {
    switchDialog?.resolve(confirmed);
    switchDialog = null;
  }

  function commitReasoning(value: string | null): boolean {
    settled += 1;
    if (reasoningOutcome === 'reject') return false;
    effort = value;
    changes += 1;
    return true;
  }
  const levels = untrack(() =>
    longList
      ? [...Array.from({ length: 20 }, (_, i) => `level-${i + 1}`), 'last-effort']
      : ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
  );
  const models = Array.from({ length: 20 }, (_, i) => ({
    value: i === 0 ? 'reasoning-model' : `model-${i + 1}`,
    label: i === 0 ? 'Reasoning model' : `Model ${i + 1}`,
    description: i === 0 ? 'A model with adjustable reasoning' : undefined,
    effortLevels: levels,
  }));
  const disposeStore = startRootStoreLifecycle(store, {
    startSagas: () => [store.runSaga(modelReloadSaga)],
  });
  store.dispatch(providerCatalogLoaded(MOCK_PROVIDER_CATALOG));
  store.dispatch(hydrateDefaultProvider('codex'));
  store.dispatch(setProviderEnabled({ providerId: 'codex', enabled: true }));
  store.dispatch(checkSingleProviderSuccess('codex', { available: true, authenticated: true }));
  store.dispatch(checkAllProvidersComplete());
  store.dispatch(
    providerModelsLoaded(
      'codex',
      { models, ...(diagnostic ? { warning: diagnostic, stale: true } : {}) },
      0,
    ),
  );
  const otherModels = [{ value: 'other-model', label: 'Other provider model' }];
  registerMockIpcHandler(PROVIDERS_CHANNELS.GET_MODELS, (params) => {
    const { providerId, ...options } = params as { providerId: string };
    if (providerId !== 'codex') return { success: true, data: otherModels };
    if (Object.keys(options).length > 0)
      refreshRequests = [...refreshRequests, { channel: PROVIDERS_CHANNELS.GET_MODELS, params }];
    return { success: true, data: models };
  });
  if (multipleProviders) {
    store.dispatch(setProviderEnabled({ providerId: 'claude-code', enabled: true }));
    store.dispatch(
      checkSingleProviderSuccess('claude-code', { available: true, authenticated: true }),
    );
    store.dispatch(providerModelsLoaded('claude-code', { models: otherModels }, 0));
  }
  if (defaultProviderDisabled) {
    store.dispatch(setAvailableModels(models, 'codex'));
    store.dispatch(setProviderEnabled({ providerId: 'codex', enabled: false }));
  }
  onDestroy(() => {
    unregisterMockIpcHandler(PROVIDERS_CHANNELS.GET_MODELS);
    disposeStore();
  });
</script>

{#snippet picker()}
  <div data-testid="model-picker-host">
    <ModelPicker
      selectedModel={model}
      providerId={defaultProviderDisabled ? undefined : 'codex'}
      size={placement === 'composer' ? 'xs' : 'sm'}
      showReasoning
      reasoningEffort={effort}
      reasoningDisabled={disabled}
      onReasoningChange={(value) =>
        settleDelayMs > 0
          ? new Promise<boolean>((resolve) =>
              setTimeout(() => resolve(commitReasoning(value)), settleDelayMs),
            )
          : commitReasoning(value)}
      onModelChange={(value) => {
        model = value;
      }}
      confirmModelChange={confirmSwitch ? confirmModelChange : undefined}
      portal={placement !== 'modal'}
      modalAware={placement === 'modal'}
      collisionBoundary={placement === 'modal' ? '[data-testid="picker-modal"]' : null}
    />
  </div>
  <output class="sr-only" data-testid="selection"
    >{JSON.stringify({ model, effort, changes })}</output
  >
  <output class="sr-only" data-testid="reasoning-settled">{settled}</output>
  <output class="sr-only" data-testid="refresh-requests">{JSON.stringify(refreshRequests)}</output>
{/snippet}

{#if placement === 'modal'}
  <Dialog.Root bind:open={modalOpen}>
    <Dialog.Content
      class="grid-rows-[auto_1fr] overflow-hidden"
      style="height: min(520px, calc(100dvh - 32px));"
      showCloseButton={false}
      data-testid="picker-modal"
    >
      <Dialog.Title>Model settings</Dialog.Title>
      <div class="self-start">{@render picker()}</div>
    </Dialog.Content>
  </Dialog.Root>
{:else}
  <section
    class="fixed left-4 right-4"
    style:top={placement === 'settings' ? '24px' : undefined}
    style:bottom={placement === 'composer' ? '24px' : undefined}
  >
    {@render picker()}
  </section>
{/if}

<ModelSwitchConfirmDialog
  open={switchDialog !== null}
  isProviderChange={false}
  fromModelLabel={switchDialog?.fromModelLabel ?? ''}
  toModelLabel={switchDialog?.toModelLabel ?? ''}
  fromProviderName="OpenAI Codex"
  toProviderName="OpenAI Codex"
  fromProviderId="codex"
  toProviderId="codex"
  onConfirm={() => settleSwitchDialog(true)}
  onCancel={() => settleSwitchDialog(false)}
/>
