/**
 * Unified Link Handler
 *
 * Central system for handling all link clicks in the application.
 * Provides consistent behavior across terminal, editor, markdown viewer, etc.
 *
 * Default behavior:
 * - Path-like targets (schemeless href/target or self-origin URL) → Workspace file viewer
 * - `daemon.localhost` / `client.localhost` links → Embedded browser panel
 * - HTTP/HTTPS links → Open in external default browser
 * - Cmd+Click (⌘ on Mac, Ctrl on Windows/Linux) → Open in embedded browser panel
 * - Auth/OAuth URLs → Always open in external browser
 * - GitHub issue/PR URLs (plain click) → Configured default action
 * - Terminal web links (plain click) → Configured terminal default action; right-click → menu
 * - Workspace preview links → Enter the workspace and open its content panel
 * - Intent links (intent://) → Handle internally (navigate to notes/tasks)
 * - File links (file://) → Open in external editor
 * - Saved assets (workspace-asset://) → Owning view's media preview, never a browser
 * - Other links → External browser as fallback
 */

import { Logger } from '$shared/logger';
import { getWorkspaceRootPath } from '$shared/workspace-root-path';
import { CHIEF_WORKSPACE_ID, WorkspaceId } from '$shared/types/branded-ids';
import { writeTextToClipboard } from '$lib/utils/clipboard';
import { notify } from '$lib/components/patterns/notify';
import {
  type GithubLinkDefaultAction,
  type GitHubIssueOrPrRef,
  type LinearIssueRef,
  type LinearLinkDefaultAction,
  type TerminalLinkDefaultAction,
  type LinkHandlerOptions,
  isAuthUrl,
  isCmdClickModifier,
  isExplicitLoopbackAliasUrl,
  parseFilePathLineSuffix,
  parseGitHubIssueOrPrUrl,
  parseLinearIssueUrl,
} from '$shared/utils/link-helpers';
import { setShowCreateModal } from '$store/renderer/slices/sidebar-nav/sidebar-nav-slice';
import {
  selectGithubLinkDefaultAction,
  selectLinearLinkDefaultAction,
  selectTerminalLinkDefaultAction,
} from '$store/renderer/slices/user-preferences/user-preferences-selectors';
import {
  setWorkspaceInitializerPendingGitHubPrefill,
  setWorkspaceInitializerPendingLinearPrefill,
} from '$store/renderer/slices/workspace-initializer/workspace-initializer-slice';
import { openAgentTabRequested } from '$store/renderer/slices/app-layout/app-layout-slice';
import { openWorkspaceFile } from '$store/renderer/slices/workspace-navigation/workspace-navigation-slice';
import {
  focusPanel,
  openTab,
  openTabInAdjacentOrSplit,
} from '$store/renderer/slices/panel-layout/panel-layout-slice';
import { m } from '$shared/paraglide/messages.js';
import { store as appStore } from '$store/renderer/store';
import { invoke as invokeIpc } from '../../shared/generated/ipc-client';
import { isTabWindowRenderer } from '$lib/tab-window/tab-window-renderer';
import { findClickableFileLinkElement, registerClickedFileLink } from './pending-file-link';
import { readLinkSource } from './link-source';
import { parseWorkspaceAssetLink } from '$lib/utils/workspace-file-image';

const logger = new Logger('LinkHandler');

// ============================================================================
// Main handler
// ============================================================================

/**
 * Handle a link click with unified behavior.
 *
 * Routing rules (in priority order):
 * 1. Custom handler (if provided and returns true)
 * 2. `intent://` → internal navigation
 * 3. `devspace://` → internal resources (terminals)
 * 4. Path-like targets (schemeless href/target, or resolved URL on the app's own
 *    origin) → workspace file viewer
 * 5. `daemon.localhost` / `client.localhost` with a workspaceId (unless
 *    forceExternal) → embedded browser panel: only the app resolves them
 * 6. Auth/OAuth URLs → external browser (always)
 * 7. `http(s)://` + forceExternal → external browser
 * 8. `http(s)://` + Cmd+Click → embedded browser panel (external fallback without a workspaceId)
 * 9. GitHub issue/PR URLs (plain click) → configured default action, including on Home
 * 10. Other workspace preview links → the owning workspace's browser panel
 * 11. `http(s)://` (plain click) → external browser
 * 12. `file://` → external editor
 * 13. Anything else → external browser (fallback)
 *
 * @returns true if handled, false if not
 */
