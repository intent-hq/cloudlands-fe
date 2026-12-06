import { handleLink } from '$features/navigation/link-handler';
import { ROOT_WORKSPACE_ID, WorkspaceId } from '$shared/types/branded-ids';

export interface TerminalLinkClickOptions {
  workspaceId?: string;
  container?: HTMLElement | null;
  returnFocusElement?: HTMLElement | null;
  hasSelection?: () => boolean;
}

/**
 * Route an xterm link activation (WebLinksAddon or OSC 8) through the unified
 * link handler so GitHub context menus, in-app/external browser routing,
 * original-workspace navigation, and other schemes match chat and notes.
 */
export function handleTerminalLinkClick(
  event: MouseEvent,
  uri: string,
  options: TerminalLinkClickOptions,
): Promise<boolean> | void {
  // Xterm fires link activation on any mouseup over a link, including right-clicks
  // and selection drags across a URL. A right-click (or Ctrl+Click on macOS) shows
  // every link action; its word selection (rightClickSelectsWord) is expected.
  const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform);
  const showLinkChoices = event.button === 2 || (isMac && event.button === 0 && event.ctrlKey);
  if (!showLinkChoices && (event.button !== 0 || options.hasSelection?.())) {
    return;
  }

  const workspaceId =
    options.workspaceId &&
    options.workspaceId !== ROOT_WORKSPACE_ID &&
    options.workspaceId !== 'new'
      ? WorkspaceId(options.workspaceId)
      : undefined;

  const sourcePanelId = options.container?.closest<HTMLElement>('[data-panel-id]')?.dataset.panelId;

  return handleLink(uri, {
    workspaceId,
    sourcePanelId,
    event,
    showActionMenuForWebLinks: true,
    showLinkChoices,
    returnFocusElement: options.returnFocusElement ?? undefined,
  });
}
