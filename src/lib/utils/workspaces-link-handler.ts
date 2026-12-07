/**
 * Intent Link Handler
 *
 * Handles intent:// protocol links for internal navigation.
 * Formats:
 * - intent://local/note/{note-id} - Note in current workspace (backward compatible)
 * - intent://local/{workspace-id}/note/{note-id} - Note in specific workspace (cross-workspace)
 * - intent://local/file/{path} - Workspace-relative file in current workspace
 * - intent://local/{workspace-id}/file/{path} - File in specific workspace (cross-workspace)
 * - intent://local/agent/{agent-id} - Agent in current workspace
 * - intent://local/{workspace-id}/agent/{agent-id} - Agent in specific workspace (or __chief__)
 * - intent://local/agent/{agent-id}/message/{message-id} - Exact message in current workspace
 * - intent://local/{workspace-id}/agent/{agent-id}/message/{message-id} - Exact message
 * - intent://local/workspace/{workspace-id} - Workspace
 *
 * Currently org-id is a placeholder "local" since we don't have org concept yet.
 * This reserves the URL slot for future use.
 */

import { notify } from '$lib/components/patterns/notify';
import { noteUrl } from '$shared/constants/intent-links';
import { parseIntentLink, type WorkspacesLinkInfo } from '$shared/utils/intent-link-parser';
import { store as appStore } from '$store/renderer/store';
import { m } from '$shared/paraglide/messages.js';
import {
  registerClickedFileLink,
  type FileLinkLoadingTarget,
} from '$features/navigation/pending-file-link';
import { openAgentTabRequested } from '$store/renderer/slices/app-layout/app-layout-slice';
import {
  openPanel,
  setChiefActiveAgentId,
} from '$store/renderer/slices/sidebar-nav/sidebar-nav-slice';
import { setActiveAgentId } from '$store/renderer/slices/workspace-agents/workspace-agents-slice';
import {
  openWorkspaceFile,
  openWorkspaceNote,
} from '$store/renderer/slices/workspace-navigation/workspace-navigation-slice';
import { selectCurrentWorkspaceTabId } from '$store/renderer/slices/tab-state/tab-state-selectors';
import { CHIEF_WORKSPACE_ID } from '$shared/types/branded-ids';
import { AgentStatus } from '$shared/types';

export { parseIntentLink, type WorkspacesLinkInfo };

export class NotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotFoundError';
  }
}

/**
 * Navigate to an intent:// URL
 * Returns true if handled, false if not an intent:// link
 */
export interface IntentLinkNavigationOptions {
  workspaceId?: string;
  sourcePanelId?: string;
  openInAdjacentPanel?: boolean;
  openInNewAdjacentPanel?: boolean;
  sourceElement?: FileLinkLoadingTarget;
}

export async function handleIntentLink(
  url: string,
  options: IntentLinkNavigationOptions = {},
): Promise<boolean> {
  if (!url.startsWith('intent://')) {
    return false;
  }

  const info = parseIntentLink(url);

  if (!info.valid) {
    notify.error(m.ui_linkHandler_invalidLink_title(), {
      description: info.error || m.ui_linkHandler_invalidLink_description(),
    });
    return true;
  }

  try {
    switch (info.type) {
      case 'note':
      case 'task':
        await navigateToNote(info, options);
        break;
      case 'file':
        await navigateToFile(info, options);
        break;
      case 'workspace':
        await navigateToWorkspace(info.resourceId);
        break;
      case 'agent':
        await navigateToAgent(info, options);
        break;
      case 'message':
        await navigateToMessage(info, options);
        break;
      default:
        notify.error(m.ui_linkHandler_unsupportedLink_title(), {
          description: m.ui_linkHandler_unsupportedLink_description({ type: info.type }),
        });
    }
  } catch (error) {
    if (error instanceof NotFoundError) {
      notify.error(m.ui_linkHandler_notFound_title(), {
        description: error.message,
      });
    } else {
      notify.error(m.ui_linkHandler_navigationFailed_title(), {
        description: error instanceof Error ? error.message : m.ui_linkHandler_unknownError_label(),
      });
    }
  }

  return true;
}

/**
 * Generate an intent:// URL for a note
 * Uses placeholder org-id "local" for now
 * @param noteId - The note ID
 * @param workspaceId - Optional workspace ID for cross-workspace links
 * @deprecated Use `noteUrl` from '$shared/constants/intent-links' directly instead
 */
export function generateNoteLink(noteId: string, workspaceId?: string): string {
  return noteUrl(noteId, workspaceId);
}

/**
 * Create a Tiptap click handler for intent:// links
 * Use this in editorProps.handleClick for both MarkdownViewer and editor-config
 */
