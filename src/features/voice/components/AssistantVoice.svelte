<script lang="ts">
  import { onMount } from 'svelte';
  import Fa from 'svelte-fa';
  import { faMicrophone } from '@fortawesome/free-solid-svg-icons';
  import { m } from '$shared/paraglide/messages.js';
  import { Button } from '$lib/components/patterns/settings/custom-controls';
  import { deliverChatMessage } from '$features/agent/deliver-chat-message';
  import type { AssistantVoiceContext } from '../assistant-voice-context';
  import { addVoiceHost, openVoicePanel } from '../voice-host';

  let {
    captureContext,
    currentContext,
    validateContext,
    send,
    deliverMessage = deliverChatMessage,
    available = true,
    shortcutOnly = false,
  }: {
    captureContext: () => AssistantVoiceContext | null;
    /** The agent chat that is open now. */
    currentContext?: () => AssistantVoiceContext | null;
    validateContext: (context: AssistantVoiceContext | null) => Promise<boolean>;
    /** Send to the global Assistant of this computer, which gets the text when there is no target. */
    send: (text: string, context: AssistantVoiceContext | null) => Promise<void>;
    deliverMessage?: typeof deliverChatMessage;
    available?: boolean;
    shortcutOnly?: boolean;
  } = $props();

  export const start = openVoicePanel;

  onMount(() =>
    addVoiceHost({
      captureContext: () => captureContext(),
      currentContext: () => currentContext?.() ?? null,
      validateContext: (context) => validateContext(context),
      send: (text, context) => send(text, context),
      deliverMessage: (...message) => deliverMessage(...message),
      get available() {
        return available;
      },
    }),
  );
</script>

{#if !shortcutOnly}
  <Button
    variant="ghost"
    size="icon-compact"
    onmousedown={(event) => {
      // Keep the editor selection intact until start captures it on click.
      if (
        event.button === 0 &&
        document.activeElement instanceof HTMLElement &&
        document.activeElement.isContentEditable
      )
        event.preventDefault();
    }}
    onclick={openVoicePanel}
    aria-label={m.bench_voice_text9()}
    title={m.bench_voice_text9()}><Fa icon={faMicrophone} /></Button
  >
{/if}
