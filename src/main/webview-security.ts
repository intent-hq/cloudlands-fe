/**
 * Webview Security Configuration
 *
 * This module sets up security handlers for Electron webviews to prevent:
 * - Node.js integration in webviews (RCE attacks)
 * - Dangerous protocol navigation (javascript:, data:, vbscript:, blob:)
 * - Uncontrolled popup windows
 * - Unauthorized permission requests (camera, mic, geolocation)
 *
 * It also configures the browser panel's isolated session to support:
 * - OAuth/authentication flows (popup-based, redirect-based, SAML/SSO)
 * - Third-party cookie access (required by OAuth providers)
 * - Popup windows that share the same session as the webview
 *
 * Allowed protocols are defined in src/shared/constants.ts (BROWSER_PROTOCOLS)
 * to ensure consistency across the codebase.
 */

import { app, session, systemPreferences, type BrowserWindow } from 'electron';
import { browserPanelUserAgent, withChromeBrandHeaders } from './browser-panel-user-agent';
import { openExternal } from './open-external';
import { isSystemBrowserDisabled } from './web-link-routing';
import * as path from 'path';
import { fileURLToPath } from 'url';
import {
  BROWSER_PANEL_PARTITION,
  BROWSER_PROTOCOLS,
  WEBVIEW_BLINK_FEATURES,
} from '../shared/constants';
import { arePasskeysEnabled } from '../features/passkeys/main/passkeys.ipc';
import { attachPopupImagePreview } from '../features/browser/main/popup-image-preview';
import {
  HUD_ROUTE_PREFIX,
  findExistingHudWindow,
  focusHudWindow,
  registerHudWindow,
} from './hud-window';
import { getBackendIdForWebContents, stampWindowWithBackend } from './window-backend';
import { isIntentAppChromeContents, isIntentAppContents } from './intent-app-windows';
import { isTrustedHidOrigin } from '../features/hardware-console/main/hardware-console.ipc';
import { Logger } from '../shared/logger';
import { describeUrlForLog } from '../shared/utils/sanitize-credentials';
import { isTrustedRendererUrl } from './ipc-authorization';

const logger = new Logger('WebviewSecurity');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Permissions allowed in the browser panel session.
 * These are needed for OAuth flows and general web browsing.
 * - clipboard-sanitized-write: explicit web clipboard writes
 * - storage-access: third-party cookie access (OAuth providers set cookies across domains)
 * - top-level-storage-access: allows top-level sites to request third-party cookie access
 *   on behalf of embedded content (used by federated login flows)
 * - fullscreen: video players and Full screen on Intent OS
 */
const BROWSER_PANEL_ALLOWED_PERMISSIONS = new Set([
  'clipboard-sanitized-write',
  'fullscreen',
  'storage-access',
  'top-level-storage-access',
]);

/**
 * Permissions the app shell (trusted renderer URLs) may use in the default session.
 * - fullscreen: element full screen, e.g. the Full screen button of a chat or note video
 */
const APP_SHELL_PERMISSIONS = new Set([
  'clipboard-read',
  'clipboard-sanitized-write',
  'fullscreen',
]);

/** @internal Exported for focused permission-boundary tests. */
export function isDefaultSessionPermissionAllowed(
  permission: string,
  requestingUrl: string,
): boolean {
  if (permission === 'hid') return isTrustedHidOrigin(requestingUrl);
  return APP_SHELL_PERMISSIONS.has(permission) && isTrustedRendererUrl(requestingUrl);
}

/**
 * Default-session gate shared by the request and check handlers. Full screen
 * is for the app shell only: a webview or main-owned browser page never gets it
 * here, even on a trusted URL.
 */
function isDefaultSessionContentsPermissionAllowed(
  webContents: Electron.WebContents | null | undefined,
  permission: string,
  requestingUrl: string,
): boolean {
  if (permission === 'fullscreen' && isBrowserGuest(webContents)) return false;
  return isDefaultSessionPermissionAllowed(permission, requestingUrl);
}

/** @internal Exported for focused permission-boundary tests. */
export function isBrowserPanelPermissionAllowed(permission: string): boolean {
  return BROWSER_PANEL_ALLOWED_PERMISSIONS.has(permission);
}