export async function handleLink(url: string, options: LinkHandlerOptions): Promise<boolean> {
  try {
    const sourceTarget = options.event?.target;
    const source = readLinkSource(
      sourceTarget instanceof Element ? sourceTarget : null,
      options.workspaceId,
    );
    const openInWorkspace = options.openInWorkspace ?? source.openInWorkspace;
    const sourcePanelId = openInWorkspace ? undefined : options.sourcePanelId || source.panelId;
    const { assistantLayoutId } = source;
    // Views like code review and tool output render links without a workspace;
    // the surface they sit in still owns them, so ⌘-click can open in the app.
    const workspaceId =
      options.workspaceId ??
      (source.surfaceWorkspaceId ? WorkspaceId(source.surfaceWorkspaceId) : undefined);
    options = { ...options, workspaceId, openInWorkspace, sourcePanelId };
    // Try custom handler first
    if (options.customHandler) {
      const handled = await options.customHandler(url);
      if (handled) {
        logger.debug('Link handled by custom handler', { url });
        return true;
      }
    }

    // Media-capable views consume valid saved-media links before reaching here.
    // Valid non-media workspace assets (PDFs, documents, reports, binaries) open
    // in a read-only workspace file tab; invalid or cross-workspace asset URLs
    // fail closed before Home routing or external fallback.
    if (/^workspace-asset:/i.test((options.rawHref ?? url).trim())) {
      const asset = parseWorkspaceAssetLink(options.rawHref ?? url, options.workspaceId);
      if (asset) {
        const anchor = sourceTarget instanceof Element ? sourceTarget.closest('a') : null;
        const label = anchor?.textContent?.trim() || undefined;
        appStore.dispatch(
          openWorkspaceFile(asset.workspaceId, asset.assetId, {
            assetId: asset.assetId,
            assetName: label,
            filePathIsLiteral: true,
            openInAdjacentPanel: openInWorkspace ? false : isCmdClickModifier(options),
            sourcePanelId,
          }),
        );
        return true;
      }
      notify.error(m.ui_linkHandler_assetUnavailable_error());
      return false;
    }

    const gitHubRef = parseGitHubIssueOrPrUrl(url);
    const linearRef = gitHubRef ? null : parseLinearIssueUrl(url);
    const { event } = options;
    const githubAction =
      gitHubRef && event && !isCmdClickModifier(options)
        ? (options.githubLinkDefaultAction ?? selectGithubLinkDefaultAction.select(appStore.state))
        : undefined;
    const linearAction =
      linearRef && event && !isCmdClickModifier(options)
        ? (options.linearLinkDefaultAction ?? selectLinearLinkDefaultAction.select(appStore.state))
        : undefined;
    const useHomeBrowser =
      (!githubAction || githubAction === 'open-in-app') &&
      (!linearAction || linearAction === 'open-in-app');

    if (options.workspaceId === CHIEF_WORKSPACE_ID && !options.forceExternal && useHomeBrowser) {
      const { showAssistantContent } = await import('$features/home/assistant-panels');
      const target = options.rawHref?.startsWith('/workspace/') ? options.rawHref : url;
      if (await showAssistantContent(target, { layoutId: assistantLayoutId })) return true;
    }

    // Handle intent:// links (internal navigation to notes/tasks)
    if (url.startsWith('intent://')) {
      return await handleIntentLink(url, { ...options, sourcePanelId });
    }

    // Handle devspace:// links (internal resources like terminals)
    if (url.startsWith('devspace://')) {
      return await handleDevspaceLink(url, { ...options, sourcePanelId });
    }

    // Route path-like targets (schemeless hrefs/targets, or resolved URLs on the
    // app's own origin) to the workspace file viewer — never the browser panel
    const fileTarget = extractFilePathTarget(url, options.rawHref);
    if (fileTarget) {
      return await openFilePathLink(
        fileTarget.path,
        { ...options, sourcePanelId },
        fileTarget.fromResolvedUrl,
      );
    }

    // Handle HTTP/HTTPS links
    if (url.startsWith('http://') || url.startsWith('https://')) {
      // Explicit forceExternal → external browser
      if (options.forceExternal) {
        return await openInExternalBrowser(url);
      }

      // Terminals and script output: plain click runs the terminal link default action
      // (a saved GitHub or Linear preference wins for matching links), Cmd/Ctrl+Click
      // opens in app, and right-click (`showLinkChoices`) shows the menu.
      if (options.showActionMenuForWebLinks && event) {
        const terminalAction =
          options.terminalLinkDefaultAction ??
          selectTerminalLinkDefaultAction.select(appStore.state);
        if (options.showLinkChoices) {
          return await openLinkActionMenu(
            url,
            gitHubRef,
            linearRef,
            event,
            options,
            assistantLayoutId,
          );
        }
        if (isCmdClickModifier(options)) {
          if (options.workspaceId) {
            return await openLinkInApp(url, options.workspaceId, { ...options, assistantLayoutId });
          }
          logger.debug('No workspaceId available, opening in external browser', { url });
          return await openInExternalBrowser(url);
        }
        if (gitHubRef && githubAction && githubAction !== 'show-choices') {
          return await runGithubDefaultAction(
            url,
            gitHubRef,
            githubAction,
            event,
            options,
            assistantLayoutId,
          );
        }
        if (linearRef && linearAction && linearAction !== 'show-choices') {
          return await runLinearDefaultAction(
            url,
            linearRef,
            linearAction,
            event,
            options,
            assistantLayoutId,
          );
        }
        if (terminalAction !== 'show-choices') {
          return await runTerminalDefaultAction(url, terminalAction, options, assistantLayoutId);
        }
        return await openLinkActionMenu(
          url,
          gitHubRef,
          linearRef,
          event,
          options,
          assistantLayoutId,
        );
      }

      // Only the app resolves Intent's loopback aliases (daemon.localhost → daemon host)
      if (options.workspaceId && isExplicitLoopbackAliasUrl(url)) {
        return await openLinkInApp(url, options.workspaceId, { ...options, assistantLayoutId });
      }

      // Auth URLs always go to external browser
      if (isAuthUrl(url)) {
        logger.debug('Auth URL detected, opening in external browser', { url });
        return await openInExternalBrowser(url);
      }

      // Home defaults must not override the configured GitHub action.
      if ((openInWorkspace && useHomeBrowser) || isCmdClickModifier(options)) {
        if (options.workspaceId) {
          return await openLinkInApp(url, options.workspaceId, { ...options, assistantLayoutId });
        }
        logger.debug('No workspaceId available, opening in external browser', { url });
        return await openInExternalBrowser(url);
      }

      // GitHub issue/PR links (plain click) → configured default action
      if (gitHubRef && event && githubAction) {
        return await runGithubDefaultAction(
          url,
          gitHubRef,
          githubAction,
          event,
          options,
          assistantLayoutId,
        );
      }

      // Linear issue links (plain click) → configured default action
      if (linearRef && event && linearAction) {
        return await runLinearDefaultAction(
          url,
          linearRef,
          linearAction,
          event,
          options,
          assistantLayoutId,
        );
      }

      // Default: external default browser
      return await openInExternalBrowser(url);
    }

    // Handle file:// links
    if (url.startsWith('file://')) {
      if (options.canOpenFile?.() === false) return false;
      return await openInExternalEditor(url);
    }

    // Fallback: try external browser
    logger.warn('Unknown link type, falling back to external browser', { url });
    return await openInExternalBrowser(url);
  } catch (error) {
    logger.error('Failed to handle link', { url, error });
    return false;
  }
}

