<script lang="ts">
  /**
   * The launcher panel bound to the app library slice: opening an app is the
   * same request as Settings' Open (main opens or focuses its window), and the
   * empty state links to the Apps settings.
   *
   * An app that is not open yet shows a launching state on its tile, and the
   * launcher stays open (and usable) until the library reports the app's window
   * open, then closes. The state clears when the open request fails or after
   * LAUNCH_TIMEOUT_MS. An open app only takes focus, so the launcher closes at once;
   * the next time it opens, the app's tile shows it running, with Stop.
   */
  import { navigateToSettings } from '$lib/utils/workspace-navigation';
  import { store as appStore } from '$store/renderer/store';
  import { selectIntentApps } from '$store/renderer/slices/intent-apps/intent-apps-selectors';
  import {
    intentAppCloseRequested,
    intentAppOpenRequested,
  } from '$store/renderer/slices/intent-apps/intent-apps-slice';
  import IntentAppLauncherPanel from './IntentAppLauncherPanel.svelte';

  let { onDone }: { onDone: () => void } = $props();

  const LAUNCH_TIMEOUT_MS = 15_000;

  const intentApps$ = selectIntentApps();
  let launching: string | null = $state(null);

  $effect(() => {
    const appId = launching;
    if (!appId) return;
    const timer = setTimeout(() => {
      if (launching === appId) launching = null;
    }, LAUNCH_TIMEOUT_MS);
    return () => clearTimeout(timer);
  });

  $effect(() => {
    const appId = launching;
    if (!appId) return;
    if ($intentApps$.library.openAppIds.includes(appId)) {
      launching = null;
      onDone();
      return;
    }
    const failure = $intentApps$.failure;
    if (failure?.kind === 'open' && failure.appId === appId) launching = null;
  });

  function open(appId: string) {
    const alreadyOpen = $intentApps$.library.openAppIds.includes(appId);
    appStore.dispatch(intentAppOpenRequested(appId));
    if (alreadyOpen) {
      onDone();
      return;
    }
    launching = appId;
  }
</script>

<IntentAppLauncherPanel
  apps={$intentApps$.library.apps}
  icons={$intentApps$.icons}
  openAppIds={$intentApps$.library.openAppIds}
  launchingAppId={launching}
  onOpen={open}
  onStop={(appId) => appStore.dispatch(intentAppCloseRequested(appId))}
  onOpenSettings={() => {
    onDone();
    void navigateToSettings({ tab: 'advanced', hash: 'intent-apps' });
  }}
/>
