<script lang="ts">
  import { setContext, type Snippet } from 'svelte';
  import { Button } from '$lib/components/ui/button';
  import { m } from '$shared/paraglide/messages.js';
  import { claimNavigation, openAndShowWorkspace } from '$lib/utils/show-workspace';
  import HomeAssistantPanels from '$features/home/HomeAssistantPanels.svelte';
  import ChiefCard from '$lib/components/layout/sidebar-nav/cards/ChiefCard.svelte';
  import { selectIsCollaboratorOnlyClient } from '$store/renderer/slices/workspace/workspace-selectors';
  import BenchNavigation from './BenchNavigation.svelte';
  import BenchInbox from './BenchInbox.svelte';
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
    children,
    showingWorkspace = $bindable(true),
  }: {
    workspaceId?: string;
    active?: boolean;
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
  } = remoteBenchRows(selectBackendConnections(), connectionId, scope);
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
  const view = $derived(
    destination ?? (workspaceId ? 'workspace' : $collaboratorOnly ? 'unread' : 'assistant'),
  );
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
      void openAndShowWorkspace(id, { query: { bench: '1' } }).then((opened) => {
        if (opened && view === 'assistant') destination = null;
      });
    };
  });
  $effect(() => {
    showingWorkspace = view === 'workspace';
    if (!active || view !== 'unread') orderUnread = createUnreadOrder();
    if (!active || ($collaboratorOnly && destination === 'assistant')) destination = null;
  });
</script>

<div class="flex h-full min-w-0 bg-sidebar" data-bench>
  <BenchNavigation
    bind:this={navigation}
    remote={active ? $remote : []}
    unavailable={$unavailable}
    {reconnect}
    {active}
    {workspaceId}
    {view}
    onAssistant={$collaboratorOnly ? undefined : () => (destination = 'assistant')}
    onUnread={() => (destination = 'unread')}
    onInbox={() => (destination = 'inbox')}
    onLater={() => (destination = 'later')}
    inboxCount={$inbox.reduce(
      (total, item) =>
        total + item.events.filter((event) => !event.snoozed && event.kind !== 'update').length,
      remoteItems.filter((item) => !item.update).length,
    )}
    onWorkspace={() => (destination = null)}
  />
  {#if active && view === 'assistant' && !$collaboratorOnly}
    <div class="min-w-0 flex-1 py-2 pr-2">
      <HomeAssistantPanels><ChiefCard /></HomeAssistantPanels>
    </div>
  {:else if view === 'inbox' || view === 'later'}
    {#key view}<BenchInbox
        later={view === 'later'}
        {remoteItems}
        onOpenConversation={(id, agent) => {
          destination = null;
          void openAndShowWorkspace(id, { query: agent ? { bench: '1', agent } : { bench: '1' } });
        }}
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
              destination = null;
              void openAndShowWorkspace(row.id, { query: { bench: '1' } });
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
                destination = null;
                void openAndShowWorkspace(row.id, { query: { bench: '1', agent: agent.id } });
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
    <div class="relative min-w-0 flex-1" hidden={view !== 'workspace'} inert={view !== 'workspace'}>
      {@render children()}
    </div>
  {/if}
</div>
