<script lang="ts">
  /**
   * The app tab's connection error sent into the chat, read as a quiet notice
   * that names its source instead of a message bubble.
   */
  import Fa from 'svelte-fa';
  import { faGlobe } from '@fortawesome/free-solid-svg-icons';
  import { m } from '$shared/paraglide/messages.js';
  import ChatOperationalRow from './ChatOperationalRow.svelte';
  import { CHAT_OPERATIONAL_ICON_CLASS } from './operational-disclosure-row';

  let { port, text }: { port: string; text: string } = $props();
  const label = $derived(
    port ? m.chat_browserErrorNotice_port_label({ port }) : m.chat_browserErrorNotice_label(),
  );
</script>

<div class="browser-error-notice min-w-0" data-chat-notice data-testid="browser-error-notice">
  {#snippet leading()}
    <span class="inline-flex text-muted-foreground opacity-60">
      <Fa icon={faGlobe} class={CHAT_OPERATIONAL_ICON_CLASS} />
    </span>
  {/snippet}
  {#snippet summary()}
    <span
      class="type-body block min-w-0 whitespace-normal break-words font-normal text-muted-foreground"
      data-chat-notice-label>{label}</span
    >
  {/snippet}
  <ChatOperationalRow {leading} {summary} multiline ariaLabel={text} />
</div>