/**
 * Handle intent:// links (internal navigation)
 */
async function handleIntentLink(url: string, options: LinkHandlerOptions): Promise<boolean> {
  try {
    const { parseIntentLink, handleIntentLink: handleIntent } =
      await import('$lib/utils/workspaces-link-handler');
    const info = parseIntentLink(url);
    if (options.canOpenFile && info.type === 'file' && !options.canOpenFile()) return false;
    const targetWorkspaceId = info.workspaceId
      ? WorkspaceId(info.workspaceId)
      : options.workspaceId;
    // A workspace link navigates to its workspace itself, and __chief__ is the
    // Assistant surface rather than an openable /workspace/{id} route.
    if (info.valid && info.type !== 'workspace' && targetWorkspaceId !== CHIEF_WORKSPACE_ID)
      await activateLinkWorkspace(targetWorkspaceId, options);
    focusSourcePanel(options);
    const sourceElement = findClickableFileLinkElement(options.event?.target);
    return await handleIntent(url, {
      workspaceId: options.openInWorkspace ? targetWorkspaceId : options.workspaceId,
      sourcePanelId: options.sourcePanelId,
      openInAdjacentPanel: options.openInAdjacentPanel ?? isCmdClickModifier(options),
      openInNewAdjacentPanel: options.openInNewAdjacentPanel ?? false,
      ...(sourceElement ? { sourceElement } : {}),
    });
  } catch (error) {
    logger.error('Failed to handle intent link', { url, error });
    return false;
  }
}

/**
 * Handle devspace:// links (internal resources)
 *
 * Currently supports:
 * - devspace://terminal/{id} → open terminal tab
 * - devspace://agent/{id} → open agent tab
 */
