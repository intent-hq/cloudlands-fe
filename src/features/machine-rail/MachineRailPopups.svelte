<script lang="ts">
  /**
   * MachineRailPopups — shown-view popup host for the standalone frame machine
   * rail.
   *
   * Because `/frame` sits behind child machine `WebContentsView`s, any DOM
   * menu or tooltip wider than the 56px rail strip would be clipped. Main
   * relays popup and tooltip commands (`machine-rail:popup-command`) to the
   * shown machine view, which renders them here anchored at `left: 0` (right
   * beside the rail) with full Intent styling and `DaemonStatusIndicator`
   * health/modals intact.
   */
  import { faPlus, faUsers } from '@fortawesome/free-solid-svg-icons';
  import { tick, untrack } from 'svelte';
  import Fa from 'svelte-fa';
  import DeviceIcon from '$lib/components/DeviceIcon.svelte';
  import DaemonStatusIndicator from '$lib/components/layout/DaemonStatusIndicator.svelte';
  import { machineSetupOpened } from '$features/machine-setup/machine-setup-slice';
  import Header from '$lib/components/ui/Header.svelte';
  import * as Menu from '$lib/components/ui/menu';
  import {
    formatConnectionLabel,
    formatGuestSessionLabel,
    formatLocalMachineLabel,
  } from '$lib/utils/connection-label';
  import { navigateToSettings } from '$lib/utils/workspace-navigation';
  import { connectionWorkflowRequested } from '$store/renderer/slices/connections/connections-slice';
  import {
    railUpdateConsumerId,
    selectMachineRailCandidates,
    selectMachineRailGuestCandidates,
    selectMachineRailItems,
    selectMachineRailPopupEvent,
    selectMachineRailShown,
    type MachineRailItem,
    type MachineRailItemStatus,
  } from '$store/renderer/slices/machine-rail/machine-rail-selectors';
  import {
    addRailMachineRequested,
    removeRailMachineRequested,
  } from '$store/renderer/slices/machine-rail/machine-rail-slice';
  import { selectZoomFactor } from '$store/renderer/slices/user-preferences/user-preferences-selectors';
  import { store as appStore } from '$store/renderer/store';
  import { m } from '$shared/paraglide/messages.js';
  import type { ConnectionRecord } from '$shared/types/connections';
  import type { GuestSessionRecord } from '$shared/types/guest-sessions';
  import type { FrameRailPopupCommand } from '$shared/types/machine-rail';

  const railShown$ = selectMachineRailShown();
  const items$ = selectMachineRailItems();
  const candidates$ = selectMachineRailCandidates();
  const guestCandidates$ = selectMachineRailGuestCandidates();
  const zoomFactor$ = selectZoomFactor();
  const popupEvent$ = selectMachineRailPopupEvent();

  let addMenuOpen = $state(false);
  let addMenuY = $state(0);
  let addAnchorEl = $state<HTMLElement | null>(null);

  let statusMenuOpen = $state(false);
  let statusMenuY = $state(0);

  let itemMenuOpen = $state(false);
  let itemMenuId = $state<string | null>(null);
  let itemMenuY = $state(0);
  let itemAnchorEl = $state<HTMLElement | null>(null);

  let tooltip = $state<{ label: string; y: number } | null>(null);

  const ownItem = $derived($items$.find((item) => item.own) ?? null);
  const itemMenuItem = $derived(
    itemMenuId ? ($items$.find((item) => item.id === itemMenuId) ?? null) : null,
  );
  const anyMenuOpen = $derived(addMenuOpen || statusMenuOpen || itemMenuOpen);

  function scaledY(frameY: number): number {
    const zoom = $zoomFactor$ || 1;
    return Math.max(0, frameY / zoom);
  }

  function closeAllMenus() {
    addMenuOpen = false;
    statusMenuOpen = false;
    itemMenuOpen = false;
  }

  function handleCommand(command: FrameRailPopupCommand) {
    if (command.kind === 'close') {
      closeAllMenus();
      tooltip = null;
      return;
    }
    if (command.kind === 'tooltip-clear') {
      tooltip = null;
      return;
    }
    if (command.kind === 'tooltip') {
      if (!anyMenuOpen) tooltip = { label: command.label, y: command.y };
      return;
    }
    tooltip = null;
    if (command.kind === 'add-menu') {
      statusMenuOpen = false;
      itemMenuOpen = false;
      if (addMenuOpen) {
        addMenuOpen = false;
        return;
      }
      addMenuY = command.y;
      addMenuOpen = true;
      return;
    }
    if (command.kind === 'item-menu') {
      addMenuOpen = false;
      const target = $items$.find((item) => item.id === command.id);
      if (!target) return;
      if (target.own) {
        itemMenuOpen = false;
        const reopen = statusMenuOpen && statusMenuY !== command.y;
        statusMenuY = command.y;
        if (reopen) {
          statusMenuOpen = false;
          void tick().then(() => {
            statusMenuOpen = true;
          });
        } else {
          statusMenuOpen = true;
        }
        return;
      }
      statusMenuOpen = false;
      itemMenuId = target.id;
      itemMenuY = command.y;
      itemMenuOpen = true;
    }
  }

  let lastPopupSeq = 0;
  $effect(() => {
    const event = $popupEvent$;
    if (!event || event.seq === lastPopupSeq) return;
    lastPopupSeq = event.seq;
    untrack(() => handleCommand(event.command));
  });

  // Reset transient popup/tooltip state whenever the rail hides or the targeted
  // machine leaves the rail externally, so stale overlays never resurface later.
  $effect(() => {
    if (!$railShown$) {
      closeAllMenus();
      tooltip = null;
    }
  });

  $effect(() => {
    if (itemMenuOpen && !itemMenuItem) {
      itemMenuOpen = false;
      itemMenuId = null;
    }
  });

  function removeFromRail(id: string) {
    closeAllMenus();
    appStore.dispatch(removeRailMachineRequested(id));
  }

  function requestUpdate(id: string) {
    if ($items$.find((item) => item.id === id)?.updating) return;
    appStore.dispatch(
      connectionWorkflowRequested(railUpdateConsumerId(id), { kind: 'updateBackend', id }),
    );
  }

  function manageMachines(guest: boolean) {
    closeAllMenus();
    void navigateToSettings({ tab: guest ? 'collaboration' : 'devices' });
  }

  const STATUS_LABELS: Record<MachineRailItemStatus, () => string> = {
    connected: () => m.settings_devices_statusConnected_label(),
    connecting: () => m.settings_devices_statusConnecting_label(),
    disconnected: () => m.settings_devices_statusStandby_label(),
  };

  // Menus open via IPC after a click in `/frame`, so Chromium treats the
  // programmatic container focus as `:focus-visible` even for pointer clicks.
  const railMenuContentClass =
    'focus-visible:border-border focus-visible:outline-none focus-visible:outline-0';

  function machineName(record: ConnectionRecord | null): string {
    if (!record) return m.machineRail_item_unknown_label();
    return record.isLocal ? formatLocalMachineLabel(record) : formatConnectionLabel(record);
  }

  function itemName(item: MachineRailItem): string {
    return item.guest ? formatGuestSessionLabel(item.guest) : machineName(item.record);
  }
