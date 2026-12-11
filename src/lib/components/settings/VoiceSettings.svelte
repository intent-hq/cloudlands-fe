<script lang="ts">
  import { SettingsDisclosure, SettingsFieldRow } from '$lib/components/patterns/settings';
  import { Button, Input, Select } from '$lib/components/patterns/settings/custom-controls';
  import { onDestroy, onMount } from 'svelte';
  import { faXmark } from '@fortawesome/free-solid-svg-icons';
  import Fa from 'svelte-fa';
  import { m } from '$shared/paraglide/messages.js';
  import { confirm } from '$lib/components/patterns/confirm';
  import VoiceWhisperProvider from './VoiceWhisperProvider.svelte';
  import VoiceProviderList, {
    type VoiceProviderId,
    type VoiceProviderRow,
  } from './VoiceProviderList.svelte';
  import VoiceProviderDialog from './VoiceProviderDialog.svelte';
  import {
    VOICE_FAL_MODEL_NAMES,
    VOICE_KEY_PLACEHOLDERS,
    VOICE_KEY_PROVIDER_NAMES,
    whisperDownloadProgress,
    whisperModelName,
  } from './voice-provider-labels';
  import VoiceDictationTest from './VoiceDictationTest.svelte';
  import { createDictationTest, type DictationTestState } from '$features/voice/dictation-test';
  import { selectLocalWhisperSupported } from '$store/renderer/slices/principal/principal-selectors';
  import { store as appStore } from '$store/renderer/store';
  import {
    addVoiceVocabularyTerm,
    changeVoiceEngine,
    changeVoiceInputDevice,
    changeVoiceLanguage,
    changeVoiceOpenAiModel,
    changeVoiceFalModel,
    changeVoiceProvider,
    changeVoiceWhisperModel,
    changeVoiceWorkspaceVocabularyMaxTerms,
    clearVoiceKey,
    deleteVoiceWhisperModel,
    downloadVoiceWhisperModel,
    initializeVoiceSettings,
    removeVoiceVocabularyTerm,
    saveVoiceKey,
    setVoiceSettingsError,
  } from '$store/renderer/slices/voice-settings/voice-settings-slice';
  import {
    selectConfiguredVoiceEngine,
    selectVoiceBusyProvider,
    selectVoiceEngine,
    selectVoiceInputDeviceId,
    selectVoiceInputDevices,
    selectVoiceKeyConfigured,
    selectVoiceLanguage,
    selectVoiceOpenAiModel,
    selectVoiceFalModel,
    selectVoiceOsEngineAvailable,
    selectVoiceProvider,
    selectVoiceSettingsAvailable,
    selectVoiceSettingsError,
    selectVoiceSettingsIsLoading,
    selectVoiceVocabulary,
    selectVoiceWhisperBusyModel,
    selectVoiceWhisperModel,
    selectVoiceWhisperModelList,
    selectVoiceWorkspaceVocabularyMaxTerms,
  } from '$store/renderer/slices/voice-settings/voice-settings-selectors';
  import type { VoiceInputDevice } from '$store/renderer/slices/voice-settings/voice-settings-types';
  import {
    VOICE_LANGUAGE_AUTO,
    VOICE_LANGUAGES,
    VOICE_KEY_PROVIDERS,
    VOICE_OPENAI_MODELS,
    VOICE_FAL_MODELS,
    VOICE_VOCABULARY_TERM_MAX_LENGTH,
    VOICE_WORKSPACE_VOCABULARY_MAX_TERMS_MAX,
    VOICE_WORKSPACE_VOCABULARY_MAX_TERMS_MIN,
    type VoiceKeyProvider,
    type VoiceOpenAiModel,
    type VoiceFalModel,
    type VoiceProvider,
  } from '$features/voice/voice-settings-service';
  import { getActiveLocale } from '$lib/i18n/locale';
  import { isMacPlatform } from '$lib/utils/shortcuts';

  const PROVIDER_LABELS = VOICE_KEY_PROVIDER_NAMES;
  // Per-provider descriptions (getters so strings re-evaluate on locale change).
  const PROVIDER_DESCRIPTIONS: Record<VoiceKeyProvider | 'whisper', () => string> = {
    elevenlabs: () => m.settings_voice_elevenlabs_description(),
    openai: () => m.settings_voice_openai_description(),
    fal: () => m.settings_voice_fal_description(),
    whisper: () => m.settings_voice_whisper_description(),
  };

  // The OS dictation row only exists on macOS (the speech helper is mac-only).
  const showOsRow = isMacPlatform();

  const isLoading$ = selectVoiceSettingsIsLoading();
  const available$ = selectVoiceSettingsAvailable();
  const engine$ = selectVoiceEngine();
  const osEngineAvailable$ = selectVoiceOsEngineAvailable();
  const provider$ = selectVoiceProvider();
  const keyConfigured$ = selectVoiceKeyConfigured();
  const falModel$ = selectVoiceFalModel();
  const openaiModel$ = selectVoiceOpenAiModel();
  const busyProvider$ = selectVoiceBusyProvider();
  const error$ = selectVoiceSettingsError();
  const vocabulary$ = selectVoiceVocabulary();
  const language$ = selectVoiceLanguage();
  const workspaceVocabularyMaxTerms$ = selectVoiceWorkspaceVocabularyMaxTerms();
  const inputDeviceId$ = selectVoiceInputDeviceId();
  const inputDevices$ = selectVoiceInputDevices();
  const localWhisperSupported$ = selectLocalWhisperSupported();
  const whisperModels$ = selectVoiceWhisperModelList();
  const whisperModel$ = selectVoiceWhisperModel();
  const whisperBusyModel$ = selectVoiceWhisperBusyModel();
  const effectiveEngine$ = selectConfiguredVoiceEngine();

  // Language names localized to the active UI locale via Intl.DisplayNames —
  // no name table; unknown codes fall back to the raw tag. One instance per
  // active locale (not per call — the list maps it ~29 times per render).
  const languageNames = $derived.by(() => {
    try {
      return new Intl.DisplayNames([getActiveLocale()], { type: 'language' });
    } catch {
      return null;
    }
  });
  function languageDisplayName(code: string): string {
    try {
      const name = languageNames?.of(code);
      if (name && name !== code) return name;
    } catch {
      // Unknown tag — fall through to the raw code.
    }
    return code;
  }

  // Curated codes sorted by localized display name for the active locale; a
  // stored code outside the curated list (case-insensitive — Intl.DisplayNames
  // canonicalizes case, so "DE" would otherwise duplicate "German") is pinned
  // first so the value round-trips (e.g. set via CLI/config.toml).
  const languageOptions = $derived.by(() => {
    const collator = new Intl.Collator(getActiveLocale());
    const sorted = [...VOICE_LANGUAGES].sort((a, b) =>
      collator.compare(languageDisplayName(a), languageDisplayName(b)),
    );
    return $language$ !== null &&
      $language$ !== VOICE_LANGUAGE_AUTO &&
      !VOICE_LANGUAGES.some((code) => code.toLowerCase() === $language$.toLowerCase())
      ? [$language$, ...sorted]
      : sorted;
  });

  // Permission-less contexts return devices with empty labels (Web API behavior).
  function inputDeviceLabel(device: VoiceInputDevice, index: number): string {
    return device.label !== ''
      ? device.label
      : m.settings_voice_inputDevice_unnamed({ number: index + 1 });
  }

  // A disconnected selection remains explicit; only an unset ID means default.
  const selectedInputDevice = $derived(
    $inputDevices$.find((device) => device.deviceId === $inputDeviceId$),
  );

  // Vocabulary editor drafts — ephemeral component-local UI state.
  let vocabularyDraft = $state('');
  let vocabularyDraftError = $state<string | null>(null);

  // Workspace-vocabulary cap draft — mirrors the store value (hydration,
  // optimistic apply, rollback) and holds the user's in-progress input.
  // Svelte's number-input binding coerces to `number | null` (empty ⇒ null).
  let maxTermsDraft = $state<number | string | null>(null);
  let maxTermsDraftError = $state<string | null>(null);
  $effect(() => {
    maxTermsDraft = $workspaceVocabularyMaxTerms$;
    maxTermsDraftError = null;
  });

  onMount(() => {
    appStore.dispatch(initializeVoiceSettings());
  });

  // Test dictation: ephemeral component-local state; the controller owns the
  // microphone and is disposed with the page so no stream outlives it.
  let dictationTestState = $state<DictationTestState>({ phase: 'idle' });
  const dictationTest = createDictationTest({
    deviceId: () => selectVoiceInputDeviceId.select(appStore.state) ?? null,
    onState: (next) => (dictationTestState = next),
  });
  onDestroy(() => dictationTest.dispose());

  function knownProviderName(provider: string | null | undefined): string | null {
    if (provider === 'whisper') return m.settings_voice_whisper_label();
    if (provider && provider in PROVIDER_LABELS) {
      return PROVIDER_LABELS[provider as VoiceKeyProvider];
    }
    return null;
  }

  /** The engine the next test uses, as named in the rows above. */
  const testEngineLabel = $derived(
    $effectiveEngine$ === 'os'
      ? m.settings_voice_osEngine_label()
      : (knownProviderName($provider$) ?? m.settings_voice_test_defaultProvider()),
  );

  /** Name of the provider that served a test (OS results report none). */
  function servedByLabel(provider: string | undefined): string {
    return knownProviderName(provider) ?? testEngineLabel;
  }

  function handleSetProviderDefault(target: VoiceProvider) {
    // Provider first (daemon write, rolls back on failure), engine flip after —
    // so a failed provider write never leaves the engine flipped to `daemon`
    // with the old provider. Each flow no-ops when unchanged.
    appStore.dispatch(changeVoiceProvider(target));
    appStore.dispatch(changeVoiceEngine('daemon'));
  }

  function handleSetOsDefault() {
    // The flow guards availability and fires the enable-time TCC prompt.
    appStore.dispatch(changeVoiceEngine('os'));
  }

  function providerName(id: VoiceProviderId): string {
    if (id === 'whisper') return m.settings_voice_whisper_label();
    if (id === 'os') return m.settings_voice_osEngine_label();
    return PROVIDER_LABELS[id];
  }

  // An OS selection that cannot run falls back to the daemon provider.
  const osSelected = $derived($engine$ === 'os' && $osEngineAvailable$);
  const isProviderDefault = (id: VoiceProviderId) =>
    id === 'os' ? osSelected : !osSelected && $provider$ === id;

  const selectedWhisper = $derived(
    $whisperModels$?.find((model) => model.id === $whisperModel$) ?? null,
  );
  const whisperAdded = $derived(($whisperModels$ ?? []).some((model) => model.state !== 'absent'));
  const keyProviders = $derived(
    VOICE_KEY_PROVIDERS.filter((target) => target !== 'fal' || $falModel$ !== undefined),
  );

  /** Providers that are set up, in the order the add menu lists them. */
  const providerRows = $derived.by((): VoiceProviderRow[] => {
    const rows: VoiceProviderRow[] = [];
    for (const id of keyProviders) {
      if (!$keyConfigured$[id]) continue;
      rows.push({
        id,
        name: PROVIDER_LABELS[id],
        detail:
          id === 'openai'
            ? ($openaiModel$ ?? undefined)
            : id === 'fal' && $falModel$
              ? VOICE_FAL_MODEL_NAMES[$falModel$]
              : undefined,
        status: $busyProvider$ === id ? m.settings_voice_saving() : undefined,
        isDefault: isProviderDefault(id),
        canSetDefault: true,
        canEdit: true,
        canRemove: true,
      });
    }
    if ($localWhisperSupported$ && $whisperModels$ !== null && whisperAdded) {
      const ready = selectedWhisper?.state === 'ready';
      rows.push({
        id: 'whisper',
        name: m.settings_voice_whisper_label(),
        detail: selectedWhisper ? whisperModelName(selectedWhisper) : undefined,
        status:
          selectedWhisper?.state === 'downloading'
            ? m.settings_voice_whisper_downloading({
                percent: whisperDownloadProgress(selectedWhisper),
              })
            : undefined,
        warning:
          selectedWhisper && !ready && selectedWhisper.state !== 'downloading'
            ? m.settings_voice_providers_whisperNotDownloaded()
            : undefined,
        isDefault: isProviderDefault('whisper'),
        canSetDefault: ready,
        canEdit: true,
        canRemove: true,
      });
    }
    if (showOsRow && $osEngineAvailable$) {
      rows.push({
        id: 'os',
        name: m.settings_voice_osEngine_label(),
        isDefault: isProviderDefault('os'),
        canSetDefault: true,
        canEdit: false,
        canRemove: false,
      });
    }
    return rows;
  });

  const addableProviders = $derived.by(() => {
    const options: { id: VoiceProviderId; name: string }[] = keyProviders
      .filter((id) => !$keyConfigured$[id])
      .map((id) => ({ id, name: PROVIDER_LABELS[id] }));
    if ($localWhisperSupported$ && $whisperModels$ !== null && !whisperAdded) {
      options.push({ id: 'whisper', name: m.settings_voice_whisper_label() });
    }
    return options;
  });

  // Add/edit dialog: ephemeral component-local UI state.
  let dialogTarget = $state<{ id: VoiceKeyProvider | 'whisper'; mode: 'add' | 'edit' } | null>(
    null,
  );
  let dialogOpen = $state(false);

  function openProviderDialog(id: VoiceProviderId, mode: 'add' | 'edit') {
    if (id === 'os') return;
    appStore.dispatch(setVoiceSettingsError(null));
    dialogTarget = { id, mode };
    dialogOpen = true;
  }

  function handleSetDefault(id: VoiceProviderId) {
    if (id === 'os') handleSetOsDefault();
    else handleSetProviderDefault(id);
  }

  // The first provider added becomes the default once its key is stored; a
  // failed key save leaves the default alone.
  let pendingDefault = $state<VoiceKeyProvider | null>(null);
  $effect(() => {
    const id = pendingDefault;
    if (id === null) return;
    if ($keyConfigured$[id]) {
      pendingDefault = null;
      handleSetProviderDefault(id);
    } else if ($error$) {
      pendingDefault = null;
    }
  });

  function handleSaveProvider(id: VoiceKeyProvider, change: { key?: string; model?: string }) {
    const firstProvider = providerRows.length === 0;
    if (change.key) appStore.dispatch(saveVoiceKey(id, change.key));
    if (change.model && id === 'openai') {
      appStore.dispatch(changeVoiceOpenAiModel(change.model as VoiceOpenAiModel));
    }
    if (change.model && id === 'fal') {
      appStore.dispatch(changeVoiceFalModel(change.model as VoiceFalModel));
    }
    if (firstProvider && change.key) pendingDefault = id;
  }

  async function handleRemoveProvider(id: VoiceProviderId) {
    if (id === 'os') return;
    const name = providerName(id);
    const confirmed = await confirm({
      title: m.settings_voice_providers_removeTitle({ name }),
      description:
        id === 'whisper'
          ? m.settings_voice_providers_removeWhisper_description()
          : m.settings_voice_providers_removeKey_description({ name }),
      confirmLabel: m.settings_voice_providers_remove(),
      destructive: true,
    });
    if (!confirmed) return;
    if (id === 'whisper') {
      for (const model of $whisperModels$ ?? []) {
        if (model.state !== 'absent') appStore.dispatch(deleteVoiceWhisperModel(model.id));
      }
      return;
    }
    appStore.dispatch(clearVoiceKey(id));
  }

  function handleAddVocabularyTerm() {
    const term = vocabularyDraft.trim();
    if (!term) return;
    if (term.length > VOICE_VOCABULARY_TERM_MAX_LENGTH) {
      vocabularyDraftError = m.settings_voice_vocabulary_tooLong_error();
      return;
    }
    vocabularyDraftError = null;
    // Duplicate (case-insensitive) adds are ignored — the term is already listed.
    const current = selectVoiceVocabulary.select(appStore.state) ?? [];
    if (current.some((existing) => existing.toLowerCase() === term.toLowerCase())) {
      vocabularyDraft = '';
      return;
    }
    appStore.dispatch(addVoiceVocabularyTerm(term));
    vocabularyDraft = '';
  }

  function handleRemoveVocabularyTerm(term: string) {
    appStore.dispatch(removeVoiceVocabularyTerm(term));
  }

  function handleCommitMaxTerms() {
    const raw = typeof maxTermsDraft === 'string' ? maxTermsDraft.trim() : maxTermsDraft;
    const parsed = raw === '' || raw === null ? NaN : Number(raw);
    const inRange =
      Number.isInteger(parsed) &&
      parsed >= VOICE_WORKSPACE_VOCABULARY_MAX_TERMS_MIN &&
      parsed <= VOICE_WORKSPACE_VOCABULARY_MAX_TERMS_MAX;
    if (!inRange) {
      maxTermsDraftError = m.settings_voice_workspaceVocabulary_range_error();
      return;
    }
    maxTermsDraftError = null;
    appStore.dispatch(changeVoiceWorkspaceVocabularyMaxTerms(parsed));
    // Re-committing the current value is a store no-op — normalize the draft
    // ourselves since no store change will re-run the sync effect.
    maxTermsDraft = parsed;
  }

  function handleInputDeviceChange(next: string) {
    // Empty string is the "System default" sentinel (Select values are strings).
    appStore.dispatch(changeVoiceInputDevice(next === '' ? null : next));
  }

  function handleLanguageChange(next: string) {
    // Empty string is the "Auto-detect" sentinel — the daemon treats a blank
    // stored value as unset (provider auto-detection / OS system locale).
    appStore.dispatch(changeVoiceLanguage(next));
  }
