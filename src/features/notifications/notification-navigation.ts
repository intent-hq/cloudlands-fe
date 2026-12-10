/**
 * Shared notification click → navigation routing.
 *
 * Extracted verbatim from the renderer notification IPC middleware
 * (`src/store/renderer/middlewares/notification-ipc-service.ts`) so both
 * delivery paths route clicks identically:
 *   - Electron: the main-process NotificationService's `notification:navigate`
 *     renderer event (notification-ipc-service middleware).
 *   - Web: the browser Notification `click` handler in the notifications
 *     saga (`notifications-saga.ts`).
 *
 * Not under `utils/` because it is NOT dependency-light: it dispatches to the
 * app store and triggers SvelteKit navigation — it is a feature client module
 * shared by the two listeners above.
 */
import { discussionNotificationLayoutRequested } from '$store/renderer/slices/notifications/notifications-slice';
import { openWorkspaceDiscussion } from '$features/discussions/discussion-navigation';
import { selectDiscussionMentionAdmission } from '$store/renderer/slices/notifications/notifications-selectors';
import type { DiscussionTarget } from '$store/renderer/slices/workspace-discussion/workspace-discussion-slice';
import { navigateToRoute } from '$lib/utils/navigation.client';
import { openAndShowWorkspace } from '$lib/utils/show-workspace';
import { store as appStore } from '$store/renderer/store';
import { createLogger } from '$lib/utils/client-logger';
import { CHIEF_WORKSPACE_ID } from '$shared/types/branded-ids';
import { openAgentTabRequested } from '$store/renderer/slices/app-layout/app-layout-slice';
import { recentTabFocusRequested } from '$store/renderer/slices/recent-agents/recent-agents-slice';
import type { NotificationClickTarget } from '$shared/notification-click-target';
import type { WorkspaceWindowTarget } from '$shared/workspace-window-target';
import {
  openWorkspaceFile,
  openWorkspaceNote,
} from '$store/renderer/slices/workspace-navigation/workspace-navigation-slice';
import {
  openPanel,
  setChiefActiveAgentId,
} from '$store/renderer/slices/sidebar-nav/sidebar-nav-slice';

const logger = createLogger('NotificationNavigation');
let navigationGeneration = 0;

/** Payload of `notification:navigate` (sent on notification click). */
export interface NotificationNavigatePayload extends Partial<NotificationClickTarget> {
  /** A browser or terminal panel tab to focus in the target workspace (the recent switcher). */
  tabId?: string;
  workspaceTarget?: WorkspaceWindowTarget;
  discussion?: { target: DiscussionTarget; messageId: string };
}

function openWorkspaceTarget(data: NotificationNavigatePayload): void {
  if (!data.workspaceId || !data.workspaceTarget) return;
  const target = data.workspaceTarget;
  if (target.type === 'note') {
    appStore.dispatch(openWorkspaceNote(data.workspaceId, target.noteId));
  } else {
    appStore.dispatch(
      openWorkspaceFile(data.workspaceId, target.filePath, {
        ...(target.line !== undefined ? { line: target.line } : {}),
        ...(target.gitRootId ? { gitRootId: target.gitRootId } : {}),
        ...(target.gitRootPath ? { gitRootPath: target.gitRootPath } : {}),
        ...(target.assetId ? { assetId: target.assetId } : {}),
        ...(target.assetName ? { assetName: target.assetName } : {}),
        ...(target.skillName ? { skillName: target.skillName } : {}),
        filePathIsLiteral: true,
      }),
    );
  }
}

/**
 * Route a notification click through `openAndShowWorkspace`: navigate to the
 * workspace, then activate its tab (adding it to the strip when it is not
 * open), guarding null/missing payloads. A failed navigation leaves the strip
 * untouched.
 * Chief-of-staff payloads (`chief: true` or the chief
 * virtual workspace id) open the homepage Assistant and select the chat
 * thread instead — the chief workspace page is hidden. No-ops in the HUD
 * pop-out window so a stray `notification:navigate` IPC can never replace
 * the /hud route with a workspace view. Never rejects; errors are logged.
 */
export async function handleNotificationNavigate(
  data?: NotificationNavigatePayload | null,
): Promise<void> {
  if (!data?.workspaceId) {
    return;
  }

  // The HUD window registers the same IPC listeners as every renderer; the
  // main process avoids targeting it, but guard here too (defense in depth).
  if (
    typeof window !== 'undefined' &&
    /^\/(?:hud|dock|annotation|dev-console)(?:\/|$)/.test(window.location.pathname)
  ) {
    logger.debug('Ignoring notification navigate in HUD window', {
      workspaceId: data.workspaceId,
    });
    return;
  }
  const generation = ++navigationGeneration;

  if (data.discussion) {
    const { target, messageId } = data.discussion;
    const admitted = () => {
      const result = selectDiscussionMentionAdmission.select(appStore.state, target, messageId);
      return result !== null && result !== 'pending';
    };
    if (target.workspaceId !== data.workspaceId || !admitted()) return;
    try {
      if (!(await openAndShowWorkspace(target.workspaceId))) return;
      if (generation !== navigationGeneration || !admitted()) return;
      const ready = await appStore.dispatch(
        discussionNotificationLayoutRequested(target, messageId),
      );
      if (!ready || generation !== navigationGeneration || !admitted()) return;
      openWorkspaceDiscussion(target.workspaceId, target.workspaceId, target.conversationId);
    } catch (error) {
      logger.warn('Failed to open discussion from notification click', { error });
    }
    return;
  }

  // Chief-of-staff completions: never navigate to the hidden chief workspace
  // page — open the homepage Assistant and select the chat thread.
  if (data.chief === true || data.workspaceId === CHIEF_WORKSPACE_ID) {
    try {
      if (data.agentId) {
        appStore.dispatch(setChiefActiveAgentId(data.agentId));
      }
      appStore.dispatch(openPanel('chief'));
      await navigateToRoute('/');
      if (generation === navigationGeneration) openWorkspaceTarget(data);
    } catch (error) {
      logger.warn('Failed to open Assistant panel from notification click', { error });
    }
    return;
  }

  try {
    if (!(await openAndShowWorkspace(data.workspaceId))) return;
    if (data.agentId && generation === navigationGeneration) {
      appStore.dispatch(openAgentTabRequested(data.workspaceId, { agentId: data.agentId }));
    }
    if (data.tabId && generation === navigationGeneration) {
      appStore.dispatch(recentTabFocusRequested(data.workspaceId, data.tabId));
    }
    if (generation === navigationGeneration) openWorkspaceTarget(data);
  } catch (error) {
    logger.warn('Failed to navigate from notification click', {
      workspaceId: data.workspaceId,
      error,
    });
  }
}
