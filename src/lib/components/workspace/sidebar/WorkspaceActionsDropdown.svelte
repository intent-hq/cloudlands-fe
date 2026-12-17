<script lang="ts">
  import { writable } from 'svelte/store';
  import { newWorkspaceFromMenuItem } from '$features/workspace-lineage/open-new-workspace-from';
  import { selectCanStartWorkspaceFrom } from '$features/workspace-lineage/workspace-lineage-selectors';
  import { faGlobe, faRightFromBracket } from '@fortawesome/free-solid-svg-icons';
  import KebabIcon from '$lib/components/icons/KebabIcon.svelte';
  import SidebarIcon from '$lib/components/icons/SidebarIcon.svelte';
  import { Button } from '$lib/components/ui/button';
  import { IntentMarkLoader } from '$lib/components/ui/indicators';
  import DropdownMenu from '$lib/components/ui/dropdown-menu.svelte';
  import WorkspaceActionsMenu, {
    type MenuAction,
  } from '$features/workspace/components/WorkspaceActionsMenu.svelte';
  import SetPrimaryClientConfirmDialog from '$lib/components/workspace/SetPrimaryClientConfirmDialog.svelte';
  import BulkActionConfirmDialog from '$lib/components/modals/BulkActionConfirmDialog.svelte';
  import { resolveDrivingClientSwitch } from '$lib/components/workspace/driving-indicator';
  import { logger } from '$lib/utils/client-logger';
  import { m } from '$shared/paraglide/messages.js';
  import {
    createWorkspaceLifecycleItems,
    createWorkspaceShareItem,
    createWorkspaceTransferItem,
    joinWorkspaceActionSections,
    toMenuActions,
  } from '$features/workspace/menu/workspace-menu';
  import { createWorkspaceMicroKeyMenu } from '$features/hardware-console/assignment/workspace-key-menu';
  import { microConnectedReadable } from '$features/hardware-console/device/connection-status';
  import { moveHomeMenuVisible } from '$features/workspace-home/workspace-home';
  import { moveHomeMenuAction } from '$features/workspace-home/workspace-home-menu';
  import {
    captureLeaveWorkspaceTarget,
    confirmLeaveWorkspace,
    type LeaveWorkspaceTarget,
  } from '$features/workspace-sharing/leave-workspace';
  import { store as appStore } from '$store/renderer/store';
  import { selectSidebarSide } from '$store/renderer/slices/ui-layout/ui-layout-selectors';
  import {
    toggleSidebar,
    toggleSidebarSide,
  } from '$store/renderer/slices/ui-layout/ui-layout-slice';
  import {
    requestDeleteWorkspace,
    requestUnarchiveWorkspace,
  } from '$store/renderer/slices/workspace-operations/workspace-operations-slice';
  import {
    selectCanSetWorkspacePrimaryClient,
    selectCanShareWorkspace,
    selectHidesOwnerWorkspaceActions,
    selectWorkspaceById,
  } from '$store/renderer/slices/workspace/workspace-selectors';
  import {
    selectCanSetWorkspaceAutoArchive,
    selectWorkspaceAutoArchiveDisabled,
  } from '$store/renderer/slices/sidebar-nav/sidebar-nav-selectors';
  import {
    selectWorkspaceDrivingClient,
    selectWorkspaceBrowserSelectionKnown,
    selectOwnClientIdConfirmed,
    selectOwnClientLacksBrowserExec,
  } from '$store/renderer/slices/browser-clients/browser-clients-selectors';
  import { setWorkspaceBrowserClientRequested } from '$store/renderer/slices/browser-clients/browser-clients-slice';
  import {
    selectCanLeaveWorkspace,
    selectIsLeavingWorkspace,
  } from '$store/renderer/slices/guest-sessions/guest-sessions-selectors';
  import {
    selectHostRole,
    selectPrincipalActionContext,
  } from '$store/renderer/slices/principal/principal-selectors';

  interface Props {
    workspaceId?: string;
    placement?: 'header' | 'rail';
    tooltipDisabled?: boolean;
  }

  let { workspaceId, placement = 'header', tooltipDisabled = false }: Props = $props();

  const workspaceIdStore = writable('');
  $effect(() => {
    workspaceIdStore.set(workspaceId ?? '');
  });

  const sidebarSide$ = selectSidebarSide();
  const workspace = selectWorkspaceById(workspaceIdStore);
  // Owner-only actions (Transfer/Download, Archive, Delete) are refused by the
  // daemon for collaborators (`require_owner`), so the menu hides them up front.
  const hidesOwnerActions$ = selectHidesOwnerWorkspaceActions(workspaceIdStore);

  let isDeleting = $state(false);
  let dropdownOpen = $state(false);

  async function handleDelete() {
    if (isDeleting || !$workspace) return;

    try {
      isDeleting = true;
      appStore.dispatch(requestDeleteWorkspace($workspace.id));
    } catch (error) {
      logger.error('Failed to delete workspace:', error);
    } finally {
      isDeleting = false;
    }
  }

  function handleUnarchive() {
    if (!$workspace) return;
    appStore.dispatch(requestUnarchiveWorkspace($workspace.id));
  }

  function handleDropdownClose() {
    dropdownOpen = false;
  }

  const sidebarToggleAction: MenuAction = {
    id: 'toggle-sidebar',
    label: m.ui_sidebar_toggle_label(),
    iconSnippet: sidebarToggleIconSnippet,
    shortcut: 'mod+b',
    onClick: () => {
      appStore.dispatch(toggleSidebar());
    },
  };

  const sidebarSideAction: MenuAction = $derived({
    id: 'move-sidebar',
    label:
      $sidebarSide$ === 'left'
        ? m.workspace_sidebarHeader_moveSidebarRight_label()
        : m.workspace_sidebarHeader_moveSidebarLeft_label(),
    iconSnippet: sidebarSideIconSnippet,
    onClick: () => {
      appStore.dispatch(toggleSidebarSide());
    },
  });

  // Owner-only (PROTOCOL §5.1 `myRole`): a missing role never offers Share, and
  // neither does a guest window or a window whose identity has not settled
  // (`selectHidesOwnerWorkspaceActions`), whatever `myRole` the row carries.
  // On top of that the Multiplayer lab must be on: with it off (the default)
  // even the owner gets no Share item.
  const canShare$ = selectCanShareWorkspace(workspaceIdStore);
  // Workspace lineage: "New workspace from this…" (`workspaceLineage: 1`, creation allowed).
  const canStartFrom$ = selectCanStartWorkspaceFrom(workspaceIdStore);
  // Guest-only counterpart of Share (see `leave-workspace.ts`).
  const canLeave$ = selectCanLeaveWorkspace(workspaceIdStore);
  const leaving$ = selectIsLeavingWorkspace(workspaceIdStore);
  let leaveDialogOpen = $state(false);
  let leaveTarget = $state<LeaveWorkspaceTarget | null>(null);
  const leaveAction: MenuAction | null = $derived(
    $canLeave$
      ? {
          id: 'leave-workspace',
          label: $leaving$
            ? m.settings_guestSessions_leaving_label()
            : m.workspace_leave_menu_label(),
          icon: faRightFromBracket,
          dividerBefore: true,
          variant: 'destructive',
          disabled: $leaving$,
          onClick: () => {
            leaveTarget = captureLeaveWorkspaceTarget($workspace);
            leaveDialogOpen = leaveTarget !== null;
          },
        }
      : null,
  );

  const ownClientIdConfirmed$ = selectOwnClientIdConfirmed();
  const browserSelectionKnown$ = selectWorkspaceBrowserSelectionKnown(workspaceIdStore);
  const drivingClient$ = selectWorkspaceDrivingClient(workspaceIdStore);
  const canSetPrimaryClient$ = selectCanSetWorkspacePrimaryClient(workspaceIdStore);
  const principalActionContext$ = selectPrincipalActionContext();
  const primaryAlreadySelected = $derived(
    Boolean(
      $ownClientIdConfirmed$ &&
      $drivingClient$.ownClientId &&
      $drivingClient$.pinnedClientId === $drivingClient$.ownClientId,
    ),
  );
  const canSetPrimaryClient = $derived(
    Boolean(
      workspaceId &&
      $canSetPrimaryClient$ &&
      $browserSelectionKnown$ &&
      $ownClientIdConfirmed$ &&
      !primaryAlreadySelected &&
      $drivingClient$.eligibleClients.some(
        (client) => client.clientId === $drivingClient$.ownClientId && client.connected,
      ),
    ),
  );

  // Recovery remains discoverable even when a stale claimed-tab host leaves
  // driving unresolved. Only explicit confirmation can pin and re-home tabs.
  let pendingPrimaryClient = $state<{
    workspaceId: string;
    clientId: string;
    context: string | null;
  } | null>(null);

  const primaryClient = $derived(resolveDrivingClientSwitch($drivingClient$));
  // A saved self pin stays selected while its browser is offline.
  const primaryClientHere = $derived(
    primaryAlreadySelected || (primaryClient.mode === 'here' && $drivingClient$.driving !== null),
  );
  const primaryClientOffline = $derived(primaryClient.mode === 'offline');
  const hostRole$ = selectHostRole();
  const ownClientLacksBrowserExec$ = selectOwnClientLacksBrowserExec(workspaceIdStore);
  // Explain only stable blocks; loading and reconnecting stay quietly unavailable.
  const thisAppUnavailableReason = $derived(
    canSetPrimaryClient || primaryClientHere
      ? undefined
      : $hostRole$ === 'guest'
        ? m.workspace_drivingClient_guestReason_description()
        : $ownClientLacksBrowserExec$
          ? m.workspace_drivingClient_noBrowserReason_description()
          : undefined,
  );

  function requestSetPrimaryClient() {
    if (!workspaceId || !canSetPrimaryClient) return;
    pendingPrimaryClient = {
      workspaceId,
      clientId: $drivingClient$.ownClientId,
      context: $principalActionContext$,
    };
  }

  // The menu names the current primary; choosing this app still asks for confirmation.
  const primaryClientAction: MenuAction = $derived({
    id: 'primary-client',
    label: m.workspace_drivingClient_menu_label(),
    icon: faGlobe,
    detail: primaryClientOffline
      ? m.workspace_drivingClient_offline_label()
      : primaryClientHere
        ? m.workspace_drivingClient_thisApp_label()
        : primaryClient.mode === 'elsewhere'
          ? primaryClient.hostName
          : undefined,
    detailTone: primaryClientOffline ? 'danger' : undefined,
    note: primaryClientOffline
      ? $drivingClient$.routedVia === 'tabs' && canSetPrimaryClient
        ? m.workspace_drivingClient_offlineTabHost_description()
        : m.workspace_drivingClient_offline_description()
      : m.workspace_drivingClient_menu_description(),
    selection: 'single',
    onClick: () => {},
    submenu: [
      {
        id: 'primary-client-this-app',
        label: m.workspace_drivingClient_thisApp_label(),
        checked: primaryClientHere,
        disabled: !canSetPrimaryClient,
        disabledReason: thisAppUnavailableReason,
        onClick: requestSetPrimaryClient,
      },
      ...(primaryClient.mode === 'elsewhere' && !primaryClientHere
        ? [
            {
              id: 'primary-client-current',
              label: primaryClient.hostName,
              checked: true,
              onClick: () => {},
            },
          ]
        : []),
    ],
  });

  function handleConfirmSetPrimaryClient() {
    const pending = pendingPrimaryClient;
    pendingPrimaryClient = null;
    // A backend change can precede the rendered selector update.
    if (
      !pending ||
      !canSetPrimaryClient ||
      pending.workspaceId !== workspaceId ||
      pending.clientId !== $drivingClient$.ownClientId ||
      pending.context !== $principalActionContext$ ||
      pending.context !== selectPrincipalActionContext.select(appStore.state)
    )
      return;
    appStore.dispatch(setWorkspaceBrowserClientRequested(pending.workspaceId, pending.clientId));
  }

  const microConnected$ = microConnectedReadable();
  const canSetAutoArchive$ = selectCanSetWorkspaceAutoArchive(workspaceIdStore);
  const autoArchiveDisabled$ = selectWorkspaceAutoArchiveDisabled(workspaceIdStore);

  // Same section order as the workspace right-click menus (`workspace-menu.ts`);
  // the file actions sit between `leadingActions` and `additionalActions`.
  const menuSections = $derived.by(() => {
    // Rebuilt on open; the stores read here keep an open menu current.
    void dropdownOpen;
    void $canShare$;
    void $hidesOwnerActions$;
    void $canSetAutoArchive$;
    void $autoArchiveDisabled$;
    void $canStartFrom$;
    const current = $workspace;
    const onClose = handleDropdownClose;
    const share = current ? createWorkspaceShareItem(current, { onClose }) : null;
    const transfer = current ? createWorkspaceTransferItem(current, { onClose }) : null;
    const newFrom =
      current && $canStartFrom$ ? newWorkspaceFromMenuItem(current, { onClose }) : null;
    const leading = joinWorkspaceActionSections({
      open: toMenuActions(newFrom ? [newFrom] : []),
      organize: current
        ? toMenuActions(
            createWorkspaceMicroKeyMenu(current.id, { connected: $microConnected$, onClose }),
          )
        : [],
      people: [
        ...toMenuActions(share ? [share] : []),
        primaryClientAction,
        ...toMenuActions(transfer ? [transfer] : []),
        ...(workspaceId && moveHomeMenuVisible(current, !$hidesOwnerActions$)
          ? [moveHomeMenuAction(workspaceId)]
          : []),
      ],
    });
    const trailing = joinWorkspaceActionSections({
      window: [sidebarToggleAction, sidebarSideAction],
      lifecycle: [
        ...(current
          ? toMenuActions(
              createWorkspaceLifecycleItems(current, {
                onClose,
                onUnarchive: () => void handleUnarchive(),
                onDelete: () => void handleDelete(),
              }),
            )
          : []),
        ...(leaveAction ? [leaveAction] : []),
      ],
    });
    trailing[0] = { ...trailing[0], dividerBefore: true };
    return { leading, trailing };
  });
