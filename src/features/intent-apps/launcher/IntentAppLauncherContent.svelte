<script lang="ts">
  /**
   * The launcher panel bound to the app library slice: opening an app is the
   * same request as Settings' Open (main opens or focuses its window), and the
   * empty state links to the Apps settings.
   */
  import { navigateToSettings } from '$lib/utils/workspace-navigation';
  import { store as appStore } from '$store/renderer/store';
  import { selectIntentApps } from '$store/renderer/slices/intent-apps/intent-apps-selectors';
  import { intentAppOpenRequested } from '$store/renderer/slices/intent-apps/intent-apps-slice';
  import IntentAppLauncherPanel from './IntentAppLauncherPanel.svelte';

  let { onDone }: { onDone: () => void } = $props();

  const intentApps$ = selectIntentApps();
</script>

<IntentAppLauncherPanel
  apps={$intentApps$.library.apps}
  icons={$intentApps$.icons}
  openAppIds={$intentApps$.library.openAppIds}
  onOpen={(appId) => {
    appStore.dispatch(intentAppOpenRequested(appId));
    onDone();
  }}
  onOpenSettings={() => {
    onDone();
    void navigateToSettings({ tab: 'advanced', hash: 'intent-apps' });
  }}
/>