async function handleDevspaceLink(url: string, options: LinkHandlerOptions): Promise<boolean> {
  try {
    const terminalMatch = url.match(/^devspace:\/\/terminal\/(.+)$/);
    if (terminalMatch) {
      if (!options.workspaceId) {
        logger.warn('Cannot open terminal without workspaceId', { url });
        return false;
      }
      const terminalId = decodeURIComponent(terminalMatch[1]);
      logger.debug('Opening terminal from devspace link', {
        terminalId,
        workspaceId: options.workspaceId,
      });
      await activateLinkWorkspace(options.workspaceId, options);
      focusSourcePanel(options);
      const terminalTab = {
        type: 'terminal' as const,
        title: m.layout_tabTypes_terminal_title(),
        terminalId,
        closable: true,
      };
      if (isCmdClickModifier(options)) {
        appStore.dispatch(
          openTabInAdjacentOrSplit(options.workspaceId, terminalTab, options.sourcePanelId),
        );
      } else {
        appStore.dispatch(openTab(options.workspaceId, terminalTab));
      }
      return true;
    }

    const agentMatch = url.match(/^devspace:\/\/agent\/(.+)$/);
    if (agentMatch) {
      if (!options.workspaceId) {
        logger.warn('Cannot open agent without workspaceId', { url });
        return false;
      }
      const agentId = decodeURIComponent(agentMatch[1]);
      if (!agentId || agentId === '.' || agentId === '..' || /[\\/]/.test(agentId)) {
        logger.warn('Rejected invalid devspace agent link', { url });
        return false;
      }
      logger.debug('Opening agent from devspace link', {
        agentId,
        workspaceId: options.workspaceId,
      });
      if (options.workspaceId !== CHIEF_WORKSPACE_ID) {
        await activateLinkWorkspace(options.workspaceId, options);
      }
      focusSourcePanel(options);
      appStore.dispatch(
        openAgentTabRequested(options.workspaceId, {
          agentId,
          openInAdjacentPanel: isCmdClickModifier(options),
          sourcePanelId: options.sourcePanelId,
        }),
      );
      return true;
    }

    logger.warn('Unhandled devspace:// link type', { url });
    return false;
  } catch (error) {
    logger.error('Failed to handle devspace link', { url, error });
    return false;
  }
}

/** Matches an explicit URL scheme prefix (e.g. `https:`, `intent:`, `vscode:`). */
const SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:/i;
// A drive uses one separator; `x://` is a URL scheme, not a drive path.
const WINDOWS_ABSOLUTE_PATH_PATTERN = /^[a-z]:\/(?!\/)/i;

function normalizeSlashes(path: string): string {
  return path.replace(/\\/g, '/');
}

function decodePathTarget(path: string): string | null {
  try {
    return normalizeSlashes(decodeURIComponent(path));
  } catch {
    return null;
  }
}

function hasTraversalSegment(path: string): boolean {
  return path.split('/').some((segment) => segment === '..');
}

function normalizeWorkspaceRelativePath(path: string): string | null {
  const segments = path.split('/').filter((segment) => segment && segment !== '.');
  if (segments.length === 0 || segments.some((segment) => segment === '..')) return null;
  return segments.join('/');
}

async function activateLinkWorkspace(
  workspaceId: WorkspaceId | undefined,
  options: LinkHandlerOptions,
): Promise<void> {
  if (!options.openInWorkspace || !workspaceId) return;
  const { openAndShowWorkspace } = await import('$lib/utils/show-workspace');
  try {
    await openAndShowWorkspace(workspaceId);
  } catch (error) {
    notify.error(m.ui_linkHandler_navigationFailed_title(), {
      description: error instanceof Error ? error.message : m.ui_linkHandler_unknownError_label(),
    });
    throw error;
  }
}

function focusSourcePanel(
  options: Pick<LinkHandlerOptions, 'workspaceId' | 'sourcePanelId'>,
): void {
  if (!options.workspaceId || !options.sourcePanelId) return;
  appStore.dispatch(focusPanel(options.workspaceId, options.sourcePanelId));
}

/**
 * Detect a path-like link target.
 *
 * - Prefer the raw href; otherwise use the target itself. If it is schemeless
 *   (no scheme prefix, not protocol-relative `//`, not an in-page fragment
 *   `#...`), it IS the path.
 * - Safety net: if the resolved http(s) URL sits on the app's own origin, the
 *   URL's pathname (+ hash) is treated as the path — self-origin URLs must
 *   never reach the embedded browser panel.
 *
 * Returns null when the target is not path-like.
 */
function extractFilePathTarget(
  url: string,
  rawHref?: string,
): { path: string; fromResolvedUrl: boolean } | null {
  const target = rawHref ?? url;
  if (target) {
    // In-page fragment links keep their current behavior
    if (target.startsWith('#')) return null;
    // A drive letter or a filename's line suffix is not a URL scheme.
    const path = parseFilePathLineSuffix(target).path;
    if (
      !target.startsWith('//') &&
      (WINDOWS_ABSOLUTE_PATH_PATTERN.test(normalizeSlashes(path)) || !SCHEME_PATTERN.test(path))
    ) {
      return { path: target, fromResolvedUrl: false };
    }
  }

  if ((url.startsWith('http://') || url.startsWith('https://')) && typeof window !== 'undefined') {
    try {
      const parsed = new URL(url);
      if (parsed.origin === window.location.origin) {
        return { path: parsed.pathname + parsed.hash, fromResolvedUrl: true };
      }
    } catch {
      // Not a parseable URL — fall through to the regular handlers
    }
  }

  return null;
}

