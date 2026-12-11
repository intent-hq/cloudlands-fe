<script lang="ts">
  import { uniqueByKey } from '$lib/utils/unique-by-key';
  import { truncatedTitle } from '$lib/actions/observe-overflow';
  import { faRobot, faWindowRestore } from '$lib/icons/phosphor-icons';
  import Fa from 'svelte-fa';
  import { Button } from '$lib/components/ui/button';
  import { m } from '$shared/paraglide/messages.js';
  import type { SidebarBrowserEntry } from './sidebar-browser-tabs';

  interface Props {
    entries: SidebarBrowserEntry[];
    onOpenTab: (tabId: string, panelId: string) => void;
    onRestoreTab: (tabId: string) => void;
  }

  let { entries, onOpenTab, onRestoreTab }: Props = $props();
</script>

<div class="flex min-w-0 flex-col">
  {#each uniqueByKey('SidebarBrowserRows.entries', entries, (entry) => entry.tab.id) as entry (entry.tab.id)}
    {@const title = entry.tab.title || m.layout_panelLayout_browser_fallback()}
    {@const agentLabel = entry.ownerAgentId
      ? m.browser_tabNotice_agentControl_label({ name: entry.ownerName ?? entry.ownerAgentId })
      : undefined}
    {#if entry.hidden}
      <Button
        variant="plain"
        class="group/hidden flex h-8 w-full cursor-pointer items-center justify-start gap-2 rounded-md px-2 py-0 text-left hover:bg-muted focus-visible:bg-muted"
        onclick={() => onRestoreTab(entry.tab.id)}
        tooltip={m.browser_panel_restoreTab_tooltip()}
        aria-label={m.browser_panel_restoreTab_ariaLabel({ title })}
        title={entry.tab.browserUrl || undefined}
        data-sidebar-browser-hidden-tab={entry.tab.id}
      >
        <span class="flex size-3 shrink-0 items-center justify-center" aria-hidden="true">
          <span class="size-2 rounded-full bg-muted-foreground/20"></span>
        </span>
        <span class="min-w-0 flex-1 opacity-60">
          <span
            class="block truncate type-caption font-normal text-muted-foreground"
            use:truncatedTitle={title}>{title}</span
          >
        </span>
        <span class="relative flex size-4 shrink-0 items-center justify-center">
          {#if entry.ownerAgentId}
            <span
              class="flex items-center justify-center text-muted-foreground opacity-60 group-hover/hidden:opacity-0 group-focus-visible/hidden:opacity-0"
              title={agentLabel}
              aria-hidden="true"
              data-sidebar-browser-agent={entry.ownerAgentId}
            >
              <Fa icon={faRobot} class="size-3" />
            </span>
          {/if}
          <span
            class="pointer-events-none absolute inset-0 flex items-center justify-center text-muted-foreground opacity-0 group-hover/hidden:opacity-100 group-focus-visible/hidden:opacity-100"
            aria-hidden="true"
          >
            <Fa icon={faWindowRestore} size="xs" />
          </span>
        </span>
      </Button>
    {:else}
      <Button
        variant="plain"
        class="flex h-8 w-full cursor-pointer items-center justify-start gap-2 rounded-md px-2 py-0 text-left hover:bg-muted focus-visible:bg-muted data-[active=true]:bg-muted"
        onclick={() => entry.panelId && onOpenTab(entry.tab.id, entry.panelId)}
        title={entry.tab.browserUrl || undefined}
        data-sidebar-browser-tab={entry.tab.id}
        data-active={entry.active || undefined}
      >
        <span class="flex size-3 shrink-0 items-center justify-center" aria-hidden="true">
          <span class="size-2 rounded-full {entry.active ? 'bg-success' : 'bg-muted-foreground/40'}"
          ></span>
        </span>
        <span class="min-w-0 flex-1">
          <span
            class="block truncate type-caption font-normal text-foreground"
            use:truncatedTitle={title}>{title}</span
          >
        </span>
        {#if entry.ownerAgentId}
          <span
            class="flex size-4 shrink-0 items-center justify-center text-muted-foreground"
            title={agentLabel}
            aria-hidden="true"
            data-sidebar-browser-agent={entry.ownerAgentId}
          >
            <Fa icon={faRobot} class="size-3" />
          </span>
        {/if}
      </Button>
    {/if}
  {/each}
</div>
