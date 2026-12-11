<script lang="ts">
  import Fa from 'svelte-fa';
  import { faCircleExclamation, faRefresh } from '@fortawesome/free-solid-svg-icons';
  import { Button } from '$lib/components/ui/button';
  import { IntentMarkLoader } from '$lib/components/ui/indicators';
  import { ErrorState } from '$lib/components/patterns/screen';
  import { m } from '$shared/paraglide/messages.js';
  import type { BrowserScriptRecovery } from './browser-script-recovery';

  interface Props {
    errorMessage: string;
    descriptionId?: string;
    isGuestDestroyed?: boolean;
    onRetry: () => void;
    scriptRecovery?: BrowserScriptRecovery;
  }

  let {
    errorMessage,
    descriptionId,
    isGuestDestroyed = false,
    onRetry,
    scriptRecovery,
  }: Props = $props();
</script>

<div
  class="absolute inset-0 z-30 flex flex-col overflow-y-auto bg-background"
  data-browser-load-error
  data-browser-guest-destroyed={isGuestDestroyed || undefined}
>
  <ErrorState
    class="my-auto min-h-0 w-full shrink-0 py-6 [overflow-wrap:anywhere]"
    severity="danger"
    retryLabel={m.chat_shared_retry_label()}
    {onRetry}
  >
    {#snippet icon()}<Fa icon={faCircleExclamation} size="lg" />{/snippet}
    {#snippet message()}
      <p id={descriptionId} class="text-foreground">{errorMessage}</p>
    {/snippet}
    {#snippet actions()}
      {#if scriptRecovery}
        <Button
          variant="secondary"
          size="default"
          disabled={scriptRecovery.busy}
          onclick={scriptRecovery.onRestart}
          data-browser-restart-script={scriptRecovery.scriptId}
        >
          {#if scriptRecovery.busy}
            <IntentMarkLoader size={12} />
            {m.workspace_devScripts_restarting_label()}
          {:else}
            <Fa icon={faRefresh} size="xs" />
            {scriptRecovery.running
              ? m.workspace_devScripts_restart_ariaLabel({ name: scriptRecovery.name })
              : m.workspace_devScripts_start_ariaLabel({ name: scriptRecovery.name })}
          {/if}
        </Button>
      {/if}
    {/snippet}
  </ErrorState>
</div>
