<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import { m } from '$shared/paraglide/messages.js';
  import { store } from '$store/renderer/store';
  import HomeWorkspaceDetail from '$features/home/HomeWorkspaceDetail.svelte';
  import { setHomePreviewAgent } from '$features/home/home-workspaces-slice';
  import {
    setHomeWorkspaceAsideWithUndo,
    bringBackHomeWorkspaceNow,
  } from '$features/home/home-set-aside';
  import { selectBenchInbox } from './bench-inbox';

  let { later = false }: { later?: boolean } = $props();
  const inbox = selectBenchInbox();
  let selectedId = $state<string | null>(null);
  const selected = $derived($inbox.find((item) => item.workspace.id === selectedId));
  const groups = $derived(
    later
      ? [{ label: m.bench_later(), items: $inbox.filter((item) => item.aside) }]
      : [
          {
            label: m.bench_needsMe(),
            items: $inbox.filter((item) => !item.aside && item.count > 0),
          },
          {
            label: m.bench_updates(),
            items: $inbox.filter((item) => !item.aside && !item.count && item.update),
          },
        ],
  );
</script>

<section class="flex h-full min-h-0 min-w-0 flex-1" data-bench-inbox>
  <div class="min-w-0 flex-1 overflow-y-auto p-4">
    {#each groups as group (group.label)}
      <h2 class="mb-2 font-semibold">{group.label}</h2>
      {#each group.items as item (item.workspace.id)}
        <div class="mb-2 flex items-center gap-1">
          <Button
            variant="ghost"
            class="min-w-0 flex-1 justify-start"
            onclick={() => {
              if (item.agentId)
                store.dispatch(setHomePreviewAgent(item.workspace.id, item.agentId));
              selectedId = item.workspace.id;
            }}
          >
            <span class="truncate">{item.workspace.title}</span>
            {#if item.count}<span class="text-muted-foreground">{item.count}</span>{/if}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onclick={() =>
              item.aside
                ? bringBackHomeWorkspaceNow(item.workspace.id)
                : setHomeWorkspaceAsideWithUndo(item.workspace)}
          >
            {item.aside ? m.home_setAside_bringBack_label() : m.home_setAside_action_label()}
          </Button>
        </div>
      {:else}
        <p class="text-ui text-muted-foreground mb-4">{m.bench_inbox_empty()}</p>
      {/each}
    {/each}
  </div>
  {#if selected}
    <div class="min-w-0 flex-[2] border-l border-border">
      {#key selected.workspace.id}
        <HomeWorkspaceDetail workspace={selected.workspace} onclose={() => (selectedId = null)} />
      {/key}
    </div>
  {/if}
</section>
