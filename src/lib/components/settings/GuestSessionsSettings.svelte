<script lang="ts">
  /**
   * Settings → Collaboration.
   *
   * Shared and joined workspaces come first, then this machine's sharing and
   * joined machines. Machine membership never appears as a set of
   * individually leaveable workspaces. Saved workspace-only sessions keep their
   * existing per-workspace controls. Every destructive action confirms.
   *
   * Every failure keeps a *Retry* bound to the CONFIRMED operation that
   * failed — never to whatever the confirm dialog last showed: opening or
   * cancelling another dialog while an operation is pending must not retarget
   * its retry (a cancelled confirmation sends nothing, ever). A confirmation
   * closes its dialog at once (the in-flight state shows on the row), so a
   * late settlement never closes a dialog opened for something else. The *Remove all
   * guests* report lives in the slice rather than in the roster row so a sweep whose
   * membership delta drops the row from *Shared by me* mid-flight still
   * reports each failed step, with its retry, until dismissed by a retry.
   */
  import CollaborationMachineNameSettings from './CollaborationMachineNameSettings.svelte';
  import HostMembershipSettingsHost from '$features/host-membership/HostMembershipSettingsHost.svelte';
  import { selectHostMembershipContext } from '$store/renderer/slices/host-membership/host-membership-selectors';
  import {
    selectCanCreateWorkspace,
    selectHostRole,
    selectCollaborationReady,
    selectPrincipalActionContext,
  } from '$store/renderer/slices/principal/principal-selectors';
  import {
    SETTINGS_WELL_GUTTER_CLASS as GUTTER,
    SettingsForm,
    SettingsSection,
    defineSettings,
  } from '$lib/components/patterns/settings';
  import { cn } from '$lib/utils';
  import { ListView, RowActions, type ActionDefinition } from '$lib/components/patterns/collection';
  import { faArrowUpRightFromSquare, faRightFromBracket } from '$lib/icons/phosphor-icons';
  import { Button } from '$lib/components/patterns/settings/custom-controls';
  import BulkActionConfirmDialog from '$lib/components/modals/BulkActionConfirmDialog.svelte';
  import HostedWorkspaceRoster from './HostedWorkspaceRoster.svelte';
  import { selectLabsMultiplayerEnabled } from '$store/renderer/slices/user-preferences/user-preferences-selectors';
  const multiplayer$ = selectLabsMultiplayerEnabled();
  import { formatGuestSessionAddress, formatGuestSessionLabel } from '$lib/utils/connection-label';
  import { m } from '$shared/paraglide/messages.js';
  import type { GuestSessionRecord, GuestWorkspaceRef } from '$shared/types/guest-sessions';
  import { onDestroy } from 'svelte';
  import {
    connectionWorkflowRequested,
    connectionWorkflowCleared,
  } from '$store/renderer/slices/connections/connections-slice';
  import { selectConnectionWorkflow } from '$store/renderer/slices/connections/connections-selectors';
  import {
    selectGuestSessions,
    selectHostedSharingLoadState,
    selectJoinedInstanceSessions,
    selectJoinedWorkspaceSessions,
    selectGuestSessionsUnavailable,
    selectGuestLeaveConfirmations,
    selectInheritedWorkspaceKeys,
    selectGuestSessionsConnectedIds,
    selectGuestSessionsLoaded,
    selectGuestSessionsOpenIds,
    selectHostedWorkspaces,
    selectGuestLeavingIds,
    selectGuestLeavingWorkspaceKeys,
    selectGuestFailedLeaves,
    selectGuestFailedWorkspaceLeaves,
    selectHostedSweepReports,
    selectHostedClearingIds,
  } from '$store/renderer/slices/guest-sessions/guest-sessions-selectors';
  import {
    guestLeaveConfirmed,
    leaveGuestSessionRequested,
    leaveGuestWorkspaceRequested,
    removeAllHostedGuestsRequested,
  } from '$store/renderer/slices/guest-sessions/guest-sessions-slice';
  import {
    guestSessionLifetime,
    guestLeaveConfirmationKey,
    type HostedSweepReport,
  } from '$store/renderer/slices/guest-sessions/guest-sessions-types';

  import { store as appStore } from '$store/renderer/store';

  const sharingSchema = $derived(
    defineSettings({
      sections: [
        {
          id: 'collaboration-workspaces',
          title: m.settings_collaboration_workspaces_title(),
          well: true,
          entries: [
            {
              id: 'collaboration-workspaces-content',
              kind: 'custom',
              layout: 'full-width',
              label: m.settings_collaboration_workspaces_title(),
            },
          ],
        },
        {
          id: 'collaboration-joined-workspaces',
          title: m.collaboration_lists_joinedWorkspaces_title(),
          well: true,
          entries: [
            {
              id: 'collaboration-joined-workspaces-content',
              kind: 'custom',
              layout: 'full-width',
              label: m.collaboration_lists_joinedWorkspaces_title(),
            },
          ],
        },
        {
          id: 'collaboration-joined-instances',
          title: m.collaboration_lists_joinedInstances_title(),
          well: true,
          entries: [
            {
              id: 'collaboration-joined-instances-content',
              kind: 'custom',
              layout: 'full-width',
              label: m.collaboration_lists_joinedInstances_title(),
            },
          ],
        },
      ],
    }),
  );

  const inheritedWorkspaceKeys$ = selectInheritedWorkspaceKeys();
  const sessions$ = selectGuestSessions();
  const sharingLoad$ = selectHostedSharingLoadState();
  const instanceSessions$ = selectJoinedInstanceSessions();
  const workspaceSessions$ = selectJoinedWorkspaceSessions();
  const unavailable$ = selectGuestSessionsUnavailable();
  const actionContext$ = selectPrincipalActionContext();
  const hostRole$ = selectHostRole();
  const openIds$ = selectGuestSessionsOpenIds();
  const connectedIds$ = selectGuestSessionsConnectedIds();
  const loaded$ = selectGuestSessionsLoaded();
  const hosted$ = selectHostedWorkspaces();
  const canCreateWorkspace$ = selectCanCreateWorkspace();
  const ready$ = selectCollaborationReady();
  const leavingIds$ = selectGuestLeavingIds();
  const leavingWorkspaceKeys$ = selectGuestLeavingWorkspaceKeys();
  const failedLeaves$ = selectGuestFailedLeaves();
  const failedLeaveWorkspaces$ = selectGuestFailedWorkspaceLeaves();
  const removeAllReports$ = selectHostedSweepReports();
  const sweepingWorkspaceIds$ = selectHostedClearingIds();
  const membershipContext$ = selectHostMembershipContext();
  const sharingVisible = $derived($ready$ && ($canCreateWorkspace$ || $hosted$.length > 0));

  /** The host projects an untitled workspace as `title: ""`; name it as the workspace cards do. */
  function workspaceLabel(workspace: Pick<GuestWorkspaceRef, 'title'>): string {
    return workspace.title.trim() || m.workspace_links_untitled_label();
  }

  /** What the *Leave host* confirm dialog shows — never what a retry acts on. */
  let hostConfirmedContext: string | null = null;
  let workspaceConfirmedContext: string | null = null;
  const confirmations$ = selectGuestLeaveConfirmations();
  function sameSavedSession(session: GuestSessionRecord) {
    return (
      guestSessionLifetime(session) ===
      guestSessionLifetime(
        selectGuestSessions.select(appStore.state).find((current) => current.id === session.id),
      )
    );
  }
  function rememberConfirmation(
    session: GuestSessionRecord,
    workspaceId: string | null,
    context: string | null,
  ) {
    const lifetime = guestSessionLifetime(session);
    if (!context || !lifetime || !sameSavedSession(session)) return false;
    appStore.dispatch(guestLeaveConfirmed({ id: session.id, workspaceId, context, lifetime }));
    return true;
  }
  function canRetry(session: GuestSessionRecord, workspaceId: string | null) {
    const confirmation = $confirmations$[guestLeaveConfirmationKey(session.id, workspaceId)];
    return (
      actionReady() &&
      sameSavedSession(session) &&
      confirmation?.context === selectPrincipalActionContext.select(appStore.state) &&
      confirmation?.lifetime === guestSessionLifetime(session)
    );
  }
  function actionReady() {
    return selectCollaborationReady.select(appStore.state);
  }
  let leaveTarget = $state<GuestSessionRecord | null>(null);
  let leaveDialogOpen = $state(false);
  const consumerId = $props.id();
  const openWorkflow$ = selectConnectionWorkflow(consumerId);
  let openContext = $state<string | null>(null);
  let openLifetime = $state<string | null>(null);
  const openTarget = $derived(
    $actionContext$ === openContext
      ? $sessions$.find(
          (session) =>
            session.id === $openWorkflow$?.targetId &&
            guestSessionLifetime(session) === openLifetime,
        )
      : undefined,
  );
  const openError = $derived(
    openTarget && $openWorkflow$?.outcome?.kind === 'secretUnavailable'
      ? m.settings_guestSessions_open_secretUnavailable_error({
          name: formatGuestSessionLabel(openTarget),
        })
      : openTarget && $openWorkflow$?.outcome?.kind === 'error'
        ? m.settings_guestSessions_open_error({ name: formatGuestSessionLabel(openTarget) })
        : null,
  );
  onDestroy(() => appStore.dispatch(connectionWorkflowCleared(consumerId)));
  function requestLeave(session: GuestSessionRecord) {
    if (!actionReady()) return;
    hostConfirmedContext = selectPrincipalActionContext.select(appStore.state);
    leaveTarget = session;
    leaveDialogOpen = true;
  }

  function leaveHost(session: GuestSessionRecord | null) {
    if (
      !session ||
      !actionReady() ||
      hostConfirmedContext !== selectPrincipalActionContext.select(appStore.state)
    )
      return;
    if (!rememberConfirmation(session, null, hostConfirmedContext)) return;
    appStore.dispatch(leaveGuestSessionRequested(session.id));
  }

  /**
   * `connections:open` reports an unreadable stored guest token as a resolved
   * `secret-unavailable` (no window opens), not a rejection: surface it here,
   * where the only recovery — leave the host and rejoin from a new invite —
   * sits next to the row.
   */
  function openHost(session: GuestSessionRecord) {
    if (!actionReady() || !sameSavedSession(session)) return;
    openContext = selectPrincipalActionContext.select(appStore.state);
    openLifetime = guestSessionLifetime(session);
    appStore.dispatch(connectionWorkflowRequested(consumerId, { kind: 'open', id: session.id }));
  }

  interface LeaveWorkspaceTarget {
    session: GuestSessionRecord;
    workspace: GuestWorkspaceRef;
  }

  /** What the per-workspace *Leave* confirm dialog shows — never what a retry acts on. */
  let leaveWorkspaceTarget = $state<LeaveWorkspaceTarget | null>(null);
  let leaveWorkspaceDialogOpen = $state(false);
  function workspaceKey(target: LeaveWorkspaceTarget): string {
    return `${target.session.id}:${target.workspace.id}`;
  }

  function requestLeaveWorkspace(session: GuestSessionRecord, workspace: GuestWorkspaceRef) {
    if (!actionReady()) return;
    workspaceConfirmedContext = selectPrincipalActionContext.select(appStore.state);
    leaveWorkspaceTarget = { session, workspace };
    leaveWorkspaceDialogOpen = true;
  }

  function leaveWorkspace(target: LeaveWorkspaceTarget | null) {
    if (
      !target ||
      !actionReady() ||
      workspaceConfirmedContext !== selectPrincipalActionContext.select(appStore.state)
    )
      return;
    if (!rememberConfirmation(target.session, target.workspace.id, workspaceConfirmedContext))
      return;
    appStore.dispatch(leaveGuestWorkspaceRequested(target.session.id, target.workspace.id));
  }

  function retryHost(session: GuestSessionRecord) {
    if (canRetry(session, null)) appStore.dispatch(leaveGuestSessionRequested(session.id));
    else requestLeave(session);
  }
  function retryWorkspace(target: LeaveWorkspaceTarget) {
    if (canRetry(target.session, target.workspace.id))
      appStore.dispatch(leaveGuestWorkspaceRequested(target.session.id, target.workspace.id));
    else requestLeaveWorkspace(target.session, target.workspace);
  }

  function removeAllFailureLines(report: HostedSweepReport): string[] {
    const lines = report.failedMemberIds.map((principalId) =>
      m.settings_guestSessions_remove_error({
        name: report.memberLabels[principalId] ?? principalId,
      }),
    );
    for (const pinLogin of report.failedInviteLabels) {
      lines.push(
        pinLogin
          ? m.settings_guestSessions_removeAll_pinnedInviteFailed({ login: `@${pinLogin}` })
          : m.settings_guestSessions_removeAll_inviteFailed(),
      );
    }
    if (report.invitesUnavailable) {
      lines.push(m.settings_guestSessions_removeAll_invitesUnavailable());
    }
    return lines;
  }

  function sessionActions(session: GuestSessionRecord, instance: boolean): ActionDefinition[] {
    const leaving = $leavingIds$.includes(session.id);
    return [
      {
        id: 'open',
        label: m.settings_guestSessions_open_label(),
        icon: faArrowUpRightFromSquare,
        disabled:
          !$ready$ ||
          ($openWorkflow$?.phase !== 'settled' && $openWorkflow$?.targetId === session.id),
      },
      {
        id: 'leave',
        label: leaving
          ? m.settings_guestSessions_leaving_label()
          : instance
            ? m.collaboration_lists_leaveInstance_label()
            : m.settings_guestSessions_leave_label(),
        icon: faRightFromBracket,
        destructive: true,
        disabled: !$ready$ || leaving,
      },
    ];
  }

  function removeAllGuests(workspaceId: string) {
    if (!actionReady()) return;
    appStore.dispatch(removeAllHostedGuestsRequested(workspaceId));
  }
