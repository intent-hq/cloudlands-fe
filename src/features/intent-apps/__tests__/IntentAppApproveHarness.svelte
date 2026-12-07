<script lang="ts">
  /**
   * Component test harness of the install approval dialog. No app sagas run in
   * CT, so the harness records every dispatched action (for the test to read)
   * and answers a folder pick as the saga would, with `pickedFolder`, and the
   * approval dry run with `daemonFlags` (the daemon's flags of the selection).
   */
  import { onDestroy } from 'svelte';
  import { store as appStore } from '$store/renderer/store';
  import { intentAppsStateReceived } from '$store/renderer/slices/intent-apps/intent-apps-slice';
  import type { IntentApp, IntentAppRiskFlag } from '$shared/intent-apps/intent-apps-types';
  import IntentAppApproveDialog from '../IntentAppApproveDialog.svelte';
  import {
    intentAppsFixtureSaga,
    privilegedAppFixture,
    scopedAppFixture,
  } from '../intent-apps-fixtures';

  let {
    scene,
    pickedFolder = '/Users/me/Articles',
    daemonFlags = [],
  }: {
    scene: 'critical' | 'scoped' | 'remote' | 'workspaceRead';
    pickedFolder?: string;
    daemonFlags?: IntentAppRiskFlag[];
  } = $props();

  function workspaceReadAppFixture(): IntentApp {
    const base = privilegedAppFixture();
    return {
      ...base,
      id: 'workspace-glance',
      name: 'Workspace Glance',
      version: '1.0.0',
      description: 'Lists your active and archived workspaces.',
      bundleHash: 'sha256:9d8e',
      permissions: {
        level: 2,
        features: ['workspaceRead', 'notifications'],
        scopes: {},
      },
      risk: { tier: 'standard', flags: [] },
      source: { workspaceId: 'ws-1', path: 'apps/workspace-glance' },
      publisher: null,
    };
  }

  const app =
    scene === 'scoped'
      ? scopedAppFixture()
      : scene === 'workspaceRead'
        ? workspaceReadAppFixture()
        : privilegedAppFixture();
  const recorded: Array<{ type: string; payload: unknown }> = [];
  (window as unknown as { __intentAppsDispatched: typeof recorded }).__intentAppsDispatched =
    recorded;

  // A fixture saga, as the app's saga would run: record every action and answer a folder pick.
  const stop = appStore.runSaga(intentAppsFixtureSaga({ recorded, pickedFolder, daemonFlags }));

  appStore.dispatch(
    intentAppsStateReceived({
      labEnabled: true,
      supported: true,
      packages: true,
      privileged: true,
      homeDir: scene === 'remote' ? null : '/Users/me',
      apps: [app],
      openAppIds: [],
      error: null,
      revokeFailure: null,
    }),
  );

  onDestroy(() => stop());
</script>

<div class="bg-background p-6">
  <IntentAppApproveDialog {app} open={true} onClose={() => {}} />
</div>