/**
 * Open a path-like link target in the workspace file viewer.
 *
 * - A trailing line suffix maps to the `line` option.
 * - Relative paths are dispatched as-is (worktree-relative).
 * - Absolute paths under the workspace's worktree root are relativized;
 *   absolute paths outside it fall back to the external editor. Leading-slash
 *   pathnames from self-origin resolved URLs are treated as worktree-relative.
 * - Cmd/Ctrl+Click opens the file in an adjacent panel.
 */
async function openFilePathLink(
  target: string,
  options: LinkHandlerOptions,
  fromResolvedUrl: boolean,
): Promise<boolean> {
  try {
    if (options.canOpenFile?.() === false) return false;
    // Parse location syntax before decoding so encoded # or : remain filename characters.
    const parsedTarget = parseFilePathLineSuffix(target);
    const decodedPath = decodePathTarget(parsedTarget.path);
    if (!decodedPath || decodedPath.includes('\0')) return false;
    let path = decodedPath;
    const { line, column } = parsedTarget;

    const { workspaceId } = options;
    if (!workspaceId) {
      logger.warn('Cannot open file link without workspaceId', { path });
      return false;
    }

    if (hasTraversalSegment(path)) {
      logger.warn('Rejected file link with path traversal', { path });
      return false;
    }

    if (path.startsWith('/') || WINDOWS_ABSOLUTE_PATH_PATTERN.test(path)) {
      const { selectWorkspaceById } =
        await import('$store/renderer/slices/workspace/workspace-selectors');
      const workspace = selectWorkspaceById.select(appStore.state, workspaceId);
      const root = getWorkspaceRootPath(workspace);
      const slashRoot = root ? normalizeSlashes(root) : undefined;
      const normalizedRoot = slashRoot?.endsWith('/') ? slashRoot.slice(0, -1) : slashRoot;
      if (normalizedRoot && path.startsWith(`${normalizedRoot}/`)) {
        path = path.slice(normalizedRoot.length + 1);
      } else if (fromResolvedUrl) {
        // Self-origin pathname (e.g. `/src/main.rs`) — treat as worktree-relative
        path = path.replace(/^\/+/, '');
      } else {
        logger.debug('Absolute path outside workspace root, opening in external editor', { path });
        const location =
          line === undefined ? '' : `:${line}${column === undefined ? '' : `:${column}`}`;
        return await openInExternalEditor(`file://${path}${location}`);
      }
    }

    const normalizedPath = normalizeWorkspaceRelativePath(path);
    if (!normalizedPath) {
      logger.warn('Rejected invalid workspace file link', { path });
      return false;
    }
    path = normalizedPath;

    const openInAdjacentPanel = isCmdClickModifier(options);
    await activateLinkWorkspace(workspaceId, options);
    focusSourcePanel(options);
    registerClickedFileLink(findClickableFileLinkElement(options.event?.target), workspaceId, path);
    appStore.dispatch(
      openWorkspaceFile(workspaceId, path, {
        filePathIsLiteral: true,
        line,
        openInAdjacentPanel,
        preferDiffIfChanged: true,
        ...(options.sourcePanelId ? { sourcePanelId: options.sourcePanelId } : {}),
      }),
    );
    logger.debug('Opened file link in workspace file viewer', { path, workspaceId, line });
    return true;
  } catch (error) {
    logger.error('Failed to open file link', { target, error });
    return false;
  }
}

async function runGithubDefaultAction(
  url: string,
  gitHubRef: GitHubIssueOrPrRef,
  action: GithubLinkDefaultAction,
  event: MouseEvent | KeyboardEvent,
  options: LinkHandlerOptions,
  assistantLayoutId?: string,
): Promise<boolean> {
  switch (action) {
    case 'open-in-browser':
      return await openInExternalBrowser(url);
    case 'open-in-app':
      return options.workspaceId
        ? await openLinkInApp(url, options.workspaceId, { ...options, assistantLayoutId })
        : await openInExternalBrowser(url);
    case 'copy-link':
      await writeTextToClipboard(url);
      return true;
    case 'start-workspace': {
      appStore.dispatch(
        setWorkspaceInitializerPendingGitHubPrefill({
          ...gitHubRef,
          url,
        }),
      );
      appStore.dispatch(setShowCreateModal(true));
      return true;
    }
    case 'show-choices':
      return await openLinkActionMenu(url, gitHubRef, null, event, options, assistantLayoutId);
  }
}

async function runLinearDefaultAction(
  url: string,
  linearRef: LinearIssueRef,
  action: LinearLinkDefaultAction,
  event: MouseEvent | KeyboardEvent,
  options: LinkHandlerOptions,
  assistantLayoutId?: string,
): Promise<boolean> {
  switch (action) {
    case 'open-in-browser':
      return await openInExternalBrowser(url);
    case 'open-in-app':
      return options.workspaceId
        ? await openLinkInApp(url, options.workspaceId, { ...options, assistantLayoutId })
        : await openInExternalBrowser(url);
    case 'copy-link':
      await writeTextToClipboard(url);
      return true;
    case 'start-workspace': {
      appStore.dispatch(
        setWorkspaceInitializerPendingLinearPrefill({
          ...(linearRef.workspace ? { workspace: linearRef.workspace } : {}),
          identifier: linearRef.identifier,
          url,
        }),
      );
      appStore.dispatch(setShowCreateModal(true));
      return true;
    }
    case 'show-choices':
      return await openLinkActionMenu(url, null, linearRef, event, options, assistantLayoutId);
  }
}

