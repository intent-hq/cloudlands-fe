<script lang="ts">
  import Fa from 'svelte-fa';
  import { faArrowUp } from '@fortawesome/free-solid-svg-icons';
  import ArrowBendDownRightIcon from 'phosphor-svelte/lib/ArrowBendDownRightIcon';
  import PencilSimpleLineIcon from 'phosphor-svelte/lib/PencilSimpleLineIcon';
  import XIcon from 'phosphor-svelte/lib/XIcon';
  import { Button } from '$lib/components/ui/button';
  import { m } from '$shared/paraglide/messages.js';

  let {
    permissions,
    editDisabled,
    sendDisabled,
    removeDisabled,
    sending,
    steering = false,
    sendLabel = m.chat_queuedMessages_sendImmediately_label(),
    sendTooltip = m.chat_queuedMessages_sendNow_tooltip(),
    onedit,
    onsendnow,
    onsteer,
    onremove,
  }: {
    permissions: { edit: boolean; sendNow: boolean; remove: boolean };
    editDisabled: boolean;
    sendDisabled: boolean;
    removeDisabled: boolean;
    sending: boolean;
    /** The Steer request for this row is in flight. */
    steering?: boolean;
    sendLabel?: string;
    sendTooltip?: string;
    onedit: () => void;
    onsendnow?: () => void;
    /** Present only while the agent is busy and can take a steer (`agentSteer: 1`, `steerable`). */
    onsteer?: () => void;
    onremove: () => void;
  } = $props();
</script>

{#if permissions.edit}
  <Button
    variant="ghost-light"
    size="icon-compact"
    iconOnly
    class="-my-1"
    aria-label={m.chat_queuedMessages_edit_tooltip()}
    disabled={editDisabled}
    onpointerdown={(event) => event.stopPropagation()}
    onclick={(event) => {
      event.stopPropagation();
      onedit();
    }}
    tooltip={m.chat_queuedMessages_edit_tooltip()}
  >
    <PencilSimpleLineIcon size={16} weight="regular" aria-hidden="true" />
  </Button>
{/if}
{#if onsendnow && permissions.sendNow}
  <Button
    variant="ghost-light"
    size="icon-compact"
    iconOnly
    class="-my-1"
    aria-label={sending ? m.chat_queuedMessages_sending_label() : sendLabel}
    loading={sending}
    disabled={sendDisabled || steering}
    onpointerdown={(event) => event.stopPropagation()}
    onclick={onsendnow}
    tooltip={sendTooltip}
  >
    <Fa icon={faArrowUp} class="w-3 h-3" />
  </Button>
{/if}
{#if onsteer && permissions.sendNow}
  <Button
    variant="ghost-light"
    size="icon-compact"
    iconOnly
    class="-my-1"
    aria-label={m.chat_queuedMessages_steer_label()}
    loading={steering}
    disabled={sendDisabled || sending}
    onpointerdown={(event) => event.stopPropagation()}
    onclick={onsteer}
    tooltip={m.chat_queuedMessages_steer_tooltip()}
    data-testid="queued-message-steer"
  >
    <ArrowBendDownRightIcon size={15} weight="regular" aria-hidden="true" />
  </Button>
{/if}
{#if permissions.remove}
  <Button
    variant="ghost-light"
    size="icon-compact"
    iconOnly
    class="-my-1"
    aria-label={m.chat_queuedMessages_remove_tooltip()}
    disabled={removeDisabled}
    onpointerdown={(event) => event.stopPropagation()}
    onclick={onremove}
    tooltip={m.chat_queuedMessages_remove_tooltip()}
  >
    <XIcon size={13} weight="regular" aria-hidden="true" />
  </Button>
{/if}
