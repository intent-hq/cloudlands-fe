<script lang="ts">
  /**
   * MachineRail — store-backed wrapper around `MachineRailStrip` with inline
   * menus and `DaemonStatusIndicator`, used by component tests, Playwright CT
   * harnesses, and Sandbox UI previews.
   *
   * In the desktop app itself, the standalone `/frame` page renders
   * `MachineRailStrip` directly from main-projected state, and the shown
   * machine view renders `MachineRailPopups` beside it.
   */
  import { faPlus, faUsers } from '@fortawesome/free-solid-svg-icons';
  import { untrack } from 'svelte';
  import Fa from 'svelte-fa';
  import DeviceIcon from '$lib/components/DeviceIcon.svelte';
  import DaemonStatusIndicator from '$lib/components/layout/DaemonStatusIndicator.svelte';
  import { machineSetupOpened } from '$features/machine-setup/machine-setup-slice';
  import { Button } from '$lib/components/ui/button';
  import Header from '$lib/components/ui/Header.svelte';
  import * as Menu from '$lib/components/ui/menu';
  import {
    formatConnectionLabel,
    formatGuestSessionLabel,
    formatLocalMachineLabel,
  } from '$lib/utils/connection-label';
  import { isMacPlatform } from '$lib/utils/shortcuts';
  import { navigateToSettings } from '$lib/utils/workspace-navigation';
  import { connectionWorkflowRequested } from '$store/renderer/slices/connections/connections-slice';
  import { m } from '$shared/paraglide/messages.js';
  import type { ConnectionRecord } from '$shared/types/connections';
  import type { GuestSessionRecord } from '$shared/types/guest-sessions';
  import type { FrameRailItem } from '$shared/types/machine-rail';
  import {
    selectIsRailMachineShown,
    selectMachineRailCandidates,
    selectMachineRailGuestCandidates,
    selectMachineRailShown,
    railUpdateConsumerId,
    selectMachineRailItems,
    type MachineRailItem,
    type MachineRailItemStatus,
  } from '$store/renderer/slices/machine-rail/machine-rail-selectors';
  import {
    addRailMachineRequested,
    removeRailMachineRequested,
    reorderRailMachinesRequested,
    selectRailMachineRequested,
  } from '$store/renderer/slices/machine-rail/machine-rail-slice';
  import { store as appStore } from '$store/renderer/store';
  import MachineRailStrip from './MachineRailStrip.svelte';

  const railShown$ = selectMachineRailShown();
  const items$ = selectMachineRailItems();
  const candidates$ = selectMachineRailCandidates();
  const guestCandidates$ = selectMachineRailGuestCandidates();
  const isShown$ = selectIsRailMachineShown();

  let strip:
    | {
        getMachineIds(): string[];
        resetPointerState(): void;
        suppressTooltipFor(id: string | null): void;
      }
    | undefined = $state();
  let menuOpen = $state(false);
  let statusMenuOpen = $state(false);
  let itemMenu = $state<{ id: string; anchor: HTMLElement } | null>(null);
  let itemMenuOpen = $state(false);
  let quietAllTooltips = $state(false);
  let wasShown = true;

  const stripItems = $derived<FrameRailItem[]>(
    $items$.map((item) => ({
      id: item.id,
      isLocal: item.record?.isLocal ?? false,
      guest: item.guest !== null,
      label: item.guest ? item.guest.label : (item.record?.label ?? ''),
      hostname: item.guest ? item.guest.hostname : (item.record?.hostname ?? null),
      host: item.guest ? item.guest.host : (item.record?.host ?? null),
      port: item.guest ? item.guest.port : (item.record?.port ?? null),
      accent: item.record?.accent,
      deviceIcon: item.guest ? item.guest.deviceIcon : item.record?.deviceIcon,
      detectedDeviceKind: item.guest
        ? item.guest.detectedDeviceKind
        : item.record?.detectedDeviceKind,
      os: item.record?.hostOs ?? null,
      known: item.record !== null || item.guest !== null,
      ...(item.record?.cloud ? { cloudProblem: item.record.cloud.problem } : {}),
      selected: item.selected,
      status: item.status,
      offline: item.offline,
      degraded: item.degraded,
      updatable: item.updatable,
      updating: item.updating,
      pending: item.pending,
    })),
  );

  const itemsById = $derived(new Map($items$.map((item) => [item.id, item])));
  const itemMenuItem = $derived($items$.find((item) => item.id === itemMenu?.id) ?? null);

  export function getMachineIds(): string[] {
    return strip?.getMachineIds() ?? $items$.map((item) => item.id);
  }

  $effect(() => {
    const shown = $isShown$;
    if (!shown) {
      quietAllTooltips = true;
      untrack(() => strip?.resetPointerState());
    } else if (!wasShown) {
      quietAllTooltips = false;
      untrack(() => strip?.suppressTooltipFor($items$.find((item) => item.own)?.id ?? null));
    }
    wasShown = shown;
  });

  function selectMachine(id: string) {
    appStore.dispatch(selectRailMachineRequested(id));
  }

  function reorderMachines(machineIds: string[]) {
    appStore.dispatch(reorderRailMachinesRequested(machineIds));
  }

  function openItemMenu(_event: MouseEvent, item: FrameRailItem, anchor: HTMLElement) {
    menuOpen = false;
    const storeItem = itemsById.get(item.id);
    if (storeItem?.own) {
      itemMenuOpen = false;
      statusMenuOpen = true;
      return;
    }
    statusMenuOpen = false;
    itemMenu = { id: item.id, anchor };
    itemMenuOpen = true;
  }

  function keepMenuForMacRightClick(event: PointerEvent) {
    const target = event.target instanceof Element ? event.target : null;
    if (isMacPlatform() && event.ctrlKey && target?.closest('[data-testid="machine-rail-item"]')) {
      event.preventDefault();
    }
  }

  function removeFromRail(id: string) {
    statusMenuOpen = false;
    itemMenuOpen = false;
    appStore.dispatch(removeRailMachineRequested(id));
  }

  function requestUpdate(id: string) {
    if ($items$.find((item) => item.id === id)?.updating) return;
    appStore.dispatch(
      connectionWorkflowRequested(railUpdateConsumerId(id), { kind: 'updateBackend', id }),
    );
  }

  function manageMachines(guest: boolean) {
    statusMenuOpen = false;
    itemMenuOpen = false;
    void navigateToSettings({ tab: guest ? 'collaboration' : 'devices' });
  }

  const STATUS_LABELS: Record<MachineRailItemStatus, () => string> = {
    connected: () => m.settings_devices_statusConnected_label(),
    connecting: () => m.settings_devices_statusConnecting_label(),
    disconnected: () => m.settings_devices_statusStandby_label(),
  };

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

