<!--
  "Test dictation" area of the Voice dictation settings: start/stop a test
  recording, a live input waveform, then the transcript, an empty result or an
  actionable error. Presentational: VoiceSettings.svelte wires it to the
  dictation-test controller, and the sandbox preview drives it with fixed states.
-->
<script lang="ts">
  import { Button, IntentMarkLoader } from '$lib/components/patterns/settings/custom-controls';
  import { m } from '$shared/paraglide/messages.js';
  import { formatNumber } from '$lib/i18n/format';
  import { sharedTimeManager } from '$lib/utils/shared-time-manager.svelte';
  import { formatElapsedClock } from '$features/voice/utils/format-elapsed-clock';
  import {
    DICTATION_TEST_WAVEFORM_SAMPLES,
    type DictationTestErrorKind,
    type DictationTestState,
  } from '$features/voice/dictation-test';

  interface Props {
    test: DictationTestState;
    /** Display name of the engine the next test uses. */
    engineLabel: string;
    /** Display name for a provider ID the daemon reports (`fal`, `openai`, …). */
    providerLabel: (provider: string | undefined) => string;
    onStart: () => void;
    onStop: () => void;
    onCancel: () => void;
    /** Fixed clock for previews; live recordings tick on their own. */
    elapsed?: string;
  }

  let { test, engineLabel, providerLabel, onStart, onStop, onCancel, elapsed }: Props = $props();

  let now = $state(Date.now());
  $effect(() => {
    if (test.phase !== 'recording' || elapsed !== undefined) return;
    now = Date.now();
    return sharedTimeManager.subscribe(
      new Date(test.startedAt),
      () => (now = Date.now()),
      'second',
    );
  });
  const elapsedLabel = $derived(
    elapsed ?? (test.phase === 'recording' ? formatElapsedClock(now - test.startedAt) : ''),
  );

  const bars = $derived.by(() => {
    const samples = test.phase === 'recording' ? test.waveform : [];
    const padding =
      DICTATION_TEST_WAVEFORM_SAMPLES - Math.min(samples.length, DICTATION_TEST_WAVEFORM_SAMPLES);
    return [
      ...new Array<number>(padding).fill(0),
      ...samples.slice(-DICTATION_TEST_WAVEFORM_SAMPLES),
    ];
  });

  function seconds(ms: number): string {
    return formatNumber(ms / 1000, {
      style: 'unit',
      unit: 'second',
      unitDisplay: 'narrow',
      maximumFractionDigits: 1,
    });
  }

  function errorMessage(kind: DictationTestErrorKind): string {
    switch (kind) {
      case 'unsupported':
        return m.hardwareConsole_ptt_unavailable_message();
      case 'mic-denied':
        return m.settings_voice_test_micDenied_error();
      case 'mic-missing':
        return m.settings_voice_test_micMissing_error();
      case 'mic-failed':
        return m.settings_voice_test_micFailed_error();
      case 'too-short':
        return m.settings_voice_test_tooShort_error();
      case 'os-auth-denied':
        return m.hardwareConsole_voice_osAuthDenied_error();
      case 'os-unavailable':
        return m.hardwareConsole_voice_osUnavailable_error();
      case 'whisper-model-missing':
        return m.hardwareConsole_voice_whisperModelMissing_error();
      case 'whisper-audio-unreadable':
        return m.settings_voice_test_audioUnreadable_error();
      case 'no-key':
        return m.settings_voice_test_noKey_error();
      case 'key-rejected':
        return m.settings_voice_test_keyRejected_error();
      case 'failed':
        return m.settings_voice_test_failed_error();
    }
  }

  const active = $derived(
    test.phase === 'starting' || test.phase === 'recording' || test.phase === 'transcribing',
  );
  /** Provider detail and request ID: what a bug report or log search needs. */
  const footnote = $derived.by(() => {
    if (test.phase !== 'empty' && test.phase !== 'error') return '';
    const parts: string[] = [];
    if (test.phase === 'error' && test.detail) parts.push(test.detail);
    if (test.requestId) parts.push(m.settings_voice_test_requestId({ id: test.requestId }));
    return parts.join(' · '); // i18n-ignore (separator)
  });
  const finished = $derived(
    test.phase === 'result' || test.phase === 'empty' || test.phase === 'error',
  );
