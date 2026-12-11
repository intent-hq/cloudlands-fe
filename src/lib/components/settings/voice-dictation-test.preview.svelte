<script lang="ts" module>
  import { definePreview } from '$lib/component-catalog/preview-definition';
  import type { DictationTestState } from '$features/voice/dictation-test';

  interface Props {
    state?: DictationTestState;
    engine?: string;
    /** Animate a synthetic voice through the recording waveform. */
    voice?: 'speaking' | 'silent';
  }

  const REQUEST_ID = 'dict-7f3a91c2b04e';

  export const preview = definePreview<Props>({
    id: 'voice-dictation-test',
    title: 'Voice settings: Test dictation',
    defaultState: 'idle',
    states: {
      idle: { props: { state: { phase: 'idle' } } },
      starting: { props: { state: { phase: 'starting' } } },
      recording: { props: { state: { phase: 'idle' }, voice: 'speaking' } },
      'recording-silent': { props: { state: { phase: 'idle' }, voice: 'silent' } },
      transcribing: {
        props: { state: { phase: 'transcribing', requestId: REQUEST_ID, recordedMs: 4200 } },
      },
      result: {
        props: {
          state: {
            phase: 'result',
            requestId: REQUEST_ID,
            text: 'Refactor the voice settings test so the waveform keeps the last few seconds, then open a pull request against cloudlands-fe with screenshots of every state, including the silent microphone and the rejected key error.',
            provider: 'fal',
            recordedMs: 9400,
            elapsedMs: 1240,
          },
        },
      },
      empty: {
        props: {
          state: { phase: 'empty', requestId: REQUEST_ID, provider: 'fal', recordedMs: 3600 },
        },
      },
      'error-no-key': {
        props: {
          engine: 'OpenAI',
          state: {
            phase: 'error',
            kind: 'no-key',
            detail: 'no API key configured for OpenAI',
            requestId: REQUEST_ID,
          },
        },
      },
      'error-key-rejected': {
        props: {
          state: {
            phase: 'error',
            kind: 'key-rejected',
            detail: 'fal.ai returned 401 Unauthorized',
            requestId: REQUEST_ID,
          },
        },
      },
      'error-mic-denied': {
        props: { state: { phase: 'error', kind: 'mic-denied', requestId: REQUEST_ID } },
      },
      'error-too-short': {
        props: { state: { phase: 'error', kind: 'too-short', requestId: REQUEST_ID } },
      },
      'os-engine': { props: { engine: 'OS dictation', state: { phase: 'idle' } } },
    },
  });
</script>

<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { m } from '$shared/paraglide/messages.js';
  import { catalogNow } from '$lib/component-catalog/catalog-clock';
  import { DICTATION_TEST_WAVEFORM_SAMPLES } from '$features/voice/dictation-test';
  import VoiceDictationTest from './VoiceDictationTest.svelte';

  let { state: initial = { phase: 'idle' }, engine = 'fal.ai', voice }: Props = $props();

  // Deterministic synthetic speech: a syllable envelope sampled like the level meter.
  function level(tick: number): number {
    if (untrack(() => voice) === 'silent') return 0.01;
    const syllable = Math.sin(tick * 0.35) * 0.6 + Math.sin(tick * 0.14 + 1) * 0.5 + 0.2;
    return Math.min(1, Math.max(0, syllable * (0.75 + 0.25 * Math.sin(tick * 1.7))));
  }

  let tick = DICTATION_TEST_WAVEFORM_SAMPLES;
  const startedAt = catalogNow() - 6_000;
  function recordingState(): DictationTestState {
    return {
      phase: 'recording',
      startedAt,
      waveform: Array.from({ length: DICTATION_TEST_WAVEFORM_SAMPLES }, (_, index) =>
        level(tick - DICTATION_TEST_WAVEFORM_SAMPLES + index),
      ),
      silent: untrack(() => voice) === 'silent',
    };
  }

  // Fixed per preview state: the props never change while mounted.
  const animated = untrack(() => voice !== undefined);
  let current = $state<DictationTestState>(untrack(() => (voice ? recordingState() : initial)));
  const timer = animated
    ? setInterval(() => {
        tick += 1;
        if (current.phase === 'recording') current = recordingState();
      }, 66)
    : undefined;
  onDestroy(() => clearInterval(timer));
</script>

<div class="w-full min-w-0 bg-background p-6 text-foreground">
  <h2 class="type-title mb-3 text-foreground">{m.settings_section_voice()}</h2>
  <div class="flex flex-col rounded-xl bg-card divide-y divide-border">
    <section data-slot="settings-section-body" class="px-6 py-4">
      <VoiceDictationTest
        test={current}
        engineLabel={engine}
        providerLabel={(provider) => (provider === 'fal' ? 'fal.ai' : engine)}
        elapsed={current.phase === 'recording' ? '0:06' : undefined}
        onStart={() => (current = recordingState())}
        onStop={() =>
          (current = { phase: 'transcribing', requestId: REQUEST_ID, recordedMs: 6000 })}
        onCancel={() => (current = { phase: 'idle' })}
      />
    </section>
  </div>
</div>
