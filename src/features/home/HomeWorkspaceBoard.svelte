<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import Fa from '$lib/components/shared/icons/FaWrapper.svelte';
  import { faArrowDown, faArrowUp } from '$lib/icons/phosphor-icons';
  import { HOME_SET_ASIDE_GROUP } from './home-set-aside';
  import HomeWorkspaceCard from './HomeWorkspaceCard.svelte';
  import type { Workspace } from '$shared/types';
  import { WorkspaceStatusEnum } from '$shared/types';
  import { m } from '$shared/paraglide/messages.js';
  import { getHomeTriageGroup } from './home-model';
  import type { HomeDoubleClickOpener } from './home-workspace-opening';

  let {
    workspaces,
    pinnedIds = [],
    selectedIds,
    onselect,
    ontoggleselect,
    onrangeselect,
    onopen,
    onopenbackground,
    doubleClick,
    oncontextmenu,
    archived = false,
    showRepository = true,
    showRepositoryOwner = true,
    groups,
    aside = [],
    dragScope = null,
    ontoggleaside,
  }: {
    workspaces: Workspace[];
    pinnedIds?: readonly string[];
    /** The previewed card, or every card of a Cmd/Ctrl-click multi-selection. */
    selectedIds: readonly string[];
    onselect: (id: string) => void;
    ontoggleselect: (id: string) => void;
    onrangeselect: (id: string) => void;
    onopen: (id: string) => void;
    onopenbackground: (id: string) => void;
    /** Home's double-click opener; card clicks arm it. */
    doubleClick: HomeDoubleClickOpener;
    oncontextmenu?: (event: MouseEvent | KeyboardEvent, workspace: Workspace) => void;
    archived?: boolean;
    showRepository?: boolean;
    showRepositoryOwner?: boolean;
    groups?: { id: string; label: string; items: Workspace[] }[];
    aside?: Workspace[];
    dragScope?: string | null;
    ontoggleaside?: (workspace: Workspace, focusMoved?: boolean, expectedScope?: string) => void;
  } = $props();
  const asideIds = $derived(new Set(aside.map((workspace) => workspace.id)));
  const CARD_DRAG_TYPE = 'application/x-intent-home-workspace';
  let drag = $state<{ workspaceId: string; scope: string; token: string } | null>(null);
  let dropActive = $state(false);
  /** A click that ends a drag is swallowed (the card re-arms it on pointer down). */
  const dragClick = { active: false };
  function column(workspace: Workspace): string {
    // A Retired workspace (its folder was purged, PROTOCOL §5.1) is archived.
    if (
      workspace.status === WorkspaceStatusEnum.Archived ||
      workspace.status === WorkspaceStatusEnum.Retired
    )
      return 'archived';
    const group = getHomeTriageGroup(workspace);
    return group === 'blocked'
      ? 'needs-you'
      : group === 'done' || group === 'idle'
        ? 'inactive'
        : group;
  }
  function canDrag(workspace: Workspace): boolean {
    return (
      dragScope !== null &&
      !!ontoggleaside &&
      !archived &&
      column(workspace) !== 'archived' &&
      !asideIds.has(workspace.id)
    );
  }
  const draggedWorkspace = $derived(
    drag && drag.scope === dragScope
      ? workspaces.find((workspace) => workspace.id === drag?.workspaceId && canDrag(workspace))
      : undefined,
  );
  function finishDrag() {
    drag = null;
    dropActive = false;
  }
  $effect(() => {
    if (drag && !draggedWorkspace) finishDrag();
  });
  function startDrag(event: DragEvent, workspace: Workspace) {
    if (!canDrag(workspace) || dragScope === null || !event.dataTransfer) {
      event.preventDefault();
      return;
    }
    event.stopPropagation();
    const token = globalThis.crypto.randomUUID();
    drag = { workspaceId: workspace.id, scope: dragScope, token };
    dragClick.active = true;
    event.dataTransfer.clearData();
    event.dataTransfer.setData(CARD_DRAG_TYPE, token);
    event.dataTransfer.effectAllowed = 'move';
    if (event.currentTarget instanceof HTMLElement) {
      const bounds = event.currentTarget.getBoundingClientRect();
      event.dataTransfer.setDragImage(
        event.currentTarget,
        Math.max(0, event.clientX - bounds.left),
        Math.max(0, event.clientY - bounds.top),
      );
    }
  }
  function dragOver(event: DragEvent) {
    event.preventDefault();
    if (!draggedWorkspace || !event.dataTransfer?.types.includes(CARD_DRAG_TYPE)) {
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
      dropActive = false;
      return;
    }
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    dropActive = true;
  }
  function dragLeave(event: DragEvent) {
    if (!(event.currentTarget instanceof HTMLElement)) return;
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))
      return;
    const bounds = event.currentTarget.getBoundingClientRect();
    if (
      event.clientX < bounds.left ||
      event.clientX >= bounds.right ||
      event.clientY < bounds.top ||
      event.clientY >= bounds.bottom
    )
      dropActive = false;
  }
  function dropWorkspace(event: DragEvent) {
    const workspace = draggedWorkspace;
    const scope = drag?.scope;
    const valid = workspace && drag && event.dataTransfer?.getData(CARD_DRAG_TYPE) === drag.token;
    finishDrag();
    event.preventDefault();
    if (!valid || !scope) return;
    event.stopPropagation();
    ontoggleaside?.(workspace, true, scope);
  }
  const columns = $derived(
    archived
      ? [{ id: 'archived', label: m.home_filter_archived() }]
      : [
          { id: 'needs-you', label: m.home_filter_attention() },
          { id: 'running', label: m.home_filter_running() },
          { id: 'waiting', label: m.home_filter_waiting() },
          { id: 'inactive', label: m.home_board_done_idle() },
        ],
  );
  const activeColumns = $derived(
    groups ??
      columns.map((group) => ({
        ...group,
        items: workspaces.filter((workspace) => column(workspace) === group.id),
      })),
  );
  const displayColumns = $derived(
    archived || (aside.length === 0 && !draggedWorkspace)
      ? activeColumns
      : [
          ...activeColumns,
          { id: HOME_SET_ASIDE_GROUP, label: m.home_setAside_action_label(), items: aside },
        ],
  );
