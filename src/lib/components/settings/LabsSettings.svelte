<script lang="ts">
  import WebBenchSettings from './WebBenchSettings.svelte';
  import InstalledViewsSettings from './InstalledViewsSettings.svelte';
  import { SettingsForm, defineSettings } from '$lib/components/patterns/settings';
  import { m } from '$shared/paraglide/messages.js';
  import { isElectronPlatform } from '$lib/utils/platform-capabilities';
  import { store as appStore } from '$store/renderer/store';
  import {
    setLabsPlainFolderWorkspacesEnabled,
    setLabsSshMachineSetupEnabled,
    setLabsTabGroupsEnabled,
    setLabsRelatedWorkspacesEnabled,
  } from '$store/renderer/slices/user-preferences/user-preferences-slice';
  import {
    selectLabsPlainFolderWorkspacesEnabled,
    selectLabsSshMachineSetupEnabled,
    selectLabsTabGroupsEnabled,
    selectLabsRelatedWorkspacesEnabled,
  } from '$store/renderer/slices/user-preferences/user-preferences-selectors';
  import { browserViewsLab } from '$lib/components/browser/main-owned-browser-page';
  import { setBrowserViewsLabRequested } from '$store/renderer/slices/browser-views-lab/browser-views-lab-slice';
  import { selectIntentAppsLabEnabled } from '$store/renderer/slices/intent-apps/intent-apps-selectors';
  import { intentAppsLabRequested } from '$store/renderer/slices/intent-apps/intent-apps-slice';
  import { selectCloudAccountLabEnabled } from '$store/renderer/slices/cloud-account/cloud-account-selectors';
  import { cloudAccountLabRequested } from '$store/renderer/slices/cloud-account/cloud-account-slice';

  const sshMachineSetup$ = selectLabsSshMachineSetupEnabled();
  const plainFolders$ = selectLabsPlainFolderWorkspacesEnabled();
  const tabGroups$ = selectLabsTabGroupsEnabled();
  const relatedWorkspaces$ = selectLabsRelatedWorkspacesEnabled();
  import { selectCustomViews } from '$store/renderer/slices/machine-rail/machine-rail-selectors';
  import { setCustomViewsRequested } from '$store/renderer/slices/machine-rail/machine-rail-slice';
  const customViews = selectCustomViews();
  import { webBench, approveWebBench } from '$features/desktop-views/web-bench';
  let deployment = $state(webBench());
  let { repository }: { repository?: string } = $props();
  const desktop = isElectronPlatform();
  const browserPagesLab$ = browserViewsLab;
  const intentAppsLab$ = selectIntentAppsLabEnabled();
  const cloudAccountLab$ = selectCloudAccountLabEnabled();

  const schema = $derived(
    defineSettings({
      sections: [
        {
          id: 'labs',
          title: m.settings_labs_title_label(),
          description: m.settings_labs_disclaimer_description(),
          entries: [
            {
              kind: 'switch',
              id: 'labs-web-bench',
              size: 'sm',
              label: (deployment?.name ?? 'Bench') + ' ' + (deployment?.version ?? ''),
              description: m.settings_views_webBench(),
              when: () => !!deployment,
              get: () => deployment?.enabled ?? false,
              set: (enabled) => {
                approveWebBench(enabled);
                deployment = webBench();
              },
            },
            {
              kind: 'switch',
              id: 'labs-custom-views',
              size: 'sm',
              label: m.settings_labs_customViews_label(),
              description: [m.settings_labs_customViews_description(), repository]
                .filter(Boolean)
                .join(' '),
              when: () => desktop,
              get: () => $customViews,
              set: (enabled) => {
                appStore.dispatch(setCustomViewsRequested(enabled));
              },
            },
            {
              kind: 'switch',
              id: 'labs-ssh-machine-setup',
              size: 'sm',
              label: m.settings_labs_sshMachineSetup_label(),
              description: m.settings_labs_sshMachineSetup_description(),
              when: () => desktop,
              get: () => $sshMachineSetup$,
              set: (enabled) => {
                appStore.dispatch(setLabsSshMachineSetupEnabled(enabled));
              },
            },
            {
              kind: 'switch',
              id: 'labs-plain-folders',
              size: 'sm',
              label: m.settings_labs_plainFolders_label(),
              description: m.settings_labs_plainFolders_description(),
              get: () => $plainFolders$,
              set: (enabled) => {
                appStore.dispatch(setLabsPlainFolderWorkspacesEnabled(enabled));
              },
            },
            {
              kind: 'switch',
              id: 'labs-tab-groups',
              size: 'sm',
              label: m.settings_labs_tabGroups_label(),
              description: m.settings_labs_tabGroups_description(),
              get: () => $tabGroups$,
              set: (enabled) => {
                appStore.dispatch(setLabsTabGroupsEnabled(enabled));
              },
            },
            {
              kind: 'switch',
              id: 'labs-related-workspaces',
              size: 'sm',
              label: m.settings_labs_relatedWorkspaces_label(),
              description: m.settings_labs_relatedWorkspaces_description(),
              get: () => $relatedWorkspaces$,
              set: (enabled) => {
                appStore.dispatch(setLabsRelatedWorkspacesEnabled(enabled));
              },
            },
            {
              kind: 'switch',
              id: 'labs-browser-pages-in-main',
              size: 'sm',
              label: m.settings_labs_browserPagesInMain_label(),
              description: m.settings_labs_browserPagesInMain_description(),
              when: () => desktop,
              get: () => $browserPagesLab$.enabled,
              set: (enabled) => {
                appStore.dispatch(setBrowserViewsLabRequested(enabled));
              },
            },
            {
              kind: 'switch',
              id: 'labs-intent-apps',
              size: 'sm',
              label: m.settings_labs_intentApps_label(),
              description: m.settings_labs_intentApps_description(),
              info: m.settings_labs_intentApps_info(),
              when: () => desktop,
              get: () => $intentAppsLab$,
              set: (enabled) => {
                appStore.dispatch(intentAppsLabRequested(enabled));
              },
            },
            {
              kind: 'switch',
              id: 'labs-cloud-account',
              size: 'sm',
              label: m.settings_labs_cloudAccount_label(),
              description: m.settings_labs_cloudAccount_description(),
              when: () => desktop,
              get: () => $cloudAccountLab$,
              set: (enabled) => {
                appStore.dispatch(cloudAccountLabRequested(enabled));
              },
            },
          ],
        },
      ],
    }),
  );
</script>

<SettingsForm {schema} compact={false} />

{#key repository}
  {#if desktop && $customViews}
    <InstalledViewsSettings {repository} />
  {:else if !desktop}
    <WebBenchSettings
      {repository}
      onChange={() => {
        deployment = webBench();
      }}
    />
  {/if}
{/key}
