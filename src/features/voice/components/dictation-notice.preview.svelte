<script lang="ts" module>
  import { definePreview } from '$lib/component-catalog/preview-definition';

  type Case = 'silent' | 'transcribe-failed' | 'no-speech' | 'needs-settings' | 'mic-failed';
  interface PreviewProps {
    kind?: Case;
  }

  export const preview = definePreview<PreviewProps>({
    id: 'dictation-notice',
    title: 'Dictation notice',
    defaultState: 'transcribe-failed',
    states: {
      silent: { props: { kind: 'silent' } },
      'transcribe-failed': { props: { kind: 'transcribe-failed' } },
      'no-speech': { props: { kind: 'no-speech' } },
      'needs-settings': { props: { kind: 'needs-settings' } },
      'mic-failed': { props: { kind: 'mic-failed' } },
    },
  });
</script>

<script lang="ts">
  import { m } from '$shared/paraglide/messages.js';
  import { store } from '$store/renderer/store';
  import { setVoiceInputDevices } from '$store/renderer/slices/voice-settings/voice-settings-slice';
  import type { PromptDictationIssue } from '$features/hardware-console/voice/prompt-dictation-target';
  import DictationNotice from './DictationNotice.svelte';

  let { kind = 'transcribe-failed' }: PreviewProps = $props();

  store.dispatch(
    setVoiceInputDevices([
      { deviceId: 'mic-1', label: 'MacBook Pro Microphone' },
      { deviceId: 'mic-2', label: 'AirPods Pro' },
    ]),
  );

  const recording = {
    blob: new Blob([new Uint8Array(8)], { type: 'audio/webm' }),
    mimeType: 'audio/webm',
  };
  const retry = () => {};

  function issueFor(value: Case): PromptDictationIssue | null {
    switch (value) {
      case 'transcribe-failed':
        return {
          message: m.hardwareConsole_voice_transcribeFailed_error(),
          // i18n-ignore (sample provider error text)
          detail: 'Provider returned 503 Service Unavailable',
          recording,
          retry,
        };
      case 'no-speech':
        return {
          message: m.hardwareConsole_voice_noSpeech_message(),
          detail: m.hardwareConsole_voice_recordingKept_description(),
          recording,
          retry,
        };
      case 'needs-settings':
        return { message: m.hardwareConsole_voice_noKey_error(), needsSettings: true };
      case 'mic-failed':
        return { message: m.hardwareConsole_ptt_micDenied_message() };
      default:
        return null;
    }
  }

  let dismissed = $state(false);
  const issue = $derived(dismissed ? null : issueFor(kind));
</script>

<div class="frame">
  <div class="prompt">{m.workspace_compactInitializer_prompt_placeholder()}</div>
  <DictationNotice {issue} silent={kind === 'silent'} onDismiss={() => (dismissed = true)} />
  <div class="footer"></div>
</div>

<style>
  .frame {
    width: min(100%, 40rem);
    border: 1px solid hsl(var(--border));
    border-radius: 0.75rem;
    background: hsl(var(--background));
  }
  .prompt {
    min-height: 6rem;
    padding: var(--space-3);
    color: hsl(var(--muted-foreground));
  }
  .footer {
    height: 2.75rem;
  }
</style>