/**
 * Check if a URL uses a protocol allowed in webviews
 */
function isWebviewAllowedUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return BROWSER_PROTOCOLS.WEBVIEW_ALLOWED.includes(parsed.protocol);
  } catch {
    return false;
  }
}

/**
 * Check if a URL uses a dangerous protocol that should always be blocked
 */
function isBlockedProtocol(url: string): boolean {
  try {
    const parsed = new URL(url);
    return BROWSER_PROTOCOLS.BLOCKED.includes(parsed.protocol);
  } catch {
    return false;
  }
}

function isDevServerUrl(parsed: URL): boolean {
  if (process.env.NODE_ENV !== 'development') {
    return false;
  }

  const devPort = process.env.DEV_PORT || '5190';
  const hostAllowed = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');

  return hostAllowed && port === devPort && BROWSER_PROTOCOLS.EXTERNAL.includes(parsed.protocol);
}

function isInternalUrl(parsed: URL): boolean {
  if (parsed.protocol === 'about:') {
    return true;
  }

  if (BROWSER_PROTOCOLS.INTERNAL.includes(parsed.protocol)) {
    return true;
  }

  return isDevServerUrl(parsed);
}

function isExternalHttpUrl(parsed: URL): boolean {
  return BROWSER_PROTOCOLS.EXTERNAL.includes(parsed.protocol);
}

/**
 * Whether an internal URL targets the HUD pop-out route. The HUD is a
 * per-backend singleton: window.open()-style popups (e.g. the renderer's
 * window:open-new → window.open bridge) must reuse the live HUD window bound
 * to the opener's backend instead of materializing a second one, mirroring
 * the createAppWindow funnel in system.ipc.ts.
 */
function isHudRouteUrl(parsed: URL): boolean {
  return parsed.pathname.startsWith(HUD_ROUTE_PREFIX);
}

/** How long a hidden blank popup may wait for its link before it closes. */
const BLANK_POPUP_TTL_MS = 10_000;

/** Close a hidden blank popup once it tries to navigate (the link is routed by then), or on timeout. */
function closeBlankPopup(popupWindow: BrowserWindow): void {
  const close = () => {
    if (!popupWindow.isDestroyed()) popupWindow.destroy();
  };
  popupWindow.webContents.once('will-navigate', () => setImmediate(close));
  setTimeout(close, BLANK_POPUP_TTL_MS).unref?.();
}

