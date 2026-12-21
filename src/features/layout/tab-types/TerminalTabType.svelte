<script lang="ts">
  /**
   * Terminal Tab Type Component
   *
   * Renders a terminal session, or a saved script's output: the backend's own
   * run, or a remote agent's run of it picked from the panel menu
   * (`remoteScripts: 1`).
   */

  import Fa from 'svelte-fa';
  import { faCircle } from '@fortawesome/free-solid-svg-icons';
  import {
    faChevronDown,
    faRotateRight,
    faStop,
    faTrash,
    faXmark,
  } from '$lib/icons/phosphor-icons';
  import { writable } from 'svelte/store';
  import { onDestroy } from 'svelte';
  import {
    selectWorkspaceActionContext,
    selectWorkspaceSavedScriptContext,
  } from '$store/renderer/slices/workspace/workspace-selectors';
  import { confirmScriptDeletion } from '$features/scripts/confirm-script-deletion';
  import {
    selectCanDeleteScript,
    selectRemoteScriptsSupported,
    selectScriptById,
  } from '$store/renderer/slices/scripts/scripts-selectors';
  import { machineRunOperationRequested } from '$store/renderer/slices/scripts/scripts-slice';
  import MachineRunMenuItem from '$features/scripts/components/MachineRunMenuItem.svelte';
  import MachineRunOutput from '$features/scripts/components/MachineRunOutput.svelte';
  import ScriptMachineLabel from '$features/scripts/components/ScriptMachineLabel.svelte';
  import { isLiveScriptStatus } from '$features/scripts/utils/script-status';
  import {
    machineRunStatus,
    machineRunStatusTextClass,
    scriptMachineRuns,
  } from '$features/scripts/utils/script-location';
  import * as Menu from '$lib/components/ui/menu';
  import { getPanelHeaderContext } from '$lib/components/layout/panel-system/panel-header-context.svelte';
  import Terminal from '$lib/components/terminal/Terminal.svelte';
  import ScriptOutputViewer from '$lib/components/terminal/ScriptOutputViewer.svelte';
  import { selectWorkspaceHomeView } from '$features/workspace-home/workspace-home-selectors';
  import { homeRunDisabledReason } from '$features/workspace-home/workspace-home-copy';
  import {
    closeTab,
    setScriptTabRun,
  } from '$store/renderer/slices/panel-layout/panel-layout-slice';
  import {
    closeTerminalRequested,
    openTerminalOverlay,
    selectScript,
  } from '$store/renderer/slices/terminals/terminals-slice';
  import { store as appStore } from '$store/renderer/store';
  import { m } from '$shared/paraglide/messages.js';
  import type { TabTypeComponentProps } from './registry';

  let { tab, workspaceId, layoutId, isActive }: TabTypeComponentProps = $props();

  const terminalId = $derived(tab.terminalId);
  const scriptId = $derived(tab.scriptId);
  const headerContext = getPanelHeaderContext();

  const workspaceIdStore = writable('');
  const scriptIdStore = writable('');
  $effect(() => workspaceIdStore.set(workspaceId));
  $effect(() => scriptIdStore.set(scriptId ?? ''));
  const fullContext$ = selectWorkspaceActionContext(workspaceIdStore);
  const scriptContext$ = selectWorkspaceSavedScriptContext(workspaceIdStore);
  const script$ = selectScriptById(workspaceIdStore, scriptIdStore);
  const canDeleteScript$ = selectCanDeleteScript(workspaceIdStore, scriptIdStore);
  // Workspace homes: script output stays readable while the home is away; only Run waits.
  const homeView$ = selectWorkspaceHomeView(workspaceIdStore);

  // Remote agents' runs of the script on their machines; the tab shows the
  // picked one (`tab.remoteAgentId`) and falls back to the backend's own run
  // once that run is gone.
  const BACKEND_RUN = ':backend';
  const remoteScriptsSupported$ = selectRemoteScriptsSupported();
  const machineRuns = $derived(
    $remoteScriptsSupported$ && $script$ ? scriptMachineRuns($script$) : [],
  );
  const selectedRun = $derived(
    tab.remoteAgentId
      ? (machineRuns.find((run) => run.remoteAgentId === tab.remoteAgentId) ?? null)
      : null,
  );
  const selectedRunStatus = $derived(selectedRun ? machineRunStatus(selectedRun.runtime) : null);

  // Forget a pick whose run is gone, once the script's runs are known, so the
  // agent running the script again later does not take the tab back.
  $effect(() => {
    if (tab.remoteAgentId && $remoteScriptsSupported$ && $script$ && !selectedRun)
      showRun(BACKEND_RUN);
  });

  function showRun(value: string) {
    if (!scriptId) return;
    appStore.dispatch(
      setScriptTabRun(layoutId ?? workspaceId, scriptId, value === BACKEND_RUN ? null : value),
    );
  }

  function machineRunAction(operation: 'stop' | 'restart') {
    if (!scriptId || !selectedRun) return;
    appStore.dispatch(
      machineRunOperationRequested(
        workspaceId,
        scriptId,
        selectedRun.remoteAgentId,
        operation,
        operation === 'stop'
          ? m.terminal_quakeOverlay_stopScriptFailed_error()
          : m.terminal_quakeOverlay_restartScriptFailed_error(),
      ),
    );
  }

  let mounted = true;
  onDestroy(() => {
    mounted = false;
  });

  function deleteScript() {
    if (!scriptId) return;
    const targetWorkspace = workspaceId;
    const targetScript = scriptId;
    const targetTab = tab.id;
    return confirmScriptDeletion(
      targetWorkspace,
      targetScript,
      () =>
        mounted &&
        isActive &&
        workspaceId === targetWorkspace &&
        scriptId === targetScript &&
        tab.id === targetTab,
    );
  }

  function closeTerminal() {
    if (!terminalId) return;
    appStore.dispatch(closeTab(layoutId ?? workspaceId, tab.id));
    appStore.dispatch(closeTerminalRequested(workspaceId, terminalId));
  }

  function moveToBottomBar() {
    if (!$fullContext$) return;
    if (scriptId) {
      appStore.dispatch(
        selectedRun
          ? selectScript(workspaceId, scriptId, selectedRun.remoteAgentId)
          : selectScript(workspaceId, scriptId),
      );
    }
    appStore.dispatch(openTerminalOverlay(workspaceId, terminalId));
    appStore.dispatch(closeTab(layoutId ?? workspaceId, tab.id));
  }

  $effect(() => {
    if (!headerContext || !isActive) return;
    return headerContext.registerActions({
      display: machineRuns.length > 0 ? runChoice : undefined,
      actions: surfaceAction,
    });
  });
