<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';

  export const preview = definePreview({
    id: 'labs-settings',
    title: 'Labs settings',
    defaultState: 'default',
    states: {
      default: { props: {} },
      mixed: { props: { enabled: ['tabGroups'] } },
      desktop: { props: { desktop: true, enabled: ['plainFolders'] } },
      'desktop-cloud-account': { props: { desktop: true, cloudAccount: true } },
    },
  });
</script>

<script lang="ts">
  import { onDestroy } from 'svelte';
  import { store as appStore } from '$store/renderer/store';
  import {
    setLabsPlainFolderWorkspacesEnabled,
    setLabsTabGroupsEnabled,
    setLabsRelatedWorkspacesEnabled,
  } from '$store/renderer/slices/user-preferences/user-preferences-slice';
  import { cloudAccountStateReceived } from '$store/renderer/slices/cloud-account/cloud-account-slice';
  import LabsSettings from './LabsSettings.svelte';

  type Lab = 'plainFolders' | 'tabGroups' | 'relatedWorkspaces';

  let {
    enabled = [],
    desktop = false,
    cloudAccount = false,
  }: { enabled?: Lab[]; desktop?: boolean; cloudAccount?: boolean } = $props();

  const setters = {
    plainFolders: setLabsPlainFolderWorkspacesEnabled,
    tabGroups: setLabsTabGroupsEnabled,
    relatedWorkspaces: setLabsRelatedWorkspacesEnabled,
  } as const;
  const previousPreferences = appStore.state.userPreferences;
  const previousApi = window.electronAPI;
  const previousCloudAccount = appStore.state.cloudAccount;
  appStore.dispatch(
    cloudAccountStateReceived({
      labEnabled: cloudAccount,
      account: { status: 'signed-out', problem: null },
    }),
  );

  for (const [lab, set] of Object.entries(setters)) {
    appStore.dispatch(set(enabled.includes(lab as Lab)));
  }
  if (desktop) {
    // A non-mock version makes the desktop-only rows render.
    window.electronAPI = {
      ...previousApi,
      versions: { electron: '39.0.0' },
      invoke: async () => undefined,
      on: () => 'labs-preview',
      offById: () => {},
    } as unknown as typeof window.electronAPI;
  }

  onDestroy(() => {
    appStore.dispatch(
      setLabsPlainFolderWorkspacesEnabled(previousPreferences.labsPlainFolderWorkspacesEnabled),
    );
    appStore.dispatch(setLabsTabGroupsEnabled(previousPreferences.labsTabGroupsEnabled));
    appStore.dispatch(
      setLabsRelatedWorkspacesEnabled(previousPreferences.labsRelatedWorkspacesEnabled),
    );
    appStore.dispatch(
      cloudAccountStateReceived({
        labEnabled: previousCloudAccount.labEnabled,
        account: previousCloudAccount.account,
      }),
    );
    if (desktop) {
      window.electronAPI = previousApi;
    }
  });
</script>

<div class="mx-auto flex w-full max-w-4xl flex-col gap-6 bg-background px-6 py-6">
  <LabsSettings />
</div>
