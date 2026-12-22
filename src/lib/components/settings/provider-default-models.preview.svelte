<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';

  export const preview = definePreview<{
    narrowPane?: boolean;
    quickActionDefaultModel?: string;
    quickActionEffort?: string;
    quickActionProvider?: string;
    commitModel?: string;
  }>({
    id: 'provider-default-models',
    title: 'Provider default models',
    defaultState: 'default',
    states: {
      default: { props: {} },
      'narrow-pane': { props: { narrowPane: true } },
      'auggie-effort-unavailable': {
        props: {
          quickActionProvider: 'auggie',
          quickActionDefaultModel: 'auggie-preview-balanced',
          quickActionEffort: 'medium',
          commitModel: '',
        },
      },
      'antigravity-quick-action-effort': {
        props: {
          quickActionProvider: 'antigravity',
          quickActionDefaultModel: 'antigravity-preview-balanced',
          quickActionEffort: 'medium',
          commitModel: '',
        },
      },
      'quick-action-effort': { props: { commitModel: '' } },
      'legacy-shared-default': {
        props: {
          quickActionDefaultModel: 'codex-preview-balanced',
          quickActionEffort: 'medium',
          commitModel: '',
        },
      },
    },
  });
</script>

<script lang="ts">
  import { onDestroy } from 'svelte';
  import { providerCatalogLoaded } from '$store/renderer/slices/provider-catalog/provider-catalog-slice';
  import { selectProviderCatalogEntries } from '$store/renderer/slices/provider-catalog/provider-catalog-selectors';
  import { checkSingleProviderSuccess } from '$store/renderer/slices/agent-availability/agent-availability-slice';
  import { selectProviderStatusMap } from '$store/renderer/slices/agent-availability/agent-availability-selectors';
  import { providerModelsLoaded } from '$store/renderer/slices/provider-models/provider-models-slice';
  import { selectProviderModelsClearEpoch } from '$store/renderer/slices/provider-models/provider-models-selectors';
  import { setupModelPickerPreviewHandler } from '../../../test/catalog-preview-ipc';
  import { setHostEnabledProviders } from '../../../test/fixtures/host-enabled-providers';
  import {
    hydrateDefaultProvider,
    setAvailableModels,
  } from '$store/renderer/slices/model/model-slice';
  import { store as appStore } from '$store/renderer/store';
  import { preview as modelPreview } from '../chat/input/model-picker.preview';
  import {
    selectDefaultReasoningEffort,
    selectProviderModels,
  } from '$store/renderer/slices/model/model-selectors';
  import {
    loadProviderModelsFromStorage,
    loadDefaultReasoningEffortFromStorage,
  } from '$store/renderer/slices/model/model-slice';
  import { selectFileSpecialists } from '$store/renderer/slices/specialists/specialists-selectors';
  import { setFileSpecialists } from '$store/renderer/slices/specialists/specialists-slice';
  import {
    selectBgDefaultModel,
    selectBgDefaultReasoningEffort,
    selectBgTypeReasoningEffortOverrides,
    selectBgTypeOverrides,
  } from '$store/renderer/slices/background-agent-settings/background-agent-settings-selectors';
  import { hydrateSettings } from '$store/renderer/slices/background-agent-settings/background-agent-settings-slice';
  import DefaultAgentModelSettings from './DefaultAgentModelSettings.svelte';
  import BackgroundAgentSettings from './BackgroundAgentSettings.svelte';
  import { SettingsDisclosure } from '$lib/components/patterns/settings';
  import { m } from '$shared/paraglide/messages.js';

  let {
    narrowPane = false,
    quickActionDefaultModel = '',
    quickActionEffort = '',
    quickActionProvider = 'codex',
    commitModel = 'claude-code:claude-code-preview-deep',
  }: {
    narrowPane?: boolean;
    quickActionDefaultModel?: string;
    quickActionEffort?: string;
    quickActionProvider?: string;
    commitModel?: string;
  } = $props();
  // The sandbox/CT root owns the isolated store; no persistence sagas run here.
  const previous = {
    models: selectProviderModels.select(appStore.state),
    effort: selectDefaultReasoningEffort.select(appStore.state),
    specialists: selectFileSpecialists.select(appStore.state),
    defaultModel: selectBgDefaultModel.select(appStore.state),
    defaultReasoningEffort: selectBgDefaultReasoningEffort.select(appStore.state),
    typeReasoningEffortOverrides: selectBgTypeReasoningEffortOverrides.select(appStore.state),
    typeOverrides: selectBgTypeOverrides.select(appStore.state),
  };
  // A provider outside the model preview's fixtures (codex, claude-code).
  const extraId = ['codex', 'claude-code'].includes(quickActionProvider)
    ? undefined
    : quickActionProvider;
  const previousExtraStatus = extraId
    ? selectProviderStatusMap.select(appStore.state)[extraId]
    : undefined;
  const restoreModels = modelPreview.states.reasoning.setup?.();
  let restoreExtra: (() => void) | undefined;
  if (extraId) {
    const name = extraId.charAt(0).toUpperCase() + extraId.slice(1);
    const rows = [
      {
        value: `${extraId}-preview-balanced`,
        label: 'Balanced',
        isDefault: true,
        effortLevels: ['low', 'medium', 'high'],
      },
    ];
    appStore.dispatch(
      providerCatalogLoaded({
        providers: [
          ...selectProviderCatalogEntries.select(appStore.state),
          {
            id: extraId,
            displayName: name,
            shortName: name,
            command: extraId,
            canBeDisabled: false,
            visible: true,
          },
        ],
      }),
    );
    appStore.dispatch(
      checkSingleProviderSuccess(extraId, { available: true, authenticated: true }),
    );
    // The host's list decides what is on; the model preview's restore resets it.
    setHostEnabledProviders([...(appStore.state.hostExecution.enabledProviderIds ?? []), extraId]);
    appStore.dispatch(hydrateDefaultProvider(extraId));
    appStore.dispatch(
      providerModelsLoaded(
        extraId,
        { models: rows },
        selectProviderModelsClearEpoch.select(appStore.state),
      ),
    );
    appStore.dispatch(setAvailableModels(rows, extraId));
    appStore.dispatch(
      loadProviderModelsFromStorage({ ...previous.models, [extraId]: rows[0].value }),
    );
    // eslint-disable-next-line intent/no-component-async-data-fetch -- Preview-only synchronous IPC fixture registration; no domain data is fetched.
    restoreExtra = setupModelPickerPreviewHandler(extraId, rows);
  }
  appStore.dispatch(
    loadProviderModelsFromStorage({
      ...selectProviderModels.select(appStore.state),
      codex: 'codex-preview-balanced',
    }),
  );
  appStore.dispatch(loadDefaultReasoningEffortFromStorage('medium'));
  appStore.dispatch(
    hydrateSettings({
      defaultModel: quickActionDefaultModel,
      defaultReasoningEffort: quickActionEffort,
      typeReasoningEffortOverrides: {},
      typeOverrides: {
        commit: commitModel,
        pr: '',
        review: '',
        fast: '',
      },
    }),
  );
  appStore.dispatch(
    setFileSpecialists([
      {
        id: 'preview-reviewer',
        name: 'Sample reviewer',
        description: 'Reviews sample changes',
        model: 'codex-preview-balanced',
        codingAgent: 'codex',
        behaviorPrompt: 'Review the sample.',
        source: 'user',
        filePath: '/preview/reviewer.md',
      },
    ]),
  );
  const defaultModel$ = selectBgDefaultModel();
  const overrides$ = selectBgTypeOverrides();
  const effort$ = selectDefaultReasoningEffort();
  const quickEffort$ = selectBgDefaultReasoningEffort();
  const quickEffortOverrides$ = selectBgTypeReasoningEffortOverrides();
  onDestroy(() => {
    appStore.dispatch(hydrateSettings(previous));
    appStore.dispatch(setFileSpecialists(previous.specialists));
    appStore.dispatch(loadDefaultReasoningEffortFromStorage(previous.effort));
    appStore.dispatch(loadProviderModelsFromStorage(previous.models));
    restoreExtra?.();
    if (extraId)
      appStore.dispatch(
        checkSingleProviderSuccess(extraId, previousExtraStatus ?? { available: false }),
      );
    restoreModels?.();
  });
</script>

<div
  class="w-full min-w-0 bg-background p-6 text-foreground"
  style:max-width={narrowPane ? '420px' : undefined}
  data-testid="provider-default-models"
>
  <h2 class="type-title mb-3 text-foreground">{m.settings_section_defaults()}</h2>
  <div class="flex flex-col bg-card rounded-xl divide-y divide-border">
    <section data-slot="settings-section-body" class="px-6 py-4">
      <DefaultAgentModelSettings workspaceId={null} />
    </section>
    <section data-slot="settings-section-body" class="px-6 py-2">
      <SettingsDisclosure label={m.settings_agentBehavior_advanced_label()} open flush muted>
        <div class="-mr-2"><BackgroundAgentSettings /></div>
      </SettingsDisclosure>
    </section>
  </div>
  <output data-testid="defaults-state" class="sr-only"
    >{JSON.stringify({
      defaultModel: $defaultModel$,
      overrides: $overrides$,
      effort: $effort$,
      quickEffort: $quickEffort$,
      quickEffortOverrides: $quickEffortOverrides$,
    })}</output
  >
</div>
