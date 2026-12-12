<script lang="ts">
  import Fa from 'svelte-fa';
  import { faChevronDown, faCheck } from '@fortawesome/free-solid-svg-icons';
  import * as Menu from '$lib/components/ui/menu';
  import { Button } from '$lib/components/ui/button';
  import { formatConnectionLabel } from '$lib/components/layout/DaemonStatusIndicator.svelte';
  import { m } from '$shared/paraglide/messages.js';
  import {
    selectBackendConnections,
    selectCurrentConnectionId,
  } from '$store/renderer/slices/connections/connections-selectors';
  import { openConnectionRequested } from '$store/renderer/slices/connections/connections-slice';
  import { store } from '$store/renderer/store';

  const connections = selectBackendConnections();
  const current = selectCurrentConnectionId();
  const previews =
    import.meta.env.DEV && typeof window !== 'undefined'
      ? String(import.meta.env.VITE_BENCH_PREVIEWS ?? '')
          .split(',')
          .flatMap((entry) => {
            const [port, label] = entry.split(':');
            return label && /^\d+$/.test(port) && Number(port) > 0 && Number(port) <= 65535
              ? [{ id: port, label }]
              : [];
          })
      : [];
  const preview = previews.find((item) => item.id === import.meta.env.VITE_BENCH_PORT);
  const hosts = $derived(
    preview
      ? previews
      : $connections.map((conn) => ({
          id: conn.id,
          label: conn.isLocal
            ? m.layout_daemonStatus_localConnection_label()
            : formatConnectionLabel(conn),
        })),
  );
  const active = $derived(preview ?? hosts.find((item) => item.id === $current));
  let error = $state('');

  async function openHost(id: string, label: string) {
    error = '';
    if (preview) {
      const url = new URL('/?bench=1', window.location.href);
      if (url.port !== preview.id) url.hostname = 'daemon.localhost';
      url.port = id;
      window.open(url.href, '_blank', 'noopener');
      return;
    }
    try {
      const result = await store.dispatch(openConnectionRequested(id, undefined, undefined, true));
      if (result.status === 'secret-unavailable')
        error = m.hud_backendMenu_secretUnavailable_error({ label });
    } catch {
      error = m.hud_backendMenu_openFailed_error({ label });
    }
  }
</script>

{#if active && hosts.length > 1}
  <Menu.Root>
    <Menu.Trigger>
      {#snippet child({ props })}
        <Button {...props} variant="ghost" size="sm" class="w-full justify-start gap-2">
          <span class="truncate">{active.label}</span>
          <Fa icon={faChevronDown} size="xs" />
        </Button>
      {/snippet}
    </Menu.Trigger>
    <Menu.Content align="start" aria-label={m.layout_daemonStatus_connections_header()}>
      {#each hosts as host (host.id)}
        <Menu.Item disabled={host.id === active.id} onSelect={() => openHost(host.id, host.label)}>
          <span class="flex-1 truncate">{host.label}</span>
          {#if host.id === active.id}<Fa icon={faCheck} size="xs" />{/if}
        </Menu.Item>
      {/each}
    </Menu.Content>
  </Menu.Root>
  {#if error}<p class="text-destructive text-ui px-2" role="alert">{error}</p>{/if}
{/if}
