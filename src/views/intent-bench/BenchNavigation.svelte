<script lang="ts">
  import { muteStorageKey, readPersonal, savePersonal } from './bench-personal';
  import {
    WorkspaceRepoLauncher,
    conversationPanelId,
  } from '$features/desktop-views/sdk/workspace';
  import {
    IntentNavigationIcon,
    WorkspaceStatusIcon,
    getWorkspaceStatusPresentation,
    resolveWorkspaceStatusState,
  } from '$features/desktop-views/sdk/icons';
  import { createListInteraction } from './bench-list-interaction.svelte';
  import { benchLabelItems } from './bench-labels';
  import {
    createBenchLabelDrag,
    BENCH_SIDEBAR_DEFAULT_WIDTH,
    BENCH_SIDEBAR_MAX_WIDTH,
    BENCH_SIDEBAR_MIN_WIDTH,
    benchCollapsedPreference,
    benchGroupByRepoPreference,
    benchSidebarWidthPreference,
    clampBenchSidebarWidth,
    toggleBenchPreference,
    benchActivity,
    benchMembershipKey,
    setBenchSections,
    type BenchSectionsState,
    initialBenchSectionsState,
    createBenchOrder,
    createBenchListGuard,
  } from '$features/desktop-views/sdk/preferences';
  import {
    selectOnboardingActive,
    selectPrincipalSnapshot,
    selectCurrentConnectionId,
    selectZoomFactor,
    store,
    selectPanelIds,
    selectHiddenSidebarTabIds,
    selectCanUseWorkspaceBrowser,
    selectIsWorkspaceCollaborator,
    createPanelTerminalRequested,
    openWorkspaceBrowser,
    togglePinWorkspace,
    collectCustomWorkspaceLabels,
    isPinnedWorkspaceLabel,
    openConnectionRequested,
    selectDaemonHealth,
    selectCurrentConnection,
  } from '$features/desktop-views/sdk/state';
  import {
    ActionMenu,
    notify,
    Button,
    getCounterScaledTitlebarHeight,
    Input,
    getPanelKeyboardShortcuts,
  } from '$features/desktop-views/sdk/ui';

  import { getContext, tick, untrack } from 'svelte';
  import Fa from 'svelte-fa';
  import {
    faEllipsis,
    faChevronRight,
    faLayerGroup,
    faBell,
    faBellSlash,
    faThumbtack,
    faGlobe,
    faMagnifyingGlass,
    faTerminal,
    faWandMagicSparkles,
    faTableColumns,
  } from '@fortawesome/free-solid-svg-icons';
  import { navigateToSettings } from '$features/desktop-views/sdk/navigation';
  import { hasCapability, formatConnectionLabel } from '$features/desktop-views/sdk/platform';
  import { m } from '$shared/paraglide/messages.js';
  import { selectBenchRows } from './bench-selectors';
  import type { RemoteRow } from './bench-remote';
  import BenchVoice from './BenchVoice.svelte';

  const health = selectDaemonHealth();
  const currentHost = selectCurrentConnection();
  const currentLabel = $derived(
    $currentHost && !$currentHost.isLocal ? formatConnectionLabel($currentHost) : '',
  );
  let {
    active,
    remote,
    unavailable,
    reconnect,
    workspaceId,
    view,
    onInbox,
    inboxCount,
    onAssistant,
    onWorkspace,
    onWorkspaceAction,
    onRemoteStart,
  }: {
    active: boolean;
    remote: RemoteRow[];
    unavailable: string[];
    reconnect: () => void;
    workspaceId: string;
    view: 'loading' | 'assistant' | 'workspace' | 'inbox';
    onInbox: () => void;
    inboxCount: number;
    onAssistant?: () => void;
    onWorkspaceAction: (connection: string, id: string, action: string, title?: string) => void;
    onRemoteStart: () => () => void;
    onWorkspace: (id: string, agent?: string) => void;
  } = $props();
  const id = untrack(() => workspaceId);
  const onboarding = selectOnboardingActive();
  const rows = selectBenchRows();
  let openError = $state('');
  export async function openRemote(connection: string, workspace: string, label: string) {
    openError = '';
    const finish = onRemoteStart();
    try {
      const result = await store.dispatch(
        openConnectionRequested(connection, undefined, undefined, workspace),
      );
      if (result.status !== 'opened') openError = m.hud_backendMenu_openFailed_error({ label });
    } catch {
      openError = m.hud_backendMenu_openFailed_error({ label });
    } finally {
      finish();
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
  let workspaceList: HTMLElement;
  function clearSearch() {
    query = '';
    searching = false;
  }

  $effect(() => {
    if (!active) clearSearch();
  });

  async function openSearch() {
    searching = true;
    await tick();
    searchInput?.focus();
  }

  async function handleSearchKey(event: KeyboardEvent) {
    if (
      !searching ||
      event.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    )
      return;
    if (event.key !== 'Escape') {
      if (!needle || !['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) return;
      const input = event.currentTarget === searchInput;
      if (event.key === 'Enter' && !input) return;
      event.stopPropagation();
      event.preventDefault();
      const buttons = Array.from(
        workspaceList.querySelectorAll<HTMLButtonElement>('button[data-bench-workspace]'),
      );
      if (event.key === 'Enter') {
        buttons[0]?.click();
        return;
      }
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const index = input
        ? step === 1
          ? 0
          : buttons.length - 1
        : buttons.indexOf(event.currentTarget as HTMLButtonElement) + step;
      (buttons[index] ?? searchInput)?.focus();
      return;
    }
    event.stopPropagation();
    event.preventDefault();
    clearSearch();
    await tick();
    searchRow?.querySelector('button')?.focus();
  }
  const assistant = $derived(view !== 'workspace');
  const personal = store.createSelector((state) => state.benchSections)();
  const connectionId = selectCurrentConnectionId();
  const order = createBenchOrder();
  const principal = selectPrincipalSnapshot();
  const storageKey = $derived($principal ? 'bench.sections:' + $principal.principal.id : null);
  const ordered = $derived(
    order(
      [...$rows.map((row) => ({ ...row, connection: '', host: currentLabel })), ...remote].map(
        (row) => {
          return {
            ...row,
            ...benchActivity(
              $personal,
              benchMembershipKey(row.connection || $connectionId, row.id),
              !!storageKey &&
                row.waiting &&
                !(!row.connection && view === 'workspace' && row.id === workspaceId),
            ),
          };
        },
      ),
      active ? workspaceId : 'inactive:' + workspaceId,
    ),
  );
  const needle = $derived(query.trim().toLocaleLowerCase());
  let beforeSearch: { top: number; key?: string; offset: number } | undefined;
  $effect.pre(() => {
    const filtering = Boolean(needle);
    if (!active || !workspaceList) return;
    if (filtering && !beforeSearch) {
      const top = workspaceList.getBoundingClientRect().top;
      const row = Array.from(
        workspaceList.querySelectorAll<HTMLButtonElement>('button[data-bench-workspace]'),
      ).find((button) => button.getBoundingClientRect().bottom > top);
      beforeSearch = {
        top: workspaceList.scrollTop,
        key: row?.dataset.benchWorkspace,
        offset: row ? row.getBoundingClientRect().top - top : 0,
      };
    } else if (!filtering && beforeSearch) {
      const previous = beforeSearch;
      beforeSearch = undefined;
      void tick().then(() => {
        if (!active || !workspaceList?.isConnected || needle) return;
        const anchor =
          previous.key &&
          workspaceList.querySelector<HTMLButtonElement>(
            `button[data-bench-workspace="${CSS.escape(previous.key)}"]`,
          );
        workspaceList.scrollTop = anchor
          ? workspaceList.scrollTop +
            anchor.getBoundingClientRect().top -
            workspaceList.getBoundingClientRect().top -
            previous.offset
          : previous.top;
      });
    }
  });
  const localSearchName = $derived(!currentLabel ? m.bench_local() : '');
  $effect.pre(() => {
    const key = storageKey;
    function load() {
      store.dispatch(setBenchSections(readPersonal(key) ?? initialBenchSectionsState));
    }
    load();
    const sync = (event: StorageEvent) => {
      if (event.key === key || event.key === muteStorageKey) load();
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  });
  function saveSections(value: BenchSectionsState) {
    if (storageKey) savePersonal(storageKey, $personal, value);
    store.dispatch(setBenchSections(value));
  }
  function changeSections(next: BenchSectionsState) {
    const previous = $personal;
    const key = storageKey;
    saveSections(next);
    notify.undoable(m.bench_section_changed(), {
      undoLabel: m.bench_section_undo(),
      onUndo: () => {
        if (key === storageKey && $personal === next) saveSections(previous);
      },
    });
  }
  function handleRowAction(connection: string, workspace: string, section: string) {
    const key = benchMembershipKey(connection || $connectionId, workspace);
    if (section === 'follow' || section === 'mute') {
      const field = section === 'follow' ? 'following' : 'muted';
      changeSections(toggleBenchPreference($personal, field, [key]));
      return;
    }
    onWorkspaceAction(connection, workspace, section);
  }
  let grouped = $state(benchGroupByRepoPreference.read() ?? false);
  let collapsed = $state<string[]>(benchCollapsedPreference.read() ?? []);
  $effect(() => benchGroupByRepoPreference.subscribe((next) => (grouped = next ?? false)));
  $effect(() => benchCollapsedPreference.subscribe((next) => (collapsed = next ?? [])));
  function toggleSection(key: string) {
    collapsed = collapsed.includes(key) ? collapsed.filter((k) => k !== key) : [...collapsed, key];
    benchCollapsedPreference.write(collapsed);
  }
  const interaction = createListInteraction();
  const { holdList } = interaction;
  const drag = createBenchLabelDrag((row, label) =>
    onWorkspaceAction(row.connection, row.id, label === null ? 'label-clear' : 'label:' + label),
  );
  const { labelDrop, groups } = drag;
  const { groupDrop } = groups;
  const guard = $derived.by(() => {
    void grouped;
    return createBenchListGuard();
  });
  const visibleRows = $derived(
    guard(ordered, drag.active || (active && !needle && interaction.active)),
  );
  const labels = $derived(collectCustomWorkspaceLabels(visibleRows.map((row) => row.label)));
  const sections = $derived.by(() => {
    type Result = (typeof ordered)[number] & { matchAgent?: { id: string; name: string } };
    const groups = new Map<string, Result[]>();
    const labelDisplayNames = new Map<string, string>();
    groups.set('pinned', []);

    for (const label of labels) {
      const key = 'label:' + label.trim().toLocaleLowerCase();
      labelDisplayNames.set(key, label);
      groups.set(key, []);
    }
    for (const row of visibleRows) {
      const daemonLabel = row.label && !isPinnedWorkspaceLabel(row.label) ? row.label.trim() : '';
      let matchAgent: Result['matchAgent'];
      if (needle) {
        const matches = (name?: string | null) => name?.toLocaleLowerCase().includes(needle);
        const workspaceMatch = [
          row.title,
          row.host,
          row.repository,
          daemonLabel,

          ...(row.connection ? [] : [localSearchName, $currentHost?.hostname, $currentHost?.label]),
        ].some(matches);
        if (!workspaceMatch) {
          if (!row.agents.some(matches)) continue;
          if ('directAgents' in row) {
            const agents = row.directAgents.filter((agent) => matches(agent.name));
            if (agents.length === 1) matchAgent = agents[0];
          }
        }
      }
      const key = row.pinned
        ? 'pinned'
        : daemonLabel
          ? 'label:' + daemonLabel.toLocaleLowerCase()
          : grouped
            ? 'repo:' + row.repository
            : 'all';
      const list = groups.get(key) ?? [];
      list.push(matchAgent ? { ...row, matchAgent } : row);
      groups.set(key, list);
    }
    return drag.groups
      .orderedKeys([...groups.keys()])
      .map((key) => ({
        key,
        rows: groups.get(key)!,
        label: key.startsWith('label:')
          ? (labelDisplayNames.get(key) ?? key.slice(6))
          : key === 'pinned'
            ? m.layout_activeCard_pinned_header()
            : key === 'all'
              ? m.home_tab_workspaces()
              : key.slice(5) || m.layout_allCard_noRepository_label(),
      }))
      .filter((group) => group.rows.length);
  });

  let sidebarElement: HTMLElement;
  let sidebarWidth = $state(benchSidebarWidthPreference.read() ?? BENCH_SIDEBAR_DEFAULT_WIDTH);
  let resizing = $state(false);
  let stopResize: (() => void) | undefined;

  $effect(() =>
    benchSidebarWidthPreference.subscribe((stored) => {
      if (!resizing) sidebarWidth = stored ?? BENCH_SIDEBAR_DEFAULT_WIDTH;
    }),
  );

  $effect(() => () => stopResize?.());

  function commitSidebarWidth(width: number) {
    const next = clampBenchSidebarWidth(
      width,
      typeof window !== 'undefined' ? window.innerWidth : undefined,
    );
    sidebarWidth = next;
    benchSidebarWidthPreference.write(next);
  }

  function startSidebarResize(event: PointerEvent) {
    if (event.button !== 0) return;
    event.preventDefault();
    stopResize?.();
    const startX = event.clientX;
    const startWidth = sidebarElement?.getBoundingClientRect().width || sidebarWidth;
    const handle = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    try {
      handle?.setPointerCapture(event.pointerId);
    } catch {
      // Ignore if pointer capture is unavailable.
    }
    resizing = true;
    const previousCursor = document.body.style.cursor;
    const previousUserSelect = document.body.style.userSelect;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMove = (moveEvent: PointerEvent) => {
      sidebarWidth = clampBenchSidebarWidth(
        startWidth + (moveEvent.clientX - startX),
        window.innerWidth,
      );
    };

    const finish = (commit: boolean) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousUserSelect;
      resizing = false;
      stopResize = undefined;
      try {
        if (handle?.hasPointerCapture(event.pointerId)) {
          handle.releasePointerCapture(event.pointerId);
        }
      } catch {
        // Ignore if pointer capture was already released.
      }
      if (commit) benchSidebarWidthPreference.write(sidebarWidth);
    };

    const onUp = () => finish(true);
    const onCancel = () => finish(false);

    stopResize = () => finish(false);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  }

  function handleSidebarResizeKeydown(event: KeyboardEvent) {
    const step = event.shiftKey ? 48 : 16;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      commitSidebarWidth(sidebarWidth - step);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      commitSidebarWidth(sidebarWidth + step);
    } else if (event.key === 'Home') {
      event.preventDefault();
      commitSidebarWidth(BENCH_SIDEBAR_MIN_WIDTH);
    } else if (event.key === 'End') {
      event.preventDefault();
      commitSidebarWidth(BENCH_SIDEBAR_MAX_WIDTH);
    } else if (event.key === 'Enter' || event.key === '0') {
      event.preventDefault();
      commitSidebarWidth(BENCH_SIDEBAR_DEFAULT_WIDTH);
    }
  }

  const registerFooter = getContext<
    ((bounds: () => { height: number; width: number }) => () => void) | undefined
  >('bench-footer-bounds');
  let footerWidth = $state(0);
  let footerHeight = $state(0);
  $effect(() => {
    // Include the sidebar bottom padding and the workspace frame below it.
    if (active) return registerFooter?.(() => ({ height: footerHeight + 16, width: footerWidth }));
  });
</script>

<aside
  bind:this={sidebarElement}
  class="relative flex min-h-0 max-w-[50%] shrink-0 flex-col gap-2 px-2 pb-2"
  style:width="{sidebarWidth}px"
>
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
          benchGroupByRepoPreference.write(grouped);
        }}
      >
        <Fa icon={faLayerGroup} size="sm" />
      </Button>
      {#if active && !$onboarding}
        <WorkspaceRepoLauncher />
      {/if}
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
        onclick={() =>
          store.dispatch(openWorkspaceBrowser(id, 'about:blank', conversationPanelId(id)))}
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
        onclick={() => {
          const source = conversationPanelId(id);
          store.dispatch(
            source
              ? createPanelTerminalRequested(id, source, 'adjacent')
              : createPanelTerminalRequested(id),
          );
        }}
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
  </div>
  {#if openError}<p role="alert" class="text-destructive text-ui px-2">{openError}</p>{/if}
  {#if $health === 'down'}
    <p role="status" class="px-2 text-ui text-muted-foreground">
      {currentLabel || m.bench_local()} · {m.devConsole_disconnected_label()}
    </p>
  {/if}
  {#if unavailable.length}
    <Button
      variant="ghost"
      size="sm"
      class="min-w-0 justify-start"
      title={unavailable.join(', ')}
      onclick={reconnect}
    >
      <span class="truncate">{unavailable.join(', ')}</span> · {m.devConsole_disconnected_label()}
    </Button>
  {/if}
  <nav
    use:groupDrop={sections.map((section) => section.key)}
    bind:this={workspaceList}
    onpointermove={holdList}
    onpointerdown={holdList}
    onfocusin={holdList}
    onkeydown={holdList}
    onwheel={holdList}
    class="min-h-0 flex-1 overflow-x-hidden overflow-y-auto"
    aria-label={m.home_tab_workspaces()}
  >
    {#each sections as section (section.key)}
      {@const expanded = Boolean(needle) || !collapsed.includes(section.key)}
      {@const activeRow = section.rows.find(
        (row) => !row.connection && view === 'workspace' && row.id === workspaceId,
      )}
      {@const hasHiddenUnread =
        !expanded && section.rows.some((row) => row !== activeRow && row.waiting)}
      <div
        class="relative rounded-md"
        data-bench-group={section.key}
        use:labelDrop={section}
        class:bg-accent={drag.target === section.key}
      >
        <Button
          variant="ghost"
          size="sm"
          class="mt-2 min-w-0 w-full justify-start gap-2 text-muted-foreground"
          aria-expanded={expanded}
          draggable={!needle && section.key !== 'pinned'}
          ondragstart={(event) => groups.startGroup(event, section.key)}
          onkeydown={(event) => {
            if (!needle)
              groups.keydown(
                event,
                section.key,
                sections.map((s) => s.key),
              );
          }}
          ondragend={drag.end}
          disabled={!!needle}
          onclick={() => toggleSection(section.key)}
        >
          <Fa icon={faChevronRight} size="xs" class={expanded ? 'rotate-90' : ''} />
          <span class="truncate {hasHiddenUnread ? 'font-bold text-foreground' : ''}">
            {section.label}
          </span>
          {#if hasHiddenUnread}<span class="ml-auto size-1.5 rounded-full bg-foreground"
            ></span>{/if}
        </Button>
      </div>
      {#if expanded || activeRow}
        {#each expanded ? section.rows : [activeRow!] as row (JSON.stringify( [row.connection, row.id] ))}
          {@const status = resolveWorkspaceStatusState(row.status, row.waiting)}
          {@const selected = row === activeRow}
          {@const membership = benchMembershipKey(row.connection || $connectionId, row.id)}
          <div
            use:labelDrop={section}
            class:bg-accent={drag.target === section.key}
            class="rounded-md group/row relative flex items-center [&>:first-child]:min-w-0 [&>:first-child]:flex-1"
          >
            <Button
              draggable={true}
              ondragstart={(event) => drag.start(event, row, section.key)}
              ondragend={drag.end}
              variant={selected ? 'secondary' : 'ghost'}
              size="sm"
              class="w-full min-w-0 justify-start gap-2"
              title={row.host ? row.title + ' · ' + row.host : row.title}
              data-host={row.connection ? row.host : undefined}
              data-bench-workspace={membership}
              onkeydown={handleSearchKey}
              aria-current={selected ? 'page' : undefined}
              onclick={() => {
                if (row.connection) return void openRemote(row.connection, row.id, row.host);
                openError = '';
                if (row.id === workspaceId) clearSearch();
                onWorkspace(row.id, row.matchAgent?.id);
              }}
            >
              <span
                class="truncate flex-1 text-left"
                style:font-weight={row.waiting ? 700 : undefined}
                >{row.title || m.layout_workspaceTabStrip_untitled_label()}</span
              >
              {#if row.matchAgent}
                <span
                  class="max-w-[40%] truncate text-xs text-muted-foreground"
                  title={row.matchAgent.name}>{row.matchAgent.name}</span
                >
              {/if}
              {#if row.muted}
                <span title={m.bench_mute()} class="text-muted-foreground"
                  ><Fa icon={faBellSlash} size="xs" /></span
                >
              {/if}
              {#if row.host}
                <span class="max-w-[38%] truncate text-xs text-muted-foreground">{row.host}</span>
              {/if}
              <span
                class="inline-flex shrink-0"
                title={getWorkspaceStatusPresentation(status).label}
                ><WorkspaceStatusIcon {status} size={14} /></span
              >
            </Button>
            <div
              class="absolute right-0 flex items-center rounded-md bg-sidebar opacity-0 pointer-events-none group-hover/row:pointer-events-auto group-hover/row:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100"
            >
              {#if storageKey}
                <ActionMenu
                  ariaLabel={m.home_workspaceLabel_menu_label()}
                  actions={[
                    {
                      id: 'rename',
                      kind: 'action',
                      label: m.chat_toolClassifier_rename_label(),
                    },
                    {
                      id: 'follow',
                      kind: 'checkbox',
                      label: m.bench_follow(),
                      checked: !!$personal.following?.[membership],
                    },
                    {
                      id: 'mute',
                      kind: 'checkbox',
                      label: m.bench_mute(),
                      checked: row.muted,
                    },
                    ...benchLabelItems(labels, row.label).map((item) =>
                      'checked' in item
                        ? { ...item, kind: 'checkbox' as const }
                        : { ...item, kind: 'action' as const },
                    ),
                  ]}
                  onAction={(action) => {
                    if (action === 'rename')
                      onWorkspaceAction(row.connection, row.id, action, row.title);
                    else handleRowAction(row.connection, row.id, action);
                  }}
                >
                  {#snippet trigger({ props })}
                    <Button
                      {...props}
                      variant="ghost"
                      size="icon-compact"
                      aria-label={m.home_workspaceLabel_menu_label()}
                      ><Fa icon={faEllipsis} size="sm" /></Button
                    >
                  {/snippet}
                </ActionMenu>
              {/if}
              {#if !row.connection}
                {@const pinLabel = row.pinned
                  ? m.workspace_card_unpin_ariaLabel()
                  : m.workspace_card_pin_ariaLabel()}
                <Button
                  variant="ghost"
                  size="icon-compact"
                  title={pinLabel}
                  aria-label={pinLabel}
                  onclick={() => store.dispatch(togglePinWorkspace(row.id))}
                >
                  <Fa icon={faThumbtack} size="xs" />
                </Button>
              {/if}
            </div>
          </div>
        {/each}
      {/if}
    {/each}
    {#if groups.active}
      <div class="relative h-10" data-bench-group data-group-end></div>
    {/if}
    {#if !sections.some((section) => section.rows.length)}
      <p class="text-muted-foreground text-ui p-2">
        {query ? m.chat_contextPicker_noResults_label() : m.home_board_empty_column()}
      </p>
    {/if}
  </nav>
  <footer
    bind:clientWidth={footerWidth}
    bind:clientHeight={footerHeight}
    class="flex shrink-0 flex-wrap items-center gap-1"
  >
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
  <Button
    variant="ghost"
    type="button"
    class="app-resize-handle bench-sidebar-resize-handle absolute top-0 -right-2 z-30 h-full w-4"
    data-resize-axis="x"
    data-resizing={resizing}
    aria-label={m.layout_resizable_resizePanel_ariaLabel()}
    tooltip={m.layout_resizable_dragToResize_tooltip()}
    onpointerdown={startSidebarResize}
    ondblclick={() => commitSidebarWidth(BENCH_SIDEBAR_DEFAULT_WIDTH)}
    onkeydown={handleSidebarResizeKeydown}
  ></Button>
</aside>

<style>
  [data-bench-group][data-insert]::after {
    content: '';
    position: absolute;
    inset-inline: 8px;
    height: 2px;
    border-radius: 2px;
    background: var(--ring);
    pointer-events: none;
    top: 3px;
  }
  [data-bench-group][data-insert='after']::after {
    top: auto;
    bottom: 0;
  }

  :global(.bench-sidebar-resize-handle[data-resize-axis='x']) {
    clip-path: inset(0 0 0 8px);
  }

  :global(.bench-sidebar-resize-handle.app-resize-handle[data-resize-axis='x'])::before {
    left: calc(50% + 1px);
  }
</style>
