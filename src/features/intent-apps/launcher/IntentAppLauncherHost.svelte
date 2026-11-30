<script lang="ts">
  /**
   * Opens the Apps launcher when it is asked for from outside the window
   * (`intent --open-app-launcher`, the Intent OS top bar's Apps button). The
   * intent-apps saga takes the request from main and counts it in the slice;
   * each new request opens the launcher on a shown Apps button in the sidebar,
   * else at the top of the window. At startup the library may not be read yet,
   * so a request waits for it; one still waiting after that (the lab is off, or
   * the machine has no apps) only brought the window forward.
   */
  import * as Popover from '$lib/components/ui/popover';
  import {
    selectIntentAppLauncherRequests,
    selectIntentAppsLibraryShown,
  } from '$store/renderer/slices/intent-apps/intent-apps-selectors';
  import { openOnShownAnchor } from './intent-app-launcher-anchors';
  import IntentAppLauncherContent from './IntentAppLauncherContent.svelte';

  const PENDING_MS = 15_000;

  const libraryShown$ = selectIntentAppsLibraryShown();
  const launcherRequests$ = selectIntentAppLauncherRequests();
  let open = $state(false);
  let anchor: HTMLElement | null = $state(null);
  let pending = $state(false);
  // From 0: the saga can take a request (a launch during startup) before this mounts.
  let handled = 0;

  $effect(() => {
    const requests = $launcherRequests$;
    if (requests === handled) return;
    handled = requests;
    pending = true;
    const timer = setTimeout(() => (pending = false), PENDING_MS);
    return () => clearTimeout(timer);
  });

  $effect(() => {
    if (!pending || !$libraryShown$) return;
    pending = false;
    if (!openOnShownAnchor()) open = true;
  });
</script>

<div
  bind:this={anchor}
  class="pointer-events-none fixed top-12 left-1/2 size-0"
  aria-hidden="true"
  data-intent-app-launcher-host
></div>
<Popover.Root bind:open>
  <Popover.Content
    customAnchor={anchor}
    side="bottom"
    align="center"
    class="w-80 max-w-(--bits-floating-available-width) p-0"
  >
    <IntentAppLauncherContent onDone={() => (open = false)} />
  </Popover.Content>
</Popover.Root>