</script>

{#snippet sidebarToggleIconSnippet()}
  <SidebarIcon size={16} side={$sidebarSide$} class="text-muted-foreground" />
{/snippet}

{#snippet sidebarSideIconSnippet()}
  <SidebarIcon
    size={16}
    side={$sidebarSide$ === 'left' ? 'right' : 'left'}
    class="text-muted-foreground"
  />
{/snippet}

<span class="relative inline-flex" data-workspace-actions-dropdown={placement}>
  <DropdownMenu
    bind:open={dropdownOpen}
    side={placement === 'rail' ? ($sidebarSide$ === 'left' ? 'right' : 'left') : 'bottom'}
  >
    {#snippet trigger({ props })}
      {#if placement === 'rail'}
        <Button
          {...props}
          variant="ghost"
          size="icon"
          iconOnly
          data-sidebar-rail-actions
          data-workspace-actions-trigger
          aria-label={m.workspace_progressCard_actions_ariaLabel()}
          tooltip={m.workspace_progressCard_actions_ariaLabel()}
          {tooltipDisabled}
          disabled={isDeleting}
        >
          {#if isDeleting}
            <IntentMarkLoader size={14} />
          {:else}
            <KebabIcon orientation="horizontal" />
          {/if}
        </Button>
      {:else}
        <Button
          {...props}
          variant="ghost-light"
          size="icon-sm"
          data-workspace-actions-kebab
          data-workspace-actions-trigger
          aria-label={m.workspace_progressCard_actions_ariaLabel()}
          class="opacity-50 group-hover:opacity-70 hover:opacity-100! transition-opacity duration-spring-moderate ease-spring-moderate motion-reduce:transition-none hover:bg-transparent hover:border-none"
          disabled={isDeleting}
        >
          {#if isDeleting}
            <IntentMarkLoader size={14} />
          {:else}
            <KebabIcon />
          {/if}
        </Button>
      {/if}
    {/snippet}

    {#snippet content()}
      <div
        class="min-w-48 w-max"
        style="max-width: min(20rem, calc(var(--bits-dropdown-menu-content-available-width, 100vw) - 0.625rem))"
      >
        <WorkspaceActionsMenu
          layout="editors-submenu"
          filePath={$workspace?.worktreePath ||
            $workspace?.repositoryPath ||
            $workspace?.path ||
            ''}
          workspaceId={$workspace?.id || workspaceId || ''}
          isDirectory={true}
          isWorkspaceRoot={true}
          onClose={handleDropdownClose}
          showDeleteOption={false}
          showFileNameCopy={false}
          showFileActions={true}
          leadingActions={menuSections.leading}
          additionalActions={menuSections.trailing}
        />
      </div>
    {/snippet}
  </DropdownMenu>
  {#if primaryClientOffline}
    <span
      aria-hidden="true"
      data-workspace-primary-client-offline
      class="pointer-events-none absolute top-1 right-1 size-1.5 rounded-full bg-danger"
    ></span>
  {/if}
</span>

<BulkActionConfirmDialog
  bind:open={leaveDialogOpen}
  title={m.settings_guestSessions_leaveWorkspaceConfirm_title()}
  description={m.settings_guestSessions_leaveWorkspaceConfirm_description({
    workspace: leaveTarget?.workspaceTitle ?? '',
    name: leaveTarget?.sessionLabel ?? '',
  })}
  confirmText={m.settings_guestSessions_leaveWorkspace_label()}
  variant="destructive"
  onConfirm={() => {
    leaveDialogOpen = false;
    void confirmLeaveWorkspace(leaveTarget);
  }}
/>

{#if pendingPrimaryClient}
  <SetPrimaryClientConfirmDialog
    open
    currentHost={primaryClient.mode === 'here'
      ? undefined
      : $drivingClient$.driving?.name?.trim() || undefined}
    onConfirm={handleConfirmSetPrimaryClient}
    onCancel={() => (pendingPrimaryClient = null)}
  />
{/if}
