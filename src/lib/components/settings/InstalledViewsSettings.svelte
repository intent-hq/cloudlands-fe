<script lang="ts">
  import { createViewManagement } from '$features/desktop-views/view-management.svelte';
  import { selectInstalledViews } from '$store/renderer/slices/machine-rail/machine-rail-selectors';
  import { SettingsForm, defineSettings } from '$lib/components/patterns/settings';
  import { m } from '$shared/paraglide/messages.js';
  const manager = createViewManagement();
  const views = selectInstalledViews();
  let repositoryUrl = $state('');
  const { preview, previewRepository, busy, error } = $derived(manager);
  const schema = $derived(
    defineSettings({
      sections: [
        {
          id: 'install-view',
          title: m.settings_views_title(),
          description: m.settings_views_experimental(),
          entries: [
            {
              kind: 'input',
              id: 'view-repository',
              label: m.settings_views_repository(),
              inputType: 'url',
              placeholder: 'https://github.com/owner/repo',
              get: () => repositoryUrl,
              set: (value) => {
                repositoryUrl = value;
                manager.clearPreview();
              },
              disabled: busy,
            },
            {
              kind: 'action',
              id: 'view-preview',
              label: m.settings_views_preview(),
              actionLabel: m.settings_views_preview(),
              disabled: busy || !repositoryUrl.trim(),
              busy,
              error,
              action: () => manager.submit({ action: 'preview', repository: repositoryUrl.trim() }),
            },
            ...(preview
              ? [
                  {
                    kind: 'action' as const,
                    id: 'view-install',
                    label: `${preview.name} · ${preview.version}`,
                    description: preview.desktopShell
                      ? m.settings_views_fullBench()
                      : preview.permissions.length
                        ? preview.permissions
                            .map((permission) =>
                              permission === 'workspaces.read'
                                ? m.settings_views_read()
                                : m.settings_views_open(),
                            )
                            .join(' · ')
                        : m.settings_views_noPermissions(),
                    actionLabel: m.settings_views_confirm(),
                    disabled: busy,
                    action: () =>
                      preview
                        ? manager.submit({
                            action: 'install',
                            repository: previewRepository,
                            manifest: $state.snapshot(preview),
                          })
                        : Promise.resolve(),
                  },
                ]
              : []),
          ],
        },
        ...$views.map((view) => ({
          id: `installed-${view.id}`,
          title: `${view.name} · ${view.version}`,
          description: view.repository,
          entries: [
            {
              kind: 'switch' as const,
              id: `auto-${view.id}`,
              label: m.settings_views_auto(),
              get: () => view.autoUpdate,
              disabled: busy,
              set: (enabled: boolean) =>
                manager.submit({ action: 'autoUpdate', id: view.id, enabled }),
            },
            {
              kind: 'action' as const,
              id: `update-${view.id}`,
              label: m.settings_views_update(),
              actionLabel: m.settings_views_update(),
              disabled: busy,
              action: () => manager.submit({ action: 'update', id: view.id }),
            },
            {
              kind: 'action' as const,
              id: `rollback-${view.id}`,
              label: m.settings_views_rollback(),
              actionLabel: m.settings_views_rollback(),
              disabled: busy || !view.canRollback,
              action: () => manager.submit({ action: 'rollback', id: view.id }),
            },
            {
              kind: 'action' as const,
              id: `remove-${view.id}`,
              label: m.settings_views_remove(),
              actionLabel: m.settings_views_remove(),
              danger: true,
              disabled: busy,
              action: () => manager.submit({ action: 'remove', id: view.id }),
            },
          ],
        })),
      ],
    }),
  );
</script>

<SettingsForm {schema} compact={false} />
