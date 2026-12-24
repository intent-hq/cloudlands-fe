<!--
  One remote agent's run of a saved script on its machine, nested under the
  script in the workspace sidebar (`remoteScripts: 1`). Mirrors `MachineRunRow`
  using the compact `WorkspaceShellList` chrome: status dot, machine icon,
  machine name, status label, overflow menu (panel / bottom bar / restart /
  remove run), and an inline Stop or Remove-run button.
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import { writable } from 'svelte/store';
  import Fa from 'svelte-fa';
  import { Button } from '$lib/components/ui/button';
  import * as Menu from '$lib/components/ui/menu';
  import {
    faEllipsis,
    faRotateRight,
    faStop,
    faTableColumns,
    faWindowMaximize,
    faXmark,
  } from '$lib/icons/phosphor-icons';
  import { m } from '$shared/paraglide/messages.js';
  import { agentMachineTooltip } from '$features/remote-machines/agent-location';
  import {
    selectLocalRunnerHostLabel,
    selectRemoteMachine,
  } from '$features/remote-machines/remote-machines-selectors';
  import { selectAgentSession } from '$store/renderer/slices/agent-session/agent-session-selectors';
  import { machineRunOperationRequested } from '$store/renderer/slices/scripts/scripts-slice';
  import { store as appStore } from '$store/renderer/store';
  import type { ScriptMachineRun } from '../types';
  import { isLiveScriptStatus } from '../utils/script-status';
  import { machineRunLocation, machineRunStatus } from '../utils/script-location';
  import ScriptMachineLabel from './ScriptMachineLabel.svelte';

  interface Props {
    workspaceId: string;
    scriptId: string;
    run: ScriptMachineRun;
    isCollaborator?: boolean;
    onOpenInPanel?: () => void;
    onShowInBottomBar?: () => void;
  }

  let {
    workspaceId,
    scriptId,
    run,
    isCollaborator = false,
    onOpenInPanel,
    onShowInBottomBar,
  }: Props = $props();

  const agentIdStore = writable<string | undefined>(untrack(() => run.remoteAgentId));
  const machineIdStore = writable<string | undefined>(untrack(() => run.nodeId));
  $effect(() => {
    agentIdStore.set(run.remoteAgentId);
    machineIdStore.set(run.nodeId);
  });
  const agent$ = selectAgentSession(agentIdStore);
  const machine$ = selectRemoteMachine(machineIdStore);
  const hostLabel$ = selectLocalRunnerHostLabel(machineIdStore);
  const location = $derived(machineRunLocation(run, $agent$, $machine$, $hostLabel$));
  const status = $derived(machineRunStatus(run.runtime));
  const live = $derived(isLiveScriptStatus(run.runtime.status));
  const rowTooltip = $derived(
    m.remoteAgent_location_tooltipWithState({
      location: agentMachineTooltip(location),
      state: status.label,
    }),
  );
  const dotClass = $derived(
    status.kind === 'lost' || status.kind === 'restarting'
      ? 'bg-warning'
      : live
        ? 'bg-success'
        : status.kind === 'failed'
          ? 'bg-danger'
          : status.kind === 'idle'
            ? 'bg-muted-foreground/20'
            : 'bg-muted-foreground/40',
  );

  function request(operation: 'stop' | 'restart', event?: MouseEvent) {
    event?.stopPropagation();
    appStore.dispatch(
      machineRunOperationRequested(
        workspaceId,
        scriptId,
        run.remoteAgentId,
        operation,
        operation === 'stop'
          ? m.terminal_quakeOverlay_stopScriptFailed_error()
          : m.terminal_quakeOverlay_restartScriptFailed_error(),
      ),
    );
  }
</script>

<div
  class="group/machine-run flex h-7 min-w-0 items-center gap-1 rounded-md pl-5 pr-2 hover:bg-muted focus-within:bg-muted"
  data-sidebar-shell-machine-run="{scriptId}:{run.remoteAgentId}"
  data-machine-run={run.remoteAgentId}
  data-machine-run-status={status.kind}
  data-live={live || undefined}
