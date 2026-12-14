<script lang="ts">
  import {
    selectHostRole,
    selectPrincipalConnectionContext,
  } from '$store/renderer/slices/principal/principal-selectors';
  import AuggieSetupGate from './AuggieSetupGate.svelte';

  const connection = selectPrincipalConnectionContext();
  const role = selectHostRole();
</script>

<!-- Discovery requires host admission. Reset setup state when switching hosts. -->
{#if $connection && ($role === 'owner' || $role === 'member')}
  {#key $connection}
    <AuggieSetupGate />
  {/key}
{/if}
