<script lang="ts">
  import WebSocketApiSettings from '$lib/components/settings/WebSocketApiSettings.svelte';
  import PushNotificationSettings from '$lib/components/settings/PushNotificationSettings.svelte';
  import { selectCurrentConnectionId } from '$store/renderer/slices/connections/connections-selectors';
  import { selectHostAdministrationDenied } from '$store/renderer/slices/principal/principal-selectors';
  import { LOCAL_CONNECTION_ID } from '$shared/types/connections';
  import PersonalDevices from '$features/devices/PersonalDevices.svelte';

  let { initialAdvancedOpen = false }: { initialAdvancedOpen?: boolean } = $props();
  const connectionId$ = selectCurrentConnectionId();
  const denied$ = selectHostAdministrationDenied();
</script>

{#key $connectionId$}
  <div class="space-y-6">
    {#if $denied$}
      <PersonalDevices />
    {:else}
      <WebSocketApiSettings
        mobileOnly={$connectionId$ !== LOCAL_CONNECTION_ID}
        {initialAdvancedOpen}
      >
        {#snippet beforeAdvanced()}
          <PushNotificationSettings />
        {/snippet}
      </WebSocketApiSettings>
    {/if}
  </div>
{/key}