export function createIntentLinkClickHandler() {
  return async (_view: any, _pos: number, event: MouseEvent) => {
    const target = event.target as HTMLElement;
    const anchor = target.closest('a');

    if (anchor?.href?.startsWith('intent://')) {
      event.preventDefault();
      return await handleIntentLink(anchor.href);
    }

    return false;
  };
}

/**
 * Private: Open a workspace and its tab (the helper no-ops in the HUD pop-out
 * window — never leaves /hud).
 */
async function navigateToWorkspace(workspaceId: string): Promise<void> {
  const { appClient } = await import('$lib/client');
  const workspace = await appClient.workspaces.get(workspaceId).catch(() => null);
  if (!workspace) throw new NotFoundError(m.workspace_loader_notFound_title());
  const { openAndShowWorkspace } = await import('./show-workspace');
  await openAndShowWorkspace(workspaceId);
}

/**
 * Private: Verify that an agent exists, is not deleted, and belongs to the
 * requested workspace (unless resolved from `__chief__`). Returns the resolved
 * workspace ID. Completed and retired agents remain inspectable.
 */
async function verifyLinkTargetAgent(
  agentId: string,
  requestedWorkspaceId: string,
): Promise<string> {
  const { appClient } = await import('$lib/client');
  const agent = await appClient.agents
    .get(agentId, requestedWorkspaceId === CHIEF_WORKSPACE_ID ? undefined : requestedWorkspaceId)
    .catch(() => null);
  if (!agent || agent.status === AgentStatus.Deleted) {
    throw new NotFoundError(m.ui_linkHandler_agentNotFound_error());
  }
  const resolvedWorkspaceId =
    requestedWorkspaceId === CHIEF_WORKSPACE_ID && agent.workspaceId
      ? String(agent.workspaceId)
      : requestedWorkspaceId;
  if (
    requestedWorkspaceId !== CHIEF_WORKSPACE_ID &&
    agent.workspaceId !== undefined &&
    String(agent.workspaceId) !== requestedWorkspaceId
  ) {
    throw new NotFoundError(m.ui_linkHandler_agentNotFound_error());
  }
  return resolvedWorkspaceId;
}

/**
 * Private: Navigate to an agent conversation
 */
async function navigateToAgent(
  info: WorkspacesLinkInfo,
  options: IntentLinkNavigationOptions,
): Promise<void> {
  const sourceWorkspaceId =
    options.workspaceId ?? selectCurrentWorkspaceTabId.select(appStore.state) ?? undefined;
  const requestedWorkspaceId = info.workspaceId ?? sourceWorkspaceId;
  if (!requestedWorkspaceId) {
    throw new NotFoundError(m.ui_linkHandler_noSpaceOpen_error());
  }

  const targetWorkspaceId = await verifyLinkTargetAgent(info.resourceId, requestedWorkspaceId);
  if (targetWorkspaceId === CHIEF_WORKSPACE_ID) {
    appStore.dispatch(setChiefActiveAgentId(info.resourceId));
    appStore.dispatch(setActiveAgentId(CHIEF_WORKSPACE_ID, info.resourceId));
    appStore.dispatch(openPanel('chief'));
    if (typeof window !== 'undefined' && window.location.pathname !== '/') {
      const { navigateToRoute } = await import('./navigation.client');
      await navigateToRoute('/');
    }
    return;
  }

  const isCrossWorkspace = !sourceWorkspaceId || targetWorkspaceId !== sourceWorkspaceId;
  if (isCrossWorkspace) {
    const { openAndShowWorkspace } = await import('./show-workspace');
    await openAndShowWorkspace(targetWorkspaceId, { query: { agent: info.resourceId } });
  } else {
    appStore.dispatch(
      openAgentTabRequested(targetWorkspaceId, {
        agentId: info.resourceId,
        openInAdjacentPanel: options.openInAdjacentPanel ?? false,
        sourcePanelId: options.sourcePanelId,
      }),
    );
  }
}

/**
 * Private: Navigate to a specific message in an agent conversation
 */
async function navigateToMessage(
  info: WorkspacesLinkInfo,
  options: IntentLinkNavigationOptions,
): Promise<void> {
  const sourceWorkspaceId =
    options.workspaceId ?? selectCurrentWorkspaceTabId.select(appStore.state) ?? undefined;
  const requestedWorkspaceId = info.workspaceId ?? sourceWorkspaceId;
  if (!requestedWorkspaceId) {
    throw new NotFoundError(m.ui_linkHandler_noSpaceOpen_error());
  }

  const targetWorkspaceId = await verifyLinkTargetAgent(info.agentId!, requestedWorkspaceId);
  const { openMessage } = await import('./open-message');
  await openMessage({
    workspaceId: targetWorkspaceId,
    agentId: info.agentId!,
    messageId: info.resourceId,
  });
}

