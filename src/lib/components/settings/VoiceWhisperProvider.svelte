<!--
  Local Whisper row of the Voice dictation settings (PROTOCOL §5.41):
  provider header, model picker with names, sizes and the English-only marker, and the
  download / progress / delete control for the selected model. Presentational:
  VoiceSettings.svelte wires it to the voice-settings slice, and the sandbox
  preview drives it with fixed model lists.
-->
<script lang="ts">
  import { Button, Select } from '$lib/components/patterns/settings/custom-controls';
  import { faCheck, faHardDrive } from '@fortawesome/free-solid-svg-icons';
  import Fa from 'svelte-fa';
  import { m } from '$shared/paraglide/messages.js';
  import { formatNumber } from '$lib/i18n/format';
  import type {
    VoiceWhisperModel,
    VoiceWhisperModelId,
  } from '$features/voice/voice-settings-service';

  interface Props {
    models: VoiceWhisperModel[];
    selected: VoiceWhisperModelId;
    /** Local Whisper is the default dictation engine. */
    isDefault: boolean;
    /** Model with an in-flight download/delete request. */
    busyModel: VoiceWhisperModelId | null;
    onSetDefault: () => void;
    onSelectModel: (model: VoiceWhisperModelId) => void;
    onDownload: (model: VoiceWhisperModelId) => void;
    onDelete: (model: VoiceWhisperModelId) => void;
  }

  let {
    models,
    selected,
    isDefault,
    busyModel,
    onSetDefault,
    onSelectModel,
    onDownload,
    onDelete,
  }: Props = $props();

  // Whisper model names (the ggml release names), not translated.
  // i18n-ignore (model names)
  const MODEL_NAMES: Record<VoiceWhisperModelId, string> = {
    tiny: 'Tiny',
    base: 'Base',
    'base.en': 'Base',
    small: 'Small',
    'small.en': 'Small',
    'large-v3-turbo-q5_0': 'Large v3 Turbo',
  };

  function modelName(model: Pick<VoiceWhisperModel, 'id' | 'englishOnly'>): string {
    const name = MODEL_NAMES[model.id] ?? model.id;
    return model.englishOnly ? m.settings_voice_whisper_englishModel({ name }) : name;
  }

  const current = $derived(models.find((model) => model.id === selected) ?? null);
  const busy = $derived(busyModel !== null && busyModel === selected);

  // Model sizes are decimal megabytes, as the model host lists them.
  function formatSize(bytes: number): string {
    return formatNumber(bytes / 1_000_000, {
      style: 'unit',
      unit: 'megabyte',
      maximumFractionDigits: 0,
    });
  }

  function formatProgress(model: VoiceWhisperModel): string {
    const ratio = model.sizeBytes > 0 ? model.downloadedBytes / model.sizeBytes : 0;
    return formatNumber(Math.min(1, Math.max(0, ratio)), {
      style: 'percent',
      maximumFractionDigits: 0,
    });
  }
</script>

<div class="space-y-3" data-testid="voice-whisper-provider">
  <div class="flex items-start justify-between gap-4">
    <div class="space-y-1">
      <div class="flex items-center gap-2">
        <Fa icon={faHardDrive} class="w-3.5 h-3.5 text-ghost" />
        <span class="type-body text-foreground">{m.settings_voice_whisper_label()}</span>
        {#if isDefault}
          <span class="type-caption text-subtle flex items-center gap-1">
            <Fa icon={faCheck} class="w-2.5 h-2.5 text-success" />
            {m.settings_voice_default_label()}
          </span>
        {/if}
      </div>
      <p class="type-body text-subtle pl-6">{m.settings_voice_whisper_description()}</p>
    </div>
    <div class="flex items-center gap-2 type-caption shrink-0">
      {#if !isDefault && current?.state === 'ready'}
        <Button
          variant="ghost"
          type="button"
          class="text-muted-foreground hover:text-foreground cursor-pointer transition-colors"
          onclick={onSetDefault}
        >
          {m.settings_voice_setDefault()}
        </Button>
      {/if}
    </div>
  </div>

  <div class="pl-6 flex items-center gap-3">
    <span class="type-body text-subtle shrink-0">{m.settings_voice_model_label()}</span>
    <Select.Root value={selected} onchange={(next) => onSelectModel(next as VoiceWhisperModelId)}>
      <Select.Trigger
        class="h-7 type-body w-50"
        aria-label={m.settings_voice_whisper_model_ariaLabel()}
      >
        {current ? modelName(current) : selected}
      </Select.Trigger>
      <Select.Content>
        {#each models as model (model.id)}
          <Select.Item value={model.id}>
            <span class="type-body flex w-full items-center gap-2">
              <span>{modelName(model)}</span>
              <span class="text-subtle">{formatSize(model.sizeBytes)}</span>
              {#if model.state === 'ready'}
                <span
                  class="ml-auto flex"
                  role="img"
                  aria-label={m.settings_voice_whisper_downloaded_ariaLabel()}
                >
                  <Fa icon={faCheck} class="w-2.5 h-2.5 text-success" />
                </span>
              {/if}
            </span>
          </Select.Item>
        {/each}
      </Select.Content>
    </Select.Root>

    {#if current}
      <div
        class="flex items-center gap-2 type-caption whitespace-nowrap shrink-0"
        aria-live="polite"
      >
        {#if busy}
          <span class="text-subtle">{m.settings_voice_saving()}</span>
        {:else if current.state === 'downloading'}
          <span class="text-subtle tabular-nums">
            {m.settings_voice_whisper_downloading({ percent: formatProgress(current) })}
          </span>
          <span class="text-ghost">·</span>
          <Button
            variant="ghost"
            type="button"
            class="text-muted-foreground hover:text-foreground cursor-pointer transition-colors"
            onclick={() => onDelete(current.id)}
          >
            {m.settings_voice_cancel()}
          </Button>
        {:else if current.state === 'ready'}
          <Button
            variant="ghost"
            type="button"
            class="text-muted-foreground hover:text-danger cursor-pointer transition-colors"
            onclick={() => onDelete(current.id)}
          >
            {m.settings_voice_whisper_delete()}
          </Button>
        {:else}
          <Button
            variant="ghost"
            type="button"
            class="type-body text-primary-ink hover:text-primary-ink/80 cursor-pointer transition-colors font-medium"
            onclick={() => onDownload(current.id)}
          >
            {m.settings_voice_whisper_download()}
          </Button>
        {/if}
      </div>
    {/if}
  </div>

  {#if current?.error && current.state !== 'downloading'}
    <p class="pl-6 type-body text-danger">
      {m.settings_voice_whisper_downloadError({ error: current.error })}
    </p>
  {/if}
</div>
