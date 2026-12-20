import { viewInstallRepository } from '$shared/view-install-link';
import { BrowserWindow } from 'electron';
import { protocolAdapter } from '$features/protocol/main/protocol-adapter';
import { isInviteUri } from '$shared/utils/invite-uri';
import { isMainOnlyLinkUri } from '$shared/utils/node-invite-uri';
import type { DeepLinkActionType } from '$shared/deep-link-action-types';
import type { Workspace } from '../../shared/types';
import { Logger } from '../../shared/logger';
import { scrubToken } from './utils/scrub-token';
import { queueDeepLinkForWindow } from './main/pending-deep-links';

const mainLogger = new Logger('DeepLinkHandler');

export interface DeepLinkAction {
  /** `node-link`, `node-invite` and `notification` are queued by main only, never parsed from a URL. */
  type: DeepLinkActionType;
  params: Record<string, string>;
}

export class DeepLinkHandler {
  private pendingUrl: string | null = null;

  constructor() {
    // No dependencies needed - uses protocol adapter
  }

  /**
   * Parse a deep link URL and extract the action and parameters
   * Examples:
   * - intent://open?id=workspace_123
   * - intent://open?path=/Users/me/project   (the `intent` CLI)
   * - intent://create?title=New%20Project&repo=https://github.com/user/repo&branch=main
   * - intent://clone?repo=https://github.com/user/repo&branch=develop&title=Feature%20Work
   */
  parseDeepLink(url: string): DeepLinkAction | null {
    try {
      // i18n-ignore (developer log message)
      mainLogger.info('[DeepLinkHandler] Parsing URL:', { url: scrubToken(url) });

      // Remove the protocol prefix
      const urlWithoutProtocol = url.replace('intent://', 'http://');
      const parsed = new URL(urlWithoutProtocol);

      // Extract the action from the hostname/pathname
      let action = parsed.hostname;
      if (!action || action === 'http:') {
        // Handle case where URL might be intent:///open?id=...
        action = parsed.pathname.replace(/^\/+/, '').split('/')[0];
      }

      // Validate action
      if (action === 'install-view') {
        const repo = parsed.searchParams.get('repo');
        if (
          !url.startsWith('intent://') ||
          parsed.username ||
          parsed.password ||
          parsed.port ||
          (parsed.pathname && parsed.pathname !== '/') ||
          parsed.hash ||
          parsed.searchParams.size !== 1 ||
          !repo ||
          !viewInstallRepository(repo)
        )
          return null;
        return { type: 'settings', params: { installView: repo } };
      }

      if (!['open', 'create', 'clone', 'settings'].includes(action)) {
        // i18n-ignore (developer log message)
        mainLogger.warn('[DeepLinkHandler] Invalid action:', { action });
        return null;
      }

      // Extract parameters
      const params: Record<string, string> = {};
      parsed.searchParams.forEach((value, key) => {
        params[key] = value;
      });

      // i18n-ignore (developer log message)
      mainLogger.info(`[DeepLinkHandler] Parsed action: ${action}`, { params });

      // Validate action type
      const validActions = ['open', 'create', 'clone', 'settings'] as const;
      if (!validActions.includes(action as any)) {
        // i18n-ignore (developer log message)
        mainLogger.warn(`[DeepLinkHandler] Invalid action type: ${action}`);
        return null;
      }

      return {
        type: action as 'open' | 'create' | 'clone' | 'settings',
        params,
      };
    } catch {
      // Node's URL errors can carry the complete credential-bearing input.
      // i18n-ignore (developer log message)
      mainLogger.error('[DeepLinkHandler] Failed to parse URL');
      return null;
    }
  }

  /**
   * Handle a deep link URL
   */
  async handleDeepLink(url: string, mainWindow: BrowserWindow | null): Promise<void> {
    // Pair links are handled entirely in the main process: the bearer token in
    // the URL must never reach the renderer (IPC payload or load URL query).
    if (isMainOnlyLinkUri(url)) {
      if (!mainWindow) {
        // Cold start — park until startup finishes (processPendingUrl), when
        // the connections store and backend IPC are available.
        // i18n-ignore (developer log message)
        mainLogger.info('[DeepLinkHandler] App not ready, storing pair URL for later');
        this.pendingUrl = url;
        return;
      }
      // Dynamic import: pair-deep-link reaches backend.ipc → main/window,
      // which imports this module — a static import would create a cycle.
      const { handlePairDeepLink } = await import('./main/pair-deep-link');
      await handlePairDeepLink(url);
      return;
    }

    // Invite links: same main-process-only posture (the invite secret must
    // never reach the renderer); same cold-start parking and import cycle.
    if (isInviteUri(url)) {
      if (!mainWindow) {
        // i18n-ignore (developer log message)
        mainLogger.info('[DeepLinkHandler] App not ready, storing invite URL for later');
        this.pendingUrl = url;
        return;
      }
      const { handleInviteDeepLink } = await import('./main/invite-deep-link');
      await handleInviteDeepLink(url);
      return;
    }

    const action = this.parseDeepLink(url);

    if (!action) {
      // i18n-ignore (developer log message)
      mainLogger.warn('[DeepLinkHandler] Could not parse deep link:', { url: scrubToken(url) });
      return;
    }

    // If the app isn't ready yet, store the URL for later
    if (!mainWindow) {
      // i18n-ignore (developer log message)
      mainLogger.info('[DeepLinkHandler] App not ready, storing URL for later');
      this.pendingUrl = url;
      return;
    }

    // Queue the action for this window's renderer, which pulls it once its
    // deep-links saga is listening (see pending-deep-links.ts).
    queueDeepLinkForWindow(mainWindow, action);

    // Focus the window
    if (mainWindow.isMinimized()) {
      mainWindow.restore();
    }
    mainWindow.focus();
  }

  /** Take and clear the parked URL so the caller can route it. */
  takePendingUrl(): string | null {
    const url = this.pendingUrl;
    this.pendingUrl = null;
    return url;
  }

  /**
   * Process any pending deep link URL
   */
  async processPendingUrl(mainWindow: BrowserWindow): Promise<void> {
    if (this.pendingUrl) {
      // i18n-ignore (developer log message)
      mainLogger.info('[DeepLinkHandler] Processing pending URL:', {
        url: scrubToken(this.pendingUrl),
      });
      const url = this.pendingUrl;
      this.pendingUrl = null;
      await this.handleDeepLink(url, mainWindow);
    }
  }

  /**
   * Validate workspace exists before attempting to open
   */
  async validateWorkspaceId(workspaceId: string): Promise<boolean> {
    try {
      const result = await protocolAdapter.listWorkspaces();
      if (!result.ok) {
        // i18n-ignore (developer log message)
        mainLogger.error('Failed to list workspaces', undefined, { error: result.error });
        return false;
      }
      return result.data.some((w: Workspace) => w.id === workspaceId);
    } catch (error) {
      // i18n-ignore (developer log message)
      mainLogger.error('Failed to validate workspace', error as Error);
      return false;
    }
  }
}
