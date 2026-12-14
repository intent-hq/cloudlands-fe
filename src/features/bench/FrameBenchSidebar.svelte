<script lang="ts">
  import { createListInteraction } from './bench-list-interaction.svelte';
  import { benchLabelItems } from './bench-labels';
  import { createBenchLabelDrag } from './bench-label-drag.svelte';
  import { onMount, tick } from 'svelte';
  import Fa from 'svelte-fa';
  import {
    faBell,
    faBellSlash,
    faChevronDown,
    faChevronRight,
    faClock,
    faEllipsis,
    faGlobe,
    faLayerGroup,
    faMagnifyingGlass,
    faMicrophone,
    faPlus,
    faTableColumns,
    faTerminal,
    faThumbtack,
    faWandMagicSparkles,
  } from '@fortawesome/free-solid-svg-icons';
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import IntentNavigationIcon from '$lib/icons/IntentNavigationIcon.svelte';
  import WorkspaceStatusIcon from '$lib/components/workspace/WorkspaceStatusIcon.svelte';
  import {
    getWorkspaceStatusPresentation,
    resolveWorkspaceStatusState,
  } from '$lib/components/workspace/utils/workspace-status-presentation';
  import { WINDOW_TITLEBAR_HEIGHT_PX } from '$lib/components/layout/titlebar-geometry';
  import { safeLocalStorage } from '$lib/utils/safe-storage';
  import { m } from '$shared/paraglide/messages.js';
  import {
    BENCH_SIDEBAR_DEFAULT_WIDTH,
    BENCH_SIDEBAR_MAX_WIDTH,
    BENCH_SIDEBAR_MIN_WIDTH,
    clampBenchSidebarWidth,
    type FrameBenchAction,
    type FrameBenchSnapshot,
  } from '$shared/types/bench';
  import {
    collectCustomWorkspaceLabels,
    isPinnedWorkspaceLabel,
  } from '$store/renderer/slices/sidebar-nav/workspace-labels';
  import {
    benchActivity,
    benchMembershipKey,
    initialBenchSectionsState,
    type BenchSectionsState,
  } from './bench-sections-slice';
  import {
    benchCollapsedPreference,
    benchGroupByRepoPreference,
    benchSidebarWidthPreference,
    expireWorkspaceSnoozes,
  } from './bench-preferences';
  import { createBenchListGuard, createBenchOrder } from './bench-order';

  let {
    snapshot,
    onAction,
  }: {
    snapshot: FrameBenchSnapshot;
    onAction: (action: FrameBenchAction) => void;
  } = $props();

  let query = $state('');
  let searching = $state(false);
  let searchInput = $state<HTMLInputElement>();
  let searchRow: HTMLDivElement;
  let workspaceList: HTMLElement;
  let sidebarElement: HTMLElement;

  let grouped = $state(benchGroupByRepoPreference.read() ?? false);
  let collapsed = $state<string[]>(benchCollapsedPreference.read() ?? []);
  let personal = $state<BenchSectionsState>(initialBenchSectionsState);
  let sidebarWidth = $state(benchSidebarWidthPreference.read() ?? BENCH_SIDEBAR_DEFAULT_WIDTH);
  let resizing = $state(false);
  let stopResize: (() => void) | undefined;

  const storageKey = $derived(
    snapshot.principalId ? 'bench.sections:' + snapshot.principalId : null,
  );

  onMount(() => {
    const saved = benchSidebarWidthPreference.read();
    if (saved && saved !== snapshot.sidebarWidth) {
      sidebarWidth = saved;
      onAction({ type: 'setSidebarWidth', width: saved });
    }
    const offWidth = benchSidebarWidthPreference.subscribe((next) => {
      if (!resizing) {
        const resolved = next ?? BENCH_SIDEBAR_DEFAULT_WIDTH;
        sidebarWidth = resolved;
        onAction({ type: 'setSidebarWidth', width: resolved });
      }
    });
    const offGrouped = benchGroupByRepoPreference.subscribe((next) => {
      grouped = next ?? false;
    });
    const offCollapsed = benchCollapsedPreference.subscribe((next) => {
      collapsed = next ?? [];
    });
    return () => {
      offWidth();
      offGrouped();
      offCollapsed();
      stopResize?.();
    };
  });

  $effect(() => {
    if (!resizing && snapshot.sidebarWidth > 0) {
      sidebarWidth = snapshot.sidebarWidth;
    }
  });

  $effect(() => {
    const key = storageKey;
    function load() {
      const saved = key ? safeLocalStorage.getJSON<BenchSectionsState>(key) : null;
      const loaded =
        saved && Array.isArray(saved.sections) && saved.memberships
          ? expireWorkspaceSnoozes(saved, Date.now())
          : initialBenchSectionsState;
      personal = loaded;
    }
    load();
    const sync = (event: StorageEvent) => {
      if (event.key === key) load();
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  });

  function clearSearch() {
    query = '';
    searching = false;
  }

  async function openSearch() {
    searching = true;
    await tick();
    searchInput?.focus();
  }

  function toggleSection(key: string) {
    collapsed = collapsed.includes(key) ? collapsed.filter((k) => k !== key) : [...collapsed, key];
    benchCollapsedPreference.write(collapsed);
  }

  function toggleGrouped() {
    grouped = !grouped;
    benchGroupByRepoPreference.write(grouped);
  }

  function commitSidebarWidth(width: number) {
    const next = clampBenchSidebarWidth(
      width,
      typeof window !== 'undefined' ? window.innerWidth : undefined,
    );
    sidebarWidth = next;
    benchSidebarWidthPreference.write(next);
    onAction({ type: 'setSidebarWidth', width: next });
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

    let rafId: number | null = null;
    let pendingWidth = startWidth;
    const flushWidth = () => {
      rafId = null;
      onAction({ type: 'setSidebarWidth', width: pendingWidth });
    };

    const onMove = (moveEvent: PointerEvent) => {
      pendingWidth = clampBenchSidebarWidth(
        startWidth + (moveEvent.clientX - startX),
        window.innerWidth,
      );
      sidebarWidth = pendingWidth;
      if (rafId === null) rafId = requestAnimationFrame(flushWidth);
    };

    const finish = (commit: boolean) => {
      if (rafId !== null) cancelAnimationFrame(rafId);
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
      if (commit) {
        benchSidebarWidthPreference.write(sidebarWidth);
        onAction({ type: 'setSidebarWidth', width: sidebarWidth });
      }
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

  const order = createBenchOrder();
  const ordered = $derived(
    order(
      snapshot.rows.map((row) => {
        const key = benchMembershipKey(row.connection, row.id);
        return {
          ...row,
          created: row.created ?? 0,
          ...benchActivity(
            personal,
            key,
            row.waiting && !(snapshot.view === 'workspace' &&
              row.connection === snapshot.shownConnectionId && row.id === snapshot.workspaceId),
          ),
        };
      }),
      snapshot.shownConnectionId + ':' + snapshot.workspaceId,
    ),
  );

  const needle = $derived(query.trim().toLocaleLowerCase());
  const interaction = createListInteraction();
  const { holdList } = interaction;
  const drag = createBenchLabelDrag((row, label) =>
    onAction({ type: 'setWorkspaceLabel', connection: row.connection, workspaceId: row.id, label }),
  );
  const { labelDrop, groups } = drag;
  const { groupDrop } = groups;
  const guard = $derived.by(() => {
    void grouped;
    return createBenchListGuard();
  });
  const visibleRows = $derived(guard(ordered, drag.active || (!needle && interaction.active)));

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
        const workspaceMatch = [row.title, row.host, row.repository, daemonLabel].some(matches);
        if (!workspaceMatch) {
          if (!row.agents.some(matches)) continue;
          if (row.directAgents) {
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
    return drag.groups.orderedKeys([...groups.keys()]).map((key) => ({
      key,
      rows: groups.get(key)!,
      label: key.startsWith('label:')
        ? (labelDisplayNames.get(key) ?? key.slice(6))
        : key === 'pinned'
          ? m.layout_activeCard_pinned_header()
          : key === 'all'
            ? m.home_tab_workspaces()
            : key.slice(5) || m.layout_allCard_noRepository_label(),
    })).filter((group) => group.rows.length);
  });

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

  function openWorkspaceMenu(event: MouseEvent, row: (typeof sections)[number]['rows'][number]) {
    event.stopPropagation();
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const membership = benchMembershipKey(row.connection, row.id);

    const until = personal.snoozedUntil?.[membership];
    const items: Extract<FrameBenchAction, { type: 'openWorkspaceMenu' }>['items'] = [
      { id: 'follow', label: m.bench_follow(), checked: !!personal.following?.[membership] },
      { id: 'mute', label: m.bench_mute(), checked: row.muted },
      { id: 'snooze', label: until ? m.bench_inbox_resume() : m.bench_inbox_snooze() },
      { id: 'sep-labels', label: '', separator: true },
      ...benchLabelItems(labels, row.label).slice(0, 2002),
    ];
    onAction({
      type: 'openWorkspaceMenu',
      connection: row.connection,
      workspaceId: row.id,
      x: rect.right,
      y: rect.bottom,
      items,
    });
  }

  const isAssistant = $derived(snapshot.view !== 'workspace');
  let assistantMachine = $state('local');
  const assistantHosts = $derived(snapshot.assistantMachines ?? []);
  const assistantHost = $derived(assistantHosts.find((host) => host.id === assistantMachine));

  function openAssistant(connection = assistantHost?.id ?? 'local') {
    assistantMachine = connection;
    onAction({ type: 'openAssistant', connection });
  }
</script>

<aside
  bind:this={sidebarElement}
  class="relative z-10 flex h-full min-h-0 shrink-0 flex-col gap-2 px-2 pb-2 text-foreground"
  style:width="{sidebarWidth}px"
  data-testid="frame-bench-sidebar"
>
  <div
    class="app-drag-region shrink-0"
    style="height: {WINDOW_TITLEBAR_HEIGHT_PX}px; -webkit-app-region: drag;"
    aria-hidden="true"
  ></div>

  <div bind:this={searchRow} class="flex min-w-0 items-center">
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
        onclick={toggleGrouped}
      >
        <Fa icon={faLayerGroup} size="sm" />
      </Button>
      {#if !snapshot.onboarding && !snapshot.collaboratorOnly}
        <Button
          size="icon-compact"
          variant="ghost"
          title={m.menu_new_workspace()}
          aria-label={m.menu_new_workspace()}
          onclick={() => onAction({ type: 'newWorkspace' })}
        >
          <Fa icon={faPlus} size="sm" />
        </Button>
      {/if}
    {/if}
  </div>

  <div class="flex flex-col gap-0.5">
    {#if !snapshot.collaboratorOnly}
      <div class="flex min-w-0 items-center">
        <Button
          variant={snapshot.view === 'assistant' ? 'secondary' : 'ghost'}
          size="sm"
          class="min-w-0 flex-1 justify-start gap-2"
          aria-current={snapshot.view === 'assistant' ? 'page' : undefined}
          onclick={() => openAssistant()}
        >
          <Fa icon={faWandMagicSparkles} size="sm" />{m.home_assistant()}
        </Button>
        {#if assistantHosts.length}
          <div class="relative min-w-0 max-w-[48%]">
            <select
              class="w-full cursor-pointer appearance-none truncate rounded-md bg-transparent py-1 pr-4 pl-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
              aria-label={m.home_assistant() + ' · ' + m.devConsole_links_machine_label()}
              value={assistantHost?.id ?? 'local'}
              onchange={(event) => openAssistant(event.currentTarget.value)}
            >
              <option value="local">{m.layout_daemonStatus_localConnection_label()}</option>
              {#each assistantHosts as host (host.id)}
                <option value={host.id}>{host.label}</option>
              {/each}
            </select>
            <span class="pointer-events-none absolute right-1 top-1/2 -translate-y-1/2 text-muted-foreground">
              <Fa icon={faChevronDown} size="xs" />
            </span>
          </div>
        {/if}
      </div>
    {/if}
    <Button
      variant={snapshot.view === 'inbox' ? 'secondary' : 'ghost'}
      size="sm"
      class="justify-start gap-2"
      aria-current={snapshot.view === 'inbox' ? 'page' : undefined}
      onclick={() => onAction({ type: 'setView', view: 'inbox' })}
    >
      <Fa icon={faBell} size="sm" />{m.bench_inbox()}
      {#if snapshot.inboxCount}<span class="ml-auto tabular-nums">{snapshot.inboxCount}</span>{/if}
    </Button>
    <Button
      variant={snapshot.view === 'later' ? 'secondary' : 'ghost'}
      size="sm"
      class="justify-start gap-2"
      aria-current={snapshot.view === 'later' ? 'page' : undefined}
      onclick={() => onAction({ type: 'setView', view: 'later' })}
    >
      <Fa icon={faClock} size="sm" />{m.bench_later()}
    </Button>
  </div>

  {#if snapshot.health === 'down'}
    <p role="status" class="text-ui px-2 text-muted-foreground">
      {snapshot.hostLabel || m.layout_daemonStatus_localConnection_label()} · {m.devConsole_disconnected_label()}
    </p>
  {/if}
  {#if snapshot.unavailable.length}
    <Button
      variant="ghost"
      size="sm"
      class="min-w-0 justify-start"
      title={snapshot.unavailable.join(', ')}
      onclick={() => onAction({ type: 'reconnectRemote' })}
    >
      <span class="truncate">{snapshot.unavailable.join(', ')}</span> · {m.devConsole_disconnected_label()}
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
      {@const hasHiddenUnread = !expanded && section.rows.some((row) => row.waiting)}
      <div
        class="relative rounded-md"
        data-bench-group={section.key}
        use:labelDrop={section}
        class:bg-accent={drag.target === section.key}
      >
        <Button
          variant="ghost"
          size="sm"
          class="mt-2 w-full min-w-0 justify-start gap-2 text-muted-foreground"
          aria-expanded={expanded}
          draggable={!needle && section.key !== 'pinned'}
          ondragstart={(event) => groups.startGroup(event, section.key)}
          onkeydown={(event) => {
            if (!needle) groups.keydown(event, section.key, sections.map((s) => s.key));
          }}
          ondragend={drag.end}
          disabled={!!needle}
          onclick={() => toggleSection(section.key)}
        >
          <Fa icon={faChevronRight} size="xs" class={expanded ? 'rotate-90' : ''} />
          <span class="truncate {hasHiddenUnread ? 'font-bold text-foreground' : ''}">
            {section.label}
          </span>
          {#if hasHiddenUnread}
            <span class="ml-auto size-1.5 rounded-full bg-foreground"></span>
          {/if}
        </Button>
      </div>
      {#if expanded}
        {#each section.rows as row (JSON.stringify([row.connection, row.id]))}
          {@const current =
            snapshot.view === 'workspace' &&
            row.connection === snapshot.shownConnectionId &&
            row.id === snapshot.workspaceId}
          {@const membership = benchMembershipKey(row.connection, row.id)}
          {@const until = personal.snoozedUntil?.[membership]}
          {@const state = resolveWorkspaceStatusState(row.status, row.waiting)}
          {@const status = getWorkspaceStatusPresentation(state)}
          <div
            use:labelDrop={section}
            class:bg-accent={drag.target === section.key}
            class="rounded-md group relative flex min-w-0 items-center"
          >
            <Button
              draggable={true}
              ondragstart={(event) => drag.start(event, row, section.key)}
              ondragend={drag.end}
              variant={current ? 'secondary' : 'ghost'}
              size="sm"
              class="min-w-0 flex-1 justify-start gap-2 pr-2"
              aria-current={current ? 'page' : undefined}
              data-bench-workspace={membership}
              title={row.title + (snapshot.multiMachine && row.host ? ' · ' + row.host : '')}
              onkeydown={handleSearchKey}
              onclick={() => {
                clearSearch();
                onAction({
                  type: 'openWorkspace',
                  connection: row.connection,
                  workspaceId: row.id,
                  ...(row.matchAgent ? { agentId: row.matchAgent.id } : {}),
                });
              }}
            >
              <span
                class="min-w-0 truncate"
                class:font-semibold={row.waiting}
                class:opacity-60={row.muted || !!until}
              >
                {row.title}
                {#if row.matchAgent}
                  <span class="font-normal text-muted-foreground">· {row.matchAgent.name}</span>
                {/if}
              </span>
              {#if snapshot.multiMachine && row.host}
                <span
                  class="ml-auto max-w-[36%] shrink-0 truncate text-xs font-normal text-muted-foreground"
                >
                  {row.host}
                </span>
              {/if}
              {#if row.muted}
                <span
                  class="shrink-0 text-muted-foreground {snapshot.multiMachine && row.host
                    ? ''
                    : 'ml-auto'}"
                >
                  <Fa icon={faBellSlash} size="xs" />
                </span>
              {:else if until}
                <span
                  class="shrink-0 text-muted-foreground {snapshot.multiMachine && row.host
                    ? ''
                    : 'ml-auto'}"
                >
                  <Fa icon={faClock} size="xs" />
                </span>
              {:else}
                <span
                  class="shrink-0 {snapshot.multiMachine && row.host ? '' : 'ml-auto'}"
                  title={status.label}
                >
                  <WorkspaceStatusIcon status={state} size={13} />
                </span>
              {/if}
            </Button>
            <div
              class="flex w-0 shrink-0 items-center overflow-hidden opacity-0 transition-opacity group-focus-within:w-auto group-focus-within:opacity-100 group-hover:w-auto group-hover:opacity-100"
            >
              {#if storageKey}
                <Button
                  variant="ghost"
                  size="icon-compact"
                  aria-label={m.home_workspaceLabel_menu_label()}
                  onclick={(event) => openWorkspaceMenu(event, row)}
                >
                  <Fa icon={faEllipsis} size="sm" />
                </Button>
              {/if}
              {#if row.connection === snapshot.shownConnectionId}
                {@const pinLabel = row.pinned
                  ? m.workspace_card_unpin_ariaLabel()
                  : m.workspace_card_pin_ariaLabel()}
                <Button
                  variant="ghost"
                  size="icon-compact"
                  title={pinLabel}
                  aria-label={pinLabel}
                  onclick={() =>
                    onAction({
                      type: 'togglePin',
                      connection: row.connection,
                      workspaceId: row.id,
                    })}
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
      <p class="text-ui p-2 text-muted-foreground">
        {query ? m.chat_contextPicker_noResults_label() : m.home_board_empty_column()}
      </p>
    {/if}
  </nav>

  <footer class="flex shrink-0 flex-wrap items-center gap-1">
    {#if !snapshot.collaboratorOnly}
      <Button
        variant="ghost"
        size="icon-compact"
        aria-label={m.home_assistant()}
        title={m.home_assistant()}
        onclick={() => onAction({ type: 'toggleVoice' })}
      >
        <Fa icon={faMicrophone} size="sm" />
      </Button>
    {/if}
    {#if !isAssistant && snapshot.canZoomToggle}
      <Button
        variant="ghost"
        size="icon-compact"
        aria-label={m.layout_panelLayout_ariaLabel()}
        title={m.layout_panelLayout_ariaLabel()}
        onclick={() => onAction({ type: 'zoomToggle' })}
      >
        <Fa icon={faTableColumns} size="sm" />
      </Button>
    {/if}
    {#if !isAssistant && snapshot.canNewBrowser}
      <Button
        variant="ghost"
        size="icon-compact"
        title={m.menu_new_browser()}
        aria-label={m.menu_new_browser()}
        onclick={() => onAction({ type: 'newBrowser' })}
      >
        <Fa icon={faGlobe} size="sm" />
      </Button>
    {/if}
    {#if !isAssistant && snapshot.canNewTerminal}
      <Button
        variant="ghost"
        size="icon-compact"
        title={m.terminal_quakeOverlay_newTerminal_ariaLabel()}
        aria-label={m.terminal_quakeOverlay_newTerminal_ariaLabel()}
        onclick={() => onAction({ type: 'newTerminal' })}
      >
        <Fa icon={faTerminal} size="sm" />
      </Button>
    {/if}
    <Button
      variant="ghost"
      size="icon-compact"
      aria-label={m.layout_sidebarNav_settings_label()}
      title={m.layout_sidebarNav_settings_label()}
      onclick={() => onAction({ type: 'openSettings' })}
    >
      <IntentNavigationIcon name="settings" size={16} />
    </Button>
  </footer>

  <Button
    variant="ghost"
    type="button"
    class="app-resize-handle bench-frame-resize-handle absolute top-0 right-0 z-30 h-full w-2"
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

  :global(.bench-frame-resize-handle.app-resize-handle[data-resize-axis='x'])::before {
    left: auto;
    right: 0;
  }
</style>
