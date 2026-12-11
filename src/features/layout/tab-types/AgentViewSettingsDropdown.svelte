<script lang="ts">
  import DesktopPermissionMenu from '$features/desktop/renderer/DesktopPermissionMenu.svelte';
  import Fa from 'svelte-fa';
  import { toStore } from 'svelte/store';
  import { faSliders } from '@fortawesome/free-solid-svg-icons';
  import { Button } from '$lib/components/ui/button';
  import { faShield } from '$lib/icons/phosphor-icons';
  import * as Menu from '$lib/components/ui/menu';
  import { selectAgentSession } from '$store/renderer/slices/agent-session/agent-session-selectors';
  import { setAgentPermissionPolicyRequested } from '$store/renderer/slices/workspace-agents/workspace-agents-slice';
  import { store as appStore } from '$store/renderer/store';
  import { m } from '$shared/paraglide/messages.js';

  let {
    embedded = false,
    workspaceId,
    agentId,
  }: { embedded?: boolean; workspaceId?: string; agentId?: string } = $props();
  const agentSession = selectAgentSession(toStore(() => agentId));
  // Hidden on daemons without the per-chat override (`permissionPolicy`
  // absent) and for remote agents (`effectivePermissionPolicy` omitted).
  const askBeforeTools = $derived.by(() => {
    const session = $agentSession;
    if (!workspaceId || !session || session.permissionPolicy === undefined) return undefined;
    const effective = session.effectivePermissionPolicy;
    return typeof effective === 'string' ? effective === 'interactive' : undefined;
  });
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

{#snippet desktopPermission()}
  {#if workspaceId && agentId}
    {#key `${workspaceId}:${agentId}`}
      <DesktopPermissionMenu {workspaceId} {agentId} separator={false} />
    {/key}
  {/if}
{/snippet}

{#if embedded}
  {@render permissionPolicyItem()}
  {@render desktopPermission()}
{:else}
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
      {@render desktopPermission()}
    </Menu.Content>
  </Menu.Root>
{/if}
