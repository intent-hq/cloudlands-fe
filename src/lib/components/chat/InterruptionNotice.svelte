<script lang="ts">
  /**
   * InterruptionNotice Component
   *
   * Displays an inline notice banner when an agent conversation was interrupted.
   * Used for system-role messages that indicate the agent was terminated due to
   * an intentd restart or crash.
   */
  import ChatNotice from './ChatNotice.svelte';
  import ChatOperationalRow from './ChatOperationalRow.svelte';
  import Fa from 'svelte-fa';
  import { faCircleExclamation } from '@fortawesome/free-solid-svg-icons';
  import { CHAT_OPERATIONAL_ICON_CLASS } from './operational-disclosure-row';
  import { m } from '$shared/paraglide/messages.js';

  interface Props {
    /** The system message content (text from the message) */
    message?: string;
    /** Additional CSS classes */
    class?: string;
    /** Keep live system notices in the quiet-row column without adding status claims. */
    compact?: boolean;
  }

  let {
    message = m.chat_interruptionNotice_default_message(),
    class: className = '',
    compact = false,
  }: Props = $props();
</script>

{#if compact}
  <div
    class="interruption-notice min-w-0 {className}"
    data-chat-notice
    role="alert"
    aria-live="polite"
  >
    {#snippet leading()}
      <span class="inline-flex text-muted-foreground opacity-60">
        <Fa icon={faCircleExclamation} class={CHAT_OPERATIONAL_ICON_CLASS} />
      </span>
    {/snippet}
    {#snippet summary()}
      <span
        class="type-body min-w-0 break-words whitespace-pre-wrap font-normal text-muted-foreground opacity-60"
        data-chat-notice-label>{message}</span
      >
    {/snippet}
    <ChatOperationalRow {leading} {summary} multiline />
  </div>
{:else}
  <ChatNotice title={message} tone="warning" class="interruption-notice {className}" />
{/if}
