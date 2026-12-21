<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';

  export const preview = definePreview({
    id: 'cloud-account-settings',
    title: 'Settings → Intent account (hidden)',
    defaultState: 'signed-out',
    states: {
      'signed-out': { props: { state: 'signed-out' } },
      'signing-in': { props: { state: 'signing-in' } },
      'signed-in': { props: { state: 'signed-in' } },
      'signed-in-long': { props: { state: 'signed-in-long' } },
      'signed-in-tenants': { props: { state: 'signed-in-tenants' } },
      'signing-out': { props: { state: 'signing-out' } },
      'session-ended': { props: { state: 'session-ended' } },
      'email-in-use': { props: { state: 'email-in-use' } },
      'link-required': { props: { state: 'link-required' } },
      'account-disabled': { props: { state: 'account-disabled' } },
      'encryption-unavailable': { props: { state: 'encryption-unavailable' } },
      unavailable: { props: { state: 'unavailable' } },
    },
  });
</script>

<script lang="ts">
  import type {
    CloudAccountProblem,
    CloudAccountState,
    CloudAccountUser,
  } from '$shared/types/cloud-account';
  import CloudAccountSettings from './CloudAccountSettings.svelte';

  let { state = 'signed-out' }: { state?: string } = $props();

  const user: CloudAccountUser = {
    id: '01JFUSER',
    displayName: 'Ada Lovelace',
    avatarUrl: null,
    primaryEmail: 'ada@example.com',
    identities: [{ provider: 'github', login: 'ada', email: 'ada@example.com' }],
  };
  const longUser: CloudAccountUser = {
    ...user,
    displayName: 'Augusta Ada King, Countess of Lovelace and Analytical Engine Enthusiast',
    primaryEmail: 'augusta.ada.king.countess.of.lovelace@a-very-long-subdomain.example.co.uk',
  };

  const problems: Record<string, CloudAccountProblem> = {
    'session-ended': { kind: 'session-ended' },
    'email-in-use': { kind: 'email-in-use' },
    'link-required': { kind: 'link-required', existingProvider: 'github' },
    'account-disabled': { kind: 'account-disabled' },
    'encryption-unavailable': { kind: 'encryption-unavailable' },
    unavailable: { kind: 'unavailable' },
  };

  const tenants = $derived(
    state === 'signed-in-tenants'
      ? [
          { id: 'cloud:tacme', name: 'Acme', role: 'admin' as const, problem: null },
          { id: 'cloud:tlabs', name: 'Research lab', role: 'member' as const, problem: null },
          {
            id: 'cloud:tsusp',
            name: 'Old sandbox',
            role: 'member' as const,
            problem: 'unavailable' as const,
          },
        ]
      : [],
  );

  const account = $derived.by((): CloudAccountState => {
    if (state === 'signing-in') return { status: 'signing-in', provider: 'github' };
    if (state === 'signed-in' || state === 'signing-out' || state === 'signed-in-tenants') {
      return { status: 'signed-in', user };
    }
    if (state === 'signed-in-long') return { status: 'signed-in', user: longUser };
    return { status: 'signed-out', problem: problems[state] ?? null };
  });
</script>

<div class="max-w-2xl">
  <CloudAccountSettings
    {account}
    {tenants}
    signingOut={state === 'signing-out'}
    onSignIn={() => {}}
    onCancel={() => {}}
    onSignOut={() => {}}
  />
</div>