</script>

{#snippet railMenuActions(item: MachineRailItem)}
  {#if item.updatable}
    <Menu.Item
      class="w-full cursor-pointer text-xs px-2 py-1.5"
      data-testid="machine-rail-menu-update"
      disabled={item.updating}
      onSelect={() => requestUpdate(item.id)}
    >
      {item.updating ? m.settings_devices_updating_label() : m.layout_daemonStatus_update_action()}
    </Menu.Item>
  {/if}
  <Menu.Item
    class="w-full cursor-pointer text-xs px-2 py-1.5"
    data-testid="machine-rail-menu-remove"
    onSelect={() => removeFromRail(item.id)}
  >
    {m.machineRail_remove_header()}
  </Menu.Item>
  <Menu.Item
    class="w-full cursor-pointer text-xs px-2 py-1.5"
    data-testid="machine-rail-menu-manage"
    onSelect={() => manageMachines(!!item.guest)}
  >
    {item.guest
      ? m.layout_daemonStatus_manageGuestSessions_action()
      : m.layout_daemonStatus_manageDevices_action()}
  </Menu.Item>
{/snippet}

{#snippet guestIcon(guest: GuestSessionRecord, size: number, className: string)}
  {#if (guest.deviceIcon && guest.deviceIcon !== 'auto') || guest.detectedDeviceKind}
    <DeviceIcon record={guest} {size} class={className} />
  {:else}
    <Fa icon={faUsers} class={className} />
  {/if}
{/snippet}

{#if $railShown$}
  <!-- Zero-size fixed anchors along the left edge (x = 0 = right edge of the standalone rail).
       Keyed by coordinate/id so Floating UI gets a fresh anchor element and immediately re-measures
       when switching directly between machines or moving anchor positions. -->
  {#key addMenuY}
    <span
      bind:this={addAnchorEl}
      class="pointer-events-none fixed left-0 size-0"
      style:top="{scaledY(addMenuY)}px"
      data-testid="machine-rail-add-anchor"
      aria-hidden="true"
    ></span>
  {/key}

  {#key `${itemMenuId ?? ''}:${itemMenuY}`}
    <span
      bind:this={itemAnchorEl}
      class="pointer-events-none fixed left-0 size-0"
      style:top="{scaledY(itemMenuY)}px"
      data-testid="machine-rail-item-anchor"
      aria-hidden="true"
    ></span>
  {/key}

  {#if ownItem}
    <span
      class="fixed left-0 flex size-0 justify-end overflow-hidden"
      style:top="{scaledY(statusMenuY)}px"
      aria-hidden={!statusMenuOpen}
    >
      <DaemonStatusIndicator railAnchor bind:open={statusMenuOpen}>
        {#snippet railActions()}
          {@render railMenuActions(ownItem)}
        {/snippet}
      </DaemonStatusIndicator>
    </span>
  {/if}

  <Menu.Root bind:open={addMenuOpen}>
    <Menu.Content
      side="right"
      align="start"
      customAnchor={addAnchorEl}
      class={railMenuContentClass}
      aria-label={m.machineRail_add_label()}
      data-testid="machine-rail-add-menu"
    >
      {#if $candidates$.length > 0}
        <Header class="px-2 pt-1.5 pb-0.5" size={6}>{m.machineRail_add_header()}</Header>
        {#each $candidates$ as candidate (candidate.id)}
          <Menu.Item
            data-testid="machine-rail-add-item"
            data-machine-id={candidate.id}
            onSelect={() => appStore.dispatch(addRailMachineRequested(candidate.id))}
          >
            {#snippet leading()}
              <DeviceIcon record={candidate} size={16} class="text-foreground" />
            {/snippet}
            <span class="min-w-0 flex-1 truncate">{machineName(candidate)}</span>
          </Menu.Item>
        {/each}
        <Menu.Separator />
      {/if}
      {#if $guestCandidates$.length > 0}
        <Header class="px-2 pt-1.5 pb-0.5" size={6}
          >{m.layout_daemonStatus_guestSessions_header()}</Header
        >
        {#each $guestCandidates$ as candidate (candidate.id)}
          <Menu.Item
            data-testid="machine-rail-add-item"
            data-machine-id={candidate.id}
            onSelect={() => appStore.dispatch(addRailMachineRequested(candidate.id))}
          >
            {#snippet leading()}
              {@render guestIcon(candidate, 16, 'text-foreground')}
            {/snippet}
            <span class="min-w-0 flex-1 truncate">{formatGuestSessionLabel(candidate)}</span>
          </Menu.Item>
        {/each}
        <Menu.Separator />
      {/if}
      <Menu.Item
        data-testid="machine-rail-add-new"
        onSelect={() => appStore.dispatch(machineSetupOpened())}
      >
        {#snippet leading()}
          <Fa icon={faPlus} size="sm" />
        {/snippet}
        {m.settings_devices_add_label()}
      </Menu.Item>
      {#if $items$.length > 0}
        <Menu.Separator />
        <Header class="px-2 pt-1.5 pb-0.5" size={6}>{m.machineRail_remove_header()}</Header>
        {#each $items$ as item (item.id)}
          <Menu.Item
            data-testid="machine-rail-remove-item"
            data-machine-id={item.id}
            onSelect={() => removeFromRail(item.id)}
          >
            {#snippet leading()}
              {#if item.guest}
                {@render guestIcon(item.guest, 16, 'text-foreground')}
              {:else}
                <DeviceIcon record={item.record ?? {}} size={16} class="text-foreground" />
              {/if}
            {/snippet}
            <span class="min-w-0 flex-1 truncate">{itemName(item)}</span>
          </Menu.Item>
        {/each}
      {/if}
    </Menu.Content>
  </Menu.Root>

  <Menu.Root bind:open={itemMenuOpen}>
    <Menu.Content
      side="right"
      align="start"
      customAnchor={itemAnchorEl}
      class={railMenuContentClass}
      aria-label={itemMenuItem ? itemName(itemMenuItem) : undefined}
      data-testid="machine-rail-item-menu"
    >
      {#if itemMenuItem}
        <div class="px-2 py-1.5 text-xs" data-testid="machine-rail-menu-status">
          {m.layout_daemonStatus_statusSummary_label({
            status: STATUS_LABELS[itemMenuItem.status](),
          })}
        </div>
        <Menu.Separator />
        {@render railMenuActions(itemMenuItem)}
      {/if}
    </Menu.Content>
  </Menu.Root>

  {#if tooltip && !anyMenuOpen}
    <div
      role="tooltip"
      data-slot="tooltip-content"
      data-testid="machine-rail-tooltip"
      data-overlay-surface
      class="pointer-events-none fixed left-1.5 -translate-y-1/2 surface-inverse overlay-surface type-caption z-(--layer-tooltip) w-fit max-w-xs whitespace-pre-wrap text-balance px-2 py-1"
      style:top="{scaledY(tooltip.y)}px"
    >
      {tooltip.label}
    </div>
  {/if}
{/if}
