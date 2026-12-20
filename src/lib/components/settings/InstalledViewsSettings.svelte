<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { createViewManagement } from '$features/desktop-views/view-management.svelte';
  import { selectInstalledViews } from '$store/renderer/slices/machine-rail/machine-rail-selectors';
  import { SettingsForm, defineSettings } from '$lib/components/patterns/settings';
  import { m } from '$shared/paraglide/messages.js';
  import type { ViewPermission } from '$shared/installed-views';
  const labels: Record<ViewPermission, () => string> = {
    'workspaces.read': m.settings_views_read,
    'workspaces.open': m.settings_views_open,
    'workspaces.remote': m.settings_views_remote,
  };
  const manager = createViewManagement();
  const views = selectInstalledViews();
  let { repository }: { repository?: string } = $props();
  let repositoryUrl = $state('');
  onMount(() => {
    if (!repository) return;
    repositoryUrl = repository;
    void manager.submit({ action: 'preview', repository });
  });
  const { preview, previewRepository, busy, error } = $derived(manager);
  let selected: ViewPermission[] = $derived.by(() => {
    if (!preview) return [];
    // A rail refresh must not reset choices while the permission dialog is open.
    const id = preview.id;
    const existing = untrack(() => $views.find((view) => view.id === id));
    return preview.permissions.filter((p) =>
      existing?.permissions.includes(p) ? existing.grants?.includes(p) : p !== 'workspaces.remote',
    );
  });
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
            {
              kind: 'action',
              id: 'view-development',
              label: m.settings_views_development(),
              actionLabel: m.settings_views_chooseDirectory(),
              disabled: busy,
              action: () => manager.submit({ action: 'development' }),
            },
            ...(preview
              ? [
                  ...preview.permissions.map((permission) => ({
                    kind: 'switch' as const,
                    id: 'allow-' + permission,
                    label: labels[permission](),
                    get: () => selected.includes(permission),
                    disabled: busy,
                    set: (enable: boolean) => {
                      selected = enable
                        ? [...selected, permission]
                        : selected.filter((p) => p !== permission);
                    },
                  })),
                  {
                    kind: 'action' as const,
                    id: 'view-install',
                    label: `${preview.name} · ${preview.version}`,
                    description:
                      [
                        preview.shellApi && m.settings_views_fullBench(),
                        ...selected.map((p) => labels[p]()),
                      ]
                        .filter(Boolean)
                        .join(' · ') || m.settings_views_noPermissions(),
                    actionLabel: m.settings_views_confirm(),
                    disabled: busy,
                    action: () =>
                      preview
                        ? manager.submit({
                            action: 'install',
                            repository: previewRepository,
                            manifest: $state.snapshot(preview),
                            grants: [...selected],
                          })
                        : Promise.resolve(),
                  },
                ]
              : []),
          ],
        },
        ...$views.map((view) => ({
          id: `installed-${view.id}`,
          title: `${view.name} · ${view.version}${view.developmentRevision ? ' · ' + m.settings_views_development() : ''}`,
          description: view.repository,
          entries: [
            ...view.permissions.map((permission) => ({
              kind: 'switch' as const,
              id: 'grant-' + view.id + '-' + permission,
              label: labels[permission](),
              disabled: busy,
              get: () => view.grants?.includes(permission) ?? false,
              set: (enabled: boolean) =>
                manager.submit({
                  action: 'grant',
                  id: view.id,
                  repository: view.repository,
                  version: view.version,
                  permission,
                  enabled,
                }),
            })),
            ...(view.developmentRevision
              ? []
              : [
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
                ]),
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