function getSecureWindowPreferences(): Electron.BrowserWindowConstructorOptions {
  return {
    webPreferences: {
      preload: path.join(__dirname, '../preload-build/preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
    },
  };
}

/**
 * Track webContents IDs of popup windows created from webviews.
 * These popup windows need to navigate freely (for OAuth redirects)
 * without being intercepted by the navigation handler that normally
 * opens external URLs in the system browser.
 */
const webviewPopupContentsIds = new Set<number>();

/**
 * Get secure BrowserWindow options for popup windows opened from a webview.
 * Uses the webview's own session so that cookies set during OAuth flows
 * (or any authentication) are available to the original page.
 *
 * Security model:
 * - No Node.js integration (prevents RCE)
 * - Context isolation enabled (prevents prototype pollution)
 * - Sandbox enabled (process isolation)
 * - No preload scripts (no access to Electron APIs)
 * - Shares the opener webview's session (shared cookies/storage for auth flows)
 *
 * @param webviewSession - The session from the webview that opened the popup.
 *   By passing the Session object directly (instead of a partition string),
 *   we guarantee the popup shares the exact same cookie jar regardless of
 *   how the webview's partition was configured.
 */
function getWebviewPopupOptions(
  webviewSession: Electron.Session,
): Electron.BrowserWindowConstructorOptions {
  return {
    width: 500,
    height: 700,
    webPreferences: {
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      // Share the webview's session so OAuth cookies are accessible to both
      // the popup and the original page.
      session: webviewSession,
    },
  };
}

/**
 * Check if a webContents is a popup window created from a webview.
 * These windows need to navigate freely for OAuth redirect chains.
 */
function isWebviewPopup(contents: Electron.WebContents): boolean {
  return webviewPopupContentsIds.has(contents.id);
}

/**
 * Check if a BrowserWindow is an external popup created from a webview
 * (OAuth/auth flows). These are not app windows — callers enumerating the
 * app's windows (e.g. the Window menu) should exclude them.
 */
export function isWebviewPopupWindow(win: Electron.BrowserWindow): boolean {
  return !win.webContents.isDestroyed() && isWebviewPopup(win.webContents);
}

/**
 * Track a popup window created from a webview (or from another tracked popup).
 * Registers the popup's webContents ID so navigation handlers allow free
 * http/https navigation (needed for OAuth redirect chains). Also attaches
 * a listener for nested popups (e.g., MFA prompts opened from a login popup)
 * so they are tracked recursively.
 */
function trackWebviewPopup(popupWindow: Electron.BrowserWindow): void {
  const popupContents = popupWindow.webContents;
  const popupId = popupContents.id;
  webviewPopupContentsIds.add(popupId);
  logger.info('Registered webview popup window', { popupId });
  attachPopupImagePreview(popupContents);

  // Track nested popups (e.g., an OAuth popup opens an MFA prompt)
  popupContents.on('did-create-window', (nestedPopupWindow) => {
    trackWebviewPopup(nestedPopupWindow);
  });

  // Clean up when the popup window is closed
  popupWindow.on('closed', () => {
    webviewPopupContentsIds.delete(popupId);
    logger.debug('Cleaned up webview popup window', { popupId });
  });
}

/**
 * Browser-tab pages that main owns as a `WebContentsView` (BrowserViewService)
 * instead of a `<webview>` guest. Their webContents type is not `webview`, so
 * every guest rule below asks {@link isBrowserGuest} instead of the type.
 */
const mainOwnedBrowserContentsIds = new Set<number>();

/** A browser-tab page: a `<webview>` guest or a main-owned browser view. */
function isBrowserGuest(contents: Electron.WebContents | null | undefined): boolean {
  if (!contents) return false;
  return contents.getType() === 'webview' || mainOwnedBrowserContentsIds.has(contents.id);
}

/**
 * Web preferences every browser-tab page gets, for a `<webview>` (applied in
 * `will-attach-webview`) and for a main-owned browser view (passed to its
 * constructor): no preload, no Node.js, context isolation, sandbox, web
 * security on. One function, so the two paths cannot drift.
 */
function applyBrowserGuestWebPreferences(webPreferences: Electron.WebPreferences): void {
  // Remove any preload scripts that might be injected
  delete webPreferences.preload;
  // Disable Node.js integration in webviews (critical security)
  webPreferences.nodeIntegration = false;
  webPreferences.nodeIntegrationInWorker = false;
  // Let session frame preloads (dialog suppression, passkeys) run in cross-origin
  // iframes while keeping nodeIntegration off, contextIsolation on, and sandbox on.
  webPreferences.nodeIntegrationInSubFrames = true;
  // Enable context isolation (prevents prototype pollution attacks)
  webPreferences.contextIsolation = true;
  // Enable sandbox (additional process isolation)
  webPreferences.sandbox = true;
  // Keep web security on
  webPreferences.webSecurity = true;
  // Don't allow running insecure content
  webPreferences.allowRunningInsecureContent = false;
  // A browser page never hosts its own <webview>
  webPreferences.webviewTag = false;
  // Expose `document.modelContext` so pages can offer WebMCP tools to the
  // agent browser's listTools / callTool actions.
  webPreferences.enableBlinkFeatures = WEBVIEW_BLINK_FEATURES;
}

/**
 * Constructor web preferences for a main-owned browser view: the guest rules
 * above on the browser-panel session, with normal background throttling (a
 * parked view lifts it only while held).
 */
export function buildBrowserViewWebPreferences(): Electron.WebPreferences {
  const webPreferences: Electron.WebPreferences = {
    partition: BROWSER_PANEL_PARTITION,
    backgroundThrottling: true,
  };
  applyBrowserGuestWebPreferences(webPreferences);
  return webPreferences;
}

/**
 * Guest-only listeners: popup tracking (OAuth windows navigate freely) and
 * the window.close() breadcrumbs (intent-hq/intent#5241).
 */
function attachBrowserGuestListeners(contents: Electron.WebContents): void {
  contents.on('did-create-window', (popupWindow) => {
    trackWebviewPopup(popupWindow);
  });
  const guestId = contents.id;
  // `close` is emitted by WebContents::CloseContents but is absent from
  // electron.d.ts, so the typed `on` overloads reject it.
  (contents as unknown as NodeJS.EventEmitter).on('close', () => {
    logger.info('Browser page requested window.close()', {
      guestId,
      url: describeUrlForLog(contents.getURL()),
    });
  });
  contents.on('will-prevent-unload', (event) => {
    event.preventDefault();
  });
  contents.once('destroyed', () => {
    logger.debug('Browser page destroyed', { guestId });
  });
}

/**
 * Give a main-owned browser view the same rules as a `<webview>` guest:
 * the guest navigation and popup policy, popup tracking, and (through its
 * browser-panel session) the browser-panel permission handlers. Call right
 * after the view is created, before its first load.
 */
export function secureMainOwnedBrowserContents(contents: Electron.WebContents): void {
  if (mainOwnedBrowserContentsIds.has(contents.id)) return;
  const id = contents.id;
  mainOwnedBrowserContentsIds.add(id);
  contents.once('destroyed', () => mainOwnedBrowserContentsIds.delete(id));
  attachBrowserGuestListeners(contents);
  setupBrowserPanelSession();
}

/** Whether a URL may load in a browser-tab page (the guest navigation rule). */
export function isBrowserGuestNavigationAllowed(url: string): boolean {
  return !isBlockedProtocol(url) && isWebviewAllowedUrl(url);
}

/**
 * Let an Intent-owned web window (the sign-in window) follow http(s)
 * navigations and redirects itself, like a webview popup, instead of the
 * app-window policy that sends them to the system browser. Call before loadURL.
 */
export function allowWebNavigationInWindow(window: Electron.BrowserWindow): void {
  trackWebviewPopup(window);
}

/**
 * Setup webview security handlers
 * Should be called early in app initialization, before any windows are created
 */
export function setupWebviewSecurity(): void {
  logger.info('Setting up webview security handlers');

  // Handler for webview attachment - enforce security settings
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-frame-navigate', (event) => {
      if (!isTrustedRendererUrl(contents.getURL())) return;
      const installedFrame = (frame: Electron.WebFrameMain | null | undefined): boolean => {
        for (let current = frame; current; current = current.parent) {
          // srcdoc also catches a view that changes its own window.name.
          if (current.name === 'intent-installed-view' || current.url === 'about:srcdoc')
            return true;
        }
        return false;
      };
      if (
        installedFrame(event.initiator) ||
        (installedFrame(event.frame) && event.url !== 'about:srcdoc')
      ) {
        event.preventDefault();
      }
    });
    // Handle webview attachment
    contents.on('will-attach-webview', (_event, webPreferences, params) => {
      const partition = params.partition || 'default';
      logger.debug('Webview attaching, enforcing security settings', {
        partition,
        src: params.src?.substring(0, 80),
        allowpopups: params.allowpopups,
      });

      applyBrowserGuestWebPreferences(webPreferences);

      // If this webview uses the browser panel partition, ensure its session
      // has the OAuth-friendly permission handlers configured.
      // This handles the case where the session is created lazily by Electron
      // when the webview attaches (rather than at app startup).
      if (partition === BROWSER_PANEL_PARTITION) {
        setupBrowserPanelSession();
        if (arePasskeysEnabled()) webPreferences.nodeIntegrationInSubFrames = true;
      }

      logger.debug('Webview security settings enforced', {
        nodeIntegration: webPreferences.nodeIntegration,
        contextIsolation: webPreferences.contextIsolation,
        sandbox: webPreferences.sandbox,
        partition,
      });
    });

    const handleNavigation = (event: Electron.Event, url: string, isMainFrame = true) => {
      if (!isMainFrame) {
        return;
      }
      // An Intent app window: the app host owns its navigation rules
      // (src/features/intent-apps/main/app-host.ts).
      if (isIntentAppContents(contents) || isIntentAppChromeContents(contents)) return;

      if (isBlockedProtocol(url)) {
        logger.warn('Blocked dangerous protocol navigation', { url: url.substring(0, 100) });
        event.preventDefault();
        return;
      }

      if (isBrowserGuest(contents)) {
        if (!isWebviewAllowedUrl(url)) {
          logger.warn('Blocked disallowed protocol navigation in webview', {
            url: url.substring(0, 100),
          });
          event.preventDefault();
        }
        return;
      }

      // Popup windows created from webviews (for OAuth/auth flows) must be allowed
      // to navigate freely to http/https URLs. Without this, OAuth redirect chains
      // (e.g., Google → callback URL) would be intercepted and opened in the system
      // browser, breaking the authentication flow.
      if (isWebviewPopup(contents)) {
        if (!isWebviewAllowedUrl(url)) {
          logger.warn('Blocked disallowed protocol in webview popup', {
            url: url.substring(0, 100),
          });
          event.preventDefault();
        }
        return;
      }

      try {
        const parsed = new URL(url);
        if (isInternalUrl(parsed)) {
          return;
        }

        if (isExternalHttpUrl(parsed)) {
          event.preventDefault();
          openExternal(url).catch((err: Error) => {
            logger.error('Failed to open URL in external browser', { url, error: err.message });
          });
          return;
        }

        logger.warn('Blocked navigation to unsupported protocol', { url: url.substring(0, 100) });
        event.preventDefault();
      } catch {
        logger.warn('Blocked navigation with invalid URL', { url: url.substring(0, 100) });
        event.preventDefault();
      }
    };

    // Handle navigation in webviews
    contents.on('will-navigate', (event, url) => {
      handleNavigation(event, url);
    });

    contents.on('will-redirect', (event, url, _isInPlace, isMainFrame) => {
      handleNavigation(event, url, isMainFrame);
    });

    // Opener backend of the most recently allowed /hud popup from these
    // contents, resolved once in the open handler and consumed by the
    // did-create-window listener (which fires synchronously right after).
    let allowedHudPopupBackendId: string | null = null;

    // Handle new window creation (popups) from webviews and app windows
    contents.setWindowOpenHandler(({ url, disposition, postBody }) => {
      // Intent OS: a plain new-tab link (target=_blank) opens as a browser tab in
      // the app, not as a separate window. Scripted popups ('new-window', e.g.
      // OAuth) and POST submissions (form/SAML, which a URL alone cannot carry)
      // keep the popup window.
      if (
        isBrowserGuest(contents) &&
        isSystemBrowserDisabled() &&
        !postBody &&
        (disposition === 'foreground-tab' || disposition === 'background-tab') &&
        /^https?:/i.test(url)
      ) {
        openExternal(url).catch((err: Error) => {
          logger.warn('Failed to open new-tab link in app', { error: err.message });
        });
        return { action: 'deny' };
      }
      if (isBrowserGuest(contents)) {
        logger.debug('Webview requested new window', { url: url.substring(0, 100) });

        if (isBlockedProtocol(url)) {
          logger.warn('Blocked popup with dangerous protocol', { url: url.substring(0, 100) });
          return { action: 'deny' };
        }

        try {
          const parsed = new URL(url);
          if (!isExternalHttpUrl(parsed)) {
            // Block non-http protocols (file://, etc.) in popups for security.
            // file:// is allowed for webview *navigation* but must NOT be opened as a popup.
            logger.warn('Blocked webview popup with non-http protocol', {
              url: url.substring(0, 100),
            });
            return { action: 'deny' };
          }
        } catch {
          logger.warn('Blocked webview popup with invalid URL', { url: url.substring(0, 100) });
          return { action: 'deny' };
        }

        // Allow http/https popups from webviews in a new BrowserWindow.
        // This is essential for OAuth/authentication flows where websites use
        // window.open() to show a consent screen (Google, GitHub, Microsoft, etc.).
        //
        // The popup BrowserWindow shares the webview's session (via contents.session),
        // so cookies set during the OAuth flow are available to the original page.
        // This approach works for ALL OAuth providers without URL pattern matching.
        //
        // How this works for different OAuth patterns:
        // 1. Popup-based OAuth (Google, GitHub, Facebook, Apple, Twitter/X):
        //    - Website calls window.open('https://accounts.google.com/...')
        //    - Popup opens in a BrowserWindow with same session
        //    - User authenticates, provider redirects back
        //    - Cookies are shared, original page detects completion via postMessage/polling
        //
        // 2. Redirect-based OAuth (many providers):
        //    - These don't use popups — the page navigates directly
        //    - Already works because webview allows http/https navigation
        //    - Session partition ensures cookies persist across redirects
        //
        // 3. SAML/SSO multi-redirect chains:
        //    - Same as redirect-based — works within the webview or popup
        //    - Shared session ensures cookies from all domains in the chain are available
        //
        // 4. Silent token refresh (Auth0, Okta):
        //    - Uses hidden iframes within the page
        //    - Works because storage-access permission is granted on the session
        //
        // Security: The popup BrowserWindow has the same restrictions as the webview
        // (no Node.js, sandbox, context isolation) — no additional attack surface.
        logger.info('Allowing webview popup in BrowserWindow', {
          url: url.substring(0, 100),
        });
        return {
          action: 'allow',
          overrideBrowserWindowOptions: getWebviewPopupOptions(contents.session),
        };
      }

      // Popup windows created from webviews should also allow popups
      // (e.g., OAuth flow might open another popup for MFA)
      if (isWebviewPopup(contents) && !isBlockedProtocol(url)) {
        try {
          if (isExternalHttpUrl(new URL(url))) {
            logger.info('Allowing popup from webview popup window', {
              url: url.substring(0, 100),
            });
            return {
              action: 'allow',
              overrideBrowserWindowOptions: getWebviewPopupOptions(contents.session),
            };
          }
        } catch {
          // fall through to deny
        }
      }

      // Non-webview contents (app windows)
      if (isBlockedProtocol(url)) {
        logger.warn('Blocked popup with dangerous protocol', { url: url.substring(0, 100) });
        return { action: 'deny' };
      }

      try {
        const parsed = new URL(url);
        // Tracked web popups (sign-in) keep their blank children: those may navigate on.
        if (parsed.protocol === 'about:' && !isWebviewPopup(contents)) {
          // Open-blank-then-navigate (xterm's OSC 8 default, libraries working around popup
          // blockers): keep the window hidden. Its first web navigation goes through
          // handleNavigation to openExternal, and did-create-window then closes it.
          return {
            action: 'allow',
            overrideBrowserWindowOptions: {
              show: false,
              webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
            },
          };
        }
        if (isInternalUrl(parsed)) {
          // HUD per-backend singleton: a popup targeting /hud (renderer
          // window.open, including the window:open-new → window.open bridge
          // fallback) must reuse the live HUD window bound to the opener's
          // backend instead of creating a second one — the same rule
          // createAppWindow enforces for the IPC path.
          if (isHudRouteUrl(parsed)) {
            const openerBackendId = getBackendIdForWebContents(contents);
            const existing = findExistingHudWindow(openerBackendId);
            if (existing) {
              focusHudWindow(existing);
              logger.info('Reusing existing HUD window for popup (per-backend singleton)', {
                windowId: existing.id,
                backendId: openerBackendId,
              });
              return { action: 'deny' };
            }
            // Capture the resolved backend for the did-create-window listener
            // below: resolving there again would fall back to local if the
            // opener were destroyed before the event fires.
            allowedHudPopupBackendId = openerBackendId;
          }
          return {
            action: 'allow',
            overrideBrowserWindowOptions: getSecureWindowPreferences(),
          };
        }

        if (isExternalHttpUrl(parsed)) {
          openExternal(url).catch((err: Error) => {
            logger.error('Failed to open URL in external browser', { url, error: err.message });
          });
          return { action: 'deny' };
        }

        logger.warn('Blocked popup with unsupported protocol', { url: url.substring(0, 100) });
        return { action: 'deny' };
      } catch {
        logger.warn('Blocked popup with invalid URL', { url: url.substring(0, 100) });
        return { action: 'deny' };
      }
    });

    // Track popup windows created from webviews so their navigation handler
    // allows free http/https navigation (needed for OAuth redirect chains).
    // Also track popups created from webview popups (nested popups) so that
    // MFA prompts or alternative sign-in options inside a login popup work.
    if (contents.getType() === 'webview') {
      attachBrowserGuestListeners(contents);
    } else {
      // App-window popups: register a newly allowed /hud popup as THE HUD
      // for its opener's backend immediately (its URL is still loading, so
      // the URL-scan fallback would miss it — same mid-navigation race
      // createAppWindow guards against by registering before loadURL).
      // Stamp BEFORE registering: the registry keys off the backend stamp,
      // and the stamp also routes the popup renderer's IPC to that backend.
      contents.on('did-create-window', (popupWindow, details) => {
        // A main-owned browser view is created as a non-webview and marked a
        // guest right after: its popups are web popups, never the HUD.
        if (isBrowserGuest(contents)) return;
        try {
          if (new URL(details.url).protocol === 'about:' && !isWebviewPopup(contents)) {
            closeBlankPopup(popupWindow);
            return;
          }
          if (isHudRouteUrl(new URL(details.url))) {
            // Prefer the backend captured when the popup was allowed — the
            // opener may have been destroyed since, which would make a fresh
            // resolution here silently fall back to local.
            const openerBackendId =
              allowedHudPopupBackendId ?? getBackendIdForWebContents(contents);
            allowedHudPopupBackendId = null;
            stampWindowWithBackend(popupWindow, openerBackendId);
            registerHudWindow(popupWindow);
            logger.info('Registered HUD popup window as per-backend singleton', {
              windowId: popupWindow.id,
              backendId: openerBackendId,
            });
          }
        } catch {
          // invalid URL — nothing to register
        }
      });
    }
  });

  // Setup permission handlers for the default session
  setupPermissionHandlers(session.defaultSession);

  // Setup the browser panel's isolated session with OAuth-friendly permissions
  setupBrowserPanelSession();

  logger.info('Webview security handlers configured');
}

