<script lang="ts">
  import { tick } from 'svelte';
  import { notify } from '$lib/components/patterns/notify';
  import { Button } from '$lib/components/ui/button';
  import { m } from '$shared/paraglide/messages.js';
  import { store } from '$store/renderer/store';
  import HomeWorkspaceDetail from '$features/home/HomeWorkspaceDetail.svelte';
  import { setHomePreviewAgent } from '$features/home/home-workspaces-slice';
  import { selectHomePersistenceScope } from '$features/home/home-workspaces-selectors';
  import { changeInboxTriage } from './bench-inbox-triage';
  import { selectBenchInbox } from './bench-inbox';

  import type { RemoteRow } from './bench-remote';
  let {
    later = false,
    remoteItems,
    openRemote,
    onOpenConversation,
  }: {
    later?: boolean;
    remoteItems: { row: RemoteRow; update: boolean }[];
    openRemote: (row: RemoteRow) => void;
    onOpenConversation: (workspaceId: string, agentId?: string) => void;
  } = $props();
  const inbox = selectBenchInbox();
  let selectedId = $state<string | null>(null);
  const scope = selectHomePersistenceScope();
  function triage(id: string, until: number | null) {
    if (!$scope) return;
    const undo = changeInboxTriage($scope, id, until);
    notify.undoable(m.bench_inbox_changed(), {
      undoLabel: m.bench_section_undo(),
      onUndo: () => undo(selectHomePersistenceScope.select(store.state)),
    });
  }
  let trigger: HTMLElement | undefined;
  let preview = $state<HTMLDivElement>();
  async function closePreview() {
    selectedId = null;
    await tick();
    trigger?.focus();
  }
  const events = $derived(
    $inbox.flatMap((item) => item.events.map((event) => ({ ...event, workspace: item.workspace }))),
  );
  const visible = $derived(events.filter((event) => event.snoozed === later));
  const selected = $derived(visible.find((item) => item.id === selectedId));
  $effect(() => {
    if (selectedId && !selected) selectedId = null;
  });
  const groups = $derived(
    later
      ? [{ label: m.bench_later(), items: visible }]
      : [
          { label: m.bench_needsMe(), items: visible.filter((event) => event.kind !== 'update') },
          { label: m.bench_updates(), items: visible.filter((event) => event.kind === 'update') },
        ],
  );
</script>

<section class="flex h-full min-h-0 min-w-0 flex-1" data-bench-inbox>
  <div class="min-w-0 flex-1 overflow-y-auto p-4" class:previewing={!!selected}>
    {#each groups as group, index (group.label)}
      {@const summaries = later ? [] : remoteItems.filter((item) => item.update === (index === 1))}
      <h2 class="mb-2 font-semibold">{group.label}</h2>
      {#each summaries as { row } (JSON.stringify([row.connection, row.id]))}
        <Button
          variant="ghost"
          class="mb-2 flex w-full min-w-0 justify-start gap-3"
          onclick={() => openRemote(row)}
        >
          <span class="truncate">{row.title}</span>
          <span class="ml-auto shrink-0 text-muted-foreground">{row.host}</span>
        </Button>
      {/each}
      {#each group.items as item (item.id)}
        <div class="mb-2 flex items-center gap-1">
          <Button
            variant="ghost"
            class="min-w-0 flex-1 justify-start"
            onclick={async (event) => {
              trigger =
                event.currentTarget instanceof HTMLElement ? event.currentTarget : undefined;
              if (item.agentId)
                store.dispatch(setHomePreviewAgent(item.workspace.id, item.agentId));
              selectedId = item.id;
              await tick();
              if (!trigger?.getClientRects().length) preview?.querySelector('button')?.focus();
            }}
          >
            <span class="min-w-0 text-left">
              <span class="block truncate">{item.workspace.title}</span>
              <span class="block truncate text-muted-foreground"
                >{item.kind === 'approval'
                  ? m.bench_inbox_approval()
                  : item.kind === 'failed'
                    ? `${m.bench_inbox_failed()}: ${item.reason ?? ''}`
                    : item.reason || m.bench_inbox_update()}</span
              >
            </span>
          </Button>
          {#if item.kind !== 'approval' && !later}
            <Button variant="ghost" size="sm" disabled={!$scope} onclick={() => triage(item.id, 0)}>
              {m.bench_inbox_done()}
            </Button>
          {/if}
          <Button
            variant="ghost"
            size="sm"
            disabled={!$scope}
            onclick={() => triage(item.id, later ? null : Date.now() + 3_600_000)}
          >
            {later ? m.bench_inbox_resume() : m.bench_inbox_snooze()}
          </Button>
        </div>
      {:else}
        {#if !summaries.length}<p class="text-ui text-muted-foreground mb-4">
            {m.bench_inbox_empty()}
          </p>{/if}
      {/each}
    {/each}
  </div>
  {#if selected}
    <div bind:this={preview} class="min-w-0 flex-[2] border-l border-border">
      {#key selected.workspace.id}
        <HomeWorkspaceDetail
          {onOpenConversation}
          workspace={selected.workspace}
          onclose={closePreview}
        />
      {/key}
    </div>
  {/if}
</section>

<style>
  [data-bench-inbox] {
    container-type: inline-size;
  }
  @container (max-width: 760px) {
    .previewing {
      display: none;
    }
  }
</style>
