<script lang="ts">
  /**
   * Settings → Advanced → Apps (Labs): the app library of the daemon of this
   * window's machine (this computer or a remote machine). Apps that need
   * approval (an agent installed them) come first, with a pending badge and a
   * Review & Approve action that opens the install approval dialog; the
   * library never steals focus for them. Each row opens, reviews, removes the
   * approval of or uninstalls an app, and (M3) shows its audit log.
   * "Install app…" picks a package file or folder, and the library takes the
   * same by drag and drop; the checked package opens the install review. Main
   * owns the library and the app windows; this view only shows the slice and
   * dispatches requests.
   */
  import {
    SettingsFieldRow,
    SettingsForm,
    defineSettings,
    defineSettingsCustomControls,
  } from '$lib/components/patterns/settings';
  import { Button } from '$lib/components/patterns/settings/custom-controls';
  import { Badge } from '$lib/components/ui/badge';
  import { ActionBar, defineActions } from '$lib/components/patterns/action-menu';
  import { confirm } from '$lib/components/patterns/confirm';
  import { notify } from '$lib/components/patterns/notify';
  import { m } from '$shared/paraglide/messages.js';
  import {
    intentAppSecretState,
    isIntentAppOpenable,
    type IntentApp,
  } from '$shared/intent-apps/intent-apps-types';
  import { store as appStore } from '$store/renderer/store';
  import { selectIntentApps } from '$store/renderer/slices/intent-apps/intent-apps-selectors';
  import {
    intentAppAuditRequested,
    intentAppOpenRequested,
    intentAppPackageChosen,
    intentAppPackageDismissed,
    intentAppPackagePickRequested,
    intentAppRevokeRequested,
    intentAppUninstallRequested,
    intentAppsRefreshRequested,
  } from '$store/renderer/slices/intent-apps/intent-apps-slice';
  import IntentAppApproveDialog from './IntentAppApproveDialog.svelte';
  import IntentAppAuditDialog from './IntentAppAuditDialog.svelte';
  import { orderIntentApps, needsIntentAppApproval } from './intent-apps-order';
  import { onMount } from 'svelte';
  import { droppedPath } from './utils/dropped-path';

  const intentApps$ = selectIntentApps();
  const library = $derived($intentApps$.library);

  let reviewAppId = $state<string | null>(null);
  let dragging = $state(false);
  const apps = $derived(orderIntentApps(library.apps));
  const packageInstall = $derived($intentApps$.packageInstall);
  const installBusy = $derived($intentApps$.busy?.kind === 'install');
  const reviewApp = $derived(library.apps.find((app) => app.id === reviewAppId) ?? null);
  const revokeFailureApp = $derived(
    library.apps.find((app) => app.id === library.revokeFailure?.appId) ?? null,
  );
  const auditApp = $derived(
    library.apps.find((app) => app.id === $intentApps$.audit?.appId) ?? null,
  );

  onMount(() => {
    appStore.dispatch(intentAppsRefreshRequested());
  });

  // A failed row action reports once, as a toast; dialogs show their own failures.
  let reportedFailure: unknown = null;
  $effect(() => {
    const failure = $intentApps$.failure;
    if (!failure || failure === reportedFailure) return;
    reportedFailure = failure;
    // A failed check (no install review yet) or a row's Approve has no dialog to show it.
    const shownInDialog =
      (failure.kind === 'install' && packageInstall !== null) ||
      ((failure.kind === 'approve' || failure.kind === 'pick-folder') &&
        (reviewAppId !== null || packageInstall !== null));
    if (failure.kind !== 'lab' && !shownInDialog) {
      notify.error(m.settings_intentApps_actionFailed_error({ message: failure.error.message }));
    }
  });

  /** Where each granted secret of the app is kept ("Secret storage"); never a value. */
  function secretLines(app: IntentApp): string[] {
    return (app.secrets ?? []).map((secret) => {
      const state = intentAppSecretState(secret);
      if (state === 'saved') return m.intentApps_secret_saved_status({ name: secret.name });
      if (state === 'memory') return m.intentApps_secret_memory_status({ name: secret.name });
      return m.intentApps_secret_missing_status({ name: secret.name });
    });
  }

  function statusLabel(app: IntentApp): string {
    if (library.openAppIds.includes(app.id)) return m.settings_intentApps_status_open();
    if (isIntentAppOpenable(app)) return m.settings_intentApps_status_approved();
    if (app.approval.status === 'revoked') return m.settings_intentApps_status_revoked();
    return m.settings_intentApps_status_pending();
  }

  function actionsFor(app: IntentApp) {
    const openable = isIntentAppOpenable(app);
    const pending = needsIntentAppApproval(app);
    return defineActions([
      openable
        ? { kind: 'action', id: 'open', label: m.settings_intentApps_open_label() }
        : pending
          ? // Every approval goes through the review: the user sees what they grant.
            { kind: 'action', id: 'review', label: m.settings_intentApps_reviewApprove_label() }
          : { kind: 'action', id: 'review', label: m.settings_intentApps_review_label() },
      ...(openable
        ? [
            { kind: 'action' as const, id: 'review', label: m.settings_intentApps_review_label() },
            { kind: 'action' as const, id: 'revoke', label: m.settings_intentApps_revoke_label() },
          ]
        : []),
      ...(library.privileged
        ? [{ kind: 'action' as const, id: 'audit', label: m.settings_intentApps_audit_label() }]
        : []),
      {
        kind: 'action',
        id: 'uninstall',
        label: m.settings_intentApps_uninstall_label(),
        destructive: true,
      },
    ]);
  }

  async function runAction(app: IntentApp, id: string) {
    if (id === 'open') appStore.dispatch(intentAppOpenRequested(app.id));
    else if (id === 'audit') {
      appStore.dispatch(intentAppAuditRequested(app.id, null));
    } else if (id === 'review') reviewAppId = app.id;
    else if (id === 'revoke') appStore.dispatch(intentAppRevokeRequested(app.id));
    else if (id === 'uninstall') {
      const confirmed = await confirm({
        title: m.settings_intentApps_uninstallConfirm_title({ name: app.name }),
        description: m.settings_intentApps_uninstallConfirm_description(),
        confirmLabel: m.settings_intentApps_uninstall_label(),
        destructive: true,
      });
      if (confirmed) appStore.dispatch(intentAppUninstallRequested(app.id));
    }
  }

  /** The dropped file or folder: its path on this computer (Electron only). */
  function onDrop(event: DragEvent) {
    event.preventDefault();
    dragging = false;
    if (installBusy) return;
    const file = event.dataTransfer?.files?.[0];
    const path = file ? droppedPath(file) : '';
    if (path) appStore.dispatch(intentAppPackageChosen(path));
  }

  function onDragOver(event: DragEvent) {
    // One package at a time: no drop while a check or an install runs.
    if (installBusy || !event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    dragging = true;
  }

  function iconUrl(app: IntentApp): string | null {
    return $intentApps$.icons[`${app.id}@${app.bundleHash}`] ?? null;
  }

  const schema = $derived(
    defineSettings({
      sections: [
        {
          id: 'intent-apps',
          title: m.settings_section_intentApps(),
          description: m.settings_intentApps_description(),
          entries: [
            {
              kind: 'custom',
              id: 'intent-apps-library',
              label: m.settings_section_intentApps(),
              layout: 'full-width',
              class: 'py-0 first:pt-0 last:pb-0',
            },
          ],
        },
      ],
    }),
  );
</script>

{#snippet libraryControl()}
  <div
    class="min-w-0 space-y-1 rounded-(--radius-small) data-[dragging=true]:ring-2 data-[dragging=true]:ring-ring"
    data-intent-apps-library
    data-dragging={dragging}
    role="group"
    aria-label={m.settings_section_intentApps()}
    ondragover={library.packages ? onDragOver : undefined}
    ondragleave={() => (dragging = false)}
    ondrop={library.packages ? onDrop : undefined}
  >
    {#if !library.supported}
      <p class="type-body py-3 text-muted-foreground">
        {library.error
          ? m.settings_intentApps_loadFailed_error({ message: library.error })
          : m.settings_intentApps_unsupported()}
      </p>
    {:else}
      {#if library.error}
        <p class="type-body py-2 text-muted-foreground">
          {m.settings_intentApps_loadFailed_error({ message: library.error })}
        </p>
      {/if}
      {#if revokeFailureApp && library.revokeFailure}
        <p class="type-body py-2 text-danger" role="alert" data-intent-app-revoke-failed>
          {m.settings_intentApps_revokeFailed_error({
            name: revokeFailureApp.name,
            message: library.revokeFailure.message,
          })}
        </p>
      {/if}
      {#if library.apps.length === 0}
        <p class="type-body py-3 text-muted-foreground">{m.settings_intentApps_empty()}</p>
      {/if}
      {#each apps as app (app.id)}
        <SettingsFieldRow
          id={`intent-app-${app.id}`}
          label={app.name}
          description={[
            m.settings_intentApps_row_description({
              version: app.version,
              status: statusLabel(app),
            }),
            ...secretLines(app),
          ].join(' · ')}
          busy={$intentApps$.busy?.appId === app.id}
          class="py-2.5 first:pt-2.5 last:pb-2.5 [&>div:first-child]:items-center md:grid-cols-[minmax(0,1fr)_auto] md:items-center md:gap-4"
        >
          {#snippet leading()}
            <div
              class="flex size-8 items-center justify-center overflow-hidden rounded-(--radius-small) bg-muted/50 text-muted-foreground"
              data-intent-app-icon
            >
              {#if iconUrl(app)}
                <img src={iconUrl(app)} alt="" class="size-8 object-cover" />
              {:else}
                <span class="type-caption font-medium!" aria-hidden="true"
                  >{app.name.slice(0, 1).toUpperCase()}</span
                >
              {/if}
            </div>
          {/snippet}
          {#snippet control()}
            {#if needsIntentAppApproval(app)}
              <Badge variant="dot" color="amber" data-intent-app-pending-badge
                >{m.settings_intentApps_status_pending()}</Badge
              >
            {/if}
            <ActionBar
              actions={actionsFor(app)}
              visibleCount={1}
              destructiveInline={false}
              overflowLabel={m.settings_intentApps_actions_ariaLabel({ name: app.name })}
              onAction={(id) => void runAction(app, id)}
            />
          {/snippet}
        </SettingsFieldRow>
      {/each}
      <div class="flex items-center gap-3 py-3">
        {#if library.packages}
          <Button
            variant="secondary"
            size="sm"
            disabled={installBusy}
            onclick={() => appStore.dispatch(intentAppPackagePickRequested())}
          >
            {m.settings_intentApps_install_label()}
          </Button>
        {/if}
      </div>
    {/if}
  </div>
{/snippet}

<SettingsForm
  {schema}
  compact={false}
  custom={defineSettingsCustomControls({ 'intent-apps-library': libraryControl })}
/>

{#if packageInstall}
  <!-- A new bundle (the source changed before the install) is a new review. -->
  {#key packageInstall.preview.app.bundleHash}
    <IntentAppApproveDialog
      app={packageInstall.preview.app}
      install={{ replace: packageInstall.replace, installed: packageInstall.installed }}
      open={true}
      onClose={() =>
        appStore.dispatch(
          intentAppPackageDismissed(packageInstall.installed ? null : packageInstall.uploadId),
        )}
    />
  {/key}
{/if}
{#if auditApp}
  <IntentAppAuditDialog app={auditApp} />
{/if}
{#if reviewApp}
  <IntentAppApproveDialog
    app={reviewApp}
    open={true}
    onClose={() => {
      reviewAppId = null;
    }}
  />
{/if}