</script>

{#snippet runChoice()}
  <Menu.RadioGroup value={selectedRun?.remoteAgentId ?? BACKEND_RUN} onValueChange={showRun}>
    <Menu.Label>{m.scripts_tab_outputFrom_label()}</Menu.Label>
    <Menu.RadioItem value={BACKEND_RUN}>{m.scripts_tab_backendRun_label()}</Menu.RadioItem>
    {#each machineRuns as run (run.remoteAgentId)}
      <MachineRunMenuItem {run} />
    {/each}
  </Menu.RadioGroup>
{/snippet}

{#snippet surfaceAction()}
  {#if selectedRun}
    {#if isLiveScriptStatus(selectedRun.runtime.status)}
      <Menu.CommandItem
        icon={faStop}
        label={m.terminal_quakeOverlay_stop_label()}
        onclick={() => machineRunAction('stop')}
      />
    {/if}
    <Menu.CommandItem
      icon={faRotateRight}
      label={m.terminal_quakeOverlay_restart_label()}
      onclick={() => machineRunAction('restart')}
    />
  {/if}
  {#if $fullContext$}
    <Menu.CommandItem
      icon={faChevronDown}
      label={m.workspace_shell_showInBottomBar_tooltip()}
      onclick={moveToBottomBar}
      data-move-to-bottom-bar
    />
    {#if terminalId && !scriptId}
      <Menu.CommandItem
        icon={faXmark}
        label={m.terminal_sidebar_closeTerminal_label()}
        onclick={closeTerminal}
        data-close-terminal
      />
    {/if}
    {#if scriptId}
      <Menu.CommandItem
        icon={faTrash}
        label={m.scripts_delete_label()}
        destructive
        disabledReason={$canDeleteScript$ ? undefined : m.scripts_delete_disabled_description()}
        onclick={deleteScript}
      />
    {/if}
  {/if}
{/snippet}

{#if scriptId && isActive && $scriptContext$ && ($fullContext$ || $script$)}
  {#if selectedRun && selectedRunStatus}
    {#key `${scriptId}:${selectedRun.remoteAgentId}`}
      <div class="flex h-full min-h-0 flex-col" data-machine-run-tab={selectedRun.remoteAgentId}>
        <div class="flex min-w-0 items-center gap-2 px-3 py-1.5">
          <span
            class="{machineRunStatusTextClass(
              selectedRunStatus.kind,
            )} flex flex-shrink-0 items-center gap-1 text-xs whitespace-nowrap"
            data-machine-run-header-status={selectedRunStatus.kind}
          >
            <Fa icon={faCircle} size="0.45em" />
            {selectedRunStatus.label}
          </span>
          <ScriptMachineLabel run={selectedRun} variant="label" />
        </div>
        <MachineRunOutput {workspaceId} {scriptId} run={selectedRun} class="min-h-0 flex-1" />
      </div>
    {/key}
  {:else}
    {#key scriptId}
      <ScriptOutputViewer
        {scriptId}
        {workspaceId}
        class="h-full"
        runDisabled={$homeView$?.unavailable === true}
        runDisabledReason={homeRunDisabledReason($homeView$)}
      />
    {/key}
  {/if}
{:else if terminalId && isActive && $fullContext$}
  {#key terminalId}
    <Terminal {terminalId} {workspaceId} class="h-full" />
  {/key}
{/if}
