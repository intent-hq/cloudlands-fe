<script lang="ts">
  import Fa from 'svelte-fa';
  import { faExclamationTriangle, faXmark } from '@fortawesome/free-solid-svg-icons';
  import { Button } from '$lib/components/ui/button';
  import { Select } from '$lib/components/ui/select';
  import { slide } from '$lib/motion';
  import { m } from '$shared/paraglide/messages.js';
  import { store as appStore } from '$store/renderer/store';
  import { changeVoiceInputDevice } from '$store/renderer/slices/voice-settings/voice-settings-slice';
  import {
    selectVoiceInputDeviceId,
    selectVoiceInputDevices,
  } from '$store/renderer/slices/voice-settings/voice-settings-selectors';
  import type { PromptDictationIssue } from '$features/hardware-console/voice/prompt-dictation-target';
  import { voiceSettingsToastAction } from '$features/hardware-console/voice/voice-setup-toast';

  /**
   * Inline dictation problem for prompts inside a modal, where app toasts sit
   * under the scrim. `silent` (live recording with a dead microphone) wins
   * over `issue` and offers a microphone picker; an issue with a kept
   * recording offers Retry and Save audio.
   */
  let {
    issue,
    silent = false,
    onDismiss,
  }: {
    issue: PromptDictationIssue | null;
    silent?: boolean;
    onDismiss: () => void;
  } = $props();

  const deviceId$ = selectVoiceInputDeviceId();
  const devices$ = selectVoiceInputDevices();

  function deviceLabel(label: string, index: number): string {
    return label || m.settings_voice_inputDevice_unnamed({ number: index + 1 });
  }

  const selectedLabel = $derived.by(() => {
    const index = $devices$.findIndex((device) => device.deviceId === $deviceId$);
    return index < 0
      ? m.settings_voice_inputDevice_default()
      : deviceLabel($devices$[index].label, index);
  });

  function changeDevice(next: string) {
    appStore.dispatch(changeVoiceInputDevice(next === '' ? null : next));
  }

  function openSettings() {
    onDismiss();
    voiceSettingsToastAction().onClick();
  }

  function retry() {
    const run = issue?.retry;
    onDismiss();
    run?.();
  }

  function saveAudio() {
    const recording = issue?.recording;
    if (!recording) return;
    const extension = recording.mimeType.match(/^audio\/([a-z0-9]+)/i)?.[1] ?? 'webm';
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const url = URL.createObjectURL(recording.blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `dictation-${stamp}.${extension}`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
</script>

{#if silent || issue}
  <div
    class="dictation-notice"
    role="alert"
    data-testid="dictation-notice"
    transition:slide={{ axis: 'y', tier: 'fast' }}
  >
    <Fa icon={faExclamationTriangle} class="dictation-notice-icon" />
    <div class="dictation-notice-text">
      <span>{silent ? m.hardwareConsole_voice_silentInput_warning() : issue?.message}</span>
      {#if !silent && issue?.detail}
        <span class="dictation-notice-detail" title={issue.detail}>{issue.detail}</span>
      {/if}
    </div>
    <div class="dictation-notice-actions">
      {#if silent}
        <Select.Root value={$deviceId$ ?? ''} onchange={changeDevice}>
          <Select.Trigger
            class="h-7 max-w-48 type-body"
            aria-label={m.settings_voice_inputDevice_ariaLabel()}
          >
            <span class="truncate">{selectedLabel}</span>
          </Select.Trigger>
          <Select.Content class="z-(--layer-modal)">
            <Select.Item value="">
              <span class="type-body">{m.settings_voice_inputDevice_default()}</span>
            </Select.Item>
            {#each $devices$ as device, index (device.deviceId)}
              <Select.Item value={device.deviceId}>
                <span class="type-body">{deviceLabel(device.label, index)}</span>
              </Select.Item>
            {/each}
          </Select.Content>
        </Select.Root>
      {:else if issue}
        {#if issue.needsSettings}
          <Button type="button" size="compact" variant="outline" onclick={openSettings}>
            {m.hardwareConsole_voice_openSettings_label()}
          </Button>
        {:else if issue.retry}
          <Button type="button" size="compact" variant="outline" onclick={retry}>
            {m.hardwareConsole_voice_retry_label()}
          </Button>
        {/if}
        {#if issue.recording}
          <Button type="button" size="compact" variant="ghost" onclick={saveAudio}>
            {m.hardwareConsole_voice_saveAudio_label()}
          </Button>
        {/if}
        <Button
          type="button"
          size="icon-compact"
          variant="ghost"
          onclick={onDismiss}
          aria-label={m.hardwareConsole_voice_dismissIssue_ariaLabel()}
        >
          <Fa icon={faXmark} />
        </Button>
      {/if}
    </div>
  </div>
{/if}

<style>
  .dictation-notice {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-1) var(--space-2);
    margin: var(--space-1) var(--space-2) 0;
    padding: 0.375rem 0.375rem 0.375rem 0.625rem;
    border-radius: var(--radius);
    background: hsl(var(--warning) / 0.1);
  }

  .dictation-notice :global(.dictation-notice-icon) {
    flex: none;
    color: hsl(var(--warning));
  }

  .dictation-notice-text {
    display: flex;
    flex: 1 1 14rem;
    min-width: 0;
    flex-direction: column;
    color: hsl(var(--foreground));
  }

  .dictation-notice-detail {
    overflow: hidden;
    color: hsl(var(--muted-foreground));
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .dictation-notice-actions {
    display: flex;
    flex: none;
    margin-left: auto;
    align-items: center;
    gap: var(--space-1);
  }
</style>
