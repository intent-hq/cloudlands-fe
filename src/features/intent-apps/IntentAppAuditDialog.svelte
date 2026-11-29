<script lang="ts">
  /**
   * The audit log of one app (`app.audit.list`, newest first;
   * `docs/protocol/methods/apps.md` → "Audit log"): each M3 call, prompt
   * answer, path grant, secret provide or forget, approval and revoke. The
   * daemon keeps 30 days and at most 10000 rows per app. Rows never hold a
   * secret value. This view only shows the slice; the saga reads the pages.
   */
  import { ContentDialog } from '$lib/components/patterns/confirm';
  import { Button } from '$lib/components/patterns/settings/custom-controls';
  import { Badge } from '$lib/components/ui/badge';
  import { ListView } from '$lib/components/patterns/collection';
  import { m } from '$shared/paraglide/messages.js';
  import type { IntentApp, IntentAppAuditEntry } from '$shared/intent-apps/intent-apps-types';
  import { store as appStore } from '$store/renderer/store';
  import { selectIntentApps } from '$store/renderer/slices/intent-apps/intent-apps-selectors';
  import {
    intentAppAuditClosed,
    intentAppAuditRequested,
  } from '$store/renderer/slices/intent-apps/intent-apps-slice';

  let { app }: { app: IntentApp } = $props();

  const intentApps$ = selectIntentApps();
  const audit = $derived($intentApps$.audit?.appId === app.id ? $intentApps$.audit : null);

  const outcomeLabel: Record<IntentAppAuditEntry['outcome'], () => string> = {
    ok: () => m.settings_intentApps_auditDialog_outcome_ok(),
    denied: () => m.settings_intentApps_auditDialog_outcome_denied(),
    error: () => m.settings_intentApps_auditDialog_outcome_error(),
  };
  const outcomeColor = { ok: 'green', denied: 'amber', error: 'red' } as const;

  const timeFormat = new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'medium',
  });
  function formatTime(at: string): string {
    const date = new Date(at);
    return Number.isNaN(date.getTime()) ? at : timeFormat.format(date);
  }
</script>

<ContentDialog
  open={true}
  size="lg"
  title={m.settings_intentApps_auditDialog_title({ name: app.name })}
  onClose={() => appStore.dispatch(intentAppAuditClosed())}
>
  <div class="space-y-1" data-intent-app-audit>
    {#if audit?.error}
      <p class="type-caption text-danger" role="alert">
        {m.settings_intentApps_auditDialog_failed_error({ message: audit.error.message })}
      </p>
    {/if}
    <ListView
      items={audit?.entries ?? []}
      getKey={(entry) => entry.id}
      getText={(entry) => entry.summary}
      status={audit?.loading && (audit?.entries.length ?? 0) === 0 ? 'loading' : 'ready'}
      virtualize={false}
      ariaLabel={m.settings_intentApps_auditDialog_title({ name: app.name })}
    >
      {#snippet row({ item: entry })}
        <div class="flex items-start gap-3 py-2" data-intent-app-audit-entry={entry.id}>
          <Badge variant="dot" color={outcomeColor[entry.outcome] ?? 'gray'}
            >{outcomeLabel[entry.outcome]?.() ?? entry.outcome}</Badge
          >
          <div class="min-w-0 flex-1">
            <p class="type-code break-all">{entry.summary}</p>
            <p class="type-caption text-muted-foreground">
              {m.settings_intentApps_auditDialog_row_meta({
                time: formatTime(entry.at),
                action: entry.action,
              })}
              {#if entry.code}
                · {m.settings_intentApps_auditDialog_code({ code: entry.code })}
              {/if}
            </p>
          </div>
        </div>
      {/snippet}
      {#snippet empty()}
        <p class="type-body py-3 text-muted-foreground">
          {m.settings_intentApps_auditDialog_empty()}
        </p>
      {/snippet}
    </ListView>
    {#if audit?.nextCursor}
      <div class="pt-2">
        <Button
          variant="secondary"
          size="sm"
          disabled={audit.loading}
          onclick={() => appStore.dispatch(intentAppAuditRequested(app.id, audit.nextCursor))}
          >{m.settings_intentApps_auditDialog_loadMore_label()}</Button
        >
      </div>
    {/if}
  </div>
</ContentDialog>
