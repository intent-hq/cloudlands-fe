<script lang="ts">
  import { openAndShowWorkspace } from '$lib/utils/show-workspace';
  import { tick, untrack } from 'svelte';
  import Fa from 'svelte-fa';
  import {
    faComment,
    faGlobe,
    faMagnifyingGlass,
    faTerminal,
    faWandMagicSparkles,
    faEnvelope,
    faTableColumns,
  } from '@fortawesome/free-solid-svg-icons';
  import { Button } from '$lib/components/ui/button';
  import IntentNavigationIcon from '$lib/icons/IntentNavigationIcon.svelte';
  import { navigateToSettings } from '$lib/utils/workspace-navigation';
  import { selectZoomFactor } from '$store/renderer/slices/user-preferences/user-preferences-selectors';
  import { getCounterScaledTitlebarHeight } from '$lib/components/layout/titlebar-geometry';
  import { Input } from '$lib/components/ui/input';
  import { hasCapability } from '$lib/utils/platform-capabilities';
  import { m } from '$shared/paraglide/messages.js';
  import { store } from '$store/renderer/store';
  import { getPanelKeyboardShortcuts } from '$features/layout/panel-keyboard-shortcuts.svelte';
  import { selectPanelIds } from '$store/renderer/slices/panel-layout/panel-layout-selectors';
  import { selectHiddenSidebarTabIds } from '$store/renderer/slices/sidebar-nav/sidebar-nav-selectors';
  import {
    selectCanUseWorkspaceBrowser,
    selectIsWorkspaceCollaborator,
  } from '$store/renderer/slices/workspace/workspace-selectors';
  import { createPanelTerminalRequested } from '$store/renderer/slices/terminals/terminals-slice';
  import { openWorkspaceBrowser } from '$store/renderer/slices/workspace-navigation/workspace-navigation-slice';
  import { selectBenchRows } from './bench-selectors';
  import { compareBenchRows } from './bench-order';
  import { remoteBenchRows } from './bench-remote';
  import {
    selectBackendConnections,
    selectCurrentConnectionId,
  } from '$store/renderer/slices/connections/connections-selectors';
  import { openConnectionRequested } from '$store/renderer/slices/connections/connections-slice';

  let {
    workspaceId,
    view,
    onUnread,
    onAssistant,
    onWorkspace,
  }: {
    workspaceId: string;
    view: 'assistant' | 'unread' | 'workspace';
    onUnread: () => void;
    onAssistant?: () => void;
    onWorkspace: () => void;
  } = $props();
  const id = untrack(() => workspaceId);
  const rows = selectBenchRows();
  const remote = remoteBenchRows(selectBackendConnections(), selectCurrentConnectionId());
  let openError = $state('');
  async function openRemote(connection: string, workspace: string, label: string) {
    openError = '';
    try {
      const result = await store.dispatch(
        openConnectionRequested(connection, undefined, undefined, workspace),
      );
      if (result.status !== 'opened') openError = m.hud_backendMenu_openFailed_error({ label });
    } catch {
      openError = m.hud_backendMenu_openFailed_error({ label });
    }
  }
  const zoom = selectZoomFactor();
  const panels = selectPanelIds(id);
  const hidden = selectHiddenSidebarTabIds();
  const browser = selectCanUseWorkspaceBrowser(id);
  const guest = selectIsWorkspaceCollaborator(id);
  let query = $state('');
  let searching = $state(false);
  let searchInput = $state<HTMLInputElement>();
  let searchRow: HTMLDivElement;

  async function openSearch() {
    searching = true;
    await tick();
    searchInput?.focus();
  }

  async function handleSearchKey(event: KeyboardEvent) {
    if (event.key !== 'Escape' || event.isComposing) return;
    event.stopPropagation();
    event.preventDefault();
    query = '';
    searching = false;
    await tick();
    searchRow?.querySelector('button')?.focus();
  }
  const assistant = $derived(view !== 'workspace');
  const unread = $derived($rows.flatMap((row) => row.unread));
  const matches = $derived(
    [...$rows.map((row) => ({ ...row, connection: '', host: '' })), ...$remote]
      .sort(compareBenchRows)
      .filter((row) => row.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())),
  );
</script>

