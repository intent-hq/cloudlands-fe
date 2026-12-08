<script lang="ts" module>
  import { definePreview } from '$lib/component-catalog/preview-definition';
  import type { VoiceProviderRow } from './VoiceProviderList.svelte';

  type Dialog = 'add-key' | 'edit-key' | 'whisper';
  interface Props {
    rows?: VoiceProviderRow[];
    dialog?: Dialog;
  }

  // i18n-ignore (isolated preview data: provider and model names)
  const FAL: VoiceProviderRow = {
    id: 'fal',
    name: 'fal.ai',
    detail: 'ElevenLabs Scribe v2',
    isDefault: true,
    canSetDefault: true,
    canEdit: true,
    canRemove: true,
  };
  // i18n-ignore (isolated preview data)
  const OPENAI: VoiceProviderRow = {
    id: 'openai',
    name: 'OpenAI',
    detail: 'gpt-4o-transcribe',
    isDefault: false,
    canSetDefault: true,
    canEdit: true,
    canRemove: true,
  };
  // i18n-ignore (isolated preview data)
  const WHISPER: VoiceProviderRow = {
    id: 'whisper',
    name: 'Local Whisper',
    detail: 'Small (English)',
    status: 'Downloading 42%',
    isDefault: false,
    canSetDefault: false,
    canEdit: true,
    canRemove: true,
  };
  // i18n-ignore (isolated preview data)
  const OS: VoiceProviderRow = {
    id: 'os',
    name: 'OS dictation',
    detail:
      "Uses macOS speech recognition on this Mac when possible, or Apple's servers otherwise.",
    isDefault: false,
    canSetDefault: true,
    canEdit: false,
    canRemove: false,
  };

  export const preview = definePreview<Props>({
    id: 'voice-providers',
    title: 'Voice settings: providers',
    defaultState: 'several',
    states: {
      several: { props: { rows: [FAL, OPENAI, WHISPER, OS] } },
      one: { props: { rows: [FAL] } },
      empty: { props: { rows: [] } },
      'add-key': { props: { rows: [], dialog: 'add-key' } },
      'edit-key': { props: { rows: [FAL, OPENAI], dialog: 'edit-key' } },
      whisper: { props: { rows: [FAL], dialog: 'whisper' } },
    },
  });
</script>

<script lang="ts">
  import { untrack } from 'svelte';
  import { m } from '$shared/paraglide/messages.js';
  import type { VoiceWhisperModel } from '$features/voice/voice-settings-service';
  import VoiceProviderList, { type VoiceProviderId } from './VoiceProviderList.svelte';
  import VoiceProviderDialog from './VoiceProviderDialog.svelte';
  import VoiceWhisperProvider from './VoiceWhisperProvider.svelte';
  import { VOICE_FAL_MODEL_NAMES, VOICE_KEY_PROVIDER_NAMES } from './voice-provider-labels';

  let { rows: initialRows = [], dialog }: Props = $props();

  const ALL: { id: VoiceProviderId; name: string }[] = [
    { id: 'elevenlabs', name: VOICE_KEY_PROVIDER_NAMES.elevenlabs },
    { id: 'openai', name: VOICE_KEY_PROVIDER_NAMES.openai },
    { id: 'fal', name: VOICE_KEY_PROVIDER_NAMES.fal },
    { id: 'whisper', name: m.settings_voice_whisper_label() },
  ];

  // Local stand-in for the voice-settings slice so the preview stays interactive.
  let rows = $state(untrack(() => initialRows.map((row) => ({ ...row }))));
  const addable = $derived(ALL.filter((option) => !rows.some((row) => row.id === option.id)));
  const fixedDialog = untrack(() => dialog);
  let open = $state(fixedDialog !== undefined);

  const MB = 1_000_000;
  const whisperModels: VoiceWhisperModel[] = [
    {
      id: 'base',
      sizeBytes: 148 * MB,
      englishOnly: false,
      state: 'ready',
      downloadedBytes: 0,
      error: null,
    },
    {
      id: 'small.en',
      sizeBytes: 488 * MB,
      englishOnly: true,
      state: 'downloading',
      downloadedBytes: 205 * MB,
      error: null,
    },
  ];
  const falModels = Object.entries(VOICE_FAL_MODEL_NAMES).map(([value, label]) => ({
    value,
    label,
  }));
</script>

<div class="w-full min-w-0 bg-background p-6 text-foreground">
  <h2 class="type-title mb-3 text-foreground">{m.settings_section_voice()}</h2>
  <div class="flex flex-col rounded-xl bg-card divide-y divide-border">
    <section data-slot="settings-section-body" class="px-6 py-4">
      <VoiceProviderList
        {rows}
        {addable}
        onAdd={() => {}}
        onEdit={() => {}}
        onSetDefault={(id) => (rows = rows.map((row) => ({ ...row, isDefault: row.id === id })))}
        onRemove={(id) => (rows = rows.filter((row) => row.id !== id))}
      />
    </section>
  </div>
</div>

{#if fixedDialog === 'whisper'}
  <VoiceProviderDialog
    bind:open
    static
    mode="edit"
    name={m.settings_voice_whisper_label()}
    description={m.settings_voice_whisper_description()}
    usesKey={false}
    onSave={() => {}}
  >
    <VoiceWhisperProvider
      models={whisperModels}
      selected="small.en"
      busyModel={null}
      onSelectModel={() => {}}
      onDownload={() => {}}
      onDelete={() => {}}
    />
  </VoiceProviderDialog>
{:else if fixedDialog}
  <VoiceProviderDialog
    bind:open
    static
    mode={fixedDialog === 'add-key' ? 'add' : 'edit'}
    name={VOICE_KEY_PROVIDER_NAMES.fal}
    description={m.settings_voice_fal_description()}
    usesKey
    models={falModels}
    model="fal-ai/elevenlabs/speech-to-text/scribe-v2"
    modelAriaLabel={m.settings_voice_fal_model_ariaLabel()}
    onSave={() => {}}
  />
{/if}