/**
 * Private: Navigate to a note
 */
async function navigateToNote(
  info: WorkspacesLinkInfo,
  options: IntentLinkNavigationOptions,
): Promise<void> {
  const sourceWorkspaceId =
    options.workspaceId ?? selectCurrentWorkspaceTabId.select(appStore.state) ?? undefined;

  if (info.workspaceId) {
    const isCrossWorkspace = !sourceWorkspaceId || info.workspaceId !== sourceWorkspaceId;

    const noteExists = await checkNoteExists(info.workspaceId, info.resourceId);
    if (!noteExists) {
      throw new NotFoundError(
        m.ui_linkHandler_noteNotFound_error({
          noteId: info.resourceId,
          workspaceId: info.workspaceId,
        }),
      );
    }

    if (isCrossWorkspace) {
      const { openAndShowWorkspace } = await import('./show-workspace');
      await openAndShowWorkspace(info.workspaceId, { query: { note: info.resourceId } });
    } else {
      appStore.dispatch(
        openWorkspaceNote(info.workspaceId, info.resourceId, {
          openInAdjacentPanel: options.openInAdjacentPanel ?? false,
          openInNewAdjacentPanel: options.openInNewAdjacentPanel ?? false,
          sourcePanelId: options.sourcePanelId,
        }),
      );
    }
    return;
  }

  if (!sourceWorkspaceId) {
    throw new NotFoundError(m.ui_linkHandler_noSpaceOpen_error());
  }

  const noteExists = await checkNoteExists(sourceWorkspaceId, info.resourceId);
  if (!noteExists) {
    throw new NotFoundError(
      m.ui_linkHandler_noteNotFoundCurrent_error({ noteId: info.resourceId }),
    );
  }

  appStore.dispatch(
    openWorkspaceNote(sourceWorkspaceId, info.resourceId, {
      openInAdjacentPanel: options.openInAdjacentPanel ?? false,
      openInNewAdjacentPanel: options.openInNewAdjacentPanel ?? false,
      sourcePanelId: options.sourcePanelId,
    }),
  );
}

/**
 * Private: Navigate to a workspace file (opens the file viewer tab)
 */
async function navigateToFile(
  info: WorkspacesLinkInfo,
  options: IntentLinkNavigationOptions,
): Promise<void> {
  const sourceWorkspaceId =
    options.workspaceId ?? selectCurrentWorkspaceTabId.select(appStore.state) ?? undefined;

  if (info.workspaceId) {
    const isCrossWorkspace = !sourceWorkspaceId || info.workspaceId !== sourceWorkspaceId;

    if (isCrossWorkspace) {
      const { openAndShowWorkspace } = await import('./show-workspace');
      if (!(await openAndShowWorkspace(info.workspaceId))) return;
    }

    registerClickedFileLink(options.sourceElement, info.workspaceId, info.resourceId);
    appStore.dispatch(
      openWorkspaceFile(info.workspaceId, info.resourceId, {
        filePathIsLiteral: true,
        ...(info.line !== undefined ? { line: info.line } : {}),
        openInAdjacentPanel: isCrossWorkspace ? false : (options.openInAdjacentPanel ?? false),
        sourcePanelId: isCrossWorkspace ? undefined : options.sourcePanelId,
        preferDiffIfChanged: true,
      }),
    );
    return;
  }

  if (!sourceWorkspaceId) {
    throw new NotFoundError(m.ui_linkHandler_noSpaceOpen_error());
  }

  registerClickedFileLink(options.sourceElement, sourceWorkspaceId, info.resourceId);
  appStore.dispatch(
    openWorkspaceFile(sourceWorkspaceId, info.resourceId, {
      filePathIsLiteral: true,
      ...(info.line !== undefined ? { line: info.line } : {}),
      openInAdjacentPanel: options.openInAdjacentPanel ?? false,
      sourcePanelId: options.sourcePanelId,
      preferDiffIfChanged: true,
    }),
  );
}

/**
 * Check if a note exists in a workspace (daemon `note.get`, PROTOCOL §5.2)
 */
async function checkNoteExists(workspaceId: string, noteId: string): Promise<boolean> {
  try {
    const { backendRequest } = await import('$lib/client/live/backend-transport');
    const result = await backendRequest<{ note?: unknown } | unknown>('note.get', {
      workspaceId,
      noteId,
    });
    const note =
      result && typeof result === 'object' && 'note' in result
        ? (result as { note?: unknown }).note
        : result;
    return note != null && typeof note === 'object';
  } catch {
    return false;
  }
}
