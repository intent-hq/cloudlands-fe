<!--
  Settings → Advanced → Intent account (hidden: the `cloud-accounts` feature
  code). Presentational; the settings page connects it to the cloud-account
  slice. Main runs the browser sign-in and holds every token.
-->
<script lang="ts">
  import { defineSettings, SettingsForm } from '$lib/components/patterns/settings';
  import { Button, IntentMarkLoader } from '$lib/components/patterns/settings/custom-controls';
  import { m } from '$shared/paraglide/messages.js';
  import type {
    CloudAccountProblem,
    CloudAccountProvider,
    CloudAccountState,
  } from '$shared/types/cloud-account';

  interface Props {
    account: CloudAccountState;
    signingOut: boolean;
    onSignIn: (provider: CloudAccountProvider) => void;
    onCancel: () => void;
    onSignOut: () => void;
  }

  let { account, signingOut, onSignIn, onCancel, onSignOut }: Props = $props();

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
