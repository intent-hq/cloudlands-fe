<script lang="ts">
  import { uniqueByKey } from '$lib/utils/unique-by-key';
  import { ensureWorkspaceCatalogRequested } from '$store/renderer/slices/provider-catalog/provider-catalog-slice';
  import SidebarGroupHeader from './SidebarGroupHeader.svelte';
  import { Button } from '$lib/components/ui/button';
  /**
   * McpServersSection - Displays user-defined MCP servers with toggles
   *
   * Shows MCP servers from ~/.augment/settings.json and allows users
   * to enable/disable individual servers per workspace.
   */
  import { writable } from 'svelte/store';
  import type { McpServerConfig } from '$store/renderer/slices/mcp-settings/mcp-settings-types';
  import { getMcpServerKey } from '$lib/components/settings/mcp/types';

  import { toggleWorkspaceMcpServer } from '$store/renderer/slices/mcp-settings/mcp-settings-slice';
  import {
    selectMcpServers,
    selectMcpErrorMessages,
    selectWorkspaceDisabledMcpServerKeysByWorkspaceId,
  } from '$store/renderer/slices/mcp-settings/mcp-settings-selectors';
  import { slide } from '$lib/motion';
  import Switch from '$lib/components/ui/switch/switch.svelte';
  import { Tooltip } from '$lib/components/ui/tooltip';
  import {
    faExclamationTriangle,
    faGear,
    faPlug,
    faTerminal,
  } from '@fortawesome/free-solid-svg-icons';
  import Fa from 'svelte-fa';
  import { navigateToSettings } from '$lib/utils/workspace-navigation';
  import { store as appStore } from '$store/renderer/store';
  import { m } from '$shared/paraglide/messages.js';
  import { formatInteger } from '$lib/i18n/format';

  interface Props {
    workspaceId: string;
    class?: string;
  }

  let { workspaceId, class: className }: Props = $props();

  // svelte-ignore state_referenced_locally - intentional initial capture; the $effect below syncs later changes
  const workspaceIdStore = writable(workspaceId);
  $effect(() => {
    workspaceIdStore.set(workspaceId);
  });

  // ✅ At component init — these use getContext() internally
  const servers$ = selectMcpServers(workspaceIdStore);
  const disabledServerKeys$ = selectWorkspaceDisabledMcpServerKeysByWorkspaceId(workspaceIdStore);
  const serverErrors$ = selectMcpErrorMessages(workspaceIdStore);

  type McpServerRow = {
    server: McpServerConfig;
    enabled: boolean;
    error?: string;
  };

  const serverRows = $derived<McpServerRow[]>(
    $servers$.map((server) => ({
      server,
      enabled: !$disabledServerKeys$.includes(getMcpServerKey(server)),
      error: $serverErrors$[getMcpServerKey(server)],
    })),
  );
  const enabledServerCount = $derived(serverRows.filter((row) => row.enabled).length);

  // Collapse state
  let isExpanded = $state(false);

  // Track favicon load errors to show fallback
  let faviconErrors = $state<Record<string, boolean>>({});

  // Load servers + the daemon's per-workspace disabled state on workspace change
  let lastInitWorkspaceId: string | undefined;
  $effect(() => {
    if (workspaceId && workspaceId !== lastInitWorkspaceId) {
      lastInitWorkspaceId = workspaceId;
      appStore.dispatch(ensureWorkspaceCatalogRequested(workspaceId));
    }
  });

  /**
   * Extract the root domain (apex domain) from a hostname.
   * e.g., "api.ref.tools" -> "ref.tools", "mcp.render.com" -> "render.com"
   */
  function getRootDomain(hostname: string): string {
    const parts = hostname.split('.');
    // Handle cases like "localhost" or simple domains
    if (parts.length <= 2) return hostname;
    // Return last two parts (e.g., "ref.tools" from "api.ref.tools")
    return parts.slice(-2).join('.');
  }

  /**
   * Get favicon URL for a server.
   * Uses Google's favicon service with the root domain for better results.
   */
  function getFaviconUrl(server: McpServerConfig): string | null {
    if (!server.url) return null;

    try {
      const url = new URL(server.url);
      const rootDomain = getRootDomain(url.hostname);
      // Use Google's favicon service - it's reliable and handles most cases
      return `https://www.google.com/s2/favicons?domain=${rootDomain}&sz=32`;
    } catch {
      return null;
    }
  }

  // Get description for server type

  function handleToggle(serverKey: string, enabled: boolean) {
    appStore.dispatch(toggleWorkspaceMcpServer(workspaceId, serverKey, enabled));
  }

  function handleFaviconError(serverKey: string) {
    faviconErrors = { ...faviconErrors, [serverKey]: true };
  }
