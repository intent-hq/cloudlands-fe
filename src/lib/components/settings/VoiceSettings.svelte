<script lang="ts">
  import { SettingsDisclosure, SettingsFieldRow } from '$lib/components/patterns/settings';
  import { Button, Input, Select } from '$lib/components/patterns/settings/custom-controls';
  import { onDestroy, onMount } from 'svelte';
  import { faCheck, faXmark } from '@fortawesome/free-solid-svg-icons';
  import { faApple } from '@fortawesome/free-brands-svg-icons';
  import Fa from 'svelte-fa';
  import { m } from '$shared/paraglide/messages.js';
  import ElevenLabsIcon from '$lib/components/icons/ElevenLabsIcon.svelte';
  import OpenAIIcon from '$lib/components/icons/OpenAIIcon.svelte';
  import VoiceWhisperProvider from './VoiceWhisperProvider.svelte';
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

  // Provider display names are brand names — not translated.
  const PROVIDER_LABELS: Record<VoiceKeyProvider, string> = {
    elevenlabs: 'ElevenLabs',
    openai: 'OpenAI',
    fal: 'fal.ai',
  };
  // i18n-ignore (API key formats)
  const KEY_PLACEHOLDERS: Record<VoiceKeyProvider, string> = {
    elevenlabs: 'sk_...',
    openai: 'sk-...',
    fal: '',
  };
  // Per-provider row descriptions (getters so strings re-evaluate on locale change).
  const PROVIDER_DESCRIPTIONS: Record<VoiceKeyProvider, () => string> = {
    elevenlabs: () => m.settings_voice_elevenlabs_description(),
    openai: () => m.settings_voice_openai_description(),
    fal: () => m.settings_voice_fal_description(),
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

  // Paste-key flow (mirrors LinearAuthConnection): one provider's input open
  // at a time. Draft state is ephemeral component-local UI state.
  let keyInputFor = $state<VoiceKeyProvider | null>(null);
  let apiKeyDraft = $state('');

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

  const falModelLabels: Record<VoiceFalModel, string> = {
    'fal-ai/elevenlabs/speech-to-text/scribe-v2': 'ElevenLabs Scribe v2', // i18n-ignore (model name)
    'fal-ai/cohere-transcribe': 'Cohere Transcribe', // i18n-ignore (model name)
    'fal-ai/elevenlabs/speech-to-text': 'ElevenLabs Scribe v1', // i18n-ignore (model name)
    'fal-ai/speech-to-text': 'NVIDIA Canary',
    'fal-ai/speech-to-text/turbo': 'NVIDIA Canary Turbo',
    'fal-ai/wizper': 'Wizper (experimental)',
  };

  function handleModelChange(next: string) {
    appStore.dispatch(changeVoiceOpenAiModel(next as VoiceOpenAiModel));
  }

  function handleShowKeyInput(target: VoiceKeyProvider) {
    apiKeyDraft = '';
    keyInputFor = target;
    appStore.dispatch(setVoiceSettingsError(null));
  }

  function handleCancelKeyInput() {
    keyInputFor = null;
    apiKeyDraft = '';
  }

  function handleSubmitApiKey(target: VoiceKeyProvider) {
    const key = apiKeyDraft.trim();
    if (!key) return;
    appStore.dispatch(saveVoiceKey(target, key));
    keyInputFor = null;
    apiKeyDraft = '';
  }

  function handleClearApiKey(target: VoiceKeyProvider) {
    appStore.dispatch(clearVoiceKey(target));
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
      {#each VOICE_KEY_PROVIDERS.filter((provider) => provider !== 'fal' || $falModel$ !== undefined) as target (target)}
        {@const isDefault = $engine$ === 'daemon' && $provider$ === target}
        <div class="space-y-3">
          <div class="flex items-start justify-between gap-4">
            <div class="space-y-1">
              <div class="flex items-center gap-2">
                {#if target === 'elevenlabs'}
                  <ElevenLabsIcon size={14} class="text-ghost" />
                {:else if target === 'openai'}
                  <OpenAIIcon size={14} class="text-ghost" />
                {:else}
                  <span class="w-3.5" aria-hidden="true"></span>
                {/if}
                <span class="type-body text-foreground">{PROVIDER_LABELS[target]}</span>
                {#if isDefault}
                  <span class="type-caption text-subtle flex items-center gap-1">
                    <Fa icon={faCheck} class="w-2.5 h-2.5 text-green-500" />
                    {m.settings_voice_default_label()}
                  </span>
                {/if}
              </div>
              <p class="type-body text-subtle pl-6">{PROVIDER_DESCRIPTIONS[target]()}</p>
            </div>
            <div class="flex items-center gap-2 type-caption shrink-0">
              {#if $busyProvider$ === target}
                <span class="text-subtle">{m.settings_voice_saving()}</span>
              {:else}
                {#if !isDefault && $keyConfigured$[target]}
                  <Button
                    variant="ghost"
                    type="button"
                    class="text-muted-foreground hover:text-foreground cursor-pointer transition-colors"
                    onclick={() => handleSetProviderDefault(target)}
                  >
                    {m.settings_voice_setDefault()}
                  </Button>
                  <span class="text-ghost">·</span>
                {/if}
                {#if $keyConfigured$[target]}
                  <Button
                    variant="ghost"
                    type="button"
                    class="text-muted-foreground hover:text-foreground cursor-pointer transition-colors"
                    onclick={() => handleShowKeyInput(target)}
                  >
                    {m.settings_voice_replaceKey()}
                  </Button>
                  <span class="text-ghost">·</span>
                  <Button
                    variant="ghost"
                    type="button"
                    class="text-muted-foreground hover:text-danger cursor-pointer transition-colors"
                    onclick={() => handleClearApiKey(target)}
                  >
                    {m.settings_voice_clearKey()}
                  </Button>
                {:else}
                  <Button
                    variant="ghost"
                    type="button"
                    class="type-body text-primary-ink hover:text-primary-ink/80 cursor-pointer transition-colors font-medium"
                    onclick={() => handleShowKeyInput(target)}
                  >
                    {m.settings_voice_setKey()}
                  </Button>
                {/if}
              {/if}
            </div>
          </div>

          {#if keyInputFor === target && $busyProvider$ !== target}
            <div class="pl-6 space-y-2">
              <div class="flex items-center gap-2">
                <Input
                  type="password"
                  bind:value={apiKeyDraft}
                  placeholder={KEY_PLACEHOLDERS[target]}
                  class="h-7 type-body flex-1"
                  aria-label={m.settings_voice_apiKey_ariaLabel({
                    provider: PROVIDER_LABELS[target],
                  })}
                  onkeydown={(e) => {
                    if (e.key === 'Enter') handleSubmitApiKey(target);
                    if (e.key === 'Escape') handleCancelKeyInput();
                  }}
                />
                <Button
                  type="button"
                  class="text-primary-ink hover:text-primary-ink/80 cursor-pointer transition-colors font-medium type-body"
                  onclick={() => handleSubmitApiKey(target)}
                  disabled={!apiKeyDraft.trim()}
                >
                  {m.settings_voice_save()}
                </Button>
                <Button
                  type="button"
                  class="text-muted-foreground hover:text-foreground cursor-pointer transition-colors type-body"
                  onclick={handleCancelKeyInput}
                >
                  {m.settings_voice_cancel()}
                </Button>
              </div>
              <p class="type-body text-subtle">
                {m.settings_voice_apiKeyStorageNote()}
              </p>
            </div>
          {/if}

          {#if target === 'openai' && $keyConfigured$.openai && $openaiModel$ !== null}
            <div class="pl-6 flex items-center gap-3">
              <span class="type-body text-subtle shrink-0">{m.settings_voice_model_label()}</span>
              <Select.Root value={$openaiModel$} onchange={(v) => handleModelChange(v)}>
                <Select.Trigger
                  class="h-7 type-body w-[200px]"
                  aria-label={m.settings_voice_model_ariaLabel()}
                >
                  {$openaiModel$}
                </Select.Trigger>
                <Select.Content>
                  {#each VOICE_OPENAI_MODELS as model (model)}
                    <Select.Item value={model}>
                      <!-- i18n-ignore (model identifiers) -->
                      <span class="type-body">{model}</span>
                    </Select.Item>
                  {/each}
                </Select.Content>
              </Select.Root>
            </div>
          {/if}
          {#if target === 'fal' && $keyConfigured$.fal && $falModel$ !== undefined}
            <div class="pl-6 flex items-center gap-3">
              <span class="type-body text-subtle shrink-0">{m.settings_voice_model_label()}</span>
              <Select.Root
                value={$falModel$}
                onchange={(v) => appStore.dispatch(changeVoiceFalModel(v as VoiceFalModel))}
              >
                <Select.Trigger
                  class="h-7 type-body w-56"
                  aria-label={m.settings_voice_fal_model_ariaLabel()}
                >
                  {falModelLabels[$falModel$]}
                </Select.Trigger>
                <Select.Content>
                  {#each VOICE_FAL_MODELS as model (model)}
                    <Select.Item value={model}>
                      <!-- i18n-ignore (model identifiers) -->
                      <span class="type-body">{falModelLabels[model]}</span>
                    </Select.Item>
                  {/each}
                </Select.Content>
              </Select.Root>
            </div>
          {/if}
        </div>
      {/each}

      {#if $localWhisperSupported$ && $whisperModels$ !== null && $whisperModel$ !== null}
        <VoiceWhisperProvider
          models={$whisperModels$}
          selected={$whisperModel$}
          isDefault={$engine$ === 'daemon' && $provider$ === 'whisper'}
          busyModel={$whisperBusyModel$}
          onSetDefault={() => handleSetProviderDefault('whisper')}
          onSelectModel={(model) => appStore.dispatch(changeVoiceWhisperModel(model))}
          onDownload={(model) => appStore.dispatch(downloadVoiceWhisperModel(model))}
          onDelete={(model) => appStore.dispatch(deleteVoiceWhisperModel(model))}
        />
      {/if}

      {#if showOsRow}
        {@const isOsDefault = $engine$ === 'os'}
        <div class="flex items-start justify-between gap-4">
          <div class="space-y-1">
            <div class="flex items-center gap-2">
              <Fa icon={faApple} class="w-3.5 h-3.5 text-ghost" />
              <span class="type-body text-foreground">{m.settings_voice_osEngine_label()}</span>
              {#if isOsDefault}
                <span class="type-caption text-subtle flex items-center gap-1">
                  <Fa icon={faCheck} class="w-2.5 h-2.5 text-green-500" />
                  {m.settings_voice_default_label()}
                </span>
              {/if}
            </div>
            <p class="type-body text-subtle pl-6">{m.settings_voice_osEngine_description()}</p>
            {#if isOsDefault}
              <p class="type-body text-subtle pl-6">{m.settings_voice_osEngine_permissionNote()}</p>
            {/if}
            {#if !$osEngineAvailable$}
              <p class="type-body text-danger pl-6">
                {m.settings_voice_osEngine_helperMissing_description()}
              </p>
            {/if}
          </div>
          <div class="flex items-center gap-2 type-caption shrink-0">
            {#if !isOsDefault}
              <Button
                variant="ghost"
                type="button"
                class="text-muted-foreground hover:text-foreground cursor-pointer transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                onclick={handleSetOsDefault}
                disabled={!$osEngineAvailable$}
              >
                {m.settings_voice_setDefault()}
              </Button>
            {/if}
          </div>
        </div>
      {/if}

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
