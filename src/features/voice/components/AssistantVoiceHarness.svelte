<script lang="ts">
  import { appClient } from '$lib/client';
  import AssistantVoice from './AssistantVoice.svelte';
  import { createFakeSpeech } from './assistant-voice-audio.fixture';

  let {
    noise = 0,
    transcribeMs = 50,
    failSend = false,
  }: { noise?: number; transcribeMs?: number; failSend?: boolean } = $props();

  // svelte-ignore state_referenced_locally
  const speech = createFakeSpeech(noise, transcribeMs);
  const sent: string[] = [];
  navigator.mediaDevices.getUserMedia = speech.getUserMedia;
  appClient.voice.transcribe = speech.transcribe;
  Object.assign(window, { assistantVoice: { speech, sent } });
</script>

<AssistantVoice
  captureContext={() => null}
  currentContext={() => ({
    connectionId: 'local',
    workspaceId: 'workspace',
    agentId: 'agent',
    label: 'Test agent',
  })}
  validateContext={async () => true}
  send={async () => {}}
  deliverMessage={async (_agentId, { text }) => {
    if (failSend) return false;
    sent.push(text);
    return true;
  }}
/>
