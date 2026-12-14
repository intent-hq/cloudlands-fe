<script module lang="ts">
  // Retained workspace shells share one poller per renderer. The derived
  // store releases its listeners and timer when the last subscriber leaves.
  let sharedRemote: ReturnType<typeof import('./bench-remote').remoteBenchRows> | undefined;
</script>

<script lang="ts">
  import { muteStorageKey, readPersonal, savePersonal } from './bench-personal';
  import { conversationPanelId, renameWorkspaceTitle } from '$features/desktop-views/sdk/workspace';
  import { ChiefCard, HomeAssistantPanels } from '$features/desktop-views/sdk/assistant';
  import { setContext, untrack, type Snippet } from 'svelte';
  import {
    IntentMarkLoader,
    getPanelKeyboardShortcuts,
    prompt,
    notify,
  } from '$features/desktop-views/sdk/ui';
  import { m } from '$shared/paraglide/messages.js';
  import {
    type BenchRendererReport,
    type BenchSidebarRow,
    type BenchViewMode,
  } from '$features/desktop-views/sdk/contracts';
  import {
    claimNavigation,
    openAndShowWorkspace,
    listenForBenchCommands,
    navigateToSettings,
  } from '$features/desktop-views/sdk/navigation';
  import { hasCapability, formatConnectionLabel } from '$features/desktop-views/sdk/platform';
  import {
    benchReportRequested,
    benchLabelRequested,
    benchRenameRequested,
    selectWorkspaceById,
    selectCanUseWorkspaceBrowser,
    selectIsCollaboratorOnlyClient,
    selectIsWorkspaceCollaborator,
    selectWorkspaceListLoadedForBackend,
    selectBenchView,
    selectIsRailMachineShown,
    selectDaemonHealth,
    selectPrincipalSnapshot,
    selectHiddenSidebarTabIds,
    selectOnboardingActive,
    setShowCreateModal,
    setWorkspaceLabel,
    togglePinWorkspace,
    selectPanelIds,
    createPanelTerminalRequested,
    openWorkspaceBrowser,
    openConnectionRequested,
    store,
    selectBackendConnections,
    selectCurrentConnection,
    selectCurrentConnectionId,
  } from '$features/desktop-views/sdk/state';
  import BenchNavigation from './BenchNavigation.svelte';
  import BenchInbox from './BenchInbox.svelte';
  import BenchVoice from './BenchVoice.svelte';
  import { selectHomePersistenceScope } from '$features/desktop-views/sdk/home';
  import {
    setBenchInboxTriage,
    benchMembershipKey,
    initialBenchSectionsState,
    setBenchSections,
    type BenchSectionsState,
    toggleBenchPreference,
  } from '$features/desktop-views/sdk/preferences';
  import { readInboxTriage } from './bench-inbox-triage';
  import { selectBenchInbox, remoteInbox } from './bench-inbox';
  import { selectBenchRows } from './bench-selectors';
  import { remoteBenchRows } from './bench-remote';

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
  const listReady = store.createSelector((state) =>
    selectWorkspaceListLoadedForBackend.select(state, state.connections.windowBackendId),
  )();
  const inbox = selectBenchInbox();
  const scope = selectHomePersistenceScope();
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
    $currentHost && !$currentHost.isLocal ? formatConnectionLabel($currentHost) : m.bench_local(),
  );

  const storageKey = $derived($principal ? 'bench.sections:' + $principal.principal.id : null);

  $effect.pre(() => {
    const key = storageKey;
    if (!frameHosted || !active) return;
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

  const {
    rows: remote,
    markRead: markRemoteRead,
    unavailable,
    reconnect,
  } = (sharedRemote ??= remoteBenchRows(selectBackendConnections(), connectionId, scope));
  const remoteItems = $derived(active ? remoteInbox($remote, storageKey ? $personal : null) : []);
  let navigation = $state<BenchNavigation>();
  let voiceHost = $state<HTMLDivElement>();

  let destination = $state<'assistant' | 'inbox' | null>(null);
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
      (total, item) => total + item.events.filter((event) => event.kind !== 'update').length,
      remoteItems.filter((item) => !item.update).length,
    ),
  );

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

  async function editWorkspace(
    connection: string,
    workspaceId: string,
    action: string,
    currentTitle?: string,
  ) {
    const owner = storageKey;
    const source = $connectionId;
    if (!owner || !source) return;
    if (action === 'rename') {
      const title = (
        await prompt({
          title: m.chat_toolClassifier_renameWorkspace_label(),
          field: { required: true, initialValue: currentTitle ?? '' },
        })
      )?.trim();
      if (!title || title === currentTitle || owner !== storageKey || source !== $connectionId)
        return;
      if (!connection || connection === source) {
        const workspace = selectWorkspaceById.select(store.state, workspaceId);
        if (!workspace) return notify.error(m.workspace_client_updateFailed_error());
        await renameWorkspaceTitle(workspace, title);
        return;
      }
      store.dispatch(benchRenameRequested(connection, workspaceId, title, source));
      return;
    }
    let label: string | null;
    if (action === 'label-clear') label = null;
    else if (action === 'label-new') {
      const value = await prompt({
        title: m.home_workspaceLabel_dialog_title(),
        field: { required: true, initialValue: '' },
      });
      if (!value?.trim() || owner !== storageKey || source !== $connectionId) return;
      label = value.trim();
      if (label.toLowerCase() === 'pinned')
        return notify.error(m.home_workspaceLabel_error_reserved());
      if ([...label].length > 64)
        return notify.error(m.home_workspaceLabel_error_tooLong({ max: '64' }));
    } else if (action.startsWith('label:')) label = action.slice(6);
    else return;
    if (!connection || connection === source) {
      store.dispatch(setWorkspaceLabel(workspaceId, label));
      return;
    }
    store.dispatch(benchLabelRequested(connection, workspaceId, label));
  }

  function handleWorkspaceMenuAction(
    connection: string,
    wsId: string,
    action: string,
    title?: string,
  ) {
    const key = benchMembershipKey(connection || $connectionId, wsId);
    if (action === 'follow' || action === 'mute') {
      const field = action === 'follow' ? 'following' : 'muted';
      changeSections(toggleBenchPreference($personal, field, [key]));
      return;
    }
    void editWorkspace(connection, wsId, action, title);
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
    // An empty list is authoritative only after this machine's first workspace load.
    if (!frameHosted || !active || !$listReady) return null;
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
      remoteUnreadKeys: remoteItems
        .filter((item) => item.kind === 'unread')
        .map(({ row }) => benchMembershipKey(row.connection, row.id)),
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
    store.dispatch(benchReportRequested(payload));
  });

  $effect(() => {
    if (!frameHosted || !active) return;
    return listenForBenchCommands((command) => {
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
        case 'workspaceMenuAction':
          handleWorkspaceMenuAction(
            command.connection,
            command.workspaceId,
            command.action,
            command.title,
          );
          break;
      }
    });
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
      {inboxCount}
      onWorkspace={openWorkspace}
      onWorkspaceAction={editWorkspace}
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
  {:else if view === 'inbox'}
    {#key view}
      <BenchInbox
        {remoteItems}
        {markRemoteRead}
        onMute={(workspaceId, connection = $connectionId) =>
          handleWorkspaceMenuAction(connection, workspaceId, 'mute')}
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