</script>

<svelte:window
  ondragend={finishDrag}
  ondrop={finishDrag}
  onblur={finishDrag}
  onkeydown={(event) => {
    if (event.key === 'Escape') finishDrag();
  }}
/>

{#snippet card(workspace: Workspace)}
  {@const pinned = pinnedIds.includes(workspace.id)}
  <div class="home-board-item" class:home-board-card-dragging={drag?.workspaceId === workspace.id}>
    <HomeWorkspaceCard
      {workspace}
      {pinned}
      selected={selectedIds.includes(workspace.id)}
      {showRepository}
      {showRepositoryOwner}
      {onselect}
      {ontoggleselect}
      {onrangeselect}
      {onopen}
      {onopenbackground}
      {doubleClick}
      {oncontextmenu}
      draggable={canDrag(workspace)}
      ondragstart={(event) => startDrag(event, workspace)}
      ondragend={finishDrag}
      suppressClick={dragClick}
    />
    {#if ontoggleaside && !archived && column(workspace) !== 'archived'}
      {@const label = asideIds.has(workspace.id)
        ? m.home_setAside_bringBack_label()
        : m.home_setAside_action_label()}
      <span class="home-aside-control"
        ><Button
          variant="plain"
          size="icon-compact"
          iconOnly
          type="button"
          class="home-aside-action"
          aria-label={label}
          tooltip={label}
          data-home-set-aside-action={workspace.id}
          onclick={() => ontoggleaside(workspace)}
          ><Fa
            icon={asideIds.has(workspace.id) ? faArrowUp : faArrowDown}
            class="size-3.5"
          /></Button
        ></span
      >
    {/if}
  </div>
{/snippet}

<div
  class="min-h-0 min-w-0 flex-1 overflow-auto px-6 pb-5"
  data-home-board
  data-home-dragging={drag?.workspaceId}
  aria-label={m.home_board_view()}
>
  <div
    class="grid w-full content-start grid-cols-[repeat(auto-fit,minmax(min(100%,10rem),1fr))] gap-3"
  >
    {#each displayColumns as group (group.id)}
      {@const items = group.items}
      {@const isAside = group.id === HOME_SET_ASIDE_GROUP}
      <section
        class="flex min-w-0 flex-col self-stretch"
        class:rounded-xl={isAside}
        class:home-board-aside-column={isAside}
        class:home-board-drop-ready={isAside && !!draggedWorkspace}
        class:home-board-drop-active={isAside && dropActive && !!draggedWorkspace}
        aria-label={group.label}
        data-home-set-aside={isAside ? true : undefined}
        data-home-drop-active={isAside && dropActive && draggedWorkspace ? true : undefined}
        ondragenter={isAside ? dragOver : undefined}
        ondragover={isAside ? dragOver : undefined}
        ondragleave={isAside ? dragLeave : undefined}
        ondrop={isAside ? dropWorkspace : undefined}
      >
        <h3
          class="sticky top-0 z-20 flex min-w-0 items-center gap-2 [overflow-wrap:anywhere] bg-background px-2 py-3 type-caption font-medium"
          class:rounded-t-xl={isAside}
          class:text-muted-foreground={isAside}
        >
          {group.label}
        </h3>
        <div class="flex flex-col gap-2 pb-2" data-home-workspace-list>
          {#each items as workspace (workspace.id)}
            {@render card(workspace)}
          {:else}
            <p class="sr-only">
              {m.home_board_empty_column()}
            </p>
          {/each}
        </div>
      </section>
    {/each}
  </div>
</div>
