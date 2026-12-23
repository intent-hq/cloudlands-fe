<script lang="ts">
  import { appClient } from '$lib/client';
  import AssistantVoice from './AssistantVoice.svelte';
  import { createFakeSpeech } from './assistant-voice-fake-audio';

  let {
    noise = 0,
    transcribeMs = 50,
    failSend = false,
  }: { noise?: number; transcribeMs?: number; failSend?: boolean } = $props();

  // svelte-ignore state_referenced_locally
  const speech = createFakeSpeech(noise, transcribeMs);
  const sent: string[] = [];
  navigator.mediaDevices.getUserMedia = speech.getUserMedia;
  appClient.voice.transcribe = speech.transcribe as typeof appClient.voice.transcribe;
  Object.assign(window, { assistantVoice: { speech, sent } });
</script>

<AssistantVoice
  captureContext={() => null}
  validateContext={async () => true}
  send={async (text) => {
    if (failSend) throw new Error('unavailable');
    sent.push(text);
  }}
/>