</script>

<div class="space-y-3" data-testid="voice-dictation-test" data-phase={test.phase}>
  <div class="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
    <div class="min-w-48 flex-1 space-y-1">
      <span class="type-body text-foreground">{m.settings_voice_test_label()}</span>
      <p class="type-body text-subtle">
        {m.settings_voice_test_description({ engine: engineLabel })}
      </p>
    </div>
    <div class="flex items-center gap-2 type-caption shrink-0">
      {#if active}
        <Button
          variant="ghost"
          type="button"
          class="text-muted-foreground hover:text-foreground cursor-pointer transition-colors"
          onclick={onCancel}
        >
          {m.settings_voice_cancel()}
        </Button>
        {#if test.phase === 'recording'}
          <span class="text-ghost">·</span>
          <Button
            variant="ghost"
            type="button"
            class="type-body text-primary-ink hover:text-primary-ink/80 cursor-pointer transition-colors font-medium"
            onclick={onStop}
          >
            {m.settings_voice_test_stop()}
          </Button>
        {/if}
      {:else}
        <Button
          variant="ghost"
          type="button"
          class="type-body text-primary-ink hover:text-primary-ink/80 cursor-pointer transition-colors font-medium"
          onclick={onStart}
        >
          {finished ? m.settings_voice_test_again() : m.settings_voice_test_start()}
        </Button>
      {/if}
    </div>
  </div>

  {#if test.phase !== 'idle'}
    <div class="space-y-1.5" aria-live="polite">
      <div class="flex min-h-10 items-center gap-3 rounded-lg bg-muted/50 px-3 py-2">
        {#if test.phase === 'starting'}
          <IntentMarkLoader size={14} class="text-subtle" />
          <span class="type-body text-subtle">{m.settings_voice_test_starting()}</span>
        {:else if test.phase === 'recording'}
          <span class="sr-only">{m.settings_voice_test_recording()}</span>
          <span class="type-body text-foreground tabular-nums shrink-0" data-dictation-elapsed>
            {elapsedLabel}
          </span>
          <span class="waveform text-foreground" aria-hidden="true" data-dictation-test-waveform>
            {#each bars as level, index (index)}
              <span style:height={`${2 + Math.min(1, Math.max(0, level)) * 22}px`}></span>
            {/each}
          </span>
        {:else if test.phase === 'transcribing'}
          <IntentMarkLoader size={14} class="text-subtle" />
          <span class="type-body text-subtle">
            {m.settings_voice_test_transcribing({ provider: engineLabel })}
          </span>
        {:else if test.phase === 'result'}
          <p
            class="type-body text-foreground select-text break-words"
            data-dictation-test-transcript
          >
            {test.text}
          </p>
        {:else if test.phase === 'empty'}
          <p class="type-body text-foreground">
            {m.settings_voice_test_empty({ duration: seconds(test.recordedMs) })}
          </p>
        {:else if test.phase === 'error'}
          <p class="type-body text-danger">{errorMessage(test.kind)}</p>
        {/if}
      </div>

      {#if test.phase === 'recording' && test.silent}
        <p class="type-body text-subtle">{m.settings_voice_test_silent()}</p>
      {:else if test.phase === 'result'}
        <p class="type-caption text-subtle">
          {m.settings_voice_test_resultMeta({
            provider: providerLabel(test.provider),
            duration: seconds(test.elapsedMs),
          })}
        </p>
      {:else if footnote}
        <p class="type-caption text-subtle select-text break-words">{footnote}</p>
      {/if}
    </div>
  {/if}
</div>

<style>
  .waveform {
    display: flex;
    flex: 1;
    min-width: 0;
    align-items: center;
    justify-content: flex-end;
    gap: 2px;
    height: 24px;
    overflow: hidden;
  }
  .waveform span {
    flex: none;
    width: 2px;
    border-radius: 1px;
    background: currentColor;
    opacity: 0.7;
    transition: height var(--spring-fast) var(--spring-fast-ease);
  }
  @container style(--motion-reduced: 1) {
    .waveform span {
      transition: none;
    }
  }
</style>
