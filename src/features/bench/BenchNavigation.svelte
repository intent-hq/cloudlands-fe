<script lang="ts">
  import { openAndShowWorkspace } from '$lib/utils/show-workspace';
  import { tick, untrack } from 'svelte';
  import Fa from 'svelte-fa';
  import {
    faChevronRight,
    faLayerGroup,
    faBell,
    faClock,
    faThumbtack,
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
  import { createBenchOrder } from './bench-order';
  import WorkspaceStatusIcon from '$lib/components/workspace/WorkspaceStatusIcon.svelte';
  import {
    resolveWorkspaceStatusState,
    getWorkspaceStatusPresentation,
  } from '$lib/components/workspace/utils/workspace-status-presentation';
  import { safeLocalStorage } from '$lib/utils/safe-storage';
  import { togglePinWorkspace } from '$store/renderer/slices/sidebar-nav/sidebar-nav-slice';
  import type { RemoteRow } from './bench-remote';
  import BenchVoice from './BenchVoice.svelte';
  import { openConnectionRequested } from '$store/renderer/slices/connections/connections-slice';

  let {
    active,
    remote,
    workspaceId,
    view,
    onUnread,
    onInbox,
    onLater,
    inboxCount,
    onAssistant,
    onWorkspace,
  }: {
    active: boolean;
    remote: RemoteRow[];
    workspaceId: string;
    view: 'assistant' | 'unread' | 'workspace' | 'inbox' | 'later';
    onInbox: () => void;
    onLater: () => void;
    inboxCount: number;
    onUnread: () => void;
    onAssistant?: () => void;
    onWorkspace: () => void;
  } = $props();
  const id = untrack(() => workspaceId);
  const rows = selectBenchRows();
  let openError = $state('');
  export async function openRemote(connection: string, workspace: string, label: string) {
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
  const unread = $derived([...$rows, ...remote].filter((row) => row.waiting));
  const order = createBenchOrder();
  const ordered = $derived(
    order(
      [...$rows.map((row) => ({ ...row, connection: '', host: '' })), ...remote],
      active ? workspaceId : 'inactive:' + workspaceId,
    ),
  );
  const needle = $derived(query.trim().toLocaleLowerCase());
  const matches = $derived(
    ordered.filter(
      (row) =>
        !needle ||
        [row.title, row.host, row.repository, ...row.agents].some((name) =>
          name?.toLocaleLowerCase().includes(needle),
        ),
    ),
  );
  let grouped = $state(safeLocalStorage.getItem('bench.groupByRepo') === 'true');
  let collapsed = $state<string[]>(safeLocalStorage.getJSON<string[]>('bench.collapsed') ?? []);
  function toggleSection(key: string) {
    collapsed = collapsed.includes(key) ? collapsed.filter((k) => k !== key) : [...collapsed, key];
    safeLocalStorage.setJSON('bench.collapsed', collapsed);
  }
  const sections = $derived.by(() => {
    const groups = new Map<string, typeof matches>();
    groups.set('pinned', []);
    for (const row of matches) {
      const key = row.pinned ? 'pinned' : grouped ? 'repo:' + row.repository : 'all';
      const list = groups.get(key) ?? [];
      list.push(row);
      groups.set(key, list);
    }
    return Array.from(groups, ([key, rows]) => ({
      key,
      rows,
      label:
        key === 'pinned'
          ? m.layout_activeCard_pinned_header()
          : key === 'all'
            ? m.home_tab_workspaces()
            : key.slice(5) || m.layout_allCard_noRepository_label(),
    })).filter((group) => group.rows.length);
  });
</script>

<aside class="flex min-h-0 w-60 max-w-[38%] shrink-0 flex-col gap-2 px-2 pb-2">
  {#if hasCapability('windowChrome')}
    <div
      class="app-drag-region shrink-0"
      style:height="{getCounterScaledTitlebarHeight($zoom)}px"
      aria-hidden="true"
    ></div>
  {/if}
  <div
    bind:this={searchRow}
    class="flex items-center min-w-0"
    class:pt-3={!hasCapability('windowChrome')}
  >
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
      <Button variant="ghost" size="sm" class="flex-1 justify-start gap-2" onclick={openSearch}>
        <Fa icon={faMagnifyingGlass} size="sm" />{m.ui_shortcuts_search_label()}
      </Button>
      <Button
        size="icon-compact"
        variant={grouped ? 'secondary' : 'ghost'}
        aria-pressed={grouped}
        title={m.layout_workspaceTabGroup_groupByProject_label()}
        aria-label={m.layout_workspaceTabGroup_groupByProject_label()}
        onclick={() => {
          grouped = !grouped;
          safeLocalStorage.setItem('bench.groupByRepo', String(grouped));
        }}
      >
        <Fa icon={faLayerGroup} size="sm" />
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
      variant={view === 'inbox' ? 'secondary' : 'ghost'}
      size="sm"
      class="justify-start gap-2"
      aria-current={view === 'inbox' ? 'page' : undefined}
      onclick={onInbox}
    >
      <Fa icon={faBell} size="sm" />{m.bench_inbox()}
      {#if inboxCount}<span class="ml-auto tabular-nums">{inboxCount}</span>{/if}
    </Button>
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
    <Button
      variant={view === 'later' ? 'secondary' : 'ghost'}
      size="sm"
      class="justify-start gap-2"
      aria-current={view === 'later' ? 'page' : undefined}
      onclick={onLater}
    >
      <Fa icon={faClock} size="sm" />{m.bench_later()}
    </Button>
  </div>
  {#if openError}<p role="alert" class="text-destructive text-ui px-2">{openError}</p>{/if}
  <nav class="min-h-0 flex-1 overflow-y-auto" aria-label={m.home_tab_workspaces()}>
    {#each sections as section (section.key)}
      {@const expanded = Boolean(needle) || !collapsed.includes(section.key)}
      <Button
        variant="ghost"
        size="sm"
        class="mt-2 w-full justify-start gap-2 text-muted-foreground"
        aria-expanded={expanded}
        disabled={!!needle}
        onclick={() => toggleSection(section.key)}
      >
        <Fa icon={faChevronRight} size="xs" class={expanded ? 'rotate-90' : ''} />
        <span class="truncate">{section.label}</span>
        {#if !expanded && section.rows.some((row) => row.waiting)}<span
            class="ml-auto size-1.5 rounded-full bg-foreground"
          ></span>{/if}
      </Button>
      {#if expanded}
        {#each section.rows as row (JSON.stringify([row.connection, row.id]))}
          {@const status = resolveWorkspaceStatusState(row.status)}
          {@const selected = !row.connection && !assistant && row.id === id}
          <div class="group/row flex items-center relative">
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
              <span
                class="truncate flex-1 text-left"
                style:font-weight={row.waiting ? 700 : undefined}
                >{row.title || m.layout_workspaceTabStrip_untitled_label()}</span
              >
              <span
                class="inline-flex shrink-0"
                title={getWorkspaceStatusPresentation(status).label}
                ><WorkspaceStatusIcon {status} size={14} /></span
              >
            </Button>
            {#if !row.connection}
              {@const pinLabel = row.pinned
                ? m.workspace_card_unpin_ariaLabel()
                : m.workspace_card_pin_ariaLabel()}
              <Button
                variant="ghost"
                size="icon-compact"
                title={pinLabel}
                aria-label={pinLabel}
                class="absolute right-1 bg-sidebar opacity-0 pointer-events-none group-hover/row:pointer-events-auto group-hover/row:opacity-100 focus-visible:opacity-100"
                onclick={() => store.dispatch(togglePinWorkspace(row.id))}
              >
                <Fa icon={faThumbtack} size="xs" />
              </Button>
            {/if}
          </div>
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
    {#if active && onAssistant}
      <BenchVoice workspaceId={assistant ? '' : id} {onAssistant} />
    {/if}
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
