<!--
  Recoverable notice shown in a newly created workspace's chat when the initial
  prompt or its staged attachments failed to deliver in the background after the
  New Workspace dialog dismissed. Preserves the submitted text, attachment list,
  and placement identities so the user can retry or remove a failed file without
  re-entering the message or creating another workspace.
-->
<script lang="ts">
  import Fa from 'svelte-fa';
  import { writable } from 'svelte/store';
  import AttachmentPreview from '$lib/components/chat/AttachmentPreview.svelte';
  import { Button } from '$lib/components/ui/button';
  import { faCircleExclamation } from '$lib/icons/phosphor-icons';
  import { m } from '$shared/paraglide/messages.js';
  import { store as appStore } from '$store/renderer/store';
  import { selectWorkspaceBackgroundFirstMessageDelivery } from '$store/renderer/slices/workspace-initializer/workspace-initializer-selectors';
  import {
    workspaceBackgroundFirstMessageAttachmentRemoved,
    workspaceBackgroundFirstMessageDeliveryCleared,
    workspaceBackgroundFirstMessageRetryRequested,
  } from '$store/renderer/slices/workspace-initializer/workspace-initializer-slice';

  let {
    workspaceId,
    agentId,
    isInitialWorkspaceAgent = false,
  }: {
    workspaceId: string;
    agentId: string;
    isInitialWorkspaceAgent?: boolean;
  } = $props();

  // Seeded with the initial workspace so the first render already sees any failed delivery.
  // svelte-ignore state_referenced_locally
  const workspaceIdStore = writable<string | undefined>(workspaceId);
  $effect(() => {
    workspaceIdStore.set(workspaceId);
  });

  const delivery$ = selectWorkspaceBackgroundFirstMessageDelivery(workspaceIdStore);

  const visibleDelivery = $derived.by(() => {
    const delivery = $delivery$;
    if (!delivery) return null;
    const matchesAgent = delivery.agentId ? delivery.agentId === agentId : isInitialWorkspaceAgent;
    if (!matchesAgent) return null;
    if (delivery.status !== 'failed' && delivery.stage === undefined) return null;
    return delivery;
  });

  const retrying = $derived(visibleDelivery?.status === 'sending');
  const promptPreview = $derived(visibleDelivery?.heldMessage.content.trim() ?? '');
  const attachmentItems = $derived(
    visibleDelivery?.stagedItems.filter(
      (item) => item.type === 'file' || Boolean(item.imageData && item.imageMimeType),
    ) ?? [],
  );

  const errorSummary = $derived.by(() => {
    const delivery = visibleDelivery;
    if (!delivery) return '';
    if (delivery.stage === 'attachments') {
      return m.workspace_compactInitializer_attachmentPlacementFailed_error();
    }
    const detail = delivery.error?.trim();
    if (detail && detail !== 'first-message-send-failed') {
      return m.errors_catalog_messageSendFailed_template({ details: detail });
    }
    return m.agent_streamLifecycle_sendToBackendFailed_error();
  });

  function handleRetry() {
    if (!visibleDelivery || retrying) return;
    appStore.dispatch(workspaceBackgroundFirstMessageRetryRequested(visibleDelivery.workspaceId));
  }

  function handleDismiss() {
    if (!visibleDelivery || retrying) return;
    appStore.dispatch(workspaceBackgroundFirstMessageDeliveryCleared(visibleDelivery.workspaceId));
  }

  function handleRemoveAttachment(itemId: string) {
    if (!visibleDelivery || retrying) return;
    appStore.dispatch(
      workspaceBackgroundFirstMessageAttachmentRemoved(visibleDelivery.workspaceId, itemId),
    );
  }
</script>

{#if visibleDelivery}
  <div
    class="mt-6 w-full space-y-2 rounded-md border border-danger/30 bg-danger-background/10 p-3"
    role="alert"
    data-testid="background-first-message-notice"
  >
    <div class="flex items-start gap-2">
      <Fa icon={faCircleExclamation} class="mt-0.5 size-3.5! shrink-0 text-danger" />
      <div class="min-w-0 flex-1 space-y-1.5">
        <p class="type-body font-medium text-danger">{m.chat_chatMessage_failedToSend_label()}</p>
        <p
          class="type-body break-words text-muted-foreground"
          data-testid="background-first-message-error"
        >
          {errorSummary}
        </p>
        {#if promptPreview}
          <p
            class="line-clamp-3 rounded bg-muted/40 px-2 py-1.5 type-body break-words whitespace-pre-wrap text-foreground"
            data-testid="background-first-message-prompt"
          >
            {promptPreview}
          </p>
        {/if}
        {#if attachmentItems.length > 0}
          <div class="flex flex-wrap gap-1.5" data-testid="background-first-message-attachments">
            {#each attachmentItems as item (item.id)}
              {@const isFailed = item.type === 'file' && item.placementStatus === 'failed'}
              <AttachmentPreview
                id={item.id}
                name={item.label}
                type={item.attachmentMimeType}
                size={item.attachmentSize}
                imageData={item.imageData}
                imageMimeType={item.imageMimeType}
                variant="chip"
                disabled={retrying}
                placementStatus={retrying && isFailed ? 'placing' : item.placementStatus}
                placementError={item.placementError}
                onRemove={isFailed ? handleRemoveAttachment : undefined}
              />
            {/each}
          </div>
        {/if}
      </div>
    </div>
    <div class="flex flex-wrap justify-end gap-2">
      <Button
        variant="ghost"
        size="sm"
        disabled={retrying}
        data-testid="background-first-message-dismiss"
        onclick={handleDismiss}
      >
        {m.chat_proposalTray_dismiss_label()}
      </Button>
      <Button
        variant="secondary"
        size="sm"
        disabled={retrying}
        data-testid="background-first-message-retry"
        onclick={handleRetry}
      >
        {retrying ? m.ui_agentFailureToast_retrying_label() : m.chat_shared_retry_label()}
      </Button>
    </div>
  </div>
{/if}