>
  <Button
    variant="plain"
    class="flex h-full min-w-0 flex-1 cursor-pointer items-center justify-start gap-1.5 px-0 py-0 text-left"
    aria-label={rowTooltip}
    title={rowTooltip}
    onclick={() => onOpenInPanel?.()}
  >
    <span
      class="size-2 shrink-0 rounded-full {dotClass}"
      role="img"
      aria-label={status.label}
      title={status.label}
      data-machine-run-status-indicator
    ></span>
    <ScriptMachineLabel {run} variant="icon" />
    <span class="max-w-2/5 shrink-0 truncate type-caption font-normal text-foreground"
      >{location.name}</span
    >
    <span
      class="min-w-0 flex-1 truncate type-caption font-normal {status.kind === 'lost'
        ? 'text-warning-ink'
        : 'text-muted-foreground'}">{status.label}</span
    >
  </Button>
  <div class="flex shrink-0 items-center gap-0" data-script-actions>
    <div class="flex shrink-0 items-center" data-surface-actions>
      <Menu.Root>
        <Menu.Trigger>
          {#snippet child({ props })}
            <Button
              {...props}
              variant="ghost"
              size="icon-compact"
              iconOnly
              class="size-(--row-action-target-compact)"
              tooltip={m.ui_menu_actions_ariaLabel()}
              aria-label={m.ui_menu_actions_ariaLabel()}
              tooltipSide="left"
            >
              <Fa icon={faEllipsis} class="size-3" />
            </Button>
          {/snippet}
        </Menu.Trigger>
        <Menu.Content align="end" side="bottom" preventScroll={false} aria-label={location.name}>
          <Menu.Item
            onclick={(event) => {
              event.stopPropagation();
              onOpenInPanel?.();
            }}
          >
            {#snippet leading()}<Fa icon={faTableColumns} class="size-3" />{/snippet}
            {m.workspace_shell_showInPanel_tooltip()}
          </Menu.Item>
          {#if !isCollaborator}
            <Menu.Item
              onclick={(event) => {
                event.stopPropagation();
                onShowInBottomBar?.();
              }}
            >
              {#snippet leading()}<Fa icon={faWindowMaximize} class="size-3 rotate-180" />{/snippet}
              {m.workspace_shell_showInBottomBar_tooltip()}
            </Menu.Item>
          {/if}
          <Menu.Separator />
          <Menu.Item
            onclick={(event) => request('restart', event)}
            data-machine-run-action="restart"
          >
            {#snippet leading()}<Fa icon={faRotateRight} class="size-3" />{/snippet}
            {m.terminal_quakeOverlay_restart_label()}
          </Menu.Item>
          {#if !live}
            <Menu.Item
              onclick={(event) => request('stop', event)}
              data-machine-run-action="dismiss"
            >
              {#snippet leading()}<Fa icon={faXmark} class="size-3" />{/snippet}
              {m.scripts_remote_dismissRun_label()}
            </Menu.Item>
          {/if}
        </Menu.Content>
      </Menu.Root>
    </div>
    {#if live}
      {@const stopLabel = m.terminal_quakeOverlay_stop_label()}
      <Button
        variant="ghost"
        size="icon-compact"
        iconOnly
        class="size-(--row-action-target-compact) shrink-0 text-danger hover:text-danger active:bg-accent/80"
        aria-label={stopLabel}
        tooltip={stopLabel}
        tooltipSide="left"
        onclick={(event) => request('stop', event)}
        data-machine-run-action="stop"
      >
        <Fa icon={faStop} class="size-3" />
      </Button>
    {:else}
      {@const dismissLabel = m.scripts_remote_dismissRun_label()}
      <Button
        variant="ghost"
        size="icon-compact"
        iconOnly
        class="size-(--row-action-target-compact) shrink-0 active:bg-accent/80"
        aria-label={dismissLabel}
        tooltip={dismissLabel}
        tooltipSide="left"
        onclick={(event) => request('stop', event)}
        data-machine-run-action="dismiss"
      >
        <Fa icon={faXmark} class="size-3" />
      </Button>
    {/if}
  </div>
</div>