<aside class="flex min-h-0 w-60 max-w-[38%] shrink-0 flex-col gap-2 px-2 pb-2">
  {#if hasCapability('windowChrome')}
    <div
      class="app-drag-region shrink-0"
      style:height="{getCounterScaledTitlebarHeight($zoom)}px"
      aria-hidden="true"
    ></div>
  {/if}
  <div bind:this={searchRow} class="min-w-0" class:pt-3={!hasCapability('windowChrome')}>
    {#if searching}
      <Input
        type="search"
        bind:ref={searchInput}
        bind:value={query}
        aria-label={m.layout_sidebarPanel_searchWorkspaces_ariaLabel()}
        placeholder={m.home_search_workspaces()}
        onkeydown={handleSearchKey}
        onblur={() => {
          if (!query.trim()) {
            query = '';
            searching = false;
          }
        }}
      />
    {:else}
      <Button variant="ghost" size="sm" class="w-full justify-start gap-2" onclick={openSearch}>
        <Fa icon={faMagnifyingGlass} size="sm" />{m.ui_shortcuts_search_label()}
      </Button>
    {/if}
  </div>
  {#snippet tools()}
    {#if !assistant && $panels.length > 1}
      <Button
        variant="ghost"
        size="icon-compact"
        aria-label={m.layout_panelLayout_ariaLabel()}
        title={m.layout_panelLayout_ariaLabel()}
        onclick={() => getPanelKeyboardShortcuts(id)?.executeAction('zoom-toggle')}
      >
        <Fa icon={faTableColumns} size="sm" />
      </Button>
    {/if}
    {#if !assistant && $browser && hasCapability('browserPanel') && !$hidden.includes('browser')}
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
    {#if !assistant && !$guest && !$hidden.includes('shell')}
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
  {/snippet}
  <div class="flex flex-col gap-0.5">
    {#if onAssistant}
      <Button
        variant={view === 'assistant' ? 'secondary' : 'ghost'}
        size="sm"
        class="justify-start gap-2"
        aria-current={view === 'assistant' ? 'page' : undefined}
        onclick={onAssistant}
      >
        <Fa icon={faWandMagicSparkles} size="sm" />{m.home_assistant()}
      </Button>
    {/if}
    <Button
      variant={view === 'unread' ? 'secondary' : 'ghost'}
      size="sm"
      class="justify-start gap-2"
      aria-current={view === 'unread' ? 'page' : undefined}
      onclick={onUnread}
    >
      <Fa icon={faEnvelope} size="sm" />{m.home_filter_unread()}
      {#if unread.length}<span class="ml-auto tabular-nums">{unread.length}</span>{/if}
    </Button>
  </div>
  {#if openError}<p role="alert" class="text-destructive text-ui px-2">{openError}</p>{/if}
  <nav class="min-h-0 flex-1 overflow-y-auto" aria-label={m.home_tab_workspaces()}>
    {#each [true, false] as pinned}
      {@const section = matches.filter((row) => row.pinned === pinned)}
      {#if section.length}
        <h2 class="text-muted-foreground text-ui px-2 pt-3 pb-1 font-medium">
          {pinned ? m.layout_activeCard_pinned_header() : m.home_tab_workspaces()}
        </h2>
        {#each section as row (JSON.stringify([row.connection, row.id]))}
          {@const selected = !row.connection && !assistant && row.id === id}
          <Button
            variant={selected ? 'secondary' : 'ghost'}
            size="sm"
            class="w-full justify-start gap-2"
            title={row.host ? row.title + ' · ' + row.host : row.title}
            data-host={row.host || undefined}
            aria-current={selected ? 'page' : undefined}
            onclick={() => {
              if (row.connection) return void openRemote(row.connection, row.id, row.host);
              openError = '';
              onWorkspace();
              if (row.id !== id) void openAndShowWorkspace(row.id, { query: { bench: '1' } });
            }}
          >
            <Fa icon={faComment} size="sm" />
            <span class="truncate" style:font-weight={row.waiting ? 700 : undefined}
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
  <footer class="flex shrink-0 flex-wrap items-center gap-1">
    {@render tools()}
    <Button
      variant="ghost"
      size="icon-compact"
      aria-label={m.layout_sidebarNav_settings_label()}
      title={m.layout_sidebarNav_settings_label()}
      onclick={() => void navigateToSettings()}
    >
      <IntentNavigationIcon name="settings" size={16} />
    </Button>
  </footer>
</aside>
