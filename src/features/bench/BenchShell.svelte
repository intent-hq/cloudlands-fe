<script module lang="ts">
  // Retained workspace shells share one poller per renderer. The derived
  // store releases its listeners and timer when the last subscriber leaves.
  let sharedRemote: ReturnType<typeof import('./bench-remote').remoteBenchRows> | undefined;
</script>

<script lang="ts">
  import { setContext, untrack, type Snippet } from 'svelte';
  import { IntentMarkLoader } from '$lib/components/ui/indicators';
  import { m } from '$shared/paraglide/messages.js';
  import { claimNavigation, openAndShowWorkspace } from '$lib/utils/show-workspace';
  import { hasCapability } from '$lib/utils/platform-capabilities';
  import { invoke } from '$lib/electron-bridge';
  import { IPC_CHANNELS } from '$shared/ipc-registry';
  import type {
    BenchFrameCommand,
    BenchRendererReport,
    BenchSidebarRow,
    BenchViewMode,
  } from '$shared/types/bench';
  import HomeAssistantPanels from '$features/home/HomeAssistantPanels.svelte';
  import ChiefCard from '$lib/components/layout/sidebar-nav/cards/ChiefCard.svelte';
  import {
    selectCanUseWorkspaceBrowser,
    selectIsCollaboratorOnlyClient,
    selectIsWorkspaceCollaborator,
  } from '$store/renderer/slices/workspace/workspace-selectors';
  import {
    selectBenchView,
    selectIsRailMachineShown,
  } from '$store/renderer/slices/machine-rail/machine-rail-selectors';
  import { selectDaemonHealth } from '$store/renderer/slices/daemon-health/daemon-health-selectors';
  import { selectPrincipalSnapshot } from '$store/renderer/slices/principal/principal-selectors';
  import {
    selectHiddenSidebarTabIds,
    selectOnboardingActive,
  } from '$store/renderer/slices/sidebar-nav/sidebar-nav-selectors';
  import {
    setShowCreateModal,
    togglePinWorkspace,
  } from '$store/renderer/slices/sidebar-nav/sidebar-nav-slice';
  import { selectPanelIds } from '$store/renderer/slices/panel-layout/panel-layout-selectors';
  import { createPanelTerminalRequested } from '$store/renderer/slices/terminals/terminals-slice';
  import { openWorkspaceBrowser } from '$store/renderer/slices/workspace-navigation/workspace-navigation-slice';
  import { openConnectionRequested } from '$store/renderer/slices/connections/connections-slice';
  import { conversationPanelId } from '$lib/components/workspace/conversation-panel';
  import { getPanelKeyboardShortcuts } from '$features/layout/panel-keyboard-shortcuts.svelte';
  import { navigateToSettings } from '$lib/utils/workspace-navigation';
  import { confirm, prompt } from '$lib/components/patterns/confirm';
  import { notify } from '$lib/components/patterns/notify';
  import { safeLocalStorage } from '$lib/utils/safe-storage';
  import BenchNavigation from './BenchNavigation.svelte';
  import BenchInbox from './BenchInbox.svelte';
  import BenchVoice from './BenchVoice.svelte';
  import { store } from '$store/renderer/store';
  import { selectHomePersistenceScope } from '$features/home/home-workspaces-selectors';
  import { setBenchInboxTriage } from './bench-inbox-slice';
  import { readInboxTriage } from './bench-inbox-triage';
  import { selectBenchInbox, remoteInbox } from './bench-inbox';
  import { selectBenchRows } from './bench-selectors';
  import { remoteBenchRows } from './bench-remote';
  import {
    selectBackendConnections,
    selectCurrentConnection,
    selectCurrentConnectionId,
  } from '$store/renderer/slices/connections/connections-selectors';
  import { formatConnectionLabel } from '$lib/utils/connection-label';
  import {
    benchMembershipKey,
    initialBenchSectionsState,
    moveBenchSection,
    removeBenchSection,
    resolveBenchSection,
    setBenchSections,
    type BenchSectionsState,
  } from './bench-sections-slice';
  import {
    expireWorkspaceSnoozes,
    toggleBenchPreference,
    toggleWorkspaceSnooze,
  } from './bench-preferences';

  let {
    workspaceId = '',
    active = true,
    loading = false,
    children,
    showingWorkspace = $bindable(true),
  }: {
    workspaceId?: string;
    active?: boolean;
    loading?: boolean;
    children?: Snippet;
    showingWorkspace?: boolean;
  } = $props();

  const id = untrack(() => workspaceId);
  const collaboratorOnly = selectIsCollaboratorOnlyClient();
  const benchWindow = selectBenchView();
  const frameHosted = $derived(hasCapability('windowChrome') && $benchWindow === true);
  const rows = selectBenchRows();
  const inbox = selectBenchInbox();
  const scope = selectHomePersistenceScope();
  const triage = store.createSelector((state) => state.benchInbox)();
  const personal = store.createSelector((state) => state.benchSections)();
  const principal = selectPrincipalSnapshot();
  const health = selectDaemonHealth();
  const onboarding = selectOnboardingActive();
  const panels = selectPanelIds(id);
  const hidden = selectHiddenSidebarTabIds();
  const browser = selectCanUseWorkspaceBrowser(id);
  const guest = selectIsWorkspaceCollaborator(id);
  const connectionId = selectCurrentConnectionId();
  const currentHost = selectCurrentConnection();
  const machineShown = selectIsRailMachineShown();
  const pendingMachine = store.createSelector((state) => state.machineRail.pendingId)();
  const currentLabel = $derived(
    $currentHost && !$currentHost.isLocal
      ? formatConnectionLabel($currentHost)
      : m.layout_daemonStatus_localConnection_label(),
  );

  const storageKey = $derived($principal ? 'bench.sections:' + $principal.principal.id : null);

  $effect(() => {
    const key = storageKey;
    if (!frameHosted || !active) return;
    function load() {
      const saved = key ? safeLocalStorage.getJSON<BenchSectionsState>(key) : null;
      store.dispatch(
        setBenchSections(
          saved && Array.isArray(saved.sections) && saved.memberships
            ? expireWorkspaceSnoozes(saved, Date.now())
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
    const key = $scope;
    if (!active || !key) return;
    const refresh = () => store.dispatch(setBenchInboxTriage(key, readInboxTriage(key)));
    refresh();
    const sync = (event: StorageEvent) => {
      if (event.key === 'bench-inbox:' + key) refresh();
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  });

  $effect(() => {
    const key = $scope;
    if (!active || !key || key !== $triage.scope) return;
    const next = Math.min(...Object.values($triage.records).filter((at) => at > 0));
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(
      () => store.dispatch(setBenchInboxTriage(key, readInboxTriage(key))),
      Math.min(3600000, Math.max(0, next - Date.now())),
    );
    return () => clearTimeout(timer);
  });

  const {
    rows: remote,
    unavailable,
    reconnect,
  } = (sharedRemote ??= remoteBenchRows(selectBackendConnections(), connectionId, scope));
  const remoteItems = $derived(active ? remoteInbox($remote, $personal) : []);
  let navigation = $state<BenchNavigation>();
  let voiceHost = $state<HTMLDivElement>();

  let destination = $state<'assistant' | 'inbox' | 'later' | null>(null);
  let pending = $state<symbol | null>(null);
  let failed = $state('');

  function beginSwitch() {
    const token = Symbol();
    pending = token;
    failed = '';
    return () => {
      if (pending === token) pending = null;
    };
  }

  function selectDestination(next: typeof destination) {
    claimNavigation();
    pending = null;
    failed = '';
    destination = next;
  }

  async function openWorkspace(targetId: string, agent?: string) {
    if (targetId === workspaceId && !agent) return selectDestination(null);
    const finish = beginSwitch();
    const token = pending;
    try {
      const opened = await openAndShowWorkspace(targetId, {
        query: agent ? { bench: '1', agent } : { bench: '1' },
      });
      if (pending === token && opened) destination = null;
    } catch {
      if (pending === token) failed = m.workspace_loader_errorLoading_title();
    } finally {
      finish();
    }
  }

  const view = $derived<'loading' | BenchViewMode>(
    pending || ($pendingMachine && !destination)
      ? 'loading'
      : (destination ?? (workspaceId ? 'workspace' : $collaboratorOnly ? 'inbox' : 'assistant')),
  );

  $effect(() => {
    if (!active || !$machineShown) {
      pending = null;
      failed = '';
      destination = null;
    }
  });

  const inboxCount = $derived(
    $inbox.reduce(
      (total, item) =>
        total + item.events.filter((event) => !event.snoozed && event.kind !== 'update').length,
      remoteItems.filter((item) => !item.update).length,
    ),
  );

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

  async function groupTitles(sectionId: string, once: boolean) {
    const before = $personal;
    const current = before.sections.find((s) => s.id === sectionId);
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
    const needleText = match.toLowerCase();
    const memberships = { ...before.memberships };
    if (once) {
      for (const row of $rows) {
        if (row.pinned || !row.title.toLowerCase().includes(needleText)) continue;
        const rowKey = benchMembershipKey($connectionId, row.id);
        if (!memberships[rowKey]) memberships[rowKey] = sectionId;
      }
      changeSections({ ...before, memberships });
      return;
    }
    changeSections({
      ...before,
      sections: before.sections.map((s) =>
        s.id === sectionId ? { ...s, match: match || undefined } : s,
      ),
    });
  }

  async function deleteSection(sectionId: string) {
    const current = $personal.sections.find((s) => s.id === sectionId);
    if (!current) return;
    const accepted = await confirm({
      title: m.bench_section_delete(),
      description: current.name,
      confirmLabel: m.bench_section_delete(),
      variant: 'destructive',
    });
    if (!accepted) return;
    changeSections(removeBenchSection($personal, sectionId));
  }

  function handleWorkspaceMenuAction(connection: string, wsId: string, action: string) {
    const key = benchMembershipKey(connection || $connectionId, wsId);
    if (action === 'snooze') {
      changeSections(toggleWorkspaceSnooze($personal, key, Date.now()));
      return;
    }
    if (action === 'follow' || action === 'mute') {
      const field = action === 'follow' ? 'following' : 'muted';
      changeSections(toggleBenchPreference($personal, field, [key]));
      return;
    }
    if (action === 'move-up' || action === 'move-down') {
      const sectionId = resolveBenchSection($personal, key, { title: '', pinned: false });
      if (!sectionId) return;
      const section = $personal.sections.find((s) => s.id === sectionId);
      if (!section) return;
      const list = [...(section.order ?? [])];
      if (!list.includes(key)) list.push(key);
      const index = list.indexOf(key);
      const target = index + (action === 'move-up' ? -1 : 1);
      if (target < 0 || target >= list.length) return;
      [list[index], list[target]] = [list[target], list[index]];
      changeSections({
        ...$personal,
        sections: $personal.sections.map((s) => (s.id === sectionId ? { ...s, order: list } : s)),
      });
      return;
    }
    const memberships = { ...$personal.memberships };
    if (action) memberships[key] = action;
    else delete memberships[key];
    changeSections({ ...$personal, memberships });
  }

  function handleSectionMenuAction(sectionId: string, action: string) {
    if (action === 'rename') void nameSection(sectionId);
    else if (action === 'once') void groupTitles(sectionId, true);
    else if (action === 'rule') void groupTitles(sectionId, false);
    else if (action === 'up') changeSections(moveBenchSection($personal, sectionId, -1));
    else if (action === 'down') changeSections(moveBenchSection($personal, sectionId, 1));
    else if (action === 'delete') void deleteSection(sectionId);
    else if (action === 'recent') {
      changeSections({
        ...$personal,
        sections: $personal.sections.map((s) =>
          s.id === sectionId ? { ...s, order: undefined } : s,
        ),
      });
    } else if (action === 'following' || action === 'muted') {
      const keys = $rows
        .filter(
          (row) =>
            resolveBenchSection($personal, benchMembershipKey($connectionId, row.id), row) ===
            sectionId,
        )
        .map((row) => benchMembershipKey($connectionId, row.id));
      changeSections(toggleBenchPreference($personal, action, keys));
    }
  }

  async function openRemoteRow(connection: string, wsId: string, hostLabel: string) {
    if (navigation) {
      await navigation.openRemote(connection, wsId, hostLabel);
      return;
    }
    const finish = beginSwitch();
    try {
      await store.dispatch(openConnectionRequested(connection, undefined, undefined, wsId));
    } finally {
      finish();
    }
  }

  const reportPayload = $derived.by<BenchRendererReport | null>(() => {
    if (!frameHosted || !active) return null;
    const mappedRows: BenchSidebarRow[] = $rows.map((row) => ({
      id: row.id,
      connection: $connectionId,
      host: currentLabel,
      isShownMachine: true,
      title: row.title,
      label: row.label ?? null,
      repository: row.repository,
      pinned: row.pinned,
      waiting: row.waiting,
      sent: row.sent,
      created: row.created,
      status: {
        displayStatus: row.status.displayStatus,
        activity: row.status.activity,
        attention: row.status.attention,
        waiting: row.status.waiting,
      },
      agents: row.agents,
      directAgents: row.directAgents,
    }));
    return {
      connectionId: $connectionId,
      hostLabel: currentLabel,
      isLocalHost: $currentHost?.isLocal ?? true,
      principalId: $principal?.principal.id ?? null,
      workspaceId,
      view: view === 'loading' ? 'workspace' : view,
      inboxCount,
      collaboratorOnly: $collaboratorOnly,
      onboarding: $onboarding,
      health: $health,
      canZoomToggle: Boolean(id && $panels.length > 1),
      canNewBrowser: Boolean(
        id && $browser && hasCapability('browserPanel') && !$hidden.includes('browser'),
      ),
      canNewTerminal: Boolean(id && !$guest && !$hidden.includes('shell')),
      rows: mappedRows,
    };
  });

  $effect(() => {
    const payload = reportPayload;
    if (!payload) return;
    void invoke(IPC_CHANNELS.MACHINE_RAIL.BENCH_REPORT, payload).catch(() => {});
  });

  $effect(() => {
    if (!frameHosted || !active) return;
    const api = (
      window as Window & {
        electronAPI?: {
          on?: (channel: string, cb: (payload: unknown) => void) => string;
          offById?: (channel: string, id: string) => void;
        };
      }
    ).electronAPI;
    if (!api?.on) return;
    const listenerId = api.on(IPC_CHANNELS.MACHINE_RAIL.BENCH_COMMAND, (raw: unknown) => {
      const command = raw as BenchFrameCommand;
      if (!command || typeof command !== 'object' || !('type' in command)) return;
      switch (command.type) {
        case 'openWorkspace':
          void openWorkspace(command.workspaceId, command.agentId);
          break;
        case 'setView':
          selectDestination(command.view);
          break;
        case 'newWorkspace':
          store.dispatch(setShowCreateModal(true));
          break;
        case 'openSettings':
          void navigateToSettings();
          break;
        case 'zoomToggle':
          if (id) getPanelKeyboardShortcuts(id)?.executeAction('zoom-toggle');
          break;
        case 'newBrowser':
          if (id) store.dispatch(openWorkspaceBrowser(id, 'about:blank', conversationPanelId(id)));
          break;
        case 'newTerminal':
          if (id) {
            const source = conversationPanelId(id);
            store.dispatch(
              source
                ? createPanelTerminalRequested(id, source, 'adjacent')
                : createPanelTerminalRequested(id),
            );
          }
          break;
        case 'toggleVoice':
          voiceHost?.querySelector('button')?.click();
          break;
        case 'togglePin':
          store.dispatch(togglePinWorkspace(command.workspaceId));
          break;
        case 'newSection':
          void nameSection();
          break;
        case 'workspaceMenuAction':
          handleWorkspaceMenuAction(command.connection, command.workspaceId, command.action);
          break;
        case 'sectionMenuAction':
          handleSectionMenuAction(command.sectionId, command.action);
          break;
      }
    });
    return () => api.offById?.(IPC_CHANNELS.MACHINE_RAIL.BENCH_COMMAND, listenerId);
  });

  setContext('bench-workspace-created', () => {
    if (!active || view !== 'assistant' || $collaboratorOnly || !$scope) return;
    const owner = $scope;
    const connection = $connectionId;
    const ownsNavigation = claimNavigation();
    return (createdId: string) => {
      if (
        !active ||
        view !== 'assistant' ||
        $collaboratorOnly ||
        owner !== $scope ||
        connection !== $connectionId ||
        !ownsNavigation()
      )
        return;
      void openWorkspace(createdId);
    };
  });

  $effect(() => {
    showingWorkspace = view === 'workspace' && !loading && $machineShown;
    if (!active || ($collaboratorOnly && destination === 'assistant')) destination = null;
  });
</script>

<div class="flex h-full min-w-0 bg-sidebar" data-bench>
  {#if !frameHosted && active}
    <BenchNavigation
      bind:this={navigation}
      remote={$remote}
      unavailable={$unavailable}
      {reconnect}
      {active}
      {workspaceId}
      {view}
      onAssistant={$collaboratorOnly ? undefined : () => selectDestination('assistant')}
      onInbox={() => selectDestination('inbox')}
      onLater={() => selectDestination('later')}
      {inboxCount}
      onWorkspace={openWorkspace}
      onRemoteStart={beginSwitch}
    />
  {:else if frameHosted && active && !$collaboratorOnly}
    <div bind:this={voiceHost} class="sr-only">
      <BenchVoice
        workspaceId={view === 'workspace' ? id : ''}
        onAssistant={() => selectDestination('assistant')}
      />
    </div>
  {/if}

  {#if failed}<p role="alert">{failed}</p>{/if}

  {#if view === 'loading' || (view === 'workspace' && loading)}
    <div
      role="status"
      aria-label={m.hud_system_workspacesLoading_label()}
      class="flex min-w-0 flex-1 items-center justify-center rounded-xl bg-background"
      data-bench-loading
    >
      <IntentMarkLoader size={32} />
    </div>
  {:else if active && view === 'assistant' && !$collaboratorOnly}
    <div class="min-w-0 flex-1 py-2 pr-2" class:pl-2={frameHosted}>
      <HomeAssistantPanels><ChiefCard /></HomeAssistantPanels>
    </div>
  {:else if view === 'inbox' || view === 'later'}
    {#key view}
      <BenchInbox
        later={view === 'later'}
        {remoteItems}
        onOpenConversation={openWorkspace}
        openRemote={(row) => void openRemoteRow(row.connection, row.id, row.host)}
      />
    {/key}
  {/if}

  {#if children}
    <div
      class="relative min-w-0 flex-1"
      hidden={view !== 'workspace' || loading}
      inert={view !== 'workspace' || loading}
    >
      {@render children()}
    </div>
  {/if}
</div>