</script>

<div class="space-y-4">
  {#if $error$}
    <p class="type-body text-danger">{$error$}</p>
  {/if}

  {#if $isLoading$}
    <div class="space-y-2">
      <div class="h-4 w-48 bg-muted/50 rounded animate-pulse"></div>
      <div class="h-4 w-48 bg-muted/50 rounded animate-pulse"></div>
    </div>
  {:else if !$available$}
    <p class="type-body text-subtle">{m.settings_voice_unavailable()}</p>
  {:else}
    <div class="space-y-6">
      <VoiceProviderList
        rows={providerRows}
        addable={addableProviders}
        onAdd={(id) => openProviderDialog(id, 'add')}
        onEdit={(id) => openProviderDialog(id, 'edit')}
        onSetDefault={handleSetDefault}
        onRemove={(id) => void handleRemoveProvider(id)}
      />

      {#if $language$ !== null}
        <SettingsFieldRow id="voice-language" label={m.settings_voice_language_label()}>
          <Select.Root value={$language$} onchange={handleLanguageChange}>
            <Select.Trigger
              class="h-7 type-body w-[280px]"
              aria-label={m.settings_voice_language_ariaLabel()}
            >
              {$language$ === VOICE_LANGUAGE_AUTO
                ? m.settings_voice_language_auto()
                : languageDisplayName($language$)}
            </Select.Trigger>
            <Select.Content>
              <Select.Item value={VOICE_LANGUAGE_AUTO}>
                <span class="type-body">{m.settings_voice_language_auto()}</span>
              </Select.Item>
              {#each languageOptions as code (code)}
                <Select.Item value={code}>
                  <span class="type-body">{languageDisplayName(code)}</span>
                </Select.Item>
              {/each}
            </Select.Content>
          </Select.Root>
        </SettingsFieldRow>
      {/if}

      <SettingsFieldRow id="voice-input-device" label={m.settings_voice_inputDevice_label()}>
        <Select.Root value={$inputDeviceId$ ?? ''} onchange={handleInputDeviceChange}>
          <Select.Trigger
            class="h-7 type-body w-[280px]"
            aria-label={m.settings_voice_inputDevice_ariaLabel()}
          >
            {selectedInputDevice
              ? inputDeviceLabel(selectedInputDevice, $inputDevices$.indexOf(selectedInputDevice))
              : $inputDeviceId$
                ? m.settings_voice_inputDevice_unavailable({ id: $inputDeviceId$ })
                : m.settings_voice_inputDevice_default()}
          </Select.Trigger>
          <Select.Content>
            <Select.Item value="">
              <span class="type-body">{m.settings_voice_inputDevice_default()}</span>
            </Select.Item>
            {#if $inputDeviceId$ && !selectedInputDevice}
              <Select.Item value={$inputDeviceId$} disabled>
                {m.settings_voice_inputDevice_unavailable({ id: $inputDeviceId$ })}
              </Select.Item>
            {/if}
            {#each $inputDevices$ as device, index (device.deviceId)}
              <Select.Item value={device.deviceId}>
                <span class="type-body">{inputDeviceLabel(device, index)}</span>
              </Select.Item>
            {:else}
              <p class="type-caption px-2 py-1.5 text-muted-foreground" role="status">
                {m.settings_voice_inputDevice_empty()}
              </p>
            {/each}
          </Select.Content>
        </Select.Root>
      </SettingsFieldRow>

      <VoiceDictationTest
        test={dictationTestState}
        engineLabel={testEngineLabel}
        providerLabel={servedByLabel}
        onStart={() => dictationTest.start()}
        onStop={() => dictationTest.stop()}
        onCancel={() => dictationTest.cancel()}
      />

      {#if $vocabulary$ !== null || $workspaceVocabularyMaxTerms$ !== null}
        <SettingsDisclosure label={m.settings_voice_vocabularySection_label()} flush>
          <div class="type-body space-y-3 pt-1 text-foreground">
            {#if $workspaceVocabularyMaxTerms$ !== null}
              <div class="space-y-1">
                <div class="flex items-center justify-between gap-3">
                  <div class="space-y-1">
                    <span class="type-body text-foreground">
                      {m.settings_voice_workspaceVocabulary_label()}
                    </span>
                    <p class="type-body text-subtle">
                      {m.settings_voice_workspaceVocabulary_description()}
                    </p>
                  </div>
                  <Input
                    type="number"
                    bind:value={maxTermsDraft}
                    min={VOICE_WORKSPACE_VOCABULARY_MAX_TERMS_MIN}
                    max={VOICE_WORKSPACE_VOCABULARY_MAX_TERMS_MAX}
                    step={1}
                    class="h-7 type-body w-[100px] shrink-0"
                    aria-label={m.settings_voice_workspaceVocabulary_input_ariaLabel()}
                    aria-invalid={maxTermsDraftError !== null}
                    oninput={() => (maxTermsDraftError = null)}
                    onchange={handleCommitMaxTerms}
                    onkeydown={(e) => {
                      if (e.key === 'Enter') handleCommitMaxTerms();
                    }}
                  />
                </div>
                {#if maxTermsDraftError}
                  <p class="type-body text-danger">{maxTermsDraftError}</p>
                {/if}
              </div>
            {/if}

            {#if $vocabulary$ !== null}
              <div class="space-y-2">
                <div class="space-y-1">
                  <span class="type-body text-foreground"
                    >{m.settings_voice_vocabulary_label()}</span
                  >
                  <p class="type-body text-subtle">{m.settings_voice_vocabulary_description()}</p>
                </div>
                <div class="flex items-center gap-2">
                  <Input
                    bind:value={vocabularyDraft}
                    placeholder={m.settings_voice_vocabulary_placeholder()}
                    class="h-7 type-body flex-1"
                    aria-label={m.settings_voice_vocabulary_input_ariaLabel()}
                    oninput={() => (vocabularyDraftError = null)}
                    onkeydown={(e) => {
                      if (e.key === 'Enter') handleAddVocabularyTerm();
                    }}
                  />
                  <Button
                    type="button"
                    class="text-primary-ink hover:text-primary-ink/80 cursor-pointer transition-colors font-medium type-body"
                    onclick={handleAddVocabularyTerm}
                    disabled={!vocabularyDraft.trim()}
                  >
                    {m.settings_voice_vocabulary_add()}
                  </Button>
                </div>
                {#if vocabularyDraftError}
                  <p class="type-body text-danger">{vocabularyDraftError}</p>
                {/if}
                {#if $vocabulary$.length > 0}
                  <div class="flex flex-wrap gap-1.5">
                    {#each $vocabulary$ as term (term)}
                      <span
                        class="inline-flex items-center gap-1 rounded-full bg-muted/50 px-2 py-0.5 type-caption text-foreground"
                      >
                        {term}
                        <Button
                          variant="ghost"
                          size="icon-compact"
                          iconOnly
                          type="button"
                          class="size-5 text-muted-foreground hover:text-danger cursor-pointer transition-colors"
                          aria-label={m.settings_voice_vocabulary_remove_ariaLabel({ term })}
                          onclick={() => handleRemoveVocabularyTerm(term)}
                        >
                          <Fa icon={faXmark} />
                        </Button>
                      </span>
                    {/each}
                  </div>
                {/if}
              </div>
            {/if}
          </div>
        </SettingsDisclosure>
      {/if}
    </div>
  {/if}
</div>

{#if dialogTarget}
  {@const target = dialogTarget}
  {#if target.id === 'whisper'}
    <VoiceProviderDialog
      bind:open={dialogOpen}
      mode={target.mode}
      name={m.settings_voice_whisper_label()}
      description={PROVIDER_DESCRIPTIONS.whisper()}
      usesKey={false}
      onSave={() => {}}
    >
      {#if $whisperModels$ !== null && $whisperModel$ !== null}
        <VoiceWhisperProvider
          models={$whisperModels$}
          selected={$whisperModel$}
          busyModel={$whisperBusyModel$}
          onSelectModel={(model) => appStore.dispatch(changeVoiceWhisperModel(model))}
          onDownload={(model) => appStore.dispatch(downloadVoiceWhisperModel(model))}
          onDelete={(model) => appStore.dispatch(deleteVoiceWhisperModel(model))}
        />
      {/if}
    </VoiceProviderDialog>
  {:else}
    {@const keyTarget = target.id}
    <VoiceProviderDialog
      bind:open={dialogOpen}
      mode={target.mode}
      name={PROVIDER_LABELS[keyTarget]}
      description={PROVIDER_DESCRIPTIONS[keyTarget]()}
      keyPlaceholder={VOICE_KEY_PLACEHOLDERS[keyTarget]}
      usesKey
      models={keyTarget === 'openai'
        ? VOICE_OPENAI_MODELS.map((model) => ({ value: model, label: model }))
        : keyTarget === 'fal'
          ? VOICE_FAL_MODELS.map((model) => ({ value: model, label: VOICE_FAL_MODEL_NAMES[model] }))
          : undefined}
      model={keyTarget === 'openai'
        ? ($openaiModel$ ?? undefined)
        : keyTarget === 'fal'
          ? $falModel$
          : undefined}
      modelAriaLabel={keyTarget === 'fal'
        ? m.settings_voice_fal_model_ariaLabel()
        : m.settings_voice_model_ariaLabel()}
      onSave={(change) => handleSaveProvider(keyTarget, change)}
    />
  {/if}
{/if}