</script>

{#if serverRows.length > 0}
  <div class="mt-2 {className ?? ''}">
    <SidebarGroupHeader
      title={m.workspace_mcpServers_title()}
      meta={m.workspace_mcpServers_enabledCount_label({ count: formatInteger(enabledServerCount) })}
      expanded={isExpanded}
      onclick={() => (isExpanded = !isExpanded)}
    />

    {#if isExpanded}
      <div class="mt-0.5" transition:slide={{ axis: 'y', tier: 'moderate' }}>
        {#each uniqueByKey( 'McpServersSection.serverRows', serverRows, (row) => getMcpServerKey(row.server) ) as { server, enabled, error } (getMcpServerKey(server))}
          {@const serverKey = getMcpServerKey(server)}
          {@const isEnabled = enabled}
          {@const serverError = error}
          {@const faviconUrl = getFaviconUrl(server)}
          {@const showFallback = !faviconUrl || faviconErrors[serverKey]}
          <div
            class="flex h-8 min-w-0 items-center gap-2 px-2 rounded-md hover:bg-hover transition-colors group"
          >
            <!-- Server Icon - Favicon for HTTP/SSE, terminal icon for command -->
            <div
              class="size-3.5 rounded flex items-center justify-center shrink-0 {isEnabled
                ? ''
                : 'opacity-50'}"
            >
              {#if server.type === 'stdio' || showFallback}
                <Fa
                  icon={server.type === 'stdio' ? faTerminal : faPlug}
                  size="xs"
                  class="text-muted-foreground"
                />
              {:else if faviconUrl}
                <img
                  src={faviconUrl}
                  alt={m.workspace_mcpServers_serverIcon_alt({ name: server.name })}
                  class="size-3.5"
                  onerror={() => handleFaviconError(serverKey)}
                />
              {/if}
            </div>

            <!-- Server Name & Type -->
            <div class="flex-1 min-w-0">
              <div class="flex items-center gap-1.5">
                <span
                  class="type-caption font-normal truncate {isEnabled
                    ? 'text-foreground'
                    : 'text-subtle'}"
                >
                  {server.name}
                </span>
                {#if serverError && isEnabled}
                  <Tooltip content={serverError} side="right" delayDuration={200}>
                    <Fa icon={faExclamationTriangle} size="xs" class="text-danger shrink-0" />
                  </Tooltip>
                {/if}
              </div>
              <!-- {#if server.url}
                <Tooltip content={server.url} side="bottom" delayDuration={500}>
                  <p class="text-xs text-subtle truncate max-w-[180px]">
                    {server.url}
                  </p>
                </Tooltip>
              {:else if server.command}
                <Tooltip content={server.command} side="bottom" delayDuration={500}>
                  <p class="text-xs text-subtle truncate max-w-[180px]">
                    {server.command}
                  </p>
                </Tooltip>
              {/if} -->
            </div>

            <!-- Toggle Switch -->
            <Switch
              size="sm"
              checked={isEnabled}
              onCheckedChange={(checked) => handleToggle(serverKey, checked)}
              ariaLabel={`Toggle ${server.name} MCP server`}
            />
          </div>
        {/each}

        <!-- Manage Servers Button -->
        <Button
          variant="ghost"
          type="button"
          size="compact"
          class="h-8 w-full flex items-center justify-start gap-2 px-2 mt-0.5 type-caption font-normal text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
          onclick={() => navigateToSettings({ hash: 'mcp-servers' })}
        >
          <Fa icon={faGear} size={13} class="text-muted-foreground" />
          <span>{m.workspace_mcpServers_manageServers_label()}</span>
        </Button>
      </div>
    {/if}
  </div>
{/if}
