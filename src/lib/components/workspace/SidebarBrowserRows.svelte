<script lang="ts">
  import { uniqueByKey } from '$lib/utils/unique-by-key';
  import { truncatedTitle } from '$lib/actions/observe-overflow';
  import AgentAvatar from '$features/agent/components/agent-avatar/AgentAvatar.svelte';
  import { ListView } from '$lib/components/patterns/collection';
  import { faXmark } from '$lib/icons/phosphor-icons';
  import Fa from 'svelte-fa';
  import { Button } from '$lib/components/ui/button';
  import { m } from '$shared/paraglide/messages.js';
  import type { SidebarBrowserEntry } from './sidebar-browser-tabs';

  interface Props {
    entries: SidebarBrowserEntry[];
    onOpenTab: (tabId: string, panelId: string) => void;
    onRestoreTab: (tabId: string) => void;
    onCloseTab?: (entry: SidebarBrowserEntry) => void;
  }

  let { entries, onOpenTab, onRestoreTab, onCloseTab }: Props = $props();
  const dedupedEntries = $derived(
    uniqueByKey('SidebarBrowserRows.entries', entries, (entry) => entry.tab.id),
  );
</script>

{#if dedupedEntries.length > 0}
  <ListView
    interaction="passive"
    items={dedupedEntries}
    getKey={(entry) => entry.tab.id}
    class="flex min-w-0 flex-col gap-px"
  >
    {#snippet row({ item: entry })}
      {@const title = entry.tab.title || m.layout_panelLayout_browser_fallback()}
      {@const agentLabel = entry.ownerAgentId
        ? m.browser_tabNotice_agentControl_label({ name: entry.ownerName ?? entry.ownerAgentId })
        : undefined}
      <div
        class="group/browser flex h-8 min-w-0 items-center gap-1 rounded-md px-2 hover:bg-muted focus-within:bg-muted data-[active=true]:bg-muted"
        data-sidebar-browser-row={entry.tab.id}
        data-active={(!entry.hidden && entry.active) || undefined}
      >
        {#if entry.hidden}
          <Button
            variant="plain"
            class="flex h-full min-w-0 flex-1 cursor-pointer items-center justify-start gap-2 px-0 py-0 text-left"
            onclick={() => onRestoreTab(entry.tab.id)}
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
          </Button>
        {:else}
          <Button
            variant="plain"
            class="flex h-full min-w-0 flex-1 cursor-pointer items-center justify-start gap-2 px-0 py-0 text-left"
            onclick={() => entry.panelId && onOpenTab(entry.tab.id, entry.panelId)}
            title={entry.tab.browserUrl || undefined}
            data-sidebar-browser-tab={entry.tab.id}
            data-active={entry.active || undefined}
          >
            <span class="flex size-3 shrink-0 items-center justify-center" aria-hidden="true">
              <span
                class="size-2 rounded-full {entry.active ? 'bg-success' : 'bg-muted-foreground/40'}"
              ></span>
            </span>
            <span class="min-w-0 flex-1">
              <span
                class="block truncate type-caption font-normal text-foreground"
                use:truncatedTitle={title}>{title}</span
              >
            </span>
          </Button>
        {/if}
        {#if entry.ownerAgentId || onCloseTab}
          <div class="relative flex size-6 shrink-0 items-center justify-center">
            {#if entry.ownerAgentId}
              <span
                class="flex items-center justify-center {entry.hidden
                  ? 'opacity-60'
                  : ''} {onCloseTab
                  ? 'group-hover/browser:opacity-0 group-focus-within/browser:opacity-0'
                  : ''}"
                title={agentLabel}
                aria-hidden="true"
                data-sidebar-browser-agent={entry.ownerAgentId}
              >
                <AgentAvatar
                  agentId={entry.ownerAgentId}
                  specialist={entry.ownerSpecialist ?? null}
                  variant="compact"
                />
              </span>
            {/if}
            {#if onCloseTab}
              <Button
                variant="ghost"
                size="icon-compact"
                iconOnly
                class="absolute inset-0 size-6 opacity-0 group-hover/browser:opacity-100 group-focus-within/browser:opacity-100 focus-visible:opacity-100"
                aria-label={m.chat_browserTabs_closeTab_ariaLabel({ title })}
                onclick={(event) => {
                  event.stopPropagation();
                  onCloseTab(entry);
                }}
                data-sidebar-browser-close-tab={entry.tab.id}
              >
                <Fa icon={faXmark} class="size-3" />
              </Button>
            {/if}
          </div>
        {/if}
      </div>
    {/snippet}
  </ListView>
{/if}
