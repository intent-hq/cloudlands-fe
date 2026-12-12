<script lang="ts">
  import { openAndShowWorkspace } from '$lib/utils/show-workspace';
  import { untrack } from 'svelte';
  import Fa from 'svelte-fa';
  import { faComment, faGlobe, faTerminal } from '@fortawesome/free-solid-svg-icons';
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import { hasCapability } from '$lib/utils/platform-capabilities';
  import { m } from '$shared/paraglide/messages.js';
  import { store } from '$store/renderer/store';
  import { selectHiddenSidebarTabIds } from '$store/renderer/slices/sidebar-nav/sidebar-nav-selectors';
  import {
    selectCanUseWorkspaceBrowser,
    selectIsWorkspaceCollaborator,
  } from '$store/renderer/slices/workspace/workspace-selectors';
  import { createPanelTerminalRequested } from '$store/renderer/slices/terminals/terminals-slice';
  import { openWorkspaceBrowser } from '$store/renderer/slices/workspace-navigation/workspace-navigation-slice';
  import { selectBenchRows } from './bench-selectors';

  let { workspaceId }: { workspaceId: string } = $props();
  const id = untrack(() => workspaceId);
  const rows = selectBenchRows();
  const hidden = selectHiddenSidebarTabIds();
  const browser = selectCanUseWorkspaceBrowser(id);
  const guest = selectIsWorkspaceCollaborator(id);
  let query = $state('');
  const matches = $derived(
    $rows.filter((row) => row.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())),
  );
</script>

<aside class="flex min-h-0 w-60 max-w-[38%] shrink-0 flex-col gap-2 px-2 py-3">
  <div class="flex items-center gap-1 pl-2">
    <span class="text-ui min-w-0 flex-1 truncate font-semibold">{'Intent Bench'}</span>
    {#if $browser && hasCapability('browserPanel') && !$hidden.includes('browser')}
      <Button
        variant="ghost"
        size="icon-compact"
        title={m.menu_new_browser()}
        aria-label={m.menu_new_browser()}
        onclick={() => store.dispatch(openWorkspaceBrowser(id, 'about:blank'))}
      >
        <Fa icon={faGlobe} size="sm" />
      </Button>
    {/if}
    {#if !$guest && !$hidden.includes('shell')}
      <Button
        variant="ghost"
        size="icon-compact"
        title={m.terminal_quakeOverlay_newTerminal_ariaLabel()}
        aria-label={m.terminal_quakeOverlay_newTerminal_ariaLabel()}
        onclick={() => store.dispatch(createPanelTerminalRequested(id))}
      >
        <Fa icon={faTerminal} size="sm" />
      </Button>
    {/if}
  </div>
  <Input
    bind:value={query}
    aria-label={m.layout_sidebarPanel_searchWorkspaces_ariaLabel()}
    placeholder={m.home_search_workspaces()}
  />
  <nav class="min-h-0 flex-1 overflow-y-auto" aria-label={m.home_tab_workspaces()}>
    {#each [true, false] as pinned}
      {@const section = matches.filter((row) => row.pinned === pinned)}
      {#if section.length}
        <h2 class="text-muted-foreground text-ui px-2 pt-3 pb-1 font-medium">
          {pinned ? m.layout_activeCard_pinned_header() : m.home_tab_workspaces()}
        </h2>
        {#each section as row (row.id)}
          <Button
            variant={row.id === id ? 'secondary' : 'ghost'}
            size="sm"
            class="w-full justify-start gap-2"
            title={row.title}
            aria-current={row.id === id ? 'page' : undefined}
            onclick={() => openAndShowWorkspace(row.id, { query: { bench: '1' } })}
          >
            <Fa icon={faComment} size="sm" />
            <span class="truncate" class:font-bold={row.unread}
              >{row.title || m.layout_workspaceTabStrip_untitled_label()}</span
            >
          </Button>
        {/each}
      {/if}
    {/each}
    {#if matches.length === 0}
      <p class="text-muted-foreground text-ui p-2">
        {query ? m.chat_contextPicker_noResults_label() : m.home_board_empty_column()}
      </p>
    {/if}
  </nav>
</aside>