/**
 * Setup permission request handlers for a session.
 * Used for the default session (app windows): allows clipboard access and element
 * full screen for the app shell, HID for trusted origins, and microphone capture.
 */
function setupPermissionHandlers(ses: Electron.Session): void {
  ses.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const url = details.requestingUrl || webContents?.getURL() || 'unknown';
    logger.info('Permission requested', { permission, url: url.substring(0, 100) });

    if (isDefaultSessionContentsPermissionAllowed(webContents, permission, url)) {
      callback(true);
      return;
    }

    // Microphone for voice dictation: only audio-only getUserMedia from the
    // app shell itself. On macOS the Chromium grant alone is not enough — the
    // OS-level TCC grant is requested via askForMediaAccess (prompts once;
    // subsequent calls resolve from the stored decision).
    if (permission === 'media' && isAllowedMicrophoneRequest(webContents, details)) {
      void grantMicrophoneAccess().then(callback);
      return;
    }

    logger.warn('Blocked permission request', { permission, url: url.substring(0, 100) });
    callback(false);
  });
  ses.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    const url = requestingOrigin || webContents?.getURL() || 'unknown';
    if (isDefaultSessionContentsPermissionAllowed(webContents, permission, url)) {
      return true;
    }
    // Audio capture for voice dictation (navigator.permissions / device
    // enumeration checks before the actual getUserMedia request). Video
    // capture stays blocked, as does any webview-originated media check, and
    // the grant is reported only to the app shell's own origin — mirroring
    // the request handler's gate above.
    if (permission === 'media') {
      if (isBrowserGuest(webContents)) {
        return false;
      }
      return details.mediaType !== 'video' && isAppShellUrl(url);
    }
    return false;
  });
}