</script>

{#snippet joinedRows(sessions: GuestSessionRecord[], instance: boolean)}
  <div data-testid={instance ? 'guest-sessions-instances' : 'guest-sessions-joined'}>
    {#if $unavailable$}
      <p class={cn(GUTTER, 'py-3 type-body text-muted-foreground')} role="status">
        {m.collaboration_lists_joinedUnavailable_label()}
      </p>
    {:else if !$loaded$}
      <p class={cn(GUTTER, 'py-3 type-body text-muted-foreground')} role="status">
        {m.settings_guestSessions_loading_label()}
      </p>
    {:else if sessions.length > 0}
      <ListView
        virtualize={false}
        items={sessions}
        getKey={(session) => session.id}
        getText={(session) => formatGuestSessionLabel(session)}
        ariaLabel={instance
          ? m.collaboration_lists_joinedInstances_title()
          : m.collaboration_lists_joinedWorkspaces_title()}
        class="divide-y divide-border overflow-visible"
      >
        {#snippet row({ item: session })}
          {@const open = $openIds$.includes(session.id)}
          {@const connected = open && $connectedIds$.includes(session.id)}
          {@const guestAddress = formatGuestSessionAddress(session)}
          <div class={cn(GUTTER, 'py-3')} data-session-id={session.id}>
            <div class="flex items-center justify-between gap-3">
              <div class="min-w-0">
                <p class="truncate type-body text-foreground">
                  {formatGuestSessionLabel(session)}
                </p>
                <p class="truncate type-caption text-muted-foreground">
                  <!-- The dialled tc address / host stays visible once the
                       captured machine name is the primary label. -->
                  {#if guestAddress !== null}
                    <span data-guest-address={guestAddress}>{guestAddress}</span>
                    ·
                  {/if}
                  <!-- Status only for a host with a window (pooled client); a
                       joined host that was never opened has no status. -->
                  {#if open}
                    <span data-guest-connected={connected}>
                      {connected
                        ? m.settings_guestSessions_status_connected_label()
                        : m.settings_guestSessions_status_notConnected_label()}
                    </span>
                    ·
                  {/if}
                  {session.login
                    ? `@${session.login}`
                    : m.settings_collaboration_profileUnavailable_label()}
                </p>
              </div>
              <RowActions
                alwaysVisible
                actions={sessionActions(session, instance)}
                onAction={(id) => (id === 'open' ? openHost(session) : requestLeave(session))}
                visibleCount={0}
                overflowLabel={m.settings_devices_actionsFor_ariaLabel({
                  name: formatGuestSessionLabel(session),
                })}
              />
            </div>
            {#if !instance && session.workspaces.length > 0}
              <ul
                class="mt-3 ml-3 border-l border-border pl-3 divide-y divide-border"
                aria-label={m.settings_guestSessions_workspaces_ariaLabel({
                  name: formatGuestSessionLabel(session),
                })}
                data-testid="guest-session-workspaces"
              >
                {#each session.workspaces as workspace (workspace.id)}
                  {@const key = `${session.id}:${workspace.id}`}
                  <li
                    class="group/workspace-row flex items-center justify-between gap-3 py-1.5"
                    data-workspace-id={workspace.id}
                  >
                    <p class="min-w-0 truncate type-body text-foreground">
                      {workspaceLabel(workspace)}
                    </p>
                    <!-- Its own reveal group: the enclosing session is also a collection row. -->
                    <RowActions
                      alwaysVisible
                      class="opacity-0 group-focus-within/workspace-row:opacity-100 group-hover/workspace-row:opacity-100"
                      actions={[
                        {
                          id: 'leave',
                          label: $leavingWorkspaceKeys$.includes(key)
                            ? m.settings_guestSessions_leaving_label()
                            : m.settings_guestSessions_leaveWorkspace_label(),
                          icon: faRightFromBracket,
                          destructive: true,
                          disabled:
                            !$ready$ ||
                            $leavingWorkspaceKeys$.includes(key) ||
                            $inheritedWorkspaceKeys$.includes(key),
                        },
                      ]}
                      onAction={() => requestLeaveWorkspace(session, workspace)}
                      overflowLabel={m.settings_devices_actionsFor_ariaLabel({
                        name: workspaceLabel(workspace),
                      })}
                    />
                  </li>
                  {#if $inheritedWorkspaceKeys$.includes(key)}
                    <li class="type-caption text-muted-foreground" role="status">
                      {m.collaboration_workspace_inherited_error()}
                    </li>
                  {/if}
                {/each}
              </ul>
            {:else if !instance}
              <p class="mt-2 ml-3 type-caption text-muted-foreground">
                {m.settings_guestSessions_workspaces_empty_label()}
              </p>
            {/if}
          </div>
        {/snippet}
      </ListView>
    {:else}
      <p class={cn(GUTTER, 'py-3 type-body text-muted-foreground')}>
        {m.collaboration_lists_noJoinedInstances_title()}
      </p>
    {/if}
  </div>
{/snippet}

{#if $multiplayer$}
  <div class="space-y-8" data-testid="guest-sessions-settings">
    {#snippet machineName()}
      {#if $ready$ && $hostRole$ === 'owner' && $actionContext$}
        {#key $actionContext$}<CollaborationMachineNameSettings context={$actionContext$} />{/key}
      {/if}
    {/snippet}

    {#snippet sharedWorkspaces()}
      <div>
        {#if sharingVisible}
          <div data-testid="guest-sessions-hosting">
            {#if $sharingLoad$ !== 'loaded'}
              <p class={cn(GUTTER, 'py-3 type-body text-muted-foreground')} role="status">
                {$sharingLoad$ === 'error'
                  ? m.collaboration_lists_sharingLoad_error()
                  : m.collaboration_lists_sharingLoading_label()}
              </p>
            {/if}
            {#if $hosted$.length > 0}
              <div class="flex flex-col divide-y divide-border">
                {#each $hosted$ as workspace (workspace.id)}
                  <HostedWorkspaceRoster
                    {workspace}
                    onRemoveAll={() => removeAllGuests(workspace.id)}
                  />
                {/each}
              </div>
            {:else if $sharingLoad$ === 'loaded'}
              <p class={cn(GUTTER, 'py-3 type-body text-muted-foreground')}>
                {m.settings_guestSessions_hosting_empty_title()}
              </p>
            {/if}
            {#each $removeAllReports$ as report (report.workspaceId)}
              {@const failures = removeAllFailureLines(report)}
              <div
                class="mx-4 mb-3 flex items-center justify-between gap-3 rounded-md border border-danger/30 bg-danger-background/10 p-3 sm:mx-5"
                role="alert"
                data-testid="hosted-roster-remove-all-error"
                data-workspace-id={report.workspaceId}
              >
                <div class="min-w-0 type-body text-danger">
                  <p>
                    {m.settings_guestSessions_removeAll_error({
                      workspace: workspaceLabel({ title: report.workspaceTitle }),
                    })}
                  </p>
                  {#if failures.length > 0}
                    <ul class="mt-1 space-y-1">
                      {#each failures as line, index (index)}
                        <li>{line}</li>
                      {/each}
                    </ul>
                  {/if}
                </div>
                <Button
                  variant="ghost"
                  disabled={$sweepingWorkspaceIds$.includes(report.workspaceId)}
                  onclick={() => removeAllGuests(report.workspaceId)}
                >
                  {m.settings_guestSessions_retry_label()}
                </Button>
              </div>
            {/each}
          </div>
        {/if}
      </div>
    {/snippet}

    {#snippet joinedWorkspaces()}
      {@render joinedRows($workspaceSessions$, false)}
    {/snippet}

    {#snippet joinedInstances()}
      {@render joinedRows($instanceSessions$, true)}
    {/snippet}

    <!-- Shared workspaces, joined workspaces, this machine's sharing, joined machines. -->
    {#each sharingSchema.sections as section (section.id)}
      {#if section.id === 'collaboration-joined-instances'}
        {#if $membershipContext$}
          <HostMembershipSettingsHost before={machineName} />
        {:else if $ready$ && $hostRole$ === 'owner' && $actionContext$}
          <SettingsSection
            id="collaboration-sharing"
            title={m.settings_collaboration_sharing_title()}
            description={m.settings_collaboration_sharing_description()}
            well
          >
            {@render machineName()}
          </SettingsSection>
        {/if}
      {/if}
      {#if section.id === 'collaboration-joined-instances' || (section.id === 'collaboration-workspaces' ? sharingVisible : $workspaceSessions$.length > 0)}
        <SettingsSection id={section.id} title={section.title} well>
          <SettingsForm
            schema={{ sections: [section] }}
            custom={{
              'collaboration-workspaces-content': sharedWorkspaces,
              'collaboration-joined-workspaces-content': joinedWorkspaces,
              'collaboration-joined-instances-content': joinedInstances,
            }}
            embedded
          />
        </SettingsSection>
      {/if}
    {/each}

    {#if openError}
      <div
        class="rounded-md border border-danger/30 bg-danger-background/10 p-3"
        role="alert"
        data-testid="guest-sessions-open-error"
      >
        <p class="type-body text-danger">{openError}</p>
      </div>
    {/if}

    {#each $failedLeaves$ as failed (failed.id)}
      <div
        class="flex items-center justify-between gap-3 rounded-md border border-danger/30 bg-danger-background/10 p-3"
        role="alert"
        data-testid="guest-leave-error"
        data-session-id={failed.id}
      >
        <p class="type-body text-danger">
          {m.settings_guestSessions_leave_error({ name: formatGuestSessionLabel(failed) })}
        </p>
        <Button
          variant="ghost"
          disabled={!$ready$ || $leavingIds$.includes(failed.id)}
          onclick={() => retryHost(failed)}
        >
          {m.settings_guestSessions_retry_label()}
        </Button>
      </div>
    {/each}

    {#each $failedLeaveWorkspaces$.filter((failed) => !$instanceSessions$.some((session) => session.id === failed.session.id)) as failed (workspaceKey(failed))}
      {@const key = workspaceKey(failed)}
      <div
        class="flex items-center justify-between gap-3 rounded-md border border-danger/30 bg-danger-background/10 p-3"
        role="alert"
        data-testid="guest-leave-workspace-error"
        data-workspace-id={failed.workspace.id}
      >
        <p class="type-body text-danger">
          {m.settings_guestSessions_leaveWorkspace_error({
            workspace: workspaceLabel(failed.workspace),
          })}
        </p>
        <Button
          variant="ghost"
          disabled={!$ready$ ||
            $leavingWorkspaceKeys$.includes(key) ||
            $inheritedWorkspaceKeys$.includes(key)}
          onclick={() => retryWorkspace(failed)}
        >
          {m.settings_guestSessions_retry_label()}
        </Button>
      </div>
    {/each}
  </div>

  <BulkActionConfirmDialog
    bind:open={leaveDialogOpen}
    title={m.settings_guestSessions_leaveConfirm_title()}
    description={m.settings_guestSessions_leaveConfirm_description({
      name: leaveTarget ? formatGuestSessionLabel(leaveTarget) : '',
    })}
    confirmText={leaveTarget && $instanceSessions$.some((session) => session.id === leaveTarget?.id)
      ? m.collaboration_lists_leaveInstance_label()
      : m.settings_guestSessions_leave_label()}
    variant="destructive"
    onConfirm={() => void leaveHost(leaveTarget)}
  />

  <BulkActionConfirmDialog
    bind:open={leaveWorkspaceDialogOpen}
    title={m.settings_guestSessions_leaveWorkspaceConfirm_title()}
    description={m.settings_guestSessions_leaveWorkspaceConfirm_description({
      workspace: leaveWorkspaceTarget ? workspaceLabel(leaveWorkspaceTarget.workspace) : '',
      name: leaveWorkspaceTarget ? formatGuestSessionLabel(leaveWorkspaceTarget.session) : '',
    })}
    confirmText={m.settings_guestSessions_leaveWorkspace_label()}
    variant="destructive"
    onConfirm={() => void leaveWorkspace(leaveWorkspaceTarget)}
  />
{/if}
