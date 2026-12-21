<!--
  Settings → Advanced → Intent account (hidden: the `cloud-accounts` feature
  code). Presentational; the settings page connects it to the cloud-account
  slice. Main runs the browser sign-in and holds every token.
-->
<script lang="ts">
  import { defineSettings, SettingsForm } from '$lib/components/patterns/settings';
  import { ListView } from '$lib/components/patterns/collection';
  import { Button, IntentMarkLoader } from '$lib/components/patterns/settings/custom-controls';
  import { m } from '$shared/paraglide/messages.js';
  import type {
    CloudAccountProblem,
    CloudAccountProvider,
    CloudAccountState,
    CloudTenantProblem,
    CloudTenantRole,
  } from '$shared/types/cloud-account';

  /** One cloud host of the account, as the connections list carries it. */
  interface CloudTenantRow {
    id: string;
    name: string;
    role: CloudTenantRole;
    problem: CloudTenantProblem | null;
  }

  interface Props {
    account: CloudAccountState;
    /** The account's cloud hosts (shown while signed in, and while signed out with a cached list). */
    tenants?: CloudTenantRow[];
    signingOut: boolean;
    onSignIn: (provider: CloudAccountProvider) => void;
    onCancel: () => void;
    onSignOut: () => void;
  }

  let { account, tenants = [], signingOut, onSignIn, onCancel, onSignOut }: Props = $props();

  function tenantState(row: CloudTenantRow): string {
    const name = row.name;
    if (row.problem === 'signed-out') return m.machineRail_item_cloudSignedOut_label({ name });
    if (row.problem === 'access-removed') {
      return m.machineRail_item_cloudAccessRemoved_label({ name });
    }
    if (row.problem === 'unavailable') return m.machineRail_item_cloudUnavailable_label({ name });
    return name;
  }

  const PROVIDER_NAMES: Record<CloudAccountProvider, string> = {
    github: 'GitHub', // i18n-ignore (brand name)
    google: 'Google', // i18n-ignore (brand name)
  };

  function problemText(problem: CloudAccountProblem): string {
    switch (problem.kind) {
      case 'session-ended':
        return m.cloudAccount_problem_sessionEnded_error();
      case 'account-disabled':
        return m.cloudAccount_problem_accountDisabled_error();
      case 'link-required':
        return problem.existingProvider
          ? m.cloudAccount_problem_linkRequired_error({
              provider: PROVIDER_NAMES[problem.existingProvider],
            })
          : m.cloudAccount_problem_linkRequiredUnknown_error();
      case 'email-in-use':
        return m.cloudAccount_problem_emailInUse_error();
      case 'encryption-unavailable':
        return m.cloudAccount_problem_encryptionUnavailable_error();
      case 'callback-refused':
        return m.cloudAccount_problem_callbackRefused_error();
      case 'timed-out':
        return m.cloudAccount_problem_timedOut_error();
      case 'unavailable':
        return m.cloudAccount_problem_unavailable_error();
    }
  }

  const schema = $derived(
    defineSettings({
      sections: [
        {
          id: 'cloud-account',
          title: m.cloudAccount_settings_title(),
          description: m.cloudAccount_settings_description(),
          entries: [
            {
              id: 'cloud-account-body',
              kind: 'custom',
              layout: 'full-width',
              label: m.cloudAccount_settings_title(),
            },
          ],
        },
      ],
    }),
  );
</script>

{#snippet body()}
  <div class="flex flex-col gap-3" data-testid="cloud-account" data-status={account.status}>
    {#if account.status === 'signed-in'}
      <div class="flex items-center justify-between gap-4">
        <div class="min-w-0">
          <p class="type-body truncate text-foreground" data-testid="cloud-account-user">
            {m.cloudAccount_signedIn_label({ name: account.user.displayName })}
          </p>
          {#if account.user.primaryEmail}
            <p class="type-caption truncate text-muted-foreground">
              {account.user.primaryEmail}
            </p>
          {/if}
        </div>
        <Button variant="secondary" size="sm" disabled={signingOut} onclick={onSignOut}>
          {#if signingOut}<IntentMarkLoader size={14} />{/if}
          {m.cloudAccount_signOut_label()}
        </Button>
      </div>
      <div class="flex flex-col gap-1" data-testid="cloud-account-tenants">
        <p class="type-label text-foreground">{m.cloudAccount_tenants_title()}</p>
        {#if tenants.length === 0}
          <p class="type-caption text-muted-foreground">{m.cloudAccount_tenants_empty()}</p>
        {:else}
          <ListView
            items={tenants}
            getKey={(row) => row.id}
            getText={(row) => row.name}
            interaction="passive"
            ariaLabel={m.cloudAccount_tenants_title()}
          >
            {#snippet row({ item })}
              <div
                class="flex min-h-7 items-center justify-between gap-3"
                data-testid="cloud-account-tenant"
                data-tenant-id={item.id}
                data-problem={item.problem ?? undefined}
              >
                <span
                  class={item.problem
                    ? 'type-body min-w-0 truncate text-muted-foreground'
                    : 'type-body min-w-0 truncate text-foreground'}
                >
                  {tenantState(item)}
                </span>
                <span class="type-caption shrink-0 text-muted-foreground">
                  {item.role === 'admin'
                    ? m.cloudAccount_tenant_admin_label()
                    : m.cloudAccount_tenant_member_label()}
                </span>
              </div>
            {/snippet}
          </ListView>
          <p class="type-caption text-muted-foreground">{m.cloudAccount_tenants_hint()}</p>
        {/if}
      </div>
    {:else if account.status === 'signing-in'}
      <div class="flex items-center justify-between gap-4">
        <p class="type-body flex items-center gap-2 text-muted-foreground">
          <IntentMarkLoader size={14} />
          {m.cloudAccount_signingIn_message({ provider: PROVIDER_NAMES[account.provider] })}
        </p>
        <Button variant="secondary" size="sm" onclick={onCancel}>
          {m.cloudAccount_cancel_label()}
        </Button>
      </div>
    {:else}
      {#if account.problem}
        <p class="type-body text-danger" role="alert" data-testid="cloud-account-problem">
          {problemText(account.problem)}
        </p>
      {/if}
      <div class="flex flex-wrap gap-2">
        <Button variant="secondary" size="sm" onclick={() => onSignIn('github')}>
          {m.cloudAccount_signIn_label({ provider: PROVIDER_NAMES.github })}
        </Button>
        <Button variant="secondary" size="sm" onclick={() => onSignIn('google')}>
          {m.cloudAccount_signIn_label({ provider: PROVIDER_NAMES.google })}
        </Button>
      </div>
    {/if}
  </div>
{/snippet}

<SettingsForm {schema} custom={{ 'cloud-account-body': body }} />
