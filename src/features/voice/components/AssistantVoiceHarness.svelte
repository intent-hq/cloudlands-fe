<script lang="ts">
  import { appClient } from '$lib/client';
  import AssistantVoice from './AssistantVoice.svelte';
  import AssistantVoicePanel from './AssistantVoicePanel.svelte';
  import { createFakeSpeech } from './assistant-voice-audio.fixture';

  let {
    noise = 0,
    transcribeMs = 50,
    failSend = false,
  }: { noise?: number; transcribeMs?: number; failSend?: boolean } = $props();

  // svelte-ignore state_referenced_locally
  const speech = createFakeSpeech(noise, transcribeMs);
  const sent: string[] = [];
  const receivers: string[] = [];
  let workspace = $state<string | null>('first');
  const openWorkspace = (next: string | null) => (workspace = next);
  navigator.mediaDevices.getUserMedia = speech.getUserMedia;
  appClient.voice.transcribe = speech.transcribe;
  Object.assign(window, { assistantVoice: { speech, sent, receivers, openWorkspace } });
</script>

<!-- As in the app: each workspace has its own button, and there is one panel. -->
{#key workspace}
  {#if workspace}
    <AssistantVoice
      captureContext={() => null}
      currentContext={() => ({
        connectionId: 'local',
        workspaceId: `${workspace}-workspace`,
        agentId: `${workspace}-agent`,
        label: `${workspace} agent`,
      })}
      validateContext={async () => true}
      send={async () => {
        receivers.push('assistant');
      }}
      deliverMessage={async (agentId, { text }) => {
        if (failSend) return false;
        sent.push(text);
        receivers.push(agentId);
        return true;
      }}
    />
  {/if}
{/key}
<AssistantVoicePanel />
