<script lang="ts">
  import ProviderSelector from '$lib/components/settings/ProviderSelector.svelte';
  import ConnectionsSettings from '$lib/components/settings/ConnectionsSettings.svelte';
  import McpServersSettings from '$lib/components/settings/McpServersSettings.svelte';
  import PluginsSettings from '$lib/components/settings/PluginsSettings.svelte';
  import { selectAgentPluginsSupported } from '$store/renderer/slices/principal/principal-selectors';
  import BackgroundAgentSettings from '$lib/components/settings/BackgroundAgentSettings.svelte';
  import DefaultAgentModelSettings from '$lib/components/settings/DefaultAgentModelSettings.svelte';
  import { highlightTarget } from '$lib/components/patterns/settings/highlight-target';
  import { SettingsDisclosure } from '$lib/components/patterns/settings';
  import { page } from '$app/state';
  import { m } from '$shared/paraglide/messages.js';
  import type { WorkspaceId } from '$shared/types/branded-ids';

  // Providers and Connections are administrator-owned daemon state (multiplayer
  // w3); the settings page withholds both panes from a collaborator-only client.
  interface Props {
    tab: 'providers' | 'connections';
    workspaceId?: WorkspaceId | null;
    /** Section anchor id to render alone (settings search); omitted renders the whole tab. */
    only?: string;
  }

  let { tab, workspaceId, only }: Props = $props();
  const shows = (id: string) => !only || only === id;
  const pluginsSupported$ = selectAgentPluginsSupported();
  // Per-action models (commit, PR) sit under Advanced; deep links and search open it.
  const QUICK_ACTION_TARGETS = new Set(['quick-actions', 'quickActions.defaultModel']);
  const targetsQuickActions = () =>
    Boolean(only) || QUICK_ACTION_TARGETS.has(page.url.hash.slice(1));
  let advancedOpen = $state(targetsQuickActions());
  // Reopen on each later deep link; a manual collapse stays until the target changes.
  $effect.pre(() => {
    if (targetsQuickActions()) advancedOpen = true;
  });
</script>

{#if tab === 'providers'}
  {#if shows('providers')}
    <div id="providers" data-highlight-id="providers" use:highlightTarget class="scroll-mt-20">
      <ProviderSelector />
    </div>
  {/if}
  {#if shows('utility-default-model')}
    <div
      id="utility-default-model"
      data-highlight-id="utility-default-model"
      use:highlightTarget
      class={only ? undefined : 'mt-10'}
    >
      <h2 class="type-title mb-3 text-foreground">
        {m.settings_section_defaults()}
      </h2>
      <div class="flex flex-col bg-card rounded-xl divide-y divide-border">
        <section data-slot="settings-section-body" class="px-6 py-4">
          <DefaultAgentModelSettings {workspaceId} />
        </section>
        <section data-slot="settings-section-body" class="px-6 py-2">
          <SettingsDisclosure
            label={m.settings_agentBehavior_advanced_label()}
            bind:open={advancedOpen}
            flush
            muted
          >
            <div class="-mr-2"><BackgroundAgentSettings /></div>
          </SettingsDisclosure>
        </section>
      </div>
    </div>
  {/if}
{:else}
  {#if shows('integrations')}
    <div
      id="integrations"
      data-highlight-id="integrations"
      use:highlightTarget
      class="scroll-mt-20"
    >
      <h2 class="type-title mb-3 text-foreground">
        {m.settings_tab_accounts()}
      </h2>
      <div class="flex flex-col bg-card rounded-xl divide-y divide-border">
        <section data-slot="settings-section-body" class="px-6 py-4">
          <ConnectionsSettings />
        </section>
      </div>
    </div>
  {/if}

  {#if shows('mcp-servers')}
    <div id="mcp-servers" data-highlight-id="mcp-servers" use:highlightTarget>
      <h2 class="type-title mb-3 text-foreground">
        {m.settings_section_mcpServers()}
      </h2>
      <McpServersSettings />
    </div>
  {/if}

  {#if $pluginsSupported$ && shows('plugins')}
    <div id="plugins" data-highlight-id="plugins" use:highlightTarget class="scroll-mt-20">
      <h2 class="type-title mb-3 text-foreground">
        {m.settings_section_plugins()}
      </h2>
      <PluginsSettings />
    </div>
  {/if}
{/if}
