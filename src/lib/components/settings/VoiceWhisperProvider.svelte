<!--
  Local Whisper model picker of the Voice dictation settings (PROTOCOL §5.41),
  shown in the provider dialog: model names, sizes and the English-only marker,
  and the download / progress / delete control for the selected model.
  Presentational: VoiceSettings.svelte wires it to the voice-settings slice, and
  the sandbox preview drives it with fixed model lists.
-->
<script lang="ts">
  import { Button, Select } from '$lib/components/patterns/settings/custom-controls';
  import { faCheck } from '@fortawesome/free-solid-svg-icons';
  import Fa from 'svelte-fa';
  import { m } from '$shared/paraglide/messages.js';
  import { formatNumber } from '$lib/i18n/format';
  import { whisperDownloadProgress, whisperModelName } from './voice-provider-labels';
  import type {
    VoiceWhisperModel,
    VoiceWhisperModelId,
  } from '$features/voice/voice-settings-service';

  interface Props {
    models: VoiceWhisperModel[];
    selected: VoiceWhisperModelId;
    /** Model with an in-flight download/delete request. */
    busyModel: VoiceWhisperModelId | null;
    onSelectModel: (model: VoiceWhisperModelId) => void;
    onDownload: (model: VoiceWhisperModelId) => void;
    onDelete: (model: VoiceWhisperModelId) => void;
  }

  let { models, selected, busyModel, onSelectModel, onDownload, onDelete }: Props = $props();

  const modelName = whisperModelName;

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

  const formatProgress = whisperDownloadProgress;
</script>

<div class="space-y-2" data-testid="voice-whisper-provider">
  <span class="type-body text-foreground">{m.settings_voice_model_label()}</span>
  <div class="flex items-center justify-between gap-3">
    <Select.Root value={selected} onchange={(next) => onSelectModel(next as VoiceWhisperModelId)}>
      <Select.Trigger
        class="min-w-0 flex-1"
        aria-label={m.settings_voice_whisper_model_ariaLabel()}
      >
        <span class="truncate">{current ? modelName(current) : selected}</span>
      </Select.Trigger>
      <Select.Content>
        {#each models as model (model.id)}
          <Select.Item value={model.id}>
            <span class="flex w-full items-center gap-2">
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
    <p class="type-body text-danger">
      {m.settings_voice_whisper_downloadError({ error: current.error })}
    </p>
  {/if}
</div>
