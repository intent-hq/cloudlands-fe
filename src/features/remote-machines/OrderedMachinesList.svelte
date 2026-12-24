<!--
  Settings → Machines with `machineOrder: 1`: the current host's runners, every
  place it can run agents, in its stored order (PROTOCOL `methods/nodes.md` →
  "Ordered machine list"). New agents start on the first row that can take them.
  The owner reorders by dragging a row's handle or with the Move up / Move
  down items of its menu; each move sends the whole list. Members read it.
  The caller renders each row's content and merges the controls it gets.
  With `machineStrategy: 1` the runner order switch sits below the rows.
-->
<script lang="ts">
  import { tick, type Snippet } from 'svelte';
  import { Fa } from 'svelte-fa';
  import { ListView, type ActionDefinition } from '$lib/components/patterns/collection';
  import { faArrowDown, faArrowUp, faGripLines } from '$lib/icons/phosphor-icons';
  import { cn } from '$lib/utils';
  import { m } from '$shared/paraglide/messages.js';
  import {
    defaultMachineRole,
    machineOrderId,
    machineOrderKey,
    parseMachineRole,
    type MachineOrderKey,
    type MachineOrderRow,
    type MachineRole,
    type MachineStrategy,
  } from '$shared/types/remote-machines';
  import { store as appStore } from '$store/renderer/store';
  import type { MachineOrderControls } from './machine-order-controls';
  import { moveMachineOrder, stepMachineOrder } from './machine-order';
  import { machineOrderSetRequested, machineRoleSetRequested } from './remote-machines-slice';
  import MachineStrategyPicker from './MachineStrategyPicker.svelte';

  const MOVE_UP = 'order:move-up';
  const MOVE_DOWN = 'order:move-down';
  const ROLE_PREFIX = 'order:role:';

  let {
    rows,
    backendLabel,
    owner,
    saving = false,
    strategy = null,
    strategySaving = false,
    rolesVisible = false,
    roleSaving = {},
    machineRow,
    footer,
    addRow,
  }: {
    rows: readonly MachineOrderRow[];
    backendLabel: string;
    /** The backend's owner: may reorder once there are two rows. */
    owner: boolean;
    /** A reorder is in flight: moves wait for it. */
    saving?: boolean;
    /** Where new agents start (`machineStrategy: 1`); null hides the picker. */
    strategy?: MachineStrategy | null;
    /** A strategy change is in flight. */
    strategySaving?: boolean;
    /** Per-runner placement role controls (`machineRoles: 1`). */
    rolesVisible?: boolean;
    /** In-flight role saves keyed by `machineOrderId(row)`. */
    roleSaving?: Record<string, string>;
    machineRow: Snippet<[MachineOrderRow, MachineOrderControls]>;
    /** Extra content after the rows (a new cloud entry's setup form). */
    footer?: Snippet;
    /** The list's last row, which adds a runner; gets whether drag handles show. */
    addRow?: Snippet<[boolean]>;
  } = $props();

  const showHandles = $derived(owner && rows.length > 1 && strategy !== 'leastBusy');
  const canReorder = $derived(showHandles && !strategySaving);
  let draggedId = $state<string | null>(null);
  let dragOverId = $state<string | null>(null);
  let dragOverPosition = $state<'before' | 'after' | null>(null);
  let announcement = $state('');
  let listElement = $state<HTMLElement | null>(null);

  function send(order: MachineOrderKey[] | null, id: string) {
    if (!order || saving || !canReorder) return false;
    appStore.dispatch(machineOrderSetRequested(order));
    const position = order.findIndex((key) => machineOrderId(key) === id) + 1;
    const name = rows.find((entry) => machineOrderId(entry) === id)?.name ?? '';
    announcement = m.remoteMachines_order_announcement({ name, position });
    return true;
  }

  async function step(id: string, direction: -1 | 1) {
    if (!send(stepMachineOrder(rows, id, direction), id)) return;
    // The row moved under its open menu: give focus back to its menu button.
    await tick();
    listElement
      ?.querySelector<HTMLElement>(
        `[data-machine-order-row="${CSS.escape(id)}"] [data-slot="row-actions"] [aria-haspopup="menu"]`,
      )
      ?.focus();
  }

  function controlsFor(entry: MachineOrderRow, index: number): MachineOrderControls {
    const id = machineOrderId(entry);
    const key = machineOrderKey(entry);
    const roleValue: MachineRole = entry.role ?? defaultMachineRole(entry);
    const actions: ActionDefinition[] = [];
    if (canReorder) {
      actions.push(
        {
          id: MOVE_UP,
          label: m.remoteMachines_order_moveUp_label(),
          icon: faArrowUp,
          disabled: saving || index === 0,
        },
        {
          id: MOVE_DOWN,
          label: m.remoteMachines_order_moveDown_label(),
          icon: faArrowDown,
          disabled: saving || index === rows.length - 1,
        },
      );
    }
    if (rolesVisible) {
      actions.push({
        kind: 'radio-group',
        id: 'order:role',
        label: m.remoteMachines_role_menu_label(),
        value: roleValue,
        disabled: !owner || Boolean(roleSaving[id]),
        children: [
          {
            kind: 'radio',
            id: `${ROLE_PREFIX}auto`,
            value: 'auto',
            label: m.remoteMachines_role_auto_label(),
            description: m.remoteMachines_role_auto_description(),
          },
          {
            kind: 'radio',
            id: `${ROLE_PREFIX}overflow`,
            value: 'overflow',
            label: m.remoteMachines_role_overflow_label(),
            description: m.remoteMachines_role_overflow_description(),
          },
          {
            kind: 'radio',
            id: `${ROLE_PREFIX}onRequest`,
            value: 'onRequest',
            label: m.remoteMachines_role_onRequest_label(),
            description: m.remoteMachines_role_onRequest_description(),
          },
        ],
      });
    }
    return {
      actions,
      onAction: (action) => {
        if (action === MOVE_UP || action === MOVE_DOWN) {
          void step(id, action === MOVE_UP ? -1 : 1);
          return true;
        }
        if (action.startsWith(ROLE_PREFIX)) {
          const nextRole = parseMachineRole(action.slice(ROLE_PREFIX.length));
          if (nextRole && owner && !roleSaving[id] && nextRole !== roleValue) {
            appStore.dispatch(machineRoleSetRequested(key, nextRole));
          }
          return true;
        }
        return false;
      },
    };
  }

  function dropPosition(event: DragEvent, element: HTMLElement): 'before' | 'after' {
    const rect = element.getBoundingClientRect();
    const y = Number.isFinite(event.clientY) ? event.clientY : rect.top;
    return y <= rect.top + rect.height / 2 ? 'before' : 'after';
  }

  function handleDragStart(event: DragEvent, id: string) {
    if (saving || !canReorder) {
      event.preventDefault();
      return;
    }
    draggedId = id;
    if (!event.dataTransfer) return;
    event.dataTransfer.setData('text/plain', id);
    event.dataTransfer.effectAllowed = 'move';
    const element = (event.currentTarget as HTMLElement | null)?.closest<HTMLElement>(
      '[data-machine-order-row]',
    );
    if (element && typeof event.dataTransfer.setDragImage === 'function')
      event.dataTransfer.setDragImage(element, 16, element.offsetHeight / 2);
  }

  function handleDragOver(event: DragEvent, id: string) {
    if (!draggedId) return;
    if (draggedId === id) {
      dragOverId = null;
      dragOverPosition = null;
      return;
    }
    event.preventDefault();
    dragOverId = id;
    dragOverPosition = dropPosition(event, event.currentTarget as HTMLElement);
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  }

  function handleDrop(event: DragEvent, targetId: string) {
    if (!draggedId) return;
    event.preventDefault();
    const position =
      dragOverId === targetId && dragOverPosition
        ? dragOverPosition
        : dropPosition(event, event.currentTarget as HTMLElement);
    send(moveMachineOrder(rows, draggedId, targetId, position), draggedId);
    handleDragEnd();
  }

  function handleDragEnd() {
    draggedId = null;
    dragOverId = null;
    dragOverPosition = null;
  }
