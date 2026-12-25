<script lang="ts">
  import { uniqueByKey } from '$lib/utils/unique-by-key';
  import { truncatedTitle } from '$lib/actions/observe-overflow';
  import { useDesktopView } from '$features/desktop-views/context';
  import { onDestroy } from 'svelte';
  import { conversationPanelId } from './conversation-panel';
  const readView = useDesktopView();
  import { writable } from 'svelte/store';
  import Fa from 'svelte-fa';
  import SidebarGroupHeader from './sidebar/SidebarGroupHeader.svelte';
  import ScriptDetectionControls from '$features/scripts/components/ScriptDetectionControls.svelte';
  import SidebarMachineRunRow from '$features/scripts/components/SidebarMachineRunRow.svelte';
  import { getPanelLayoutManager } from '$features/layout/panel-layout-adapter';
  import { confirmScriptDeletion } from '$features/scripts/confirm-script-deletion';
  import { isScriptLive, scriptMachineRuns } from '$features/scripts/utils/script-location';
  import { isLiveScriptStatus } from '$features/scripts/utils/script-status';
  import { Button } from '$lib/components/ui/button';
  import * as Menu from '$lib/components/ui/menu';
  import { IntentMarkLoader } from '$lib/components/ui/indicators';
  import {
    faArrowUpRightFromSquare,
    faBolt,
    faEllipsis,
    faExclamationTriangle,
    faWindowMaximize,
    faPlay,
    faRotateRight,
    faStop,
    faTableColumns,
    faTrash,
  } from '$lib/icons/phosphor-icons';
  import {
    selectRemoteScriptsSupported,
    selectScriptDetectionOperation,
    selectScriptListPageState,
    selectWorkspaceScriptEntries,
    selectWorkspaceScriptOperations,
    selectWorkspaceScriptsInitialized,
  } from '$store/renderer/slices/scripts/scripts-selectors';
  import {
    refreshScripts,
    restartScriptRequested,
    startScriptRequested,
    stopScriptRequested,
    updateScriptDefinitionRequested,
  } from '$store/renderer/slices/scripts/scripts-slice';
  import { notify } from '$lib/components/patterns/notify';
  import {
    selectActiveTerminalIdForWorkspace,
    selectTerminalsForWorkspace,
    selectWorkspaceTerminalState,
  } from '$store/renderer/slices/terminals/terminals-selectors';
  import { setScriptTabRun } from '$store/renderer/slices/panel-layout/panel-layout-slice';
  import {
    closeTerminalOverlay,
    openTerminalOverlay,
    selectScript,
    setTerminalPlacement,
  } from '$store/renderer/slices/terminals/terminals-slice';
  import {
    selectIsWorkspaceCollaborator,
    selectWorkspaceActionContext,
  } from '$store/renderer/slices/workspace/workspace-selectors';
  import { store as appStore } from '$store/renderer/store';
  import { m } from '$shared/paraglide/messages.js';
  import { selectWorkspaceHomeView } from '$features/workspace-home/workspace-home-selectors';
  import { homeRunDisabledReason } from '$features/workspace-home/workspace-home-copy';

  let { workspaceId }: { workspaceId: string } = $props();
  const workspaceIdStore = writable('');
  $effect(() => workspaceIdStore.set(workspaceId));
  const isCollaborator$ = selectIsWorkspaceCollaborator(workspaceIdStore);
  const actionContext$ = selectWorkspaceActionContext(workspaceIdStore);
  const detection$ = selectScriptDetectionOperation(workspaceIdStore);
  const terminals$ = selectTerminalsForWorkspace(workspaceIdStore);
  const activeTerminalId$ = selectActiveTerminalIdForWorkspace(workspaceIdStore);
  const scripts$ = selectWorkspaceScriptEntries(workspaceIdStore);
  const remoteScriptsSupported$ = selectRemoteScriptsSupported();
  const operations$ = selectWorkspaceScriptOperations(workspaceIdStore);
  const scriptPage$ = selectScriptListPageState(workspaceIdStore);
  const scriptsInitialized$ = selectWorkspaceScriptsInitialized(workspaceIdStore);
  // Workspace homes: Run waits while the home is detached, moving or starting.
  const homeView$ = selectWorkspaceHomeView(workspaceIdStore);
  const runDisabledReason = $derived(homeRunDisabledReason($homeView$));
  const runDisabledReasonId = $props.id();
  const orderedScripts = $derived(
    uniqueByKey(
      'WorkspaceShellList.orderedScripts',
      $scripts$.toSorted(
        (left, right) =>
          Number(right.autoStart === true) - Number(left.autoStart === true) ||
          Number(isScriptLive(right, $remoteScriptsSupported$)) -
            Number(isScriptLive(left, $remoteScriptsSupported$)) ||
          left.name.localeCompare(right.name),
      ),
      (script) => script.id,
    ),
  );

  let mounted = true;
  onDestroy(() => {
    mounted = false;
  });

  let terminalsExpanded = $state(true);
  let scriptsExpanded = $state(true);

  export function revealTarget({
    terminalId,
    scriptId,
  }: {
    terminalId?: string;
    scriptId?: string;
  }): boolean {
    if (scriptId) {
      if (!orderedScripts.some((script) => script.id === scriptId)) return false;
      scriptsExpanded = true;
      return true;
    }
    if (
      $isCollaborator$ ||
      !terminalId ||
      !$terminals$.some((terminal) => terminal.id === terminalId)
    )
      return false;
    terminalsExpanded = true;
    return true;
  }

  // Explicit surface actions override the remembered placement (the
  // `openTerminalOverlay` reducer records 'overlay' for the shown target).
  function showTerminalInOverlay(terminalId: string) {
    appStore.dispatch(openTerminalOverlay(workspaceId, terminalId));
  }

  function showScriptInOverlay(scriptId: string, remoteAgentId?: string) {
    if ($isCollaborator$) return;
    appStore.dispatch(
      remoteAgentId
        ? selectScript(workspaceId, scriptId, remoteAgentId)
        : selectScript(workspaceId, scriptId),
    );
    appStore.dispatch(openTerminalOverlay(workspaceId));
  }

  function openShellTab(
    title: string,
    target: { terminalId: string } | { scriptId: string; remoteAgentId?: string },
  ) {
    const manager = getPanelLayoutManager(workspaceId);
    const tab = { type: 'terminal' as const, title, ...target, workspaceId, closable: true };
    const source = readView().adjacentTools ? conversationPanelId(workspaceId) : undefined;
    if (source) manager.openTabInAdjacentOrSplit(tab, source, { force: true });
    else manager.openUserTab(tab);
  }

  function openTerminalInPanel(terminalId: string, title: string) {
    openShellTab(title, { terminalId });
    appStore.dispatch(setTerminalPlacement(workspaceId, terminalId, 'panel'));
    const state = selectWorkspaceTerminalState.select(appStore.state, workspaceId);
    if (state.isOpen && state.selectedScriptId === null && state.activeTerminalId === terminalId) {
      appStore.dispatch(closeTerminalOverlay(workspaceId));
    }
  }

  function openScriptInPanel(scriptId: string, title: string, remoteAgentId?: string) {
    openShellTab(title, remoteAgentId ? { scriptId, remoteAgentId } : { scriptId });
    if (remoteAgentId !== undefined || $remoteScriptsSupported$) {
      appStore.dispatch(setScriptTabRun(workspaceId, scriptId, remoteAgentId ?? null));
    }
    appStore.dispatch(setTerminalPlacement(workspaceId, scriptId, 'panel'));
    const state = selectWorkspaceTerminalState.select(appStore.state, workspaceId);
    if (state.isOpen && state.selectedScriptId === scriptId) {
      appStore.dispatch(closeTerminalOverlay(workspaceId));
    }
  }

  function runScript(scriptId: string, action: 'start' | 'stop' | 'restart', event: MouseEvent) {
    event.stopPropagation();
    if (action !== 'stop' && runDisabledReason) return;
    const operation =
      action === 'start'
        ? startScriptRequested(workspaceId, scriptId)
        : action === 'stop'
          ? stopScriptRequested(workspaceId, scriptId)
          : restartScriptRequested(workspaceId, scriptId);
    appStore.dispatch(operation);
  }

  function setAutoStart(scriptId: string, name: string, autoStart: boolean) {
    const request = updateScriptDefinitionRequested(workspaceId, scriptId, { autoStart });
    appStore.dispatch(request);
    request.promise.catch((error: unknown) => {
      notify.error(
        m.workspace_devScripts_autoStartFailed_error({
          name,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    });
  }

  function deleteScript(scriptId: string) {
    const targetWorkspace = workspaceId;
    return confirmScriptDeletion(
      targetWorkspace,
      scriptId,
      () => mounted && workspaceId === targetWorkspace,
    );
  }
</script>

<div class="flex min-w-0 flex-col gap-2 type-caption font-normal" data-workspace-shell-list>
  {#if runDisabledReason}
    <span id={runDisabledReasonId} class="sr-only">{runDisabledReason}</span>
  {/if}
  {#if !$isCollaborator$}
    <section>
      <SidebarGroupHeader
        title={m.terminal_sidebar_terminals_title()}
        expanded={terminalsExpanded}
        onclick={() => (terminalsExpanded = !terminalsExpanded)}
      />
      {#if terminalsExpanded}
        <div class="flex flex-col gap-0">
          {#each uniqueByKey('WorkspaceShellList.terminals', $terminals$, (terminal) => terminal.id) as terminal (terminal.id)}
            {@const active = terminal.id === $activeTerminalId$}
            {@const terminalName =
              terminal.customName || terminal.name || m.workspace_terminalDock_terminal_fallback()}
            <div
              class="group/terminal flex h-8 min-w-0 items-center gap-1 rounded-md px-2 hover:bg-muted focus-within:bg-muted data-[active=true]:bg-muted"
              data-sidebar-shell-terminal={terminal.id}
              data-active={active || undefined}
            >
              <Button
                variant="plain"
                class="flex h-full min-w-0 flex-1 cursor-pointer items-center justify-start gap-2 px-0 py-0 text-left"
                onclick={() => openTerminalInPanel(terminal.id, terminalName)}
              >
                <span class="size-2 shrink-0" aria-hidden="true"></span>
                <span class="min-w-0 truncate type-caption font-normal text-foreground"
                  >{terminalName}</span
                >
              </Button>
              <div class="flex shrink-0 items-center gap-0" data-surface-actions>
                <Menu.Root>
                  <Menu.Trigger>
                    {#snippet child({ props })}
                      <Button
                        {...props}
                        variant="ghost"
                        size="icon-compact"
                        iconOnly
                        class="size-(--row-action-target-compact)"
                        tooltip={m.ui_openCombo_openInApp_tooltip()}
                        aria-label={m.ui_openCombo_openInApp_tooltip()}
                        tooltipSide="left"
                      >
                        <Fa icon={faArrowUpRightFromSquare} class="size-3" />
                      </Button>
                    {/snippet}
                  </Menu.Trigger>
                  <Menu.Content
                    align="end"
                    side="bottom"
                    preventScroll={false}
                    aria-label={terminalName}
                  >
                    <Menu.Item
                      onclick={(event) => {
                        event.stopPropagation();
                        openTerminalInPanel(terminal.id, terminalName);
                      }}
                    >
                      {#snippet leading()}<Fa icon={faTableColumns} class="size-3" />{/snippet}
                      {m.workspace_shell_showInPanel_tooltip()}
                    </Menu.Item>
                    <Menu.Item
                      onclick={(event) => {
                        event.stopPropagation();
                        showTerminalInOverlay(terminal.id);
                      }}
                    >
                      {#snippet leading()}<Fa
                          icon={faWindowMaximize}
                          class="size-3 rotate-180"
                        />{/snippet}
                      {m.workspace_shell_showInBottomBar_tooltip()}
                    </Menu.Item>
                  </Menu.Content>
                </Menu.Root>
              </div>
            </div>
          {:else}
            <p class="px-2 py-1.5 type-caption font-normal text-muted-foreground">
              {m.terminal_sidebar_noTerminals_label()}
            </p>
          {/each}
        </div>
      {/if}
    </section>
  {/if}
  <section>
    <div class="flex items-center gap-1 pr-2">
      <div class="min-w-0 flex-1">
        <SidebarGroupHeader
          title={m.terminal_quakeOverlay_scripts_title()}
          label={m.workspace_devScripts_title()}
          expanded={scriptsExpanded}
          onclick={() => (scriptsExpanded = !scriptsExpanded)}
        />
      </div>
      <ScriptDetectionControls {workspaceId} />
    </div>
    {#if scriptsExpanded}
      {#if $scriptPage$.error && orderedScripts.length > 0}
        <p role="alert" class="px-2 py-1.5 type-caption text-muted-foreground break-words">
          {$scriptPage$.error}
        </p>
      {/if}
      <div class="flex flex-col gap-0">
        {#each orderedScripts as script (script.id)}
          {@const live = isLiveScriptStatus(script.runtime.status)}
          {@const operation = $operations$[script.id]}
          {@const statusDescription = {
            starting: m.workspace_devScripts_running_label(),
            running: m.workspace_devScripts_running_label(),
            restarting: m.workspace_devScripts_restarting_label(),
            exited: m.workspace_devScripts_exited_label(),
            idle: m.workspace_devScripts_idle_label(),
          }[script.runtime.status]}
          {@const errorLabel = operation?.error
            ? m.workspace_devScripts_actionFailed_error({
                name: script.name,
                error: operation.error,
              })
            : undefined}
          <div
            class="group/script flex h-8 min-w-0 items-center gap-1 rounded-md px-2 hover:bg-muted focus-within:bg-muted"
            data-sidebar-shell-script={script.id}
            data-live={live || undefined}
          >
            <Button
              variant="plain"
              class="flex h-full min-w-0 flex-1 cursor-pointer items-center justify-start gap-2 px-0 py-0 text-left"
              onclick={() => openScriptInPanel(script.id, script.name)}
            >
              <span
                class="size-2 shrink-0 rounded-full {live
                  ? 'bg-success'
                  : script.runtime.status === 'idle'
                    ? 'bg-muted-foreground/20'
                    : 'bg-muted-foreground/40'}"
                role="img"
                aria-label={statusDescription}
                title={statusDescription}
                data-script-status-indicator
              ></span>
              <span
                class="min-w-0 truncate type-caption font-normal {script.autoStart
                  ? 'text-primary-ink'
                  : 'text-foreground'}"
                use:truncatedTitle={script.name}
                data-script-auto-start={script.autoStart || undefined}
              >
                {script.name}
                {#if script.autoStart}
                  <span class="sr-only">{m.workspace_devScripts_autoStartIndicator_label()}</span>
                {/if}
              </span>
              {#if script.autoStart}
                <span class="flex shrink-0 text-primary-ink" data-script-auto-start-icon>
                  <Fa icon={faBolt} class="size-2.5" />
                </span>
              {/if}
            </Button>
            {#if errorLabel}
              <span
                class="flex shrink-0 items-center justify-center text-danger"
                role="alert"
                aria-label={errorLabel}
                title={errorLabel}
              >
                <Fa icon={faExclamationTriangle} class="size-3" />
              </span>
            {/if}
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
                  <Menu.Content
                    align="end"
                    side="bottom"
                    preventScroll={false}
                    aria-label={script.name}
                  >
                    <Menu.Item
                      onclick={(event) => {
                        event.stopPropagation();
                        openScriptInPanel(script.id, script.name);
                      }}
                    >
                      {#snippet leading()}<Fa icon={faTableColumns} class="size-3" />{/snippet}
                      {m.workspace_shell_showInPanel_tooltip()}
                    </Menu.Item>
                    {#if !$isCollaborator$}
                      <Menu.Item
                        onclick={(event) => {
                          event.stopPropagation();
                          showScriptInOverlay(script.id);
                        }}
                      >
                        {#snippet leading()}<Fa
                            icon={faWindowMaximize}
                            class="size-3 rotate-180"
                          />{/snippet}
                        {m.workspace_shell_showInBottomBar_tooltip()}
                      </Menu.Item>
                    {/if}
                    {#if live}
                      <Menu.Separator />
                      <Menu.Item
                        disabled={operation?.pending === true || runDisabledReason !== null}
                        aria-busy={operation?.pending && operation.action === 'restart'
                          ? true
                          : undefined}
                        onclick={(event) => runScript(script.id, 'restart', event)}
                        data-script-action="restart"
                      >
                        {#snippet leading()}<Fa icon={faRotateRight} class="size-3" />{/snippet}
                        {m.workspace_devScripts_restart_ariaLabel({ name: script.name })}
                      </Menu.Item>
                    {/if}
                    {#if $actionContext$ && script.mode === 'service'}
                      <Menu.Separator />
                      <Menu.CheckboxItem
                        indicator="switch"
                        closeOnSelect
                        checked={script.autoStart === true}
                        disabled={operation?.pending === true}
                        onSelect={() =>
                          setAutoStart(script.id, script.name, script.autoStart !== true)}
                        data-script-action="auto-start"
                      >
                        {m.workspace_devScripts_autoStart_label()}
                      </Menu.CheckboxItem>
                    {/if}
                    {#if $actionContext$}
                      <Menu.Separator />
                      <Menu.Item
                        destructive
                        disabled={(operation?.pending || $detection$?.pending) ?? false}
                        onclick={(event) => {
                          event.stopPropagation();
                          void deleteScript(script.id);
                        }}
                        data-script-action="delete"
                      >
                        {#snippet leading()}<Fa icon={faTrash} class="size-3" />{/snippet}
                        {m.scripts_delete_label()}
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
                  disabled={operation?.pending ?? false}
                  aria-busy={operation?.pending || undefined}
                  aria-label={stopLabel}
                  tooltip={stopLabel}
                  tooltipSide="left"
                  onclick={(event) => runScript(script.id, 'stop', event)}
                  data-script-action="stop"
                >
                  {#if operation?.pending}
                    <IntentMarkLoader size={12} />
                  {:else}
                    <Fa icon={faStop} class="size-3" />
                  {/if}
                </Button>
              {:else}
                {@const startLabel = m.workspace_devScripts_start_ariaLabel({ name: script.name })}
                <Button
                  variant="ghost"
                  size="icon-compact"
                  iconOnly
                  class="size-(--row-action-target-compact) shrink-0 active:bg-accent/80"
                  disabled={operation?.pending === true || runDisabledReason !== null}
                  aria-busy={operation?.pending || undefined}
                  aria-label={startLabel}
                  aria-describedby={runDisabledReason ? runDisabledReasonId : undefined}
                  tooltip={runDisabledReason ?? startLabel}
                  tooltipSide="left"
                  onclick={(event) => runScript(script.id, 'start', event)}
                  data-script-action="start"
                >
                  {#if operation?.pending}
                    <IntentMarkLoader size={12} />
                  {:else}
                    <Fa icon={faPlay} class="size-3" />
                  {/if}
                </Button>
              {/if}
            </div>
          </div>
          {#if $remoteScriptsSupported$}
            {#each scriptMachineRuns(script) as run (run.remoteAgentId)}
              <SidebarMachineRunRow
                {workspaceId}
                scriptId={script.id}
                {run}
                isCollaborator={$isCollaborator$}
                onOpenInPanel={() => openScriptInPanel(script.id, script.name, run.remoteAgentId)}
                onShowInBottomBar={() => showScriptInOverlay(script.id, run.remoteAgentId)}
              />
            {/each}
          {/if}
        {:else}
          <!-- Only a successful, empty read may claim there are no scripts (intent-hq/intent#7206). -->
          {#if $scriptPage$.error}
            <div class="flex flex-col items-start gap-1 px-2 py-1.5 type-caption" role="alert">
              <p class="text-danger">{m.terminal_sidebar_scriptsLoadFailed_error()}</p>
              <p class="break-words type-caption text-muted-foreground">{$scriptPage$.error}</p>
              <Button
                variant="ghost"
                size="sm"
                onclick={() => appStore.dispatch(refreshScripts(workspaceId))}
                >{m.terminal_sidebar_retryScripts_label()}</Button
              >
            </div>
          {:else if $scriptPage$.loading || !$scriptsInitialized$}
            <div class="flex flex-col items-start gap-1 px-2 py-1.5 type-caption" role="status">
              <p class="font-normal text-muted-foreground">
                {m.terminal_sidebar_loadingScripts_label()}
              </p>
              {#if !$scriptPage$.loading}
                <!-- Nothing in flight: a retired or never-started read must stay recoverable here. -->
                <Button
                  variant="ghost"
                  size="sm"
                  onclick={() => appStore.dispatch(refreshScripts(workspaceId))}
                  >{m.terminal_sidebar_retryScripts_label()}</Button
                >
              {/if}
            </div>
          {:else}
            <p class="px-2 py-1.5 type-caption font-normal text-muted-foreground">
              {m.terminal_quakeOverlay_noScriptsYet_label()}
            </p>
          {/if}
        {/each}
      </div>
    {/if}
  </section>
</div>