<MachineRailStrip
  bind:this={strip}
  shown={$railShown$}
  items={stripItems}
  inlineTooltips
  {quietAllTooltips}
  onSelect={selectMachine}
  onReorder={reorderMachines}
  onOpenItemMenu={openItemMenu}
>
  {#snippet itemExtra(item)}
    {@const storeItem = itemsById.get(item.id)}
    {#if storeItem?.own}
      <span
        class="absolute top-0 right-0 flex size-0 justify-end overflow-hidden"
        aria-hidden={!statusMenuOpen}
      >
        <DaemonStatusIndicator railAnchor bind:open={statusMenuOpen}>
          {#snippet railActions()}
            {@render railMenuActions(storeItem)}
          {/snippet}
        </DaemonStatusIndicator>
      </span>
    {/if}
  {/snippet}

  {#snippet addButton({ tooltipDelay, tooltipDisabled, onHoverStart, onNameOpened, focusClass })}
    <Menu.Root bind:open={menuOpen}>
      <Menu.Trigger>
        {#snippet child({ props })}
          <Button
            {...props}
            variant="ghost"
            size="icon"
            iconOnly
            class={focusClass}
            aria-label={m.machineRail_add_label()}
            tooltip={m.machineRail_add_label()}
            tooltipSide="right"
            tooltipDelayDuration={tooltipDelay}
            tooltipOnOpenChange={onNameOpened}
            {tooltipDisabled}
            onpointerenter={onHoverStart}
            data-testid="machine-rail-add"
          >
            <Fa icon={faPlus} size="sm" />
          </Button>
        {/snippet}
      </Menu.Trigger>
      <Menu.Content side="right" align="start" aria-label={m.machineRail_add_label()}>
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
  {/snippet}

  {#snippet extraContent()}
    <Menu.Root bind:open={itemMenuOpen}>
      <Menu.Content
        side="right"
        align="start"
        customAnchor={itemMenu?.anchor ?? null}
        onInteractOutside={keepMenuForMacRightClick}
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
  {/snippet}
</MachineRailStrip>