</script>

<section
  class="space-y-3"
  aria-labelledby="machine-order-title"
  data-machine-order-section
  bind:this={listElement}
>
  <div>
    <h2 id="machine-order-title" class="type-title text-foreground">
      {m.nodes_section_title()}
    </h2>
    <p class="max-w-2xl type-body text-muted-foreground">
      {owner
        ? m.remoteMachines_order_description()
        : m.remoteMachines_order_readOnly_description({ backend: backendLabel })}
    </p>
  </div>
  <div class="overflow-visible rounded-xl border border-border bg-card">
    <ListView
      virtualize={false}
      items={rows}
      getKey={machineOrderId}
      getText={(entry) => entry.name}
      status="ready"
      ariaLabel={m.nodes_section_title()}
      class="overflow-visible [&>div>div[aria-hidden=true]]:hidden"
    >
      {#snippet row({ item, index })}
        {@const id = machineOrderId(item)}
        <!-- svelte-ignore a11y_no_static_element_interactions (drop target; keyboard moves are the row menu's Move up / Move down) -->
        <div
          class={cn(
            'relative flex items-stretch transition-opacity data-[dragging=true]:opacity-60',
            index > 0 && 'border-t border-border',
          )}
          data-machine-order-row={id}
          data-machine-order-kind={item.kind}
          data-dragging={(canReorder && draggedId === id) || undefined}
          ondragover={canReorder ? (event) => handleDragOver(event, id) : undefined}
          ondrop={canReorder ? (event) => handleDrop(event, id) : undefined}
        >
          {#if canReorder && dragOverId === id && dragOverPosition}
            <div
              data-machine-order-insertion
              data-position={dragOverPosition}
              class={cn(
                'pointer-events-none absolute right-2 left-2 z-10 h-0.5 rounded-full bg-primary',
                dragOverPosition === 'before' ? 'top-0' : 'bottom-0',
              )}
            ></div>
          {/if}
          {#if showHandles}
            <!-- svelte-ignore a11y_no_static_element_interactions (pointer drag handle; the row menu holds the keyboard equivalent) -->
            <span
              class={cn(
                'flex w-6 shrink-0 items-start justify-center pt-4 pl-2 text-muted-foreground',
                saving || !canReorder
                  ? 'cursor-default opacity-50'
                  : 'cursor-grab active:cursor-grabbing',
              )}
              draggable={canReorder && !saving ? 'true' : 'false'}
              aria-hidden="true"
              data-machine-order-handle
              ondragstart={(event) => handleDragStart(event, id)}
              ondragend={handleDragEnd}
            >
              <Fa icon={faGripLines} class="size-3" />
            </span>
          {/if}
          <div class="min-w-0 flex-1">
            {@render machineRow(item, controlsFor(item, index))}
          </div>
        </div>
      {/snippet}
    </ListView>
    {@render footer?.()}
    {#if addRow}
      <div class={cn(rows.length > 0 && 'border-t border-border')}>
        {@render addRow(showHandles)}
      </div>
    {/if}
  </div>
  {#if strategy}
    <MachineStrategyPicker {strategy} {owner} saving={strategySaving} />
  {/if}
  {#if canReorder}
    <span class="sr-only" aria-live="polite">{announcement}</span>
  {/if}
</section>
