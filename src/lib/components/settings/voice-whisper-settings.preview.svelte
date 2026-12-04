<script lang="ts" module>
  import { definePreview } from '$lib/component-catalog/preview-definition';
  import type {
    VoiceWhisperModel,
    VoiceWhisperModelId,
  } from '$features/voice/voice-settings-service';

  interface Props {
    /** `server.capabilities.localWhisper`: without it the row is hidden. */
    supported?: boolean;
    models?: VoiceWhisperModel[];
    selected?: VoiceWhisperModelId;
    isDefault?: boolean;
  }

  const MB = 1_000_000;
  const SIZES: Record<VoiceWhisperModelId, number> = {
    tiny: 77.7 * MB,
    base: 148 * MB,
    'base.en': 148 * MB,
    small: 488 * MB,
    'small.en': 488 * MB,
    'large-v3-turbo-q5_0': 574 * MB,
  };

  /** Protocol-shaped `voice.whisperModels.list` rows (§5.41), all absent unless overridden. */
  function models(
    overrides: Partial<Record<VoiceWhisperModelId, Partial<VoiceWhisperModel>>> = {},
  ): VoiceWhisperModel[] {
    return (Object.keys(SIZES) as VoiceWhisperModelId[]).map((id) => ({
      id,
      sizeBytes: SIZES[id],
      englishOnly: id.endsWith('.en'),
      state: 'absent',
      downloadedBytes: 0,
      error: null,
      ...overrides[id],
    }));
  }

  export const preview = definePreview<Props>({
    id: 'voice-whisper-settings',
    title: 'Voice settings: Local Whisper',
    defaultState: 'absent',
    states: {
      'no-capability': { props: { supported: false } },
      absent: { props: { models: models() } },
      downloading: {
        props: {
          models: models({ base: { state: 'downloading', downloadedBytes: 0.42 * SIZES.base } }),
        },
      },
      ready: {
        props: {
          models: models({ tiny: { state: 'ready' }, base: { state: 'ready' } }),
          isDefault: true,
        },
      },
      failed: {
        props: {
          models: models({
            base: { error: 'download interrupted: connection reset by peer' },
          }),
        },
      },
    },
  });
</script>

<script lang="ts">
  import { m } from '$shared/paraglide/messages.js';
  import VoiceWhisperProvider from './VoiceWhisperProvider.svelte';

  let {
    supported = true,
    models: initialModels = models(),
    selected: initialSelected = 'base',
    isDefault: initialDefault = false,
  }: Props = $props();

  // Local stand-in for the voice-settings slice so the preview stays interactive.
  let rows = $state(initialModels.map((model) => ({ ...model })));
  let selected = $state(initialSelected);
  let isDefault = $state(initialDefault);

  function update(id: VoiceWhisperModelId, patch: Partial<VoiceWhisperModel>) {
    rows = rows.map((model) => (model.id === id ? { ...model, ...patch } : model));
  }
</script>

<div class="w-full min-w-0 bg-background p-6 text-foreground">
  <h2 class="type-title mb-3 text-foreground">{m.settings_section_voice()}</h2>
  <div class="flex flex-col rounded-xl bg-card divide-y divide-border">
    <section data-slot="settings-section-body" class="px-6 py-4">
      {#if supported}
        <VoiceWhisperProvider
          models={rows}
          {selected}
          {isDefault}
          busyModel={null}
          onSetDefault={() => (isDefault = true)}
          onSelectModel={(id) => (selected = id)}
          onDownload={(id) => update(id, { state: 'downloading', downloadedBytes: 0, error: null })}
          onDelete={(id) => update(id, { state: 'absent', downloadedBytes: 0, error: null })}
        />
      {/if}
    </section>
  </div>
</div>