async function runTerminalDefaultAction(
  url: string,
  action: Exclude<TerminalLinkDefaultAction, 'show-choices'>,
  options: LinkHandlerOptions,
  assistantLayoutId?: string,
): Promise<boolean> {
  if (action === 'copy-link') {
    await writeTextToClipboard(url);
    return true;
  }
  // Only the app resolves loopback aliases, and sign-in pages must stay in the system browser.
  const inApp = isExplicitLoopbackAliasUrl(url) || (action === 'open-in-app' && !isAuthUrl(url));
  return inApp && options.workspaceId
    ? await openLinkInApp(url, options.workspaceId, { ...options, assistantLayoutId })
    : await openInExternalBrowser(url);
}

/**
 * Show the anchored link action menu at the click position. Keyboard
 * activation (Enter on a focused link) fires a click with zero coordinates —
 * anchor to the link element's bounding rect instead. Falls back to the
 * external browser if the menu cannot be shown.
 */
async function openLinkActionMenu(
  url: string,
  gitHubRef: GitHubIssueOrPrRef | null,
  linearRef: LinearIssueRef | null,
  event: MouseEvent | KeyboardEvent,
  { workspaceId, openInWorkspace, sourcePanelId, returnFocusElement }: LinkHandlerOptions,
  assistantLayoutId?: string,
): Promise<boolean> {
  if (isTabWindowRenderer()) {
    logger.debug('Tab window does not host LinkActionMenu, opening in external browser', { url });
    return await openInExternalBrowser(url);
  }
  try {
    const { showLinkActionMenu } = await import('./link-action-menu-state.svelte');
    const targetElement = event.target instanceof HTMLElement ? event.target : null;
    let x = event instanceof MouseEvent ? event.clientX : 0;
    let y = event instanceof MouseEvent ? event.clientY : 0;
    if (x === 0 && y === 0 && targetElement) {
      const rect = targetElement.getBoundingClientRect();
      x = rect.left;
      y = rect.bottom;
    }
    const openingId = showLinkActionMenu({
      url,
      gitHubRef,
      ...(linearRef ? { linearRef } : {}),
      x,
      y,
      workspaceId,
      anchorElement: returnFocusElement ?? targetElement,
      openInWorkspace: openInWorkspace ?? false,
      sourcePanelId,
      assistantLayoutId,
    });
    if (gitHubRef?.kind === 'pr') loadLinkedWorkspaces(openingId, url);
    logger.debug('Opened link action menu', { url, workspaceId });
    return true;
  } catch (error) {
    logger.warn('Failed to open link action menu, falling back to external browser', {
      url,
      error,
    });
    return await openInExternalBrowser(url);
  }
}

/**
 * Optional "Open in Original Workspace" lookup for an open link menu. Kept out
 * of the menu's fallback path: if its chunk fails to load, the menu stays as is
 * and no external browser opens.
 */
function loadLinkedWorkspaces(openingId: number, url: string): void {
  import('./link-action-menu-linked-workspaces')
    .then(({ loadLinkActionMenuLinkedWorkspaces }) =>
      loadLinkActionMenuLinkedWorkspaces(openingId, url),
    )
    .catch((error: unknown) => {
      logger.debug('PR workspace lookup unavailable', { url, error });
    });
}

/**
 * Navigate to a workspace picked from the link action menu ("Open in Original
 * Workspace"). Archived workspaces open like any other; nothing is unarchived.
 */
export async function openLinkedWorkspace(workspaceId: WorkspaceId): Promise<boolean> {
  try {
    await activateLinkWorkspace(workspaceId, { openInWorkspace: true });
    return true;
  } catch (error) {
    // activateLinkWorkspace already notified the user.
    logger.warn('Failed to open linked workspace', { workspaceId, error });
    return false;
  }
}

/**
 * Open a URL "in the app". From the Assistant it shows in the Assistant side
 * panel the action came from (`assistantLayoutId`). Otherwise it opens in the
 * workspace's embedded browser panel: content from that workspace's Home
 * preview (`openInWorkspace`) enters the workspace first so the panel is
 * visible; elsewhere it opens beside `sourcePanelId` in place. Opens nothing
 * if entering the workspace fails (the user is notified).
 */
