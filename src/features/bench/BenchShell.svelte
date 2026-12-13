<script module lang="ts">
  // Retained workspace shells share one poller per renderer. The derived
  // store releases its listeners and timer when the last subscriber leaves.
  let sharedRemote: ReturnType<typeof import('./bench-remote').remoteBenchRows> | undefined;
</script>

<script lang="ts">
  import { setContext, type Snippet } from 'svelte';
  import { IntentMarkLoader } from '$lib/components/ui/indicators';
  import { Button } from '$lib/components/ui/button';
  import { m } from '$shared/paraglide/messages.js';
  import { claimNavigation, openAndShowWorkspace } from '$lib/utils/show-workspace';
  import HomeAssistantPanels from '$features/home/HomeAssistantPanels.svelte';
  import ChiefCard from '$lib/components/layout/sidebar-nav/cards/ChiefCard.svelte';
  import { selectIsCollaboratorOnlyClient } from '$store/renderer/slices/workspace/workspace-selectors';
  import BenchNavigation from './BenchNavigation.svelte';
  import BenchInbox from './BenchInbox.svelte';
  import { selectIsRailMachineShown } from '$store/renderer/slices/machine-rail/machine-rail-selectors';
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
  import { createUnreadOrder } from './bench-order';
  import { formatConnectionLabel } from '$lib/utils/connection-label';
  import { benchActivity, benchMembershipKey } from './bench-sections-slice';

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
  const collaboratorOnly = selectIsCollaboratorOnlyClient();
  const rows = selectBenchRows();
  const inbox = selectBenchInbox();
  const scope = selectHomePersistenceScope();
  const triage = store.createSelector((state) => state.benchInbox)();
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
  const connectionId = selectCurrentConnectionId();
  const {
    rows: remote,
    unavailable,
    reconnect,
  } = (sharedRemote ??= remoteBenchRows(selectBackendConnections(), connectionId, scope));
  const personal = store.createSelector((state) => state.benchSections)();
  const remoteItems = $derived(active ? remoteInbox($remote, $personal) : []);
  let navigation: BenchNavigation;
  const currentHost = selectCurrentConnection();
  const currentLabel = $derived(
    $currentHost && !$currentHost.isLocal
      ? formatConnectionLabel($currentHost)
      : m.layout_daemonStatus_localConnection_label(),
  );
  let orderUnread = $state.raw(createUnreadOrder());
  const unread = $derived(
    orderUnread(
      [
        ...$rows.map((row) => ({ ...row, connection: '', host: currentLabel })),
        ...(active ? $remote : []),
      ].filter(
        (row) =>
          benchActivity(
            $personal,
            benchMembershipKey(row.connection || $connectionId, row.id),
            row.waiting,
          ).waiting,
      ),
      active ? JSON.stringify([$scope, $connectionId, workspaceId]) : null,
    ),
  );
  let destination = $state<'assistant' | 'unread' | 'inbox' | 'later' | null>(null);
  const machineShown = selectIsRailMachineShown();
  const pendingMachine = store.createSelector((state) => state.machineRail.pendingId)();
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
  async function openWorkspace(id: string, agent?: string) {
    if (id === workspaceId && !agent) return selectDestination(null);
    const finish = beginSwitch();
    const token = pending;
    try {
      const opened = await openAndShowWorkspace(id, {
        query: agent ? { bench: '1', agent } : { bench: '1' },
      });
      if (pending === token && opened) destination = null;
    } catch {
      if (pending === token) failed = m.workspace_loader_errorLoading_title();
    } finally {
      finish();
    }
  }
  const view = $derived(
    pending || ($pendingMachine && !destination)
      ? 'loading'
      : (destination ?? (workspaceId ? 'workspace' : $collaboratorOnly ? 'unread' : 'assistant')),
  );
  $effect(() => {
    if (!active || !$machineShown) {
      pending = null;
      failed = '';
      destination = null;
    }
  });
  setContext('bench-workspace-created', () => {
    if (!active || view !== 'assistant' || $collaboratorOnly || !$scope) return;
    const owner = $scope;
    const connection = $connectionId;
    const ownsNavigation = claimNavigation();
    return (id: string) => {
      if (
        !active ||
        view !== 'assistant' ||
        $collaboratorOnly ||
        owner !== $scope ||
        connection !== $connectionId ||
        !ownsNavigation()
      )
        return;
      void openWorkspace(id);
    };
  });
  $effect(() => {
    showingWorkspace = view === 'workspace' && !loading && $machineShown;
    if (!active || view !== 'unread') orderUnread = createUnreadOrder();
    if (!active || ($collaboratorOnly && destination === 'assistant')) destination = null;
  });
</script>

<div class="flex h-full min-w-0 bg-sidebar" data-bench>
  {#if active}
    <BenchNavigation
      bind:this={navigation}
      remote={$remote}
      unavailable={$unavailable}
      {reconnect}
      {active}
      {workspaceId}
      {view}
      onAssistant={$collaboratorOnly ? undefined : () => selectDestination('assistant')}
      onUnread={() => selectDestination('unread')}
      onInbox={() => selectDestination('inbox')}
      onLater={() => selectDestination('later')}
      inboxCount={$inbox.reduce(
        (total, item) =>
          total + item.events.filter((event) => !event.snoozed && event.kind !== 'update').length,
        remoteItems.filter((item) => !item.update).length,
      )}
      onWorkspace={openWorkspace}
      onRemoteStart={beginSwitch}
    />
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
    <div class="min-w-0 flex-1 py-2 pr-2">
      <HomeAssistantPanels><ChiefCard /></HomeAssistantPanels>
    </div>
  {:else if view === 'inbox' || view === 'later'}
    {#key view}<BenchInbox
        later={view === 'later'}
        {remoteItems}
        onOpenConversation={openWorkspace}
        openRemote={(row) => navigation.openRemote(row.connection, row.id, row.host)}
      />{/key}
  {:else if view === 'unread'}
    <section class="m-2 min-w-0 flex-1 overflow-y-auto rounded-xl bg-background p-5">
      <h1 class="mb-4 font-semibold">{m.home_filter_unread()}</h1>
      {#each unread as row (JSON.stringify([row.connection, row.id]))}
        {#if !row.unread.length}
          <Button
            variant="ghost"
            size="sm"
            class="w-full justify-start font-semibold"
            title={row.title + ' · ' + row.host}
            onclick={() => {
              if (row.connection)
                return void navigation.openRemote(row.connection, row.id, row.host);
              void openWorkspace(row.id);
            }}
          >
            <span class="truncate">{row.title}</span>
            {#if row.connection || $remote.length}
              <span class="ml-auto max-w-[38%] truncate text-xs font-normal text-muted-foreground"
                >{row.host}</span
              >
            {/if}
          </Button>
        {:else}
          <h2 class="text-ui text-muted-foreground mt-3 mb-1 truncate">
            {row.title}{#if $remote.length}
              · {row.host}{/if}
          </h2>
          {#each row.unread as agent (agent.id)}
            <Button
              variant="ghost"
              size="sm"
              class="w-full justify-start font-semibold"
              onclick={() => {
                void openWorkspace(row.id, agent.id);
              }}
            >
              <span class="truncate">{agent.name}</span>
            </Button>
          {/each}
        {/if}
      {:else}
        <p class="text-ui text-muted-foreground">
          {m.hardwareConsole_actionKey_noUnreadAgents_message()}
        </p>
      {/each}
    </section>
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