/**
 * True when a `media` permission request may reach the microphone grant path
 * — camera / screen-capture requests and any webview-originated media
 * request stay blocked.
 *
 * When `mediaTypes` is populated, the request is granted only if it asks for
 * audio exclusively. However, Chromium's PermissionController also delivers
 * getUserMedia permission requests with NO `mediaTypes` (the field is
 * optional; see electron/electron#36629) — denying those rejects
 * getUserMedia with NotAllowedError before askForMediaAccess can ever run
 * (no OS prompt, no TCC entry). Such a metadata-less request is granted only
 * when it originates from the app shell itself (app:// or the dev server),
 * whose sole media consumer is the audio-only voice recorder.
 */
function isAllowedMicrophoneRequest(
  webContents: Electron.WebContents | null,
  details: Electron.PermissionRequest,
): boolean {
  if (isBrowserGuest(webContents)) {
    return false;
  }
  const mediaTypes = (details as Electron.MediaAccessPermissionRequest).mediaTypes;
  if (Array.isArray(mediaTypes) && mediaTypes.length > 0) {
    return mediaTypes.every((t) => t === 'audio');
  }
  return isAppShellUrl(details.requestingUrl || webContents?.getURL() || '');
}

/**
 * True when a URL belongs to the app's own renderer: the internal app
 * protocol (app://) or the dev server in development.
 */
function isAppShellUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return BROWSER_PROTOCOLS.INTERNAL.includes(parsed.protocol) || isDevServerUrl(parsed);
  } catch {
    return false;
  }
}

/**
 * Resolve the OS-level microphone grant. On macOS this triggers the one-time
 * TCC prompt (NSMicrophoneUsageDescription supplies the dialog text in
 * packaged builds); other platforms need no OS-level grant.
 */
async function grantMicrophoneAccess(): Promise<boolean> {
  if (process.platform !== 'darwin') {
    return true;
  }
  const status = systemPreferences.getMediaAccessStatus('microphone');
  if (status === 'granted') {
    return true;
  }
  try {
    const granted = await systemPreferences.askForMediaAccess('microphone');
    logger.info('macOS microphone access', { granted });
    return granted;
  } catch (err) {
    logger.warn('macOS microphone access request failed', { err: String(err) });
    return false;
  }
}

/**
 * Setup the browser panel's isolated session.
 *
 * This configures a dedicated session partition for the embedded browser panel
 * with permissions needed for OAuth/authentication flows to work:
 *
 * 1. storage-access: Allows third-party cookie access. OAuth providers (Google, Microsoft,
 *    Facebook, etc.) set cookies on their domain during the consent flow. Without this,
 *    the "Unable to get profile information" error occurs because the provider's cookies
 *    are blocked as third-party cookies.
 *
 * 2. top-level-storage-access: Allows top-level sites to request cookie access on behalf
 *    of embedded content. Used by some federated SSO flows. (FedCM itself is turned
 *    off app-wide: Electron has no account chooser for it; see chromium-features.ts.)
 *
 * 3. clipboard-read/write: Standard copy/paste support.
 *
 * The session uses 'persist:browser-panel' partition, which means:
 * - Cookies and storage persist across app restarts (user stays logged in)
 * - Completely isolated from the app's own session (no cookie leakage)
 * - Shared between the webview and any popup windows it opens (critical for OAuth)
 */
