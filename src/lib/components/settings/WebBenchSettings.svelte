<script lang="ts">
  import { needsViewReload } from '$features/desktop-views/web-bench';
  let reloadNeeded = $state(false);
  import { onMount } from 'svelte';
  import { FileInput } from '$lib/components/patterns/settings/custom-controls';
  import {
    SettingsForm,
    defineSettingsCustomControls,
    defineSettings,
  } from '$lib/components/patterns/settings';
  import { webInstaller } from '$features/desktop-views/web-install.svelte';
  import { benchRepo } from '$features/desktop-views/web-package';
  import { m } from '$shared/paraglide/messages.js';
  let { onChange, repository }: { onChange: () => void; repository?: string } = $props();
  const manager = webInstaller(() => onChange());
  let pickerRevision = $state(0);
  let repositoryUrl = $state('');
  const { busy, failed, current, preview, views, active, source } = $derived(manager);
  onMount(() => {
    if (repository) {
      repositoryUrl = repository;
      void manager.inspect(repository);
    } else if (manager.installed?.github) void manager.inspect(benchRepo);
  });
  const schema = $derived(
    defineSettings({
      sections: [
        {
          id: 'web-view-import',
          title: m.settings_views_title(),
          description: m.settings_views_experimental(),
          entries: [
            {
              kind: 'action',
              id: 'reload-removed-view',
              label: m.settings_views_reloadRemoved(),
              when: () => reloadNeeded,
              actionLabel: m.menu_reload(),
              action: () => window.location.reload(),
            },
            {
              kind: 'input',
              id: 'web-view-url',
              label: m.settings_views_repository(),
              inputType: 'url',
              placeholder: benchRepo,
              get: () => repositoryUrl,
              set: (value) => {
                repositoryUrl = value;
                manager.clear();
              },
              disabled: busy,
            },
            {
              kind: 'action',
              id: 'web-view-check',
              label: repositoryUrl.trim() || benchRepo,
              actionLabel: m.settings_views_preview(),
              busy,
              disabled: busy,
              action: () => manager.inspect(repositoryUrl.trim() || benchRepo),
            },
            {
              kind: 'custom',
              id: 'web-view-file',
              label: 'intent-view.zip',
            },
            ...(preview
              ? [
                  {
                    kind: 'action' as const,
                    id: 'web-view-approve',
                    label: m.settings_views_shellTrustMessage({ name: preview.name ?? 'Bench' }),
                    description: m.settings_views_shellTrustDetail({
                      repository: source,
                      version: preview.version,
                      digest: preview.digest,
                    }),
                    actionLabel: m.settings_views_shellTrustApprove(),
                    action: () => manager.commit(),
                  },
                  {
                    kind: 'action' as const,
                    id: 'web-view-cancel',
                    label: m.settings_views_shellTrustCancel(),
                    actionLabel: m.settings_views_shellTrustCancel(),
                    action: () => manager.clear(),
                  },
                ]
              : []),
            ...(views ?? []).flatMap((view) => [
              ...(view.id !== active
                ? [
                    {
                      kind: 'action' as const,
                      id: 'switch-' + view.id,
                      label: view.name + ' ' + view.version,
                      description: m.settings_views_webBench(),
                      disabled: busy,
                      actionLabel: m.settings_views_switch(),
                      action: () => manager.commit(false, view.id),
                    },
                  ]
                : []),
              ...(view.repository
                ? [
                    {
                      kind: 'action' as const,
                      id: 'update-' + view.id,
                      label: view.repository,
                      disabled: busy,
                      actionLabel: m.settings_views_update(),
                      action: () => manager.inspect(view.repository ?? ''),
                    },
                  ]
                : []),
              ...(view.imported
                ? [
                    {
                      kind: 'action' as const,
                      id: 'remove-' + view.id,
                      label: view.name + ' ' + view.version + ' · ' + view.id,
                      disabled: busy,
                      actionLabel: m.settings_views_remove(),
                      action: () => {
                        manager.commit(true, view.id);
                        if (!manager.failed && needsViewReload(view.id)) reloadNeeded = true;
                      },
                    },
                  ]
                : []),
            ]),
          ],
        },
      ],
    }),
  );
</script>

{#snippet zipPicker()}
  {#key pickerRevision}
    <FileInput
      id="web-view-zip"
      accept=".zip"
      disabled={busy}
      onFilesChange={(files) => {
        const file = files?.[0];
        if (!file) return manager.clear();
        // A native picker only reports a change when the selection differs.
        pickerRevision++;
        void manager.inspect(file);
      }}
    />
  {/key}
{/snippet}
<SettingsForm
  {schema}
  compact={false}
  custom={defineSettingsCustomControls({ 'web-view-file': zipPicker })}
/>
{#if failed}<p role="alert">{m.installed_view_load_error()}</p>{:else if current}<p role="status">
    {m.ui_updateToast_upToDate_label()}
  </p>{/if}