export async function openLinkInApp(
  url: string,
  workspaceId: WorkspaceId,
  source: Pick<LinkHandlerOptions, 'openInWorkspace' | 'sourcePanelId'> & {
    assistantLayoutId?: string;
  } = {},
): Promise<boolean> {
  if (workspaceId === CHIEF_WORKSPACE_ID) {
    try {
      const { showAssistantContent } = await import('$features/home/assistant-panels');
      if (await showAssistantContent(url, { layoutId: source.assistantLayoutId })) return true;
    } catch (error) {
      logger.warn('Assistant panel unavailable, opening in external browser', { url, error });
    }
    return await openInExternalBrowser(url);
  }
  try {
    await activateLinkWorkspace(workspaceId, source);
  } catch (error) {
    // activateLinkWorkspace already notified the user.
    logger.warn('Failed to enter workspace for in-app link', { url, workspaceId, error });
    return false;
  }
  // A Home preview's panel is not part of the workspace layout.
  const sourcePanelId = source.openInWorkspace ? undefined : source.sourcePanelId;
  return await openInBrowserPanel(url, workspaceId, sourcePanelId);
}

/**
 * Open URL in browser panel (embedded, workspace-scoped). Loopback URLs are
 * resolved through browser:resolve-url (rewrite → probe → tunnel) BEFORE the
 * panel opens, so remote-mode links land on the daemon host or a tunnel port
 * (the embedded browser never resolves; intent-hq/monorepo#2404).
 * Falls back to the external browser when the panel cannot be opened.
 */
export async function openInBrowserPanel(
  url: string,
  workspaceId: WorkspaceId,
  sourcePanelId?: string,
): Promise<boolean> {
  let targetUrl = url;
  let requestedUrl: string | undefined;
  try {
    const { resolveBrowserLinkForOpen } = await import('$lib/utils/browser-link-open');
    const resolved = await resolveBrowserLinkForOpen(url, workspaceId);
    targetUrl = resolved.url;
    requestedUrl = resolved.requestedUrl;
  } catch (error) {
    logger.warn('URL resolution failed, opening the URL unresolved', { url, error });
  }
  try {
    focusSourcePanel({ workspaceId, sourcePanelId });
    const { getPanelLayoutManager } = await import('$features/layout/panel-layout-adapter');
    const layoutManager = getPanelLayoutManager(workspaceId);
    layoutManager.openBrowserPanel(targetUrl, undefined, sourcePanelId, requestedUrl);
    logger.debug('Opened URL in browser panel', { url, targetUrl, workspaceId });
    return true;
  } catch (error) {
    logger.warn('Failed to open URL in browser panel, falling back to external browser', {
      url,
      error,
    });
    return await openInExternalBrowser(targetUrl);
  }
}

/**
 * Open URL in external browser
 */
export async function openInExternalBrowser(url: string): Promise<boolean> {
  try {
    // shell:openExternal converges on the shared openExternalUrl opener
    // (host-bridge-seeder), which handles preload-bridge/window.open fallback.
    await invokeIpc('shell:openExternal', { url });
    logger.debug('Opened URL in external browser', { url });
    return true;
  } catch (error) {
    logger.error('Failed to open URL in external browser', { url, error });
    return false;
  }
}

/**
 * Open file in external editor
 */
async function openInExternalEditor(url: string): Promise<boolean> {
  try {
    // Convert file:// URL to path
    const filePath = url.replace('file://', '');

    if (typeof window !== 'undefined' && window.electronAPI) {
      await invokeIpc('shell:openExternal', { url: `vscode://file/${filePath}` });
      logger.debug('Opened file in external editor', { filePath });
      return true;
    }
    return false;
  } catch (error) {
    logger.error('Failed to open file in external editor', { url, error });
    return false;
  }
}

// ============================================================================
// Event handler factories
// ============================================================================

export interface GlobalLinkClickHandlerOptions {
  /** Workspace ID for panel layout manager lookup. When undefined, HTTP/HTTPS links fall back to the external browser. */
  workspaceId?: WorkspaceId;
  /** Panel where links should open when the container is rendered in a stacked layout. */
  sourcePanelId?: string;
  /** Custom handler for specific link types */
  customHandler?: (url: string) => Promise<boolean> | boolean;
}

/**
 * Create a global link handler that intercepts `<a>` clicks inside a
 * container element and routes them through the unified link handler.
 * Also sets up hover tooltip behavior on links (via `createLinkTooltipHandler`).
 *
 * Attaches click and mouseenter/mouseleave listeners to the container.
 * Returns a cleanup function that removes all listeners.
 *
 * @example
 * ```typescript
 * const cleanup = createGlobalLinkClickHandler(containerEl, { workspaceId });
 * // Later, to remove all listeners:
 * cleanup();
 * ```
 */