function setupBrowserPanelSession(): void {
  const browserSession = session.fromPartition(BROWSER_PANEL_PARTITION);

  const hasDialogPreload =
    typeof browserSession.getPreloadScripts === 'function' &&
    browserSession.getPreloadScripts().some((script) => script.id === 'intent-browser-dialogs');
  if (typeof browserSession.registerPreloadScript === 'function' && !hasDialogPreload) {
    browserSession.registerPreloadScript({
      id: 'intent-browser-dialogs',
      type: 'frame',
      filePath: path.join(__dirname, '../preload-build/preload/browser-dialog-suppressor.js'),
    });
  }

  // Permission request handler — allows OAuth-related permissions
  browserSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const url = details.requestingUrl || webContents?.getURL() || 'unknown';
    logger.info('Browser panel permission requested', { permission, url: url.substring(0, 100) });

    if (isBrowserPanelPermissionAllowed(permission)) {
      logger.debug('Allowing browser panel permission', { permission });
      callback(true);
      return;
    }

    logger.warn('Blocked browser panel permission request', {
      permission,
      url: url.substring(0, 100),
    });
    callback(false);
  });

  // Permission check handler — synchronous permission queries
  browserSession.setPermissionCheckHandler(
    (_webContents, permission, _requestingOrigin, _details) => {
      return isBrowserPanelPermissionAllowed(permission);
    },
  );

  // Google sign-in and account pages reject a browser that is not Chrome: drop
  // Electron from the user agent and claim the Google Chrome client-hint brand.
  browserSession.setUserAgent(browserPanelUserAgent(browserSession.getUserAgent(), app.getName()));
  browserSession.webRequest.onBeforeSendHeaders((details, callback) => {
    callback({ requestHeaders: withChromeBrandHeaders(details.requestHeaders) });
  });

  logger.info('Browser panel session configured', { partition: BROWSER_PANEL_PARTITION });
}
