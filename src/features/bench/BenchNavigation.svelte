<script lang="ts">
  import WorkspaceRepoLauncher from '$lib/components/layout/WorkspaceRepoLauncher.svelte';
  import { selectOnboardingActive } from '$store/renderer/slices/sidebar-nav/sidebar-nav-selectors';
  import {
    BENCH_SIDEBAR_DEFAULT_WIDTH,
    BENCH_SIDEBAR_MAX_WIDTH,
    BENCH_SIDEBAR_MIN_WIDTH,
    benchCollapsedPreference,
    benchGroupByRepoPreference,
    benchSidebarWidthPreference,
    clampBenchSidebarWidth,
    toggleBenchPreference,
    toggleWorkspaceSnooze,
    expireWorkspaceSnoozes,
  } from './bench-preferences';
  import { ActionMenu } from '$lib/components/patterns/action-menu';
  import { confirm, prompt } from '$lib/components/patterns/confirm';
  import { notify } from '$lib/components/patterns/notify';
  import {
    resolveBenchSection,
    benchActivity,
    benchMembershipKey,
    setBenchSections,
    removeBenchSection,
    moveBenchSection,
    type BenchSectionsState,
    initialBenchSectionsState,
  } from './bench-sections-slice';
  import { selectPrincipalSnapshot } from '$store/renderer/slices/principal/principal-selectors';
  import { selectCurrentConnectionId } from '$store/renderer/slices/connections/connections-selectors';

  import { getContext, onDestroy, tick, untrack } from 'svelte';
  import Fa from 'svelte-fa';
  import {
    faEllipsis,
    faChevronRight,
    faLayerGroup,
    faBell,
    faBellSlash,
    faClock,
    faThumbtack,
    faGlobe,
    faMagnifyingGlass,
    faTerminal,
    faWandMagicSparkles,
    faTableColumns,
    faPlus,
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
  import { conversationPanelId } from '$lib/components/workspace/conversation-panel';
  import { openWorkspaceBrowser } from '$store/renderer/slices/workspace-navigation/workspace-navigation-slice';
  import { selectBenchRows } from './bench-selectors';
  import { createBenchOrder, createBenchListGuard } from './bench-order';
  import WorkspaceStatusIcon from '$lib/components/workspace/WorkspaceStatusIcon.svelte';
  import {
    resolveWorkspaceStatusState,
    getWorkspaceStatusPresentation,
  } from '$lib/components/workspace/utils/workspace-status-presentation';
  import { safeLocalStorage } from '$lib/utils/safe-storage';
  import { togglePinWorkspace } from '$store/renderer/slices/sidebar-nav/sidebar-nav-slice';
  import {
    collectCustomWorkspaceLabels,
    isPinnedWorkspaceLabel,
  } from '$store/renderer/slices/sidebar-nav/workspace-labels';
  import type { RemoteRow } from './bench-remote';
  import BenchVoice from './BenchVoice.svelte';
  import { openConnectionRequested } from '$store/renderer/slices/connections/connections-slice';

  import { selectDaemonHealth } from '$store/renderer/slices/daemon-health/daemon-health-selectors';
  import { selectCurrentConnection } from '$store/renderer/slices/connections/connections-selectors';
  import { formatConnectionLabel } from '$lib/utils/connection-label';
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
    onLater,
    inboxCount,
    onAssistant,
    onWorkspace,
    onRemoteStart,
  }: {
    active: boolean;
    remote: RemoteRow[];
    unavailable: string[];
    reconnect: () => void;
    workspaceId: string;
    view: 'loading' | 'assistant' | 'workspace' | 'inbox' | 'later';
    onInbox: () => void;
    onLater: () => void;
    inboxCount: number;
    onAssistant?: () => void;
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
  const positions = $derived(
    new Map(
      $personal.sections.map(
        (section) =>
          [section.id, new Map(section.order?.map((key, index) => [key, index]))] as const,
      ),
    ),
  );
  const ordered = $derived(
    order(
      [...$rows.map((row) => ({ ...row, connection: '', host: currentLabel })), ...remote].map(
        (row) => {
          const key = benchMembershipKey(row.connection || $connectionId, row.id);
          const group = row.pinned ? undefined : resolveBenchSection($personal, key, row);
          return {
            ...row,
            manualPosition: group ? positions.get(group)?.get(key) : undefined,
            ...benchActivity(
              $personal,
              benchMembershipKey(row.connection || $connectionId, row.id),
              row.waiting,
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
  const localSearchName = $derived(
    !currentLabel ? m.layout_daemonStatus_localConnection_label() : '',
  );
  const principal = selectPrincipalSnapshot();
  const storageKey = $derived($principal ? 'bench.sections:' + $principal.principal.id : null);
  $effect(() => {
    const key = storageKey;
    function load() {
      const saved = key ? safeLocalStorage.getJSON<BenchSectionsState>(key) : null;
      store.dispatch(
        setBenchSections(
          saved && Array.isArray(saved.sections) && saved.memberships
            ? saved
            : initialBenchSectionsState,
        ),
      );
    }
    load();
    const sync = (event: StorageEvent) => {
      if (event.key === key) load();
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  });
  $effect(() => {
    if (!active || !storageKey) return;
    const state = $personal;
    const next = expireWorkspaceSnoozes(state, Date.now());
    if (next !== state) {
      store.dispatch(setBenchSections(next));
      return;
    }
    const until = Math.min(...Object.values(state.snoozedUntil ?? {}));
    if (!Number.isFinite(until)) return;
    let timer: ReturnType<typeof setTimeout>;
    function schedule() {
      const remaining = until - Date.now();
      if (remaining > 0) timer = setTimeout(schedule, Math.min(3600000, remaining));
      else if ($personal === state)
        store.dispatch(setBenchSections(expireWorkspaceSnoozes(state, Date.now())));
    }
    schedule();
    return () => clearTimeout(timer);
  });
  function saveSections(value: BenchSectionsState) {
    if (storageKey) safeLocalStorage.setJSON(storageKey, value);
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
  async function nameSection(sectionId?: string) {
    const key = storageKey;
    if (!key) return;
    const current = $personal.sections.find((section) => section.id === sectionId);
    const name = await prompt({
      title: current ? m.bench_section_rename() : m.bench_section_new(),
      field: { required: true, initialValue: current?.name ?? '' },
    });
    if (!name?.trim() || key !== storageKey) return;
    changeSections({
      ...$personal,
      sections: current
        ? $personal.sections.map((section) =>
            section.id === sectionId ? { ...section, name: name.trim() } : section,
          )
        : [...$personal.sections, { id: crypto.randomUUID(), name: name.trim() }],
    });
  }
  async function groupTitles(id: string, once: boolean) {
    const before = $personal;
    const current = before.sections.find((s) => s.id === id);
    const account = storageKey;
    if (!current || !account) return;
    const title = once ? m.bench_once() : m.bench_rule();
    const input = await prompt({
      title,
      field: {
        label: m.bench_match(),
        initialValue: current.match ?? '',
        required: once || !current.match,
      },
    });
    if (input === null || $personal !== before || account !== storageKey) return;
    const match = input.trim();
    if (once && !match) return;
    const plan = () => {
      const next = {
        ...before,
        memberships: { ...before.memberships },
        sections: before.sections.map((s) =>
          !once && s.id === id ? { ...s, match: match || undefined } : s,
        ),
      };
      const items = [];
      for (const row of ordered) {
        const key = benchMembershipKey(row.connection || $connectionId, row.id);
        const previous = resolveBenchSection(before, key, row);
        if (
          once &&
          !row.pinned &&
          !before.memberships[key] &&
          previous !== id &&
          row.title.toLowerCase().includes(match.toLowerCase())
        )
          next.memberships[key] = id;
        const destination = resolveBenchSection(next, key, row);
        if (previous === destination) continue;
        const name =
          next.sections.find((s) => s.id === destination)?.name ?? m.bench_section_default();
        items.push({ key, label: row.title, detail: [row.host, name].filter(Boolean).join(' → ') });
      }
      return { next, items };
    };
    const { next, items } = plan();
    const accepted = await confirm({
      title: current.name + ' · ' + title,
      description: match || m.bench_section_default(),
      items,
      confirmLabel: m.chat_shared_apply_label(),
    });
    if (!accepted || (once && !items.length)) return;
    if (
      account !== storageKey ||
      before !== $personal ||
      JSON.stringify(items) !== JSON.stringify(plan().items)
    ) {
      notify.error(m.bench_stale());
      return;
    }
    changeSections(next);
  }

  function setWorkspaceOrder(sectionId: string, order?: string[]) {
    changeSections({
      ...$personal,
      sections: $personal.sections.map((s) => (s.id === sectionId ? { ...s, order } : s)),
    });
  }
  async function moveWorkspace(group: (typeof sections)[number], index: number, step: number) {
    if (needle || !storageKey || !group.key.startsWith('custom:')) return;
    const neighbor = group.rows[index + step];
    if (!neighbor || order.waitingGroup(neighbor) !== order.waitingGroup(group.rows[index])) return;
    const sectionId = group.key.slice(7);
    const keys = group.rows.map((r) => benchMembershipKey(r.connection || $connectionId, r.id));
    const previous = $personal.sections.find((s) => s.id === sectionId)?.order ?? [];
    const next = [...new Set([...previous, ...keys])];
    const key = keys[index];
    const a = next.indexOf(key);
    const b = next.indexOf(keys[index + step]);
    [next[a], next[b]] = [next[b], next[a]];
    setWorkspaceOrder(sectionId, next);
    await tick();
    const button = workspaceList?.querySelector<HTMLButtonElement>(
      `button[data-bench-workspace="${CSS.escape(key)}"]`,
    );
    button?.focus({ preventScroll: true });
    button?.scrollIntoView({ block: 'nearest' });
  }
  function assignSection(connection: string, workspace: string, section: string) {
    const memberships = { ...$personal.memberships };
    const key = benchMembershipKey(connection || $connectionId, workspace);
    if (section === 'snooze') {
      changeSections(toggleWorkspaceSnooze($personal, key, Date.now()));
      return;
    }
    if (section === 'follow' || section === 'mute') {
      const field = section === 'follow' ? 'following' : 'muted';
      changeSections(toggleBenchPreference($personal, field, [key]));
      return;
    }
    if (section) memberships[key] = section;
    else delete memberships[key];
    changeSections({ ...$personal, memberships });
  }
  let grouped = $state(benchGroupByRepoPreference.read() ?? false);
  let collapsed = $state<string[]>(benchCollapsedPreference.read() ?? []);
  $effect(() => benchGroupByRepoPreference.subscribe((next) => (grouped = next ?? false)));
  $effect(() => benchCollapsedPreference.subscribe((next) => (collapsed = next ?? [])));
  function toggleSection(key: string) {
    collapsed = collapsed.includes(key) ? collapsed.filter((k) => k !== key) : [...collapsed, key];
    benchCollapsedPreference.write(collapsed);
  }
  // A parked pointer or a focused row must not block startup results.
  let navigatingList = $state(false);
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  function holdList() {
    navigatingList = true;
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => {
      navigatingList = false;
    }, 750);
  }
  onDestroy(() => clearTimeout(settleTimer));
  const guard = $derived.by(() => {
    // Explicit grouping and manual moves must take effect immediately.
    void $personal.sections;
    void grouped;
    return createBenchListGuard();
  });
  const visibleRows = $derived(guard(ordered, active && !needle && navigatingList));
  const sections = $derived.by(() => {
    type Result = (typeof ordered)[number] & { matchAgent?: { id: string; name: string } };
    const groups = new Map<string, Result[]>();
    const labelDisplayNames = new Map<string, string>();
    groups.set('pinned', []);
    for (const section of $personal.sections) groups.set('custom:' + section.id, []);
    for (const label of collectCustomWorkspaceLabels(visibleRows.map((row) => row.label))) {
      const key = 'label:' + label.trim().toLocaleLowerCase();
      labelDisplayNames.set(key, label);
      groups.set(key, []);
    }
    for (const row of visibleRows) {
      const assigned = resolveBenchSection(
        $personal,
        benchMembershipKey(row.connection || $connectionId, row.id),
        row,
      );
      const custom = $personal.sections.find((section) => section.id === assigned);
      const daemonLabel =
        row.label && !isPinnedWorkspaceLabel(row.label) ? row.label.trim() : '';
      let matchAgent: Result['matchAgent'];
      if (needle) {
        const matches = (name?: string | null) => name?.toLocaleLowerCase().includes(needle);
        const workspaceMatch = [
          row.title,
          row.host,
          row.repository,
          daemonLabel,
          custom?.name,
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
        : custom
          ? 'custom:' + assigned
          : daemonLabel
            ? 'label:' + daemonLabel.toLocaleLowerCase()
            : grouped
              ? 'repo:' + row.repository
              : 'all';
      const list = groups.get(key) ?? [];
      list.push(matchAgent ? { ...row, matchAgent } : row);
      groups.set(key, list);
    }
    return Array.from(groups, ([key, rows]) => ({
      key,
      rows,
      label: key.startsWith('custom:')
        ? $personal.sections.find((section) => section.id === key.slice(7))!.name
        : key.startsWith('label:')
          ? (labelDisplayNames.get(key) ?? key.slice(6))
          : key === 'pinned'
            ? m.layout_activeCard_pinned_header()
            : key === 'all'
              ? m.home_tab_workspaces()
              : key.slice(5) || m.layout_allCard_noRepository_label(),
    })).filter((group) => group.rows.length || (!needle && group.key.startsWith('custom:')));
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
  {#if $health === 'down'}
    <p role="status" class="px-2 text-ui text-muted-foreground">
      {currentLabel || m.layout_daemonStatus_localConnection_label()} · {m.devConsole_disconnected_label()}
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
  <Button
    variant="ghost"
    size="sm"
    class="justify-start gap-2"
    disabled={!storageKey}
    onclick={() => void nameSection()}
  >
    <Fa icon={faPlus} size="xs" />{m.bench_section_new()}
  </Button>
  <nav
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
      <div class="relative" class:pr-7={section.key.startsWith('custom:')}>
        <Button
          variant="ghost"
          size="sm"
          class="mt-2 min-w-0 w-full justify-start gap-2 text-muted-foreground"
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
        {#if section.key.startsWith('custom:')}
          {@const sectionId = section.key.slice(7)}
          {@const keys = section.rows.map((row) =>
            benchMembershipKey(row.connection || $connectionId, row.id),
          )}
          {@const bulk = (['following', 'muted'] as const).map((field) => {
            const count = keys.filter((key) => $personal[field]?.[key]).length;
            return {
              id: field,
              kind: 'checkbox' as const,
              label: field === 'following' ? m.bench_section_follow() : m.bench_section_mute(),
              checked: count === keys.length,
              indeterminate: count > 0 && count < keys.length,
              closeOnSelect: true,
            };
          })}
          <div class="absolute right-0 bottom-0">
            <ActionMenu
              ariaLabel={m.bench_section_menu()}
              actions={[
                { id: 'rename', kind: 'action', label: m.bench_section_rename() },
                { id: 'once', kind: 'action', label: m.bench_once() },
                { id: 'rule', kind: 'action', label: m.bench_rule() },
                ...(!needle && keys.length && storageKey ? bulk : []),
                ...(!needle && positions.get(sectionId)?.size
                  ? [{ id: 'recent', kind: 'action' as const, label: m.bench_recent_order() }]
                  : []),
                {
                  id: 'up',
                  kind: 'action',
                  label: m.bench_section_up(),
                  disabled: $personal.sections[0]?.id === sectionId,
                },
                {
                  id: 'down',
                  kind: 'action',
                  label: m.bench_section_down(),
                  disabled: $personal.sections.at(-1)?.id === sectionId,
                },
                {
                  id: 'delete',
                  kind: 'action',
                  label: m.bench_section_delete(),
                  destructive: true,
                },
              ]}
              onAction={(action) => {
                if (action === 'recent') setWorkspaceOrder(sectionId);
                else if (action === 'rename') void nameSection(sectionId);
                else if (action === 'following' || action === 'muted') {
                  if (!needle && storageKey)
                    changeSections(toggleBenchPreference($personal, action, keys));
                } else if (action === 'once' || action === 'rule')
                  void groupTitles(sectionId, action === 'once');
                else if (action === 'delete')
                  changeSections(removeBenchSection($personal, sectionId));
                else
                  changeSections(moveBenchSection($personal, sectionId, action === 'up' ? -1 : 1));
              }}
            >
              {#snippet trigger({ props })}
                <Button
                  {...props}
                  variant="ghost"
                  size="icon-compact"
                  aria-label={m.bench_section_menu()}><Fa icon={faEllipsis} size="sm" /></Button
                >
              {/snippet}
            </ActionMenu>
          </div>
        {/if}
      </div>
      {#if expanded}
        {#each section.rows as row, index (JSON.stringify([row.connection, row.id]))}
          {@const status = resolveWorkspaceStatusState(row.status)}
          {@const selected = !row.connection && view === 'workspace' && row.id === workspaceId}
          {@const membership = benchMembershipKey(row.connection || $connectionId, row.id)}
          {@const manual = $personal.memberships[membership]}
          {@const rule =
            !manual && section.key.startsWith('custom:')
              ? $personal.sections.find((s) => s.id === section.key.slice(7))?.match
              : undefined}
          {@const until = $personal.snoozedUntil?.[membership]}
          <div
            class="group/row relative flex items-center [&>:first-child]:min-w-0 [&>:first-child]:flex-1"
          >
            <Button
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
              {#if until}
                <span
                  title={m.bench_inbox_snooze() + ' · ' + new Date(until).toLocaleTimeString()}
                  class="text-muted-foreground"
                >
                  <Fa icon={faClock} size="xs" />
                </span>
              {:else if row.muted}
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
                  ariaLabel={m.bench_section_menu()}
                  actions={[
                    ...(!needle && section.key.startsWith('custom:') && section.rows.length > 1
                      ? [-1, 1].map((step) => ({
                          id: step === -1 ? 'move-up' : 'move-down',
                          kind: 'action' as const,
                          label: step === -1 ? m.bench_section_up() : m.bench_section_down(),
                          disabled:
                            !section.rows[index + step] ||
                            order.waitingGroup(section.rows[index + step]) !==
                              order.waitingGroup(row),
                        }))
                      : []),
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
                    {
                      id: 'snooze',
                      kind: 'action',
                      label: until ? m.bench_inbox_resume() : m.bench_inbox_snooze(),
                    },
                    ...(rule
                      ? [
                          {
                            id: 'rule-source',
                            kind: 'label' as const,
                            label: m.bench_match() + ' · ' + rule,
                          },
                        ]
                      : []),
                    {
                      id: '',
                      kind: 'checkbox',
                      label: m.bench_section_default(),
                      checked: !manual,
                    },
                    ...$personal.sections.map((section) => ({
                      id: section.id,
                      kind: 'checkbox' as const,
                      label: section.name,
                      checked: manual === section.id,
                    })),
                  ]}
                  onAction={(action) => {
                    if (action === 'move-up' || action === 'move-down')
                      void moveWorkspace(section, index, action === 'move-up' ? -1 : 1);
                    else assignSection(row.connection, row.id, action);
                  }}
                >
                  {#snippet trigger({ props })}
                    <Button
                      {...props}
                      variant="ghost"
                      size="icon-compact"
                      aria-label={m.bench_section_menu()}><Fa icon={faEllipsis} size="sm" /></Button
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
  :global(.bench-sidebar-resize-handle[data-resize-axis='x']) {
    clip-path: inset(0 0 0 8px);
  }

  :global(.bench-sidebar-resize-handle.app-resize-handle[data-resize-axis='x'])::before {
    left: calc(50% + 1px);
  }
</style>
