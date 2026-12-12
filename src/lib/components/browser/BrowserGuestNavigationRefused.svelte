<script lang="ts">
  /**
   * Inline notice over a mirrored (shared) browser tab when the daemon refused
   * a guest's navigation (`browser.navigateTab` -32003 with
   * `guestBrowserTabs: 1`): the URL is outside what guests may open. The
   * mirror has already returned to the page the host is on; dismissing
   * reveals it.
   */
  import Fa from 'svelte-fa';
  import { faCircleExclamation } from '@fortawesome/free-solid-svg-icons';
  import { ErrorState } from '$lib/components/patterns/screen';
  import { m } from '$shared/paraglide/messages.js';

  let { onDismiss }: { onDismiss: () => void } = $props();
</script>

<div
  class="absolute inset-0 z-30 flex flex-col overflow-y-auto bg-background"
  data-browser-guest-navigation-refused
>
  <ErrorState
    class="my-auto min-h-0 w-full shrink-0 py-6 [overflow-wrap:anywhere]"
    severity="danger"
    retryLabel={m.browser_viewer_guestNavigateRefused_backLabel()}
    onRetry={onDismiss}
  >
    {#snippet icon()}<Fa icon={faCircleExclamation} size="lg" />{/snippet}
    {#snippet message()}
      <p class="text-foreground">{m.browser_viewer_guestNavigateRefused_error()}</p>
    {/snippet}
  </ErrorState>
</div>
