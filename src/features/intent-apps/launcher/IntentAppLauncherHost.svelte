<script lang="ts">
  /**
   * Opens the Apps launcher when it is asked for from outside the window
   * (`intent --open-app-launcher`, the Intent OS top bar's Apps button). Main
   * keeps the request until the shown renderer of the target window takes it:
   * on main's `intent-apps:open-launcher` hint, and once on mount so a request
   * made while this window was starting is not lost. It opens on a shown Apps
   * button in the sidebar, else at the top of the window.
   */
  import { onMount } from 'svelte';
  import * as Popover from '$lib/components/ui/popover';
  import { IPC_CHANNELS } from '$shared/ipc-registry';
  import { selectIntentAppsLibraryShown } from '$store/renderer/slices/intent-apps/intent-apps-selectors';
  import { openOnShownAnchor } from './intent-app-launcher-anchors';
  import IntentAppLauncherContent from './IntentAppLauncherContent.svelte';

  const INTENT_APPS = IPC_CHANNELS.INTENT_APPS;

  const libraryShown$ = selectIntentAppsLibraryShown();
  const PENDING_MS = 15_000;
  let open = $state(false);
  let pending = $state(false);
  let pendingTimer: ReturnType<typeof setTimeout> | undefined;
  let anchor: HTMLElement | null = $state(null);

  async function takeRequest() {
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (!api) return;
    let taken = false;
    try {
      taken = (await api.invoke(INTENT_APPS.TAKE_LAUNCHER_REQUEST, {})) === true;
    } catch {
      return;
    }
    if (!taken) return;
    // At startup the library may not be read yet; a request still waiting after
    // that (the lab is off, or the machine has no apps) only brought the window forward.
    clearTimeout(pendingTimer);
    pending = true;
    pendingTimer = setTimeout(() => (pending = false), PENDING_MS);
  }

  $effect(() => {
    if (!pending || !$libraryShown$) return;
    pending = false;
    clearTimeout(pendingTimer);
    if (!openOnShownAnchor()) open = true;
  });

  onMount(() => {
    const api = window.electronAPI;
    if (!api) return;
    const listenerId = api.on(INTENT_APPS.OPEN_LAUNCHER, () => void takeRequest());
    void takeRequest();
    return () => {
      api.offById(INTENT_APPS.OPEN_LAUNCHER, listenerId);
      clearTimeout(pendingTimer);
    };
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
    class="w-80 max-w-[calc(100vw-1rem)] p-0"
  >
    <IntentAppLauncherContent onDone={() => (open = false)} />
  </Popover.Content>
</Popover.Root>