export function createGlobalLinkClickHandler(
  container: HTMLElement,
  options: GlobalLinkClickHandlerOptions,
): () => void {
  const clickHandler = async (event: MouseEvent) => {
    const target = event.target as HTMLElement;
    if (target.closest('[data-link-tooltip]')) return;
    const anchor = target.closest('a');

    if (anchor?.href) {
      event.preventDefault();
      event.stopPropagation();
      await handleLink(anchor.href, {
        workspaceId: options.workspaceId,
        sourcePanelId: options.sourcePanelId,
        event,
        customHandler: options.customHandler,
        rawHref: anchor.getAttribute('href') ?? undefined,
      });
    }
  };

  container.addEventListener('click', clickHandler);

  // Also set up tooltip behavior on the same container
  const cleanupTooltip = createLinkTooltipHandler(container, options);

  return () => {
    container.removeEventListener('click', clickHandler);
    cleanupTooltip();
  };
}

/**
 * @deprecated Use `createGlobalLinkClickHandler` instead.
 * This alias is kept for backward compatibility.
 */
export function createLinkClickHandler(options: LinkHandlerOptions) {
  return async (event: MouseEvent) => {
    const target = event.target as HTMLElement;
    const anchor = target.closest('a');

    if (anchor?.href) {
      event.preventDefault();
      event.stopPropagation();
      await handleLink(anchor.href, {
        ...options,
        event,
        rawHref: anchor.getAttribute('href') ?? undefined,
      });
    }
  };
}

// ============================================================================
// Link tooltip handler
// ============================================================================

/**
 * Create event handlers that show a tooltip when hovering over `<a>` tags
 * inside a container element.
 *
 * The tooltip shows the URL and a hint about Cmd+Click for the in-app browser.
 * It works alongside `createGlobalLinkClickHandler` — attach both to the
 * same container for full link behavior.
 *
 * Returns a cleanup function that removes the event listeners.
 *
 * @example
 * ```typescript
 * const cleanup = createLinkTooltipHandler(containerEl);
 * // Later, to remove:
 * cleanup();
 * ```
 */
export function createLinkTooltipHandler(
  container: HTMLElement,
  options: Pick<LinkHandlerOptions, 'workspaceId'> = {},
): () => void {
  let currentAnchor: HTMLAnchorElement | null = null;

  // Lazy-import the tooltip functions to avoid circular deps
  // and keep the module lightweight until first hover
  let showFn: ((anchor: HTMLAnchorElement, url: string, workspaceId?: string) => void) | null =
    null;
  let hideFn: (() => void) | null = null;
  let scheduleHideFn: (() => void) | null = null;

  async function ensureImported() {
    if (!showFn || !hideFn || !scheduleHideFn) {
      const mod = await import('$lib/components/ui/tooltip/link-tooltip-state.svelte');
      showFn = mod.showLinkTooltip;
      hideFn = mod.hideLinkTooltip;
      scheduleHideFn = mod.scheduleHideLinkTooltip ?? mod.hideLinkTooltip;
    }
  }

  function handleMouseOver(event: MouseEvent) {
    const target = event.target as HTMLElement;
    if (target.closest('[data-link-tooltip]')) return;
    const anchor = target.closest('a');

    if (
      anchor?.href &&
      !anchor.href.startsWith('intent://') &&
      !anchor.href.startsWith('devspace://')
    ) {
      if (anchor === currentAnchor) return; // Already tracking this anchor
      currentAnchor = anchor;

      const workspaceId =
        options.workspaceId ??
        anchor.closest<HTMLElement>('[data-workspace-id]')?.dataset.workspaceId ??
        anchor.closest<HTMLElement>('[data-workspace-surface]')?.dataset.workspaceSurface;
      ensureImported().then(() => {
        // Double-check we're still on the same anchor after async import
        if (currentAnchor === anchor && showFn) {
          showFn(anchor, anchor.href, workspaceId);
        }
      });
    } else if (currentAnchor) {
      // Mouse moved to a non-link element
      currentAnchor = null;
      scheduleHideFn?.();
    }
  }

  function handleMouseOut(event: MouseEvent) {
    const target = event.target as HTMLElement;
    if (target.closest('[data-link-tooltip]')) return;
    const anchor = target.closest('a');

    if (anchor && anchor === currentAnchor) {
      // Check if we're moving to a child of the same anchor (not actually leaving)
      const related = event.relatedTarget as HTMLElement | null;
      if (related && anchor.contains(related)) return;

      currentAnchor = null;
      scheduleHideFn?.();
    }
  }

  function handleClick(event: MouseEvent) {
    const target = event.target as HTMLElement | null;
    if (target?.closest('[data-link-tooltip]')) return;
    // Hide tooltip on any click
    if (currentAnchor) {
      currentAnchor = null;
      hideFn?.();
    }
  }

  container.addEventListener('mouseover', handleMouseOver);
  container.addEventListener('mouseout', handleMouseOut);
  container.addEventListener('click', handleClick);

  return () => {
    container.removeEventListener('mouseover', handleMouseOver);
    container.removeEventListener('mouseout', handleMouseOut);
    container.removeEventListener('click', handleClick);
    hideFn?.();
  };
}
