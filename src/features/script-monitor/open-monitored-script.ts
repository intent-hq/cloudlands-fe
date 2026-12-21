import { getPanelLayoutManager } from '$features/layout/panel-layout-adapter';
import { createLogger } from '$lib/utils/client-logger';
import { openAndShowWorkspace } from '$lib/utils/show-workspace';
import { currentRoutePath, parseWorkspaceRoute } from '$lib/utils/workspace-route-path';
import { CHIEF_WORKSPACE_ID } from '$shared/types/branded-ids';
import { store } from '$store/renderer/store';
import {
  closeTerminalOverlay,
  openTerminalOverlay,
  selectScript,
  setTerminalPlacement,
} from '$store/renderer/slices/terminals/terminals-slice';
import { selectWorkspaceTerminalState } from '$store/renderer/slices/terminals/terminals-selectors';
import { setScriptTabRun } from '$store/renderer/slices/panel-layout/panel-layout-slice';
import { selectScriptById } from '$store/renderer/slices/scripts/scripts-selectors';
import { selectAgentSession } from '$store/renderer/slices/agent-session/agent-session-selectors';
import { scriptMachineRuns } from '$features/scripts/utils/script-location';

const logger = createLogger('OpenMonitoredScript');

const isShowingWorkspace = (workspaceId: string): boolean => {
  const path = currentRoutePath();
  return path !== null && parseWorkspaceRoute(path) === workspaceId;
};

/**
 * Bring the script's workspace on screen first: the menu also lives in the Home
 * preview, where opening a panel tab or the bottom bar of a hidden workspace
 * looked like a no-op. The Assistant has no workspace page, so it stays in place.
 */
async function showOwningWorkspace(workspaceId: string): Promise<boolean> {
  if (workspaceId === CHIEF_WORKSPACE_ID || isShowingWorkspace(workspaceId)) return true;
  try {
    await openAndShowWorkspace(workspaceId);
  } catch (error) {
    logger.warn('Monitored script workspace navigation failed', { workspaceId, error });
    return false;
  }
  // An overtaken or skipped jump must not open the script in a hidden workspace.
  return isShowingWorkspace(workspaceId);
}

/**
 * A remote agent runs the script on its own machine, so its monitor follows that
 * run, not the backend's idle one. Before the script list loads, a remote agent's
 * pick is kept; the tab drops it if the run turns out not to exist.
 */
function monitoredRunAgent(workspaceId: string, scriptId: string, agentId?: string) {
  if (!agentId) return undefined;
  const script = selectScriptById.select(store.state, workspaceId, scriptId);
  if (script)
    return scriptMachineRuns(script).some((run) => run.remoteAgentId === agentId)
      ? agentId
      : undefined;
  const agent = selectAgentSession.select(store.state, agentId);
  return agent?.placement?.target === 'remote' ? agentId : undefined;
}

/**
 * Navigation only. openUserTab reuses the workspace/script identity, including archived
 * definitions. Resolves false when the workspace could not be shown, so nothing opened.
 */
export async function openMonitoredScript(
  workspaceId: string,
  scriptId: string,
  title: string,
  placement: 'pane' | 'bottom',
  agentId?: string,
): Promise<boolean> {
  if (!(await showOwningWorkspace(workspaceId))) return false;
  const remoteAgentId = monitoredRunAgent(workspaceId, scriptId, agentId);
  if (placement === 'bottom') {
    store.dispatch(
      remoteAgentId
        ? selectScript(workspaceId, scriptId, remoteAgentId)
        : selectScript(workspaceId, scriptId),
    );
    store.dispatch(openTerminalOverlay(workspaceId));
    return true;
  }
  getPanelLayoutManager(workspaceId).openUserTab({
    type: 'terminal',
    title,
    scriptId,
    ...(remoteAgentId ? { remoteAgentId } : {}),
    workspaceId,
    closable: true,
  });
  // A tab already open on the script is focused, not reopened: it takes the run too.
  store.dispatch(setScriptTabRun(workspaceId, scriptId, remoteAgentId ?? null));
  store.dispatch(setTerminalPlacement(workspaceId, scriptId, 'panel'));
  const state = selectWorkspaceTerminalState.select(store.state, workspaceId);
  if (state.isOpen && state.selectedScriptId === scriptId)
    store.dispatch(closeTerminalOverlay(workspaceId));
  return true;
}
