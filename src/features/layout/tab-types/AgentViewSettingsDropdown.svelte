<script lang="ts">
  import DesktopPermissionMenu from '$features/desktop/renderer/DesktopPermissionMenu.svelte';
  import Fa from 'svelte-fa';
  import { toStore } from 'svelte/store';
  import { faSliders } from '@fortawesome/free-solid-svg-icons';
  import { Button } from '$lib/components/ui/button';
  import { faFolderPlus, faPaperPlane, faShield } from '$lib/icons/phosphor-icons';
  import * as Menu from '$lib/components/ui/menu';
  import { selectAgentSession } from '$store/renderer/slices/agent-session/agent-session-selectors';
  import {
    setAgentAutoApproveProposedWorkspacesRequested,
    setAgentPermissionPolicyRequested,
  } from '$store/renderer/slices/workspace-agents/workspace-agents-slice';
  import { selectAutoApproveAgentMessages } from '$store/renderer/slices/agent-message-approval/agent-message-approval-selectors';
  import { setAutoApproveAgentMessages } from '$store/renderer/slices/agent-message-approval/agent-message-approval-slice';
  import { store as appStore } from '$store/renderer/store';
  import { CHIEF_WORKSPACE_ID } from '$shared/types/branded-ids';
  import { m } from '$shared/paraglide/messages.js';

  let {
    embedded = false,
    hideWhenEmpty = false,
    workspaceId,
    agentId,
  }: {
    embedded?: boolean;
    hideWhenEmpty?: boolean;
    workspaceId?: string;
    agentId?: string;
  } = $props();
  const agentSession = selectAgentSession(toStore(() => agentId));
  const autoApproveMessages = selectAutoApproveAgentMessages();
  const isAssistant = $derived(workspaceId === CHIEF_WORKSPACE_ID);
  // Hidden on daemons without the per-chat override (`permissionPolicy`
  // absent) and for remote agents (`effectivePermissionPolicy` omitted).
  const askBeforeTools = $derived.by(() => {
    const session = $agentSession;
    if (!workspaceId || !session || session.permissionPolicy === undefined) return undefined;
    const effective = session.effectivePermissionPolicy;
    return typeof effective === 'string' ? effective === 'interactive' : undefined;
  });
  // Shown only for foreground top-level agents (workspace coordinators &
  // Assistant threads) on daemons that expose `autoApproveProposedWorkspaces`.
  const autoApproveWorkspaces = $derived.by(() => {
    const session = $agentSession;
    if (!workspaceId || !session || typeof session.autoApproveProposedWorkspaces !== 'boolean') {
      return undefined;
    }
    const isSubAgent =
      Boolean(session.parentAgentId) ||
      Boolean(session.metadata?.createdByAgentId) ||
      (typeof session.metadata?.delegationDepth === 'number' &&
        session.metadata.delegationDepth > 0);
    const isBackground = session.isBackground === true || session.metadata?.isBackground === true;
    if (isSubAgent || isBackground) return undefined;
    return session.autoApproveProposedWorkspaces;
  });
  const hasVisibleSettings = $derived(
    isAssistant || askBeforeTools !== undefined || autoApproveWorkspaces !== undefined,
  );
  let open = $state(false);
</script>

{#snippet permissionPolicyItem()}
  {#if askBeforeTools !== undefined && workspaceId && agentId}
    <Menu.CheckboxItem
      indicator="switch"
      icon={faShield}
      checked={askBeforeTools}
      closeOnSelect={false}
      onCheckedChange={(enabled) =>
        appStore.dispatch(
          setAgentPermissionPolicyRequested(
            workspaceId,
            agentId,
            enabled ? 'interactive' : 'allow',
          ),
        )}
    >
      {m.ui_viewSettings_askBeforeTools_label()}
    </Menu.CheckboxItem>
  {/if}
{/snippet}

{#snippet autoApproveWorkspacesItem()}
  {#if autoApproveWorkspaces !== undefined && workspaceId && agentId}
    <Menu.CheckboxItem
      indicator="switch"
      icon={faFolderPlus}
      checked={autoApproveWorkspaces}
      closeOnSelect={false}
      onCheckedChange={(enabled) =>
        appStore.dispatch(
          setAgentAutoApproveProposedWorkspacesRequested(workspaceId, agentId, enabled),
        )}
    >
      {m.ui_viewSettings_autoApproveProposedWorkspaces_label()}
    </Menu.CheckboxItem>
  {/if}
{/snippet}

{#snippet autoApproveMessagesItem()}
  {#if isAssistant}
    <Menu.CheckboxItem
      indicator="switch"
      icon={faPaperPlane}
      checked={$autoApproveMessages}
      closeOnSelect={false}
      onCheckedChange={(enabled) => appStore.dispatch(setAutoApproveAgentMessages(enabled))}
    >
      {m.ui_viewSettings_autoApproveAgentMessages_label()}
    </Menu.CheckboxItem>
  {/if}
{/snippet}

{#snippet desktopPermission()}
  {#if workspaceId && agentId}
    {#key `${workspaceId}:${agentId}`}
      <DesktopPermissionMenu {workspaceId} {agentId} separator={false} />
    {/key}
  {/if}
{/snippet}

{#if embedded}
  {@render permissionPolicyItem()}
  {@render autoApproveWorkspacesItem()}
  {@render autoApproveMessagesItem()}
  {@render desktopPermission()}
{:else if !hideWhenEmpty || hasVisibleSettings}
  <Menu.Root bind:open>
    <Menu.Trigger>
      {#snippet child({ props })}
        <Button
          {...props}
          variant="ghost-light"
          size="icon-xs"
          tooltip={m.ui_viewSettings_trigger_tooltip()}
          tooltipSide="bottom"
          aria-label={m.ui_viewSettings_trigger_tooltip()}
          aria-expanded={open}
          data-testid="agent-view-settings-trigger"
        >
          <Fa icon={faSliders} size="xs" />
        </Button>
      {/snippet}
    </Menu.Trigger>
    <Menu.Content align="end" class="w-56" aria-label={m.ui_viewSettings_trigger_tooltip()}>
      {@render permissionPolicyItem()}
      {@render autoApproveWorkspacesItem()}
      {@render autoApproveMessagesItem()}
      {@render desktopPermission()}
    </Menu.Content>
  </Menu.Root>
{/if}
