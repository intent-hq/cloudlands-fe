/**
 * System IPC Handlers
 *
 * Handles app-level and system operations.
 */

import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  shell,
  webContents as electronWebContents,
} from 'electron';
import { showOpenDialog } from '../../../main/file-dialogs';
import { assertNormalAppOperation, isIsolatedTestBuild } from '../../../main/isolated-test-profile';
import {
  ANY_HOST,
  collectOpenWorkspaceIds,
  collectWindowIdsForWorkspace,
  entryMatchesScope,
  pickBackgroundHostWindow,
  type ActiveWorkspaceEntry,
  type OpenWorkspaceTabsEntry,
  type WindowHostChecker,
  type WindowHostScope,
} from './window-workspace-tracking';
import {
  getBackendIdForWebContents,
  getBackendIdForWindow,
  getRendererWebContents,
  getShownRendererWebContents,
  getWindowForWebContents,
  isFrameWindow,
  isMachineViewOf,
  isShownRenderer,
} from '../../../main/window-backend';
import { isTabWindow } from '../../../main/tab-window-identity';
import { WINDOW_TITLEBAR_HEIGHT_PX, windowsTitleBarOverlay } from '../../../shared/window-titlebar';
import { IPC_CHANNELS } from '../../../shared/ipc-registry';
import {
  clearWindowBrowserFocusOwner,
  hasWindowBrowserFocusOwner,
  updateWindowBrowserFocusOwner,
} from './window-browser-focus-ownership';
import { createRequire } from 'module';
import { dirname } from 'path';
import { fileURLToPath } from 'url';
import {
  AppPathSchema,
  AppSetBadgeSchema,
  AppSetLanguagePreferenceSchema,
  BrowserBackgroundHostedWorkspacesSchema,
  DeepLinkHandleSchema,
  DialogMessageSchema,
  DialogOpenSchema,
  EmptySchema,
  ShellOpenExternalSchema,
  ShellShowItemInFolderSchema,
  SystemExecuteCommandSchema,
  SystemExecuteCommandStreamingSchema,
  SystemWriteClipboardSchema,
  UserMcpAuthenticateSchema,
  UserMcpCheckAuthSchema,
  UserMcpTestConnectionSchema,
  VscodeOpenDiffSchema,
  WindowCreateSchema,
  WindowOpenNewSchema,
  WindowSetThemeSchema,
  WindowSetTranslucencySchema,
  WindowSetMenuBarAutoHideSchema,
  WindowShowApplicationMenuSchema,
  WindowSetTitleSchema,
  WindowSetInWorkspaceSchema,
  WindowSetOpenWorkspaceTabsSchema,
  WindowSetBrowserFocusedSchema,
  WindowSetFullScreenSchema,
} from '../../../main/ipc-schemas';
import { createValidatedHandler } from '../../../main/ipc-validation-middleware';
import { isBackgroundBrowserHostWindow } from '../../../main/background-browser-host';
import { isPrintWindow } from '../../../main/print-window';
import { broadcastToBrowserIpcClients } from '../../../main/browser-ipc-broadcast-adapter';
import { execFileAsync } from '../../../shared/git/git-env';
import { getBackendClient, getBackendIdForIpcSender } from '../../backend/main/backend.ipc';
import { hostExec } from '../../../shared/main/host-exec';
import { hostExecStream } from '../../../shared/main/host-exec-stream';
import {
  APP_CHANNELS,
  DEEP_LINK_CHANNELS,
  DIALOG_CHANNELS,
  LEGACY_CHANNELS,
  SHELL_CHANNELS,
  SYSTEM_CHANNELS,
  USER_MCP_CHANNELS,
  VSCODE_CHANNELS,
  WINDOW_CHANNELS,
} from '../../../shared/ipc/channels';
import { isIntentOs } from '../../../shared/intent-os';
import { Logger } from '../../../shared/logger';
import { m } from '../../../shared/paraglide/messages.js';
import { findVSCodeAsync } from '../../../shared/main/async-utils';
import { withDiffTempFiles } from '../../ide/main/diff-temp-files.service';
import {
  applyMenuBarAutoHide,
  applyWindowTranslucency,
  getWindowAppearanceOptions,
  getWindowBackgroundColor,
  getWindowTitleBarOptions,
  setWindowTranslucencyEnabled,
} from '../../../shared/main/window-appearance';
import { posixSingleQuote } from '../../../shared/utils/posix-single-quote';
import { resolveAppIconPath } from '../../../main/utils/resolve-app-icon';
import {
  decorateWindowTitle,
  registerWindowTitleListener,
} from '../../../main/utils/resolve-app-title';
import { isHudWindow, isTrackedHudWindow } from '../../../main/hud-window';
import {
  frameMachines,
  frameToShow,
  isFrame,
  rendererFor,
  shownMachine,
} from '../../../main/frames';
import { selectFrameMachine } from '../../../main/machine-rail-state';
import { mainEvents } from '../../../main/main-events';
import { isDockWindow } from '../../../main/dock-window';
import { saveMenuBarAutoHidePref } from '../../../main/menu-bar-auto-hide-pref';
import { registerDockPlacementHandlers } from '../../../main/dock-placement-ipc';
import { isDockAnnotationWindow } from '../../../main/dock-annotation-identity';
import { LOCAL_CONNECTION_ID } from '../../../shared/types/connections';
import { CHIEF_WORKSPACE_ID } from '../../../shared/types/branded-ids';
import { notificationClickTarget } from '../../../shared/notification-click-target';
import { isDesktopOverlayWindow } from '../../../shared/main/desktop-overlay-window';
import { openExternal } from '../../../main/open-external';
import { APP_BUILD_COMMIT } from '../../../main/app-build-commit';

// ESM-compatible __dirname
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const require = createRequire(import.meta.url);

const logger = new Logger('SystemIPC');
let nativeThemeBackgroundSyncInstalled = false;
const WINDOW_OPEN_REQUEST_RETENTION_MS = 5 * 60 * 1000;
const MAX_TRACKED_WINDOW_OPEN_REQUESTS = 256;

type WindowOpenResult =
  { success: true; windowId: number; reused?: boolean } | { success: false; error: string };
type WindowOpenRequestEntry = {
  result: Promise<WindowOpenResult>;
  settledAt?: number;
};

function refreshNativeWindowBackgrounds(): void {
  const dark = nativeTheme.shouldUseDarkColors;
  const backgroundColor = getWindowBackgroundColor(dark);
  for (const window of BrowserWindow.getAllWindows()) {
    if (isDockWindow(window) || isDockAnnotationWindow(window) || isDesktopOverlayWindow(window))
      continue;
    window.setBackgroundColor(backgroundColor);
    if (process.platform === 'win32' && isFrameWindow(window) && !isTabWindow(window)) {
      window.setTitleBarOverlay(windowsTitleBarOverlay(dark));
    }
  }
}

function installNativeThemeBackgroundSync(): void {
  if (nativeThemeBackgroundSyncInstalled || typeof nativeTheme.on !== 'function') return;
  nativeTheme.on('updated', refreshNativeWindowBackgrounds);
  nativeThemeBackgroundSyncInstalled = true;
}

const CONTENT_BEARING_WORKSPACE_CHANNELS = new Set([
  'file:content-changed',
  'note:created',
  'note:updated',
  'note:content-changed',
  'spec:updated',
  'goal:updated',
  'task:status-changed',
  'task:ready-tasks-changed',
  'comment:added',
  'comment:updated',
  'comment:updated-batch',
]);
const CONTENT_BEARING_WORKSPACE_CHANNEL_PREFIXES = ['note:content-changed:'];

function isContentBearingWorkspaceChannel(channel: string, data?: unknown): boolean {
  if (
    CONTENT_BEARING_WORKSPACE_CHANNELS.has(channel) ||
    CONTENT_BEARING_WORKSPACE_CHANNEL_PREFIXES.some((prefix) => channel.startsWith(prefix))
  ) {
    return true;
  }

  if (channel === 'events:new' && data && typeof data === 'object') {
    const event = (data as { event?: unknown }).event;
    if (event && typeof event === 'object') {
      const eventType = (event as { type?: unknown }).type;
      return typeof eventType === 'string' && isContentBearingWorkspaceChannel(eventType);
    }
  }

  return false;
}

function getPayloadWorkspaceId(data: unknown): string | undefined {
  if (!data || typeof data !== 'object') return undefined;
  const workspaceId = (data as { workspaceId?: unknown }).workspaceId;
  if (typeof workspaceId === 'string' && workspaceId.length > 0) return workspaceId;

  const event = (data as { event?: unknown }).event;
  if (event && typeof event === 'object') {
    const eventWorkspaceId = (event as { workspaceId?: unknown }).workspaceId;
    if (typeof eventWorkspaceId === 'string' && eventWorkspaceId.length > 0) {
      return eventWorkspaceId;
    }
  }

  return undefined;
}

// ============================================================================
// Window Workspace State Tracking
// ============================================================================

/*
 * Each map below is keyed by the renderer that reported its entry: a window's
 * own renderer by the window id, a machine view (machine rail) by its negated
 * web contents id. So each machine in a window hosts its own workspaces,
 * shown or hidden, and agent browser ops for a machine reach its renderer.
 * Lookups about what a window shows (menus, focus) read its shown renderer.
 */

/** Track which renderers are currently in a workspace (for menu state) */
const windowWorkspaceState = new Map<number, boolean>();
/**
 * Track which workspace each renderer is viewing, with the host (backend id)
 * the renderer was connected to when it reported it. Workspace ids are only
 * unique per host, so every lookup by workspace id takes a host scope.
 */
const windowWorkspaceIds = new Map<number, ActiveWorkspaceEntry>();
/**
 * Diagnostic only: the last workspace each renderer ever reported, kept when it
 * leaves the workspace so hang/crash logs still carry context.
 */
const lastKnownWindowWorkspaceIds = new Map<number, string>();
/** Track which workspace tabs are open per renderer, with the renderer's host. */
const windowOpenWorkspaceTabs = new Map<number, OpenWorkspaceTabsEntry>();
/**
 * Workspaces each renderer hosts in the background for agent browser ops
 * (see {@link adoptWorkspaceForBackgroundHosting}): no tab, never displayed,
 * but routed to like an open workspace. `confirmed` is what the renderer last
 * reported hosting; `pending` holds adoptions sent but not yet reported,
 * each with an expiry so a request the renderer never received (it was
 * booting, or reloading) cannot pin the workspace to a renderer that does not
 * host it — the next browser op adopts again. Dropped when the renderer goes
 * away or reloads.
 */
interface BackgroundAdoptions {
  backendId: string;
  confirmed: Set<string>;
  pending: Map<string, number>;
}
const windowBackgroundAdoptions = new Map<number, BackgroundAdoptions>();

/** How long an adoption may stay unconfirmed by the renderer before it lapses. */
const BACKGROUND_ADOPTION_CONFIRM_MS = 10_000;

/** The background-hosted workspaces in effect per renderer (lapsed pending ones dropped). */
function windowBackgroundWorkspaces(): Map<number, OpenWorkspaceTabsEntry> {
  const now = Date.now();
  const effective = new Map<number, OpenWorkspaceTabsEntry>();
  for (const [key, adoptions] of windowBackgroundAdoptions) {
    for (const [workspaceId, expiresAt] of adoptions.pending) {
      if (now >= expiresAt) adoptions.pending.delete(workspaceId);
    }
    const workspaceIds = [...new Set([...adoptions.confirmed, ...adoptions.pending.keys()])];
    if (workspaceIds.length === 0) {
      windowBackgroundAdoptions.delete(key);
      continue;
    }
    effective.set(key, { workspaceIds, backendId: adoptions.backendId });
  }
  return effective;
}

/** The registry key of `contents`, a renderer `window` hosts. */
function rendererKey(window: BrowserWindow, contents: Electron.WebContents): number {
  return contents !== window.webContents && isMachineViewOf(window, contents)
    ? -contents.id
    : window.id;
}

function shownRendererKey(window: BrowserWindow): number {
  return rendererKey(window, getShownRendererWebContents(window));
}

interface Renderer {
  window: BrowserWindow;
  contents: Electron.WebContents;
}

/** The live renderer behind a registry key, or null once it is gone. */
function resolveRendererKey(key: number): Renderer | null {
  if (key > 0) {
    const window = BrowserWindow.fromId(key);
    return window && !window.isDestroyed() ? { window, contents: window.webContents } : null;
  }
  const contents = electronWebContents.fromId(-key);
  if (!contents || contents.isDestroyed()) return null;
  const window = getWindowForWebContents(contents);
  return window && isMachineViewOf(window, contents) ? { window, contents } : null;
}

/** Liveness + current host of a tracked renderer, read from Electron. */
const liveWindowHostChecker: WindowHostChecker = {
  isAlive(key: number) {
    return resolveRendererKey(key) !== null;
  },
  backendIdOf(key: number) {
    const renderer = resolveRendererKey(key);
    if (!renderer) return null;
    // A positive key is a window's own page (a HUD; frames' pages report nothing).
    return key > 0
      ? getBackendIdForWindow(renderer.window)
      : getBackendIdForWebContents(renderer.contents);
  },
};

function forgetRenderer(key: number): void {
  clearWindowBrowserFocusOwner(key);
  windowWorkspaceState.delete(key);
  windowWorkspaceIds.delete(key);
  lastKnownWindowWorkspaceIds.delete(key);
  windowOpenWorkspaceTabs.delete(key);
  windowBackgroundAdoptions.delete(key);
  mainEvents.emit('window-workspace-state-changed');
}

const observedMachineViews = new WeakSet<Electron.WebContents>();

/**
 * A machine view's entries go with it; a reload drops what it hosted in the
 * background. (A window's own renderer is observed when the window is created.)
 */
function observeMachineView(key: number, contents: Electron.WebContents): void {
  if (key > 0 || observedMachineViews.has(contents)) return;
  observedMachineViews.add(contents);
  const forgetBackgroundWorkspaces = () => {
    clearWindowBrowserFocusOwner(key);
    if (windowBackgroundAdoptions.delete(key)) mainEvents.emit('window-workspace-state-changed');
  };
  contents.on('did-navigate', forgetBackgroundWorkspaces);
  contents.on('render-process-gone', forgetBackgroundWorkspaces);
  contents.once('destroyed', () => forgetRenderer(key));
}

/** The reporting renderer of an IPC event, keyed for the maps above. */
function reportingRenderer(
  sender: Electron.WebContents,
): { window: BrowserWindow; key: number } | null {
  const window = getWindowForWebContents(sender);
  if (!window) return null;
  const key = rendererKey(window, sender);
  observeMachineView(key, sender);
  return { window, key };
}

/**
 * The workspace the renderer `window` shows is viewing, only while that
 * renderer is still on the host it reported from (a window that switched
 * hosts has not re-reported).
 */
function currentViewedWorkspaceId(window: BrowserWindow): string | undefined {
  const key = shownRendererKey(window);
  const entry = windowWorkspaceIds.get(key);
  if (!entry) return undefined;
  return entryMatchesScope(key, entry.backendId, ANY_HOST, liveWindowHostChecker)
    ? entry.workspaceId
    : undefined;
}

/** The workspace the renderer `window` shows is viewing (see {@link currentViewedWorkspaceId}). */
export function getViewedWorkspaceId(window: BrowserWindow): string | undefined {
  return window.isDestroyed() ? undefined : currentViewedWorkspaceId(window);
}

/**
 * Check if the currently focused window is in a workspace.
 * Used by the menu builder to enable/disable workspace-specific menu items.
 */
export function isFocusedWindowInWorkspace(): boolean {
  const focusedWindow = BrowserWindow.getFocusedWindow();
  if (!focusedWindow) return false;
  return windowWorkspaceState.get(shownRendererKey(focusedWindow)) ?? false;
}

/**
 * Get the workspace ID of the currently focused window.
 * Returns undefined if no window is focused or the window is not viewing a workspace.
 */
export function getFocusedWindowWorkspaceId(): string | undefined {
  const focusedWindow = BrowserWindow.getFocusedWindow();
  if (!focusedWindow) return undefined;
  return currentViewedWorkspaceId(focusedWindow);
}

/** The workspace `contents` (a window's own page or a machine view, shown or not) last showed. */
export function getLastKnownWorkspaceIdForRenderer(
  contents: Electron.WebContents,
): string | undefined {
  if (contents.isDestroyed()) return undefined;
  const window = getWindowForWebContents(contents);
  return window ? lastKnownWindowWorkspaceIds.get(rendererKey(window, contents)) : undefined;
}

/**
 * Get all workspace IDs that have an open Electron window.
 * Includes both the currently viewed workspace per renderer AND all workspace
 * tabs open in each renderer. This ensures that workspaces open in background
 * tabs (with running agents) are not treated as orphaned during memory cleanup.
 */
export function getAllOpenWorkspaceIds(): string[] {
  return collectOpenWorkspaceIds(
    windowWorkspaceIds,
    windowOpenWorkspaceTabs,
    liveWindowHostChecker,
    windowBackgroundWorkspaces(),
  );
}

/**
 * Get the Electron window ID actively showing a workspace on the hosts allowed
 * by `scope` (the owning backend id, or the explicit `ANY_HOST`).
 * Returns undefined if no such window is currently showing that workspace.
 * NOTE: Returns only the FIRST matching window. Use getWindowIdsForWorkspace()
 * when you need all windows viewing a workspace (e.g., for broadcasting).
 */
export function getWindowIdForWorkspace(
  workspaceId: string,
  scope: WindowHostScope,
): number | undefined {
  for (const [key, entry] of windowWorkspaceIds) {
    if (entry.workspaceId !== workspaceId) continue;
    const renderer = resolveRendererKey(key);
    if (!renderer) {
      // Clean up stale entry
      windowWorkspaceIds.delete(key);
      continue;
    }
    if (
      shownRendererKey(renderer.window) === key &&
      entryMatchesScope(key, entry.backendId, scope, liveWindowHostChecker)
    ) {
      return renderer.window.id;
    }
  }
  return undefined;
}

/**
 * Registry keys of every renderer that has a workspace open (or hosts it in
 * the background) on the hosts allowed by `scope`. Resolve a key's backend
 * with {@link getBackendIdForRendererKey}.
 */
export function getRendererKeysForWorkspace(workspaceId: string, scope: WindowHostScope): number[] {
  return collectWindowIdsForWorkspace(
    workspaceId,
    scope,
    windowWorkspaceIds,
    windowOpenWorkspaceTabs,
    liveWindowHostChecker,
    windowBackgroundWorkspaces(),
  );
}

/**
 * Live web contents of every renderer (a window's own, or a machine view the
 * window may not show) that has `workspaceId` open or hosts it in the
 * background on the hosts allowed by `scope`. Send workspace-scoped messages
 * here, not to the hosting window's own web contents: a hidden machine view's
 * workspace lives in that view, while the window's own renderer belongs to
 * another host.
 */
export function getRendererWebContentsForWorkspace(
  workspaceId: string,
  scope: WindowHostScope,
): Electron.WebContents[] {
  return getRendererKeysForWorkspace(workspaceId, scope).flatMap((key) => {
    const contents = resolveRendererKey(key)?.contents;
    return contents && !contents.isDestroyed() ? [contents] : [];
  });
}

/**
 * Whether a renderer connected to `backendId` runs the workspace shell (it
 * reported its tab strip), so it can host that backend's workspaces.
 */
export function hasWorkspaceShellFor(backendId: string): boolean {
  for (const [key, entry] of windowOpenWorkspaceTabs) {
    if (entryMatchesScope(key, entry.backendId, backendId, liveWindowHostChecker)) return true;
  }
  return false;
}

/**
 * The workspace `contents` (a window's own page or a machine view, shown or
 * not) is viewing, only while it is still on the host it reported from.
 */
export function getViewedWorkspaceIdForRenderer(
  contents: Electron.WebContents,
): string | undefined {
  if (contents.isDestroyed()) return undefined;
  const window = getWindowForWebContents(contents);
  if (!window) return undefined;
  const key = rendererKey(window, contents);
  const entry = windowWorkspaceIds.get(key);
  if (!entry) return undefined;
  return entryMatchesScope(key, entry.backendId, ANY_HOST, liveWindowHostChecker)
    ? entry.workspaceId
    : undefined;
}

/** The backend a tracked renderer is connected to, or null once it is gone. */
export function getBackendIdForRendererKey(key: number): string | null {
  return liveWindowHostChecker.backendIdOf(key);
}

/**
 * Get ALL Electron window IDs that have a workspace open on the hosts allowed
 * by `scope` — the backend id that owns the workspace, or the explicit
 * `ANY_HOST` opt-out. Workspace ids are only unique per host (the Assistant's
 * id is the same on every daemon), so the scope is required.
 * Multiple windows can view the same workspace simultaneously.
 * Includes windows where the workspace is in background tabs, or open in a
 * machine the window does not show, not just actively viewed.
 * Returns an empty array if no windows have the workspace open.
 */
export function getWindowIdsForWorkspace(workspaceId: string, scope: WindowHostScope): number[] {
  const windowIds = new Set<number>();
  for (const key of getRendererKeysForWorkspace(workspaceId, scope)) {
    const renderer = resolveRendererKey(key);
    if (renderer) windowIds.add(renderer.window.id);
  }
  return [...windowIds];
}

/**
 * Make sure some renderer on `backendId` (the host that owns the workspace)
 * hosts `workspaceId`, so agent browser ops can reach its layout and mount
 * its tabs offscreen even when no window has the workspace open — its tab
 * was closed, or it was not reopened since a restart. Nothing visible
 * changes: the chosen renderer gets no workspace tab, no navigation and no
 * focus; it only hydrates the workspace's saved layout in the background.
 *
 * When a renderer on that host already has the workspace open (or hosts it
 * in the background) this only reports it. Otherwise the focused window's
 * renderers are preferred (the shown one first), then any renderer that runs
 * the workspace shell (it reports its tab strip) — a machine the window does
 * not show included. The adoption is recorded as pending before the request
 * is sent, so messages sent right after it route to that renderer; the
 * renderer confirms it with its next background-hosting report, and an
 * unconfirmed adoption lapses after {@link BACKGROUND_ADOPTION_CONFIRM_MS}.
 *
 * @returns the hosting window id (undefined when no renderer is connected to
 *          `backendId`, so nothing can host the workspace) and whether this
 *          call adopted it
 */
export function adoptWorkspaceForBackgroundHosting(
  workspaceId: string,
  backendId: string,
): { windowId: number | undefined; adopted: boolean } {
  const hosting = getWindowIdsForWorkspace(workspaceId, backendId);
  if (hosting.length > 0) return { windowId: hosting[0], adopted: false };

  const preferred: number[] = [];
  const focused = BrowserWindow.getFocusedWindow();
  if (focused && !focused.isDestroyed()) {
    preferred.push(shownRendererKey(focused));
    for (const contents of getRendererWebContents(focused)) {
      preferred.push(rendererKey(focused, contents));
    }
  }
  const candidates = new Set<number>(preferred.filter((key) => windowOpenWorkspaceTabs.has(key)));
  for (const key of windowOpenWorkspaceTabs.keys()) candidates.add(key);
  const key = pickBackgroundHostWindow(backendId, candidates, liveWindowHostChecker);
  const renderer = key === undefined ? null : resolveRendererKey(key);
  if (key === undefined || !renderer || renderer.contents.isDestroyed()) {
    return { windowId: undefined, adopted: false };
  }

  const existing = windowBackgroundAdoptions.get(key);
  const adoptions =
    existing && existing.backendId === backendId
      ? existing
      : { backendId, confirmed: new Set<string>(), pending: new Map<string, number>() };
  adoptions.pending.set(workspaceId, Date.now() + BACKGROUND_ADOPTION_CONFIRM_MS);
  windowBackgroundAdoptions.set(key, adoptions);
  renderer.contents.send(IPC_CHANNELS.BROWSER.HOST_WORKSPACE, { workspaceId, backendId });
  logger.info('Background-hosting workspace for browser ops', {
    workspaceId,
    windowId: renderer.window.id,
    machineView: key < 0,
  });
  mainEvents.emit('window-workspace-state-changed');
  return { windowId: renderer.window.id, adopted: true };
}

/**
 * Apply a renderer's report of the workspaces it hosts in the background:
 * reported ones become confirmed, confirmed ones it no longer reports (the
 * workspace was deleted) are dropped, and pending adoptions it has not
 * reported yet keep waiting for their own confirmation or expiry (the
 * report may predate the request).
 */
function applyBackgroundHostingReport(
  key: number,
  backendId: string,
  workspaceIds: string[],
): void {
  const existing = windowBackgroundAdoptions.get(key);
  const pending = existing && existing.backendId === backendId ? existing.pending : new Map();
  for (const workspaceId of workspaceIds) pending.delete(workspaceId);
  if (workspaceIds.length === 0 && pending.size === 0) {
    if (windowBackgroundAdoptions.delete(key)) mainEvents.emit('window-workspace-state-changed');
    return;
  }
  windowBackgroundAdoptions.set(key, {
    backendId,
    confirmed: new Set(workspaceIds),
    pending,
  });
  mainEvents.emit('window-workspace-state-changed');
}

/**
 * Delivery report from {@link sendToWorkspaceWindows} (intent-hq/monorepo#2602).
 * Lets callers detect messages that were dropped because the target workspace
 * has no open window (and no browser-mode WebSocket client) instead of
 * reporting phantom success.
 */
export interface WorkspaceWindowDelivery {
  /** Number of renderers (window or machine view) the message was sent to. */
  windowCount: number;
  /**
   * Whether the browser-mode WebSocket bridge hook explicitly acknowledged
   * (returned true) that at least one connected client received the message.
   * A registered-but-clientless bridge reports false.
   */
  browserClientsNotified: boolean;
  /** True when at least one window or the browser bridge received the message. */
  delivered: boolean;
}

/**
 * Send an IPC message to all windows viewing a specific workspace.
 * Workspace-scoped messages are delivered only to windows that have that
 * workspace active or open in a tab on the hosts allowed by `scope` (the
 * owning backend id, or the explicit `ANY_HOST`; ignored for global
 * broadcasts without a workspace). If no matching windows exist, the Electron
 * renderer delivery is dropped instead of falling back to unrelated windows.
 * Messages without a workspace context remain global broadcasts unless they are
 * content-bearing workspace messages with a recoverable workspaceId in the payload.
 *
 * This is the preferred way to send workspace-scoped IPC messages from the main process.
 * Use this instead of manually calling BrowserWindow.getAllWindows() + webContents.send().
 *
 * @returns a delivery report so callers can surface "nothing received this
 *          message" instead of silently succeeding (intent-hq/monorepo#2602)
 */
export function sendToWorkspaceWindows(
  workspaceId: string | undefined,
  channel: string,
  data: unknown,
  scope: WindowHostScope,
): WorkspaceWindowDelivery {
  let targets: Electron.WebContents[];
  const isContentBearing = isContentBearingWorkspaceChannel(channel, data);
  const effectiveWorkspaceId =
    workspaceId ?? (isContentBearing ? getPayloadWorkspaceId(data) : undefined);

  if (effectiveWorkspaceId) {
    // Workspace-scoped events go to the renderers hosting the workspace (a
    // machine the window does not show included) and never fall back to
    // unrelated windows.
    targets = getRendererWebContentsForWorkspace(effectiveWorkspaceId, scope);
  } else if (isContentBearing) {
    // Without a workspace context there is no safe target for workspace content.
    targets = [];
  } else {
    // No workspace context — broadcast to all windows
    targets = BrowserWindow.getAllWindows()
      .filter((w) => !w.isDestroyed())
      .map((w) => w.webContents);
  }

  let windowCount = 0;
  for (const contents of targets) {
    if (contents && !contents.isDestroyed()) {
      contents.send(channel, data);
      windowCount++;
    }
  }

  // Also broadcast to browser-mode WebSocket clients (if any are connected).
  // The named adapter owns the legacy global hook used by the HTTP MCP bridge.
  let browserClientsNotified = false;
  try {
    browserClientsNotified =
      broadcastToBrowserIpcClients(channel, data, effectiveWorkspaceId) === true;
  } catch {
    // Ignore — WebSocket bridge may not be initialized yet
  }

  return {
    windowCount,
    browserClientsNotified,
    delivered: windowCount > 0 || browserClientsNotified,
  };
}

/**
 * Check if the currently focused window has a browser panel as the active panel.
 * Used by the menu builder to route zoom shortcuts to the correct webContents.
 */
export function isFocusedWindowBrowserActive(): boolean {
  const focusedWindow = BrowserWindow.getFocusedWindow();
  if (!focusedWindow) return false;
  return hasWindowBrowserFocusOwner(shownRendererKey(focusedWindow));
}

// Clean up state when windows are closed
app.on('browser-window-created', (_event, window) => {
  window.on('closed', () => {
    windowWorkspaceState.delete(window.id);
    windowWorkspaceIds.delete(window.id);
    lastKnownWindowWorkspaceIds.delete(window.id);
    clearWindowBrowserFocusOwner(window.id);
    windowOpenWorkspaceTabs.delete(window.id);
    windowBackgroundAdoptions.delete(window.id);
    // A close changes the set of open workspaces: notify listeners (menu
    // rebuild, cache trim, notification-service reconciliation) so services
    // for workspaces no longer open anywhere are torn down.
    mainEvents.emit('window-workspace-state-changed');
  });
  // A full renderer load (reload, crash recovery) starts from empty state,
  // so the window no longer hosts any background workspace; the next agent
  // browser op re-adopts on demand.
  const windowId = window.id;
  const forgetBackgroundWorkspaces = () => {
    clearWindowBrowserFocusOwner(windowId);
    if (windowBackgroundAdoptions.delete(windowId))
      mainEvents.emit('window-workspace-state-changed');
  };
  window.webContents.on('did-navigate', forgetBackgroundWorkspaces);
  window.webContents.on('render-process-gone', forgetBackgroundWorkspaces);
  // Every app renderer (a frame's machine views, or a HUD's own page; never a
  // frame page) tracks native full-screen and focus, including OS-gesture
  // full-screen transitions (green traffic-light, Cmd+Ctrl+F).
  const sendToRenderers = (channel: string, value: boolean) => {
    for (const renderer of getRendererWebContents(window)) {
      if (!renderer.isDestroyed()) renderer.send(channel, value);
    }
  };
  window.on('enter-full-screen', () => {
    sendToRenderers('window:fullscreen', true);
  });
  window.on('leave-full-screen', () => {
    sendToRenderers('window:fullscreen', false);
  });
  // Renderer DOM blur also fires when focus enters an embedded webview. Use
  // BrowserWindow focus instead so the renderer tracks the native app window.
  // A frame's machine views each mount RootAppProviders, which pauses
  // animations while the window is unfocused.
  window.on('focus', () => {
    sendToRenderers('window:focus', true);
  });
  window.on('blur', () => {
    sendToRenderers('window:focus', false);
  });
});

// ============================================================================
// Exported Functions (for direct use in main process)
// ============================================================================

/**
 * Install the Intent CLI by creating a symlink at /usr/local/bin/intent
 * pointing to the bundled CLI script.
 *
 * This function can be called directly from the main process (e.g., menu handlers)
 * or via IPC from the renderer process.
 */
export async function installIntentCli(): Promise<{
  success: boolean;
  message: string;
  error?: string;
}> {
  assertNormalAppOperation();
  try {
    const fs = require('fs');
    const { promises: fsPromises } = require('fs');
    const path = require('path');

    // Resolve the bundled CLI script path
    const isDev = process.env.NODE_ENV === 'development';
    const cliScriptPath = isDev
      ? path.join(app.getAppPath(), '..', '..', 'resources/bin/intent')
      : path.join(process.resourcesPath, 'app.asar.unpacked', 'resources', 'bin', 'intent');

    const symlinkPath = '/usr/local/bin/intent';

    logger.info('Installing CLI', { cliScriptPath, symlinkPath, isDev });

    // Check if the CLI script exists
    if (!fs.existsSync(cliScriptPath)) {
      logger.warn('CLI script not found at resolved path', { cliScriptPath });
    }

    // Check if symlink already exists and points to the correct location
    try {
      const existingTarget = await fsPromises.readlink(symlinkPath);
      if (existingTarget === cliScriptPath) {
        logger.info('CLI already installed at correct location');
        return {
          success: true,
          message: 'CLI is already installed at /usr/local/bin/intent',
        };
      } else {
        logger.warn('Symlink exists but points to different location', {
          existing: existingTarget,
          expected: cliScriptPath,
        });
        // Remove the old symlink so we can create a new one
        try {
          await fsPromises.unlink(symlinkPath);
        } catch (unlinkErr: any) {
          // If unlink fails due to permissions, the osascript fallback will handle it
          if (unlinkErr.code !== 'EACCES') {
            throw unlinkErr;
          }
        }
      }
    } catch (err: any) {
      // ENOENT means symlink doesn't exist, which is expected
      if (err.code !== 'ENOENT') {
        logger.warn('Error checking existing symlink', err);
      }
    }

    // Try to create symlink directly first
    try {
      await fsPromises.symlink(cliScriptPath, symlinkPath);
      logger.info('CLI installed successfully');
      return {
        success: true,
        message: 'CLI installed successfully at /usr/local/bin/intent',
      };
    } catch (err: any) {
      // If we get EACCES (permission denied) or EEXIST (symlink exists), try with osascript for admin privileges
      if (err.code === 'EACCES' || err.code === 'EEXIST') {
        logger.info('Permission denied, attempting with admin privileges');

        try {
          // Use osascript to run ln command with admin privileges.
          // Single-quote the paths so the inner shell takes them literally —
          // no backtick/$() command substitution (monorepo#585).
          const command = `ln -sf ${posixSingleQuote(cliScriptPath)} ${posixSingleQuote(symlinkPath)}`;
          // Escape backslashes first, then double quotes, for AppleScript
          const escapedCommand = command.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
          const script = `do shell script "${escapedCommand}" with administrator privileges`;

          // LOCAL-GUI: shows the macOS admin-auth prompt on the client host to
          // symlink the Intent CLI into /usr/local/bin; not workspace execution.
          // Argv form (no outer shell) so the AppleScript payload needs no
          // third layer of quoting.
          await execFileAsync('osascript', ['-e', script]);

          logger.info('CLI installed with admin privileges');
          return {
            success: true,
            message: m.system_ipc_cliInstalledAdmin_message(),
          };
        } catch (osascriptErr: any) {
          logger.error('Failed to install CLI with admin privileges', osascriptErr);
          return {
            success: false,
            message: m.system_ipc_cliInstallAdminFailed_message(),
            error: osascriptErr instanceof Error ? osascriptErr.message : String(osascriptErr),
          };
        }
      } else {
        logger.error('Failed to create symlink', err);
        return {
          success: false,
          message: m.system_ipc_symlinkFailed_message(),
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }
  } catch (error) {
    logger.error('Unexpected error in install-cli handler', error as Error);
    return {
      success: false,
      message: m.system_ipc_cliInstallUnexpected_message(),
      error: error instanceof Error ? error.message : m.system_ipc_unknown_error(),
    };
  }
}

/**
 * Auto-repair the CLI symlink on app startup (production only).
 *
 * Silently checks if /usr/local/bin/intent exists and points to the correct location.
 * If it's stale (exists but points to wrong path), auto-repairs it using installIntentCli().
 *
 * Key behaviors:
 * - Only runs in production (not dev mode)
 * - Only runs if the symlink already exists (don't auto-install for users who never installed it)
 * - Only repairs if the symlink target doesn't match the expected path
 * - If the symlink already points to the correct location, does nothing (no admin prompt)
 * - Runs asynchronously after startup — doesn't block window creation
 * - Logs the result but doesn't show UI dialogs (silent repair)
 * - If admin prompt is cancelled/fails, logs a warning and continues (non-fatal)
 */
export async function autoRepairCliSymlink(): Promise<void> {
  if (isIsolatedTestBuild()) return;
  try {
    // Only run in production mode
    if (process.env.NODE_ENV === 'development') {
      return;
    }

    const { promises: fsPromises } = require('fs');
    const path = require('path');

    const symlinkPath = '/usr/local/bin/intent';
    const expectedPath = path.join(
      process.resourcesPath,
      'app.asar.unpacked',
      'resources',
      'bin',
      'intent',
    );

    // Check if symlink exists
    let existingTarget: string;
    try {
      existingTarget = await fsPromises.readlink(symlinkPath);
    } catch (err: any) {
      // ENOENT means symlink doesn't exist - user never installed CLI, so don't auto-install
      if (err.code === 'ENOENT') {
        return;
      }
      // Other errors: log and return silently
      logger.debug('Error checking CLI symlink on startup', { error: err.message });
      return;
    }

    // If symlink already points to the correct location, nothing to do
    if (existingTarget === expectedPath) {
      return;
    }

    // Symlink exists but points to wrong path - repair it
    logger.info('CLI symlink is stale, auto-repairing', {
      existing: existingTarget,
      expected: expectedPath,
    });

    const result = await installIntentCli();
    if (result.success) {
      logger.info('CLI symlink auto-repaired successfully');
    } else {
      logger.warn('Failed to auto-repair CLI symlink', {
        message: result.message,
        error: result.error,
      });
    }
  } catch (error) {
    // Never throw - just log and continue
    logger.debug('Unexpected error in autoRepairCliSymlink', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

// ============================================================================
// Main Process Handlers
// ============================================================================

export function setupSystemIPC() {
  installNativeThemeBackgroundSync();
  const handledWindowOpenRequests = new Map<string, WindowOpenRequestEntry>();

  type DockNavigationTarget = {
    workspaceId: string;
    agentId?: string;
    workspaceTarget?: import('$shared/workspace-window-target').WorkspaceWindowTarget;
  };
  const pendingDockCreations = new Map<
    string,
    { result: Promise<BrowserWindow>; target: DockNavigationTarget }
  >();
  const pendingDockLaunches = new Map<
    string,
    { window: BrowserWindow; target: DockNavigationTarget }
  >();

  async function waitForWorkspaceSurface(
    contents: Electron.WebContents,
    workspaceId: string,
  ): Promise<void> {
    const serializedWorkspaceId = JSON.stringify(workspaceId);
    await contents.executeJavaScript(`
      new Promise((resolve) => {
        const workspaceId = ${serializedWorkspaceId};
        const findSurface = () => workspaceId === ${JSON.stringify(CHIEF_WORKSPACE_ID)}
          ? document.querySelector('[data-home-page]')
          : Array.from(document.querySelectorAll('[data-workspace-surface]'))
            .find((node) => node.getAttribute('data-workspace-surface') === workspaceId);
        if (findSurface()) return resolve(true);
        const observer = new MutationObserver(() => {
          if (!findSurface()) return;
          observer.disconnect();
          clearTimeout(timer);
          resolve(true);
        });
        observer.observe(document.documentElement, { childList: true, subtree: true });
        const timer = setTimeout(() => {
          observer.disconnect();
          resolve(false);
        }, 30000);
      })
    `);
  }

  // App info
  ipcMain.handle(
    APP_CHANNELS.VERSION,
    createValidatedHandler(
      EmptySchema,
      async () => ({
        success: true,
        data: app.getVersion(),
      }),
      APP_CHANNELS.VERSION,
    ),
  );

  // Get app version (alternative handler)
  ipcMain.handle(
    APP_CHANNELS.GET_VERSION,
    createValidatedHandler(EmptySchema, async () => app.getVersion(), APP_CHANNELS.GET_VERSION),
  );

  ipcMain.handle(
    APP_CHANNELS.GET_BUILD_INFO,
    createValidatedHandler(
      EmptySchema,
      async () => ({ version: app.getVersion(), commit: APP_BUILD_COMMIT || null }),
      APP_CHANNELS.GET_BUILD_INFO,
    ),
  );

  ipcMain.handle(
    APP_CHANNELS.NAME,
    createValidatedHandler(
      EmptySchema,
      async () => ({
        success: true,
        data: app.getName(),
      }),
      APP_CHANNELS.NAME,
    ),
  );

  // Set dock badge (macOS only)
  ipcMain.handle(
    APP_CHANNELS.SET_BADGE,
    createValidatedHandler(
      AppSetBadgeSchema,
      async (_event, validated) => {
        try {
          if (process.platform === 'darwin' && app.dock) {
            // Set badge to empty string if count is 0, otherwise show the count
            app.dock.setBadge(validated.count > 0 ? validated.count.toString() : '');
          }
          return { success: true };
        } catch (error) {
          return { success: false, error: (error as Error).message };
        }
      },
      APP_CHANNELS.SET_BADGE,
    ),
  );

  // Sync the renderer's language preference to the main-process locale service.
  // On change, notify listeners (index.ts rebuilds the application menu).
  ipcMain.handle(
    APP_CHANNELS.SET_LANGUAGE_PREFERENCE,
    createValidatedHandler(
      AppSetLanguagePreferenceSchema,
      async (_event, validated) => {
        try {
          const { setMainLanguagePreference, getMainActiveLocale } =
            await import('../../../main/main-locale');
          const changed = setMainLanguagePreference(validated.preference);
          logger.info('Language preference synced from renderer', {
            preference: validated.preference,
            activeLocale: getMainActiveLocale(),
            changed,
          });
          if (changed) {
            mainEvents.emit('main-locale-changed');
          }
          return { success: true };
        } catch (error) {
          return { success: false, error: (error as Error).message };
        }
      },
      APP_CHANNELS.SET_LANGUAGE_PREFERENCE,
    ),
  );

  // Get app root directory
  ipcMain.handle(
    APP_CHANNELS.ROOT,
    createValidatedHandler(
      EmptySchema,
      async () => {
        try {
          const appPath = app.getAppPath();
          return { success: true, data: appPath };
        } catch (error) {
          return { success: false, error: (error as Error).message };
        }
      },
      APP_CHANNELS.ROOT,
    ),
  );

  ipcMain.handle(
    APP_CHANNELS.PATH,
    createValidatedHandler(
      AppPathSchema,
      async (_event, validated) => {
        try {
          return { success: true, data: app.getPath(validated.name as any) };
        } catch (error) {
          return {
            success: false,
            error: error instanceof Error ? error.message : m.system_ipc_getPathFailed_error(),
          };
        }
      },
      APP_CHANNELS.PATH,
    ),
  );

  // Window controls
  ipcMain.handle(
    WINDOW_CHANNELS.MINIMIZE,
    createValidatedHandler(
      EmptySchema,
      async () => {
        const window = BrowserWindow.getFocusedWindow();
        if (window) {
          window.minimize();
        }
        return { success: true };
      },
      WINDOW_CHANNELS.MINIMIZE,
    ),
  );

  ipcMain.handle(
    WINDOW_CHANNELS.MAXIMIZE,
    createValidatedHandler(
      EmptySchema,
      async () => {
        const window = BrowserWindow.getFocusedWindow();
        if (window) {
          if (window.isMaximized()) {
            window.unmaximize();
          } else {
            window.maximize();
          }
        }
        return { success: true };
      },
      WINDOW_CHANNELS.MAXIMIZE,
    ),
  );

  // Closes the SENDER's window (a renderer action such as the guest-offline
  // overlay's "Close window"), not whichever window happens to be focused.
  // When it is the app's last live window a local window is opened first —
  // the same guard the forget / leave-host paths use — so closing a remote
  // window never enters the window-all-closed / quit path. The pooled client
  // for a backend whose last window closed is disposed by the registered
  // last-window-closed handler (main/window.ts), not here.
  ipcMain.handle(
    WINDOW_CHANNELS.CLOSE,
    createValidatedHandler(
      EmptySchema,
      async (event) => {
        const window =
          BrowserWindow.fromWebContents(event.sender) ?? BrowserWindow.getFocusedWindow();
        if (!window || window.isDestroyed()) {
          return { success: true };
        }
        const survivors = BrowserWindow.getAllWindows().filter(
          (other) =>
            other !== window &&
            !other.isDestroyed() &&
            !isBackgroundBrowserHostWindow(other) &&
            !isPrintWindow(other),
        );
        // Closing the last window of a remote machine leaves a local one open.
        const machines = isFrame(window)
          ? frameMachines(window)
          : [getBackendIdForWebContents(window.webContents)];
        if (survivors.length === 0 && !machines.includes(LOCAL_CONNECTION_ID)) {
          const { openLocalFrameBeforeClosingLast } = await import('../../../main/window');
          await openLocalFrameBeforeClosingLast();
        }
        if (!window.isDestroyed()) {
          window.close();
        }
        return { success: true };
      },
      WINDOW_CHANNELS.CLOSE,
    ),
  );

  // Get current zoom factor
  ipcMain.handle(
    WINDOW_CHANNELS.GET_ZOOM_FACTOR,
    createValidatedHandler(
      EmptySchema,
      async (event) => {
        return { success: true, data: event.sender.getZoomFactor() };
      },
      WINDOW_CHANNELS.GET_ZOOM_FACTOR,
    ),
  );

  // Set window theme
  ipcMain.handle(
    WINDOW_CHANNELS.SET_THEME,
    createValidatedHandler(
      WindowSetThemeSchema,
      async (event, validated) => {
        try {
          const window = getWindowForWebContents(event.sender);
          if (window) {
            nativeTheme.themeSource = validated.theme;
            const isDark = nativeTheme.shouldUseDarkColors;
            if (!isDockWindow(window) && !isDockAnnotationWindow(window)) {
              window.setBackgroundColor(getWindowBackgroundColor(isDark));
            }

            logger.info('Window theme updated', { theme: validated.theme, isDark });
          }
          return { success: true };
        } catch (error) {
          logger.error('Failed to set window theme', error as Error);
          return {
            success: false,
            error:
              error instanceof Error ? error.message : m.system_ipc_setWindowThemeFailed_error(),
          };
        }
      },
      WINDOW_CHANNELS.SET_THEME,
    ),
  );

  // Mirror the "Translucent window" preference onto every app window's native
  // blur. The preference is app-wide (shared renderer storage), so a change in
  // one window applies to all of them and to windows opened later.
  ipcMain.handle(
    WINDOW_CHANNELS.SET_TRANSLUCENCY,
    createValidatedHandler(
      WindowSetTranslucencySchema,
      async (_event, validated) => {
        setWindowTranslucencyEnabled(validated.enabled);
        const isDark = nativeTheme.shouldUseDarkColors;
        for (const window of BrowserWindow.getAllWindows()) {
          if (
            window.isDestroyed() ||
            isDockWindow(window) ||
            isDockAnnotationWindow(window) ||
            isDesktopOverlayWindow(window)
          )
            continue;
          applyWindowTranslucency(window, isDark, validated.enabled);
        }
        return { success: true };
      },
      WINDOW_CHANNELS.SET_TRANSLUCENCY,
    ),
  );

  ipcMain.handle(
    WINDOW_CHANNELS.SHOW_APPLICATION_MENU,
    createValidatedHandler(
      WindowShowApplicationMenuSchema,
      async (event, { offsetFromRight }) => {
        const window = getWindowForWebContents(event.sender);
        if (
          process.platform !== 'win32' ||
          !window ||
          !window.isFocused() ||
          !isFrameWindow(window) ||
          isTabWindow(window) ||
          !isShownRenderer(window, event.sender)
        )
          return;
        const x = window.getContentBounds().width - offsetFromRight;
        if (x < 0) return;
        Menu.getApplicationMenu()?.popup({ window, x, y: WINDOW_TITLEBAR_HEIGHT_PX });
      },
      WINDOW_CHANNELS.SHOW_APPLICATION_MENU,
    ),
  );

  // Mirror the "Auto-hide menu bar" preference onto every Linux app
  // window; Alt still reveals the bar and menu shortcuts keep working.
  ipcMain.handle(
    WINDOW_CHANNELS.SET_MENU_BAR_AUTO_HIDE,
    createValidatedHandler(
      WindowSetMenuBarAutoHideSchema,
      async (_event, validated) => {
        if (process.platform !== 'linux') return { success: true };
        await saveMenuBarAutoHidePref(validated.enabled);
        for (const window of BrowserWindow.getAllWindows()) {
          if (
            window.isDestroyed() ||
            isDockWindow(window) ||
            isDockAnnotationWindow(window) ||
            isDesktopOverlayWindow(window)
          )
            continue;
          applyMenuBarAutoHide(window, validated.enabled);
        }
        return { success: true };
      },
      WINDOW_CHANNELS.SET_MENU_BAR_AUTO_HIDE,
    ),
  );

  // Set window title
  ipcMain.handle(
    WINDOW_CHANNELS.SET_TITLE,
    createValidatedHandler(
      WindowSetTitleSchema,
      async (event, validated) => {
        try {
          const window = getWindowForWebContents(event.sender);
          if (window && isShownRenderer(window, event.sender)) {
            window.setTitle(decorateWindowTitle(validated.title));
          }
          return { success: true };
        } catch (error) {
          logger.error('Failed to set window title', error as Error);
          return {
            success: false,
            error:
              error instanceof Error ? error.message : m.system_ipc_setWindowTitleFailed_error(),
          };
        }
      },
      WINDOW_CHANNELS.SET_TITLE,
    ),
  );

  // Set whether window is in a workspace (for menu state)
  ipcMain.handle(
    WINDOW_CHANNELS.SET_IN_WORKSPACE,
    createValidatedHandler(
      WindowSetInWorkspaceSchema,
      async (event, validated) => {
        try {
          // A window with a machine rail hosts one renderer per machine; each
          // reports for itself, shown or not.
          const renderer = reportingRenderer(event.sender);
          if (renderer) {
            const { key } = renderer;
            windowWorkspaceState.set(key, validated.inWorkspace);
            if (validated.workspaceId) {
              windowWorkspaceIds.set(key, {
                workspaceId: validated.workspaceId,
                backendId: getBackendIdForWebContents(event.sender),
              });
              lastKnownWindowWorkspaceIds.set(key, validated.workspaceId);
            } else if (!validated.inWorkspace) {
              windowWorkspaceIds.delete(key);
            }
            logger.debug('Window workspace state updated', {
              windowId: renderer.window.id,
              machineView: key < 0,
              inWorkspace: validated.inWorkspace,
              workspaceId: validated.workspaceId,
            });
            // Emit event to trigger menu rebuild
            mainEvents.emit('window-workspace-state-changed');
          }
          return { success: true };
        } catch (error) {
          logger.error('Failed to set window workspace state', error as Error);
          return {
            success: false,
            error:
              error instanceof Error
                ? error.message
                : m.system_ipc_setWindowWorkspaceStateFailed_error(),
          };
        }
      },
      WINDOW_CHANNELS.SET_IN_WORKSPACE,
    ),
  );

  // Track which workspace tabs are open in this window (for Window menu)
  ipcMain.handle(
    WINDOW_CHANNELS.SET_OPEN_WORKSPACE_TABS,
    createValidatedHandler(
      WindowSetOpenWorkspaceTabsSchema,
      async (event, validated) => {
        const renderer = reportingRenderer(event.sender);
        if (renderer) {
          windowOpenWorkspaceTabs.set(renderer.key, {
            workspaceIds: validated.workspaceIds,
            backendId: getBackendIdForWebContents(event.sender),
          });
          mainEvents.emit('window-workspace-state-changed');
        }
        return { success: true };
      },
      WINDOW_CHANNELS.SET_OPEN_WORKSPACE_TABS,
    ),
  );

  // Which workspaces this window hosts in the background for agent browser
  // ops (confirms adoptions; drops deleted workspaces)
  ipcMain.handle(
    IPC_CHANNELS.BROWSER.BACKGROUND_HOSTED_WORKSPACES,
    createValidatedHandler(
      BrowserBackgroundHostedWorkspacesSchema,
      async (event, validated) => {
        const renderer = reportingRenderer(event.sender);
        if (renderer) {
          applyBackgroundHostingReport(
            renderer.key,
            getBackendIdForWebContents(event.sender),
            validated.workspaceIds,
          );
        }
        return { success: true };
      },
      IPC_CHANNELS.BROWSER.BACKGROUND_HOSTED_WORKSPACES,
    ),
  );

  // Set whether the focused panel in this window is a browser panel (for zoom routing)
  ipcMain.handle(
    WINDOW_CHANNELS.SET_BROWSER_FOCUSED,
    createValidatedHandler(
      WindowSetBrowserFocusedSchema,
      async (event, validated) => {
        const renderer = reportingRenderer(event.sender);
        if (renderer) {
          updateWindowBrowserFocusOwner(
            renderer.key,
            validated.browserFocused,
            validated.focusOwnerId,
          );
        }
        return { success: true };
      },
      WINDOW_CHANNELS.SET_BROWSER_FOCUSED,
    ),
  );

  /**
   * Create a new BrowserWindow with standard app configuration.
   * All new windows should use this to avoid config drift.
   * Keep in sync with createWindow / createWindowForSession in main/index.ts.
   *
   * The HUD pop-out (`/hud`) is a per-backend singleton bound to the opener's
   * backend: when a live HUD window for that backend already exists it is
   * restored/focused and returned instead of creating a second one (see
   * main/hud-window.ts). HUDs for different backends coexist.
   */
  async function createAppWindow(
    route: string | undefined,
    openerBackendId: string,
    suppressStartupSplash = false,
  ): Promise<BrowserWindow> {
    const { BrowserWindow } = await import('electron');
    const path = await import('path');
    const { forwardRendererConsoleToMainLog, stampWindowWithBackend } =
      await import('../../../main/window');
    const { HUD_ROUTE_PREFIX, findExistingHudWindow, focusHudWindow, registerHudWindow } =
      await import('../../../main/hud-window');

    const isHudRoute = typeof route === 'string' && route.startsWith(HUD_ROUTE_PREFIX);
    const isChiefRoute =
      route === `/workspace/${CHIEF_WORKSPACE_ID}` || (suppressStartupSplash && route === '/');
    if (isHudRoute) {
      const existing = findExistingHudWindow(openerBackendId);
      if (existing) {
        focusHudWindow(existing);
        logger.info('Reusing existing HUD window (per-backend singleton)', {
          windowId: existing.id,
          backendId: openerBackendId,
        });
        return existing;
      }
    }

    if (!isHudRoute) {
      // Every machine is a view inside a frame. The local-only chief route
      // stays on the local machine; any other route opens the opener's.
      const { openMachineFrame } = await import('../../../main/window');
      const target = new URL(route ?? '/', 'app://workspaces');
      if (suppressStartupSplash) target.searchParams.set('dockLaunch', '1');
      const { window: newWindow, contents } = await openMachineFrame({
        machineId: isChiefRoute ? LOCAL_CONNECTION_ID : openerBackendId,
        route: `${target.pathname}${target.search}`,
        show: !suppressStartupSplash,
      });
      if (!contents) {
        newWindow.destroy();
        throw new Error('The new window could not open its machine');
      }

      const directWorkspaceMatch = route?.match(/^\/workspace\/([^/]+)$/);
      const directWorkspaceId = suppressStartupSplash
        ? route === '/'
          ? CHIEF_WORKSPACE_ID
          : directWorkspaceMatch && decodeURIComponent(directWorkspaceMatch[1])
        : undefined;
      if (directWorkspaceId) {
        pendingDockLaunches.set(openerBackendId, {
          window: newWindow,
          target: pendingDockCreations.get(openerBackendId)?.target ?? {
            workspaceId: directWorkspaceId,
          },
        });
        newWindow.on('closed', () => {
          if (pendingDockLaunches.get(openerBackendId)?.window === newWindow) {
            pendingDockLaunches.delete(openerBackendId);
          }
        });
        contents.once('did-finish-load', () => {
          void (async () => {
            let renderedWorkspaceId = directWorkspaceId;
            try {
              await waitForWorkspaceSurface(contents, renderedWorkspaceId);
              let pending = pendingDockLaunches.get(openerBackendId);
              while (pending?.window === newWindow && !newWindow.isDestroyed()) {
                const target = pending.target;
                if (target.workspaceId !== renderedWorkspaceId) {
                  renderedWorkspaceId = target.workspaceId;
                  contents.send('notification:navigate', {
                    workspaceId: renderedWorkspaceId,
                  });
                  await waitForWorkspaceSurface(contents, renderedWorkspaceId);
                }
                pending = pendingDockLaunches.get(openerBackendId);
                // A newer agent in the same workspace also supersedes the old target.
                if (pending?.window !== newWindow) break;
                if (pending.target !== target) continue;
                contents.send('notification:navigate', {
                  ...notificationClickTarget(target.workspaceId, target.agentId),
                  ...(target.workspaceTarget ? { workspaceTarget: target.workspaceTarget } : {}),
                });
                break;
              }
            } catch (error) {
              logger.warn('Dock workspace launch did not finish rendering', { error });
            } finally {
              if (!newWindow.isDestroyed()) {
                newWindow.show();
                newWindow.focus();
              }
              if (pendingDockLaunches.get(openerBackendId)?.window === newWindow) {
                pendingDockLaunches.delete(openerBackendId);
              }
            }
          })();
        });
      }

      return newWindow;
    }

    const isDarkMode = nativeTheme.shouldUseDarkColors;
    const iconPath = resolveAppIconPath({
      isPackaged: app.isPackaged,
      nodeEnv: process.env.NODE_ENV,
      platform: process.platform,
    });
    const newWindow = new BrowserWindow({
      width: 1920,
      height: 1080,
      minWidth: 800,
      minHeight: 600,
      show: false, // Don't show until ready to prevent white flash
      webPreferences: {
        preload: path.join(__dirname, '../../../preload-build/preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: true,
      },
      ...getWindowTitleBarOptions(),
      title: 'Intent',
      ...getWindowAppearanceOptions(isDarkMode),
      ...(iconPath && { icon: iconPath }),
    });
    registerWindowTitleListener(newWindow);
    // The HUD is not a frame: its own page renders the opener's backend.
    stampWindowWithBackend(newWindow, openerBackendId);
    forwardRendererConsoleToMainLog(newWindow);

    // Register AFTER stamping (the registry keys off the backend stamp) and
    // BEFORE loadURL so a concurrent HUD-open request reuses this window even
    // while its URL is still about:blank (mid-navigation race).
    registerHudWindow(newWindow);

    if (!suppressStartupSplash) {
      newWindow.once('ready-to-show', () => {
        newWindow.show();
      });
    }

    // Load the app with the specified route
    const isDev = process.env.NODE_ENV === 'development';

    if (isDev) {
      const devPort = process.env.DEV_PORT || '5190';
      const baseUrl = `http://127.0.0.1:${devPort}`;
      const url = new URL(route ? `${baseUrl}${route}` : baseUrl);
      if (suppressStartupSplash) url.searchParams.set('dockLaunch', '1');
      await newWindow.loadURL(url.toString()).catch((error: unknown) => {
        newWindow.destroy();
        throw error;
      });
    } else {
      // In production, use the custom app:// protocol (same as main window)
      // The protocol handler in main/index.ts serves files from dist/renderer
      // and handles client-side routing for SvelteKit
      const url = new URL(route ? `app://workspaces${route}` : 'app://workspaces/');
      if (suppressStartupSplash) url.searchParams.set('dockLaunch', '1');
      await newWindow.loadURL(url.toString()).catch((error: unknown) => {
        newWindow.destroy();
        throw error;
      });
    }

    return newWindow;
  }

  /** `backendId`'s view in a frame that shows that machine, or null. */
  function shownViewForBackend(
    existing: BrowserWindow,
    backendId: string,
  ): Electron.WebContents | null {
    if (!isFrame(existing) || shownMachine(existing) !== backendId) return null;
    const contents = rendererFor(existing, backendId);
    return contents && !contents.isDestroyed() ? contents : null;
  }

  function isNormalWindowForBackend(existing: BrowserWindow, backendId: string): boolean {
    return shownViewForBackend(existing, backendId) !== null;
  }

  function isReadyNormalWindowForBackend(existing: BrowserWindow, backendId: string): boolean {
    const contents = shownViewForBackend(existing, backendId);
    return !!contents && contents.getURL() !== '' && !contents.isLoadingMainFrame();
  }

  /**
   * Bring up a frame for the dock's "open workspace" and route the workspace
   * to `backendId`'s own view there. A frame showing the machine with the
   * workspace open wins, then any ready frame showing the machine (focused
   * first). Otherwise a frame that holds the machine without showing it is
   * picked as Settings → Devices "Open" picks it (`frameToShow`: focused, then
   * most recently focused), the machine is selected there and the workspace
   * follows once its view is ready. Null when no frame holds the machine.
   */
  function focusExistingWorkspaceWindow(
    workspaceId: string,
    backendId: string,
    agentId?: string,
    workspaceTarget?: DockNavigationTarget['workspaceTarget'],
  ): BrowserWindow | null {
    const payload = {
      workspaceId,
      ...(agentId ? { agentId } : {}),
      ...(workspaceTarget ? { workspaceTarget } : {}),
    };
    let existing: BrowserWindow | null = null;
    for (const windowId of getWindowIdsForWorkspace(workspaceId, backendId)) {
      const candidate = BrowserWindow.fromId(windowId);
      if (candidate && isNormalWindowForBackend(candidate, backendId)) {
        existing = candidate;
        break;
      }
    }

    if (!existing) {
      const focused = BrowserWindow.getFocusedWindow();
      const candidates = focused
        ? [focused, ...BrowserWindow.getAllWindows().filter((window) => window !== focused)]
        : BrowserWindow.getAllWindows();
      existing =
        candidates.find((candidate) => isReadyNormalWindowForBackend(candidate, backendId)) ?? null;
    }

    if (existing) {
      bringToFront(existing);
      shownViewForBackend(existing, backendId)?.send('notification:navigate', payload);
      return existing;
    }

    const holder = frameToShow(backendId);
    const selected = holder ? selectFrameMachine(holder, backendId) : null;
    if (!holder || !selected) return null;
    bringToFront(holder);
    const { contents } = selected;
    void selected.ready.then((ready) => {
      if (ready && !contents.isDestroyed()) contents.send('notification:navigate', payload);
    });
    return holder;
  }

  function bringToFront(window: BrowserWindow): void {
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  }

  // Create new window
  ipcMain.handle(
    WINDOW_CHANNELS.CREATE,
    createValidatedHandler(
      WindowCreateSchema,
      async (event, validated) => {
        try {
          const newWindow = await createAppWindow(
            validated.route,
            getBackendIdForIpcSender(event.sender),
          );
          logger.info('New window created', { route: validated.route });
          return { success: true, windowId: newWindow.id };
        } catch (error) {
          logger.error('Failed to create window', error as Error);
          return {
            success: false,
            error: error instanceof Error ? error.message : m.system_ipc_createWindowFailed_error(),
          };
        }
      },
      WINDOW_CHANNELS.CREATE,
    ),
  );

  // Open new window with specific route
  ipcMain.handle(
    WINDOW_CHANNELS.OPEN_NEW,
    createValidatedHandler(
      WindowOpenNewSchema,
      async (event, validated) => {
        const openWindow = async (): Promise<WindowOpenResult> => {
          let openerBackendId: string | undefined;
          try {
            openerBackendId =
              validated.route === `/workspace/${CHIEF_WORKSPACE_ID}` ||
              (validated.reuseExistingWorkspace && validated.route === '/')
                ? LOCAL_CONNECTION_ID
                : getBackendIdForIpcSender(event.sender);
            const workspaceMatch = validated.route?.match(/^\/workspace\/([^/]+)$/);
            if (validated.reuseExistingWorkspace && (workspaceMatch || validated.route === '/')) {
              const workspaceId =
                validated.route === '/'
                  ? CHIEF_WORKSPACE_ID
                  : decodeURIComponent(workspaceMatch![1]);
              const target = {
                workspaceId,
                ...(validated.agentId ? { agentId: validated.agentId } : {}),
                ...(validated.workspaceTarget
                  ? { workspaceTarget: validated.workspaceTarget }
                  : {}),
              };
              const pending = pendingDockLaunches.get(openerBackendId);
              if (pending && !pending.window.isDestroyed()) {
                pending.target = target;
                return { success: true, windowId: pending.window.id, reused: true };
              }
              pendingDockLaunches.delete(openerBackendId);
              const creating = pendingDockCreations.get(openerBackendId);
              if (creating) {
                creating.target = target;
                const window = await creating.result;
                return { success: true, windowId: window.id, reused: true };
              }
              const existing = focusExistingWorkspaceWindow(
                workspaceId,
                openerBackendId,
                validated.agentId,
                validated.workspaceTarget,
              );
              if (existing) return { success: true, windowId: existing.id, reused: true };
              const creation = {
                result: createAppWindow(validated.route, openerBackendId, true),
                target,
              };
              pendingDockCreations.set(openerBackendId, creation);
              try {
                const window = await creation.result;
                return { success: true, windowId: window.id };
              } finally {
                if (pendingDockCreations.get(openerBackendId) === creation)
                  pendingDockCreations.delete(openerBackendId);
              }
            }
            const newWindow = await createAppWindow(validated.route, openerBackendId);
            return { success: true, windowId: newWindow.id };
          } catch (error) {
            logger.error('Failed to open new window', error as Error, {
              reason: error instanceof Error ? error.message : String(error),
              route: validated.route,
              workspaceTarget: validated.workspaceTarget?.type ?? null,
              reuseExistingWorkspace: validated.reuseExistingWorkspace === true,
              backendId: openerBackendId ?? null,
            });
            return {
              success: false,
              error:
                error instanceof Error ? error.message : m.system_ipc_openNewWindowFailed_error(),
            };
          }
        };

        if (!validated.requestId) return openWindow();

        const now = Date.now();
        for (const [requestId, entry] of handledWindowOpenRequests) {
          if (
            entry.settledAt !== undefined &&
            entry.settledAt + WINDOW_OPEN_REQUEST_RETENTION_MS <= now
          ) {
            handledWindowOpenRequests.delete(requestId);
          }
        }

        const existing = handledWindowOpenRequests.get(validated.requestId);
        if (existing) return existing.result;

        while (handledWindowOpenRequests.size >= MAX_TRACKED_WINDOW_OPEN_REQUESTS) {
          let oldestRequestId: string | undefined;
          let oldestSettledAt = Number.POSITIVE_INFINITY;
          for (const [requestId, entry] of handledWindowOpenRequests) {
            if (entry.settledAt !== undefined && entry.settledAt < oldestSettledAt) {
              oldestRequestId = requestId;
              oldestSettledAt = entry.settledAt;
            }
          }
          if (!oldestRequestId) {
            return { success: false, error: m.system_ipc_openNewWindowFailed_error() };
          }
          handledWindowOpenRequests.delete(oldestRequestId);
        }

        const result = openWindow();
        const entry: WindowOpenRequestEntry = { result };
        handledWindowOpenRequests.set(validated.requestId, entry);
        void result.then(
          () => {
            entry.settledAt = Date.now();
          },
          () => {
            entry.settledAt = Date.now();
          },
        );
        return result;
      },
      WINDOW_CHANNELS.OPEN_NEW,
    ),
  );

  // Set the calling window's native full-screen state (HUD full-screen toggle)
  ipcMain.handle(
    WINDOW_CHANNELS.SET_FULL_SCREEN,
    createValidatedHandler(
      WindowSetFullScreenSchema,
      async (event, validated) => {
        const window = BrowserWindow.fromWebContents(event.sender);
        if (!window) {
          return { success: false, fullScreen: false };
        }
        window.setFullScreen(validated.fullScreen);
        return { success: true, fullScreen: window.isFullScreen() };
      },
      WINDOW_CHANNELS.SET_FULL_SCREEN,
    ),
  );

  // Get the calling window's native full-screen state
  ipcMain.handle(
    WINDOW_CHANNELS.GET_FULL_SCREEN,
    createValidatedHandler(
      EmptySchema,
      async (event) => {
        const window = BrowserWindow.fromWebContents(event.sender);
        return { success: true, fullScreen: window ? window.isFullScreen() : false };
      },
      WINDOW_CHANNELS.GET_FULL_SCREEN,
    ),
  );

  registerDockPlacementHandlers();

  // Focus the next open app window in list order, wrapping around. Destroyed,
  // hidden, and HUD pop-out windows (URL-detected or tracked pre-navigation)
  // are excluded from the cycle. Minimized windows are included — macOS
  // reports them as not visible while Windows/Linux keep them visible, so the
  // isMinimized() check makes the cycle platform-consistent — and restored
  // before focusing. Returns whether a window was focused plus the cycleable
  // window count so the renderer can show a hint when there is nothing to
  // cycle to.
  ipcMain.handle(
    WINDOW_CHANNELS.CYCLE_FOCUS,
    createValidatedHandler(
      EmptySchema,
      async (event) => {
        const windows = BrowserWindow.getAllWindows().filter(
          (w) =>
            !w.isDestroyed() &&
            (w.isVisible() || w.isMinimized()) &&
            !isDockWindow(w) &&
            !isDockAnnotationWindow(w) &&
            !isHudWindow(w) &&
            !isTrackedHudWindow(w),
        );
        if (windows.length < 2) {
          return { cycled: false, windowCount: windows.length };
        }
        const senderWindow = getWindowForWebContents(event.sender);
        const senderIndex = senderWindow ? windows.indexOf(senderWindow) : -1;
        const next = windows[(senderIndex + 1) % windows.length];
        if (next.isMinimized()) next.restore();
        next.focus();
        return { cycled: true, windowCount: windows.length };
      },
      WINDOW_CHANNELS.CYCLE_FOCUS,
    ),
  );

  // Dialog message box
  ipcMain.handle(
    DIALOG_CHANNELS.MESSAGE,
    createValidatedHandler(
      DialogMessageSchema,
      async (event, validated) => {
        const window = BrowserWindow.getFocusedWindow();
        const targetWindow = window || BrowserWindow.fromWebContents(event.sender);

        const options: Electron.MessageBoxOptions = {
          message: validated.message,
          title: validated.title,
          type: validated.type || 'info',
          buttons: validated.buttons || ['OK'],
        };

        const result = await dialog.showMessageBox(targetWindow as any, options);
        // Return the button index (0 = first button, 1 = second button, etc.)
        return result.response;
      },
      DIALOG_CHANNELS.MESSAGE,
    ),
  );

  // Native directory/file picker
  ipcMain.handle(
    DIALOG_CHANNELS.OPEN,
    createValidatedHandler(
      DialogOpenSchema,
      async (event, validated) => {
        const focusedWindow = BrowserWindow.getFocusedWindow();
        const targetWindow = focusedWindow || BrowserWindow.fromWebContents(event.sender);
        // File mode passes `noResolveAliases` so a picked symlink (e.g.
        // ~/.local/bin/claude) is stored as-is instead of its versioned
        // target, which goes stale on the next update (monorepo#4352).
        const options: Electron.OpenDialogOptions = {
          title: validated.title,
          defaultPath: validated.defaultPath,
          properties:
            validated.mode === 'file'
              ? ['openFile', 'noResolveAliases']
              : ['openDirectory', 'createDirectory'],
        };
        const result = await showOpenDialog(targetWindow, options);
        return result.canceled ? null : result.filePaths;
      },
      DIALOG_CHANNELS.OPEN,
    ),
  );

  // Shell operations
  ipcMain.handle(
    SHELL_CHANNELS.OPEN_EXTERNAL,
    createValidatedHandler(
      ShellOpenExternalSchema,
      async (_event, validated) => {
        try {
          await openExternal(validated.url);
          return { success: true };
        } catch (error) {
          return {
            success: false,
            error: error instanceof Error ? error.message : m.system_ipc_openUrlFailed_error(),
          };
        }
      },
      SHELL_CHANNELS.OPEN_EXTERNAL,
    ),
  );

  // Clipboard writes must go through Electron's main-process clipboard API.
  // navigator.clipboard can fail when focus is inside an Electron webview.
  ipcMain.handle(
    SYSTEM_CHANNELS.WRITE_CLIPBOARD,
    createValidatedHandler(
      SystemWriteClipboardSchema,
      async (_event, validated) => {
        try {
          await clipboard.writeText(validated.text);
          return { success: true };
        } catch (error) {
          logger.error('Failed to write clipboard', { error });
          return {
            success: false,
            error:
              error instanceof Error ? error.message : m.system_ipc_writeClipboardFailed_error(),
          };
        }
      },
      SYSTEM_CHANNELS.WRITE_CLIPBOARD,
    ),
  );

  // Shell open path handler. Intent OS has no default apps to open a path
  // with, so it refuses instead of starting a launcher that does nothing.
  ipcMain.handle(
    SHELL_CHANNELS.OPEN_PATH,
    createValidatedHandler(
      ShellShowItemInFolderSchema,
      async (_event, validated) => {
        if (isIntentOs()) return { success: false, error: m.system_ipc_openPathFailed_error() };
        try {
          await shell.openPath(validated.path);
          return { success: true };
        } catch (error) {
          return {
            success: false,
            error: error instanceof Error ? error.message : m.system_ipc_openPathFailed_error(),
          };
        }
      },
      SHELL_CHANNELS.OPEN_PATH,
    ),
  );

  // VS Code diff view
  ipcMain.handle(
    VSCODE_CHANNELS.OPEN_DIFF,
    createValidatedHandler(
      VscodeOpenDiffSchema,
      async (_event, validated) => {
        try {
          await withDiffTempFiles(
            {
              oldContent: validated.oldContent,
              newContent: validated.newContent,
              oldDisplayLabel: validated.oldFileName,
              newDisplayLabel: validated.newFileName,
            },
            async (tempFiles) => {
              // LOCAL-GUI: launches the user's VSCode on the client host to view a
              // diff of two temp files; not workspace execution.
              const { spawn } = require('child_process');
              const codeCommand = (await findVSCodeAsync()) || 'code';
              const useShell = codeCommand === 'code';
              const child = spawn(
                codeCommand,
                [
                  '-n',
                  '--skip-add-to-recently-opened',
                  '-d',
                  tempFiles.oldFile.path,
                  tempFiles.newFile.path,
                ],
                {
                  detached: true,
                  stdio: 'ignore',
                  shell: useShell,
                  windowsHide: true,
                },
              );

              const spawnResult = await new Promise<boolean>((resolve) => {
                let resolved = false;

                child.on('error', (error: any) => {
                  if (!resolved) {
                    resolved = true;
                    logger.error('Failed to spawn code command for diff:', error as Error, {
                      error,
                    });
                    resolve(false);
                  }
                });

                setTimeout(() => {
                  if (!resolved) {
                    resolved = true;
                    resolve(true);
                  }
                }, 100);
              });

              if (!spawnResult) throw new Error('code command not found');
              child.unref();
            },
            {
              cleanupDelayMs: 5000,
              onCleanupError: (error) =>
                logger.warn('Failed to clean up temp diff directory', error as Error),
            },
          );

          return { success: true };
        } catch (error) {
          return {
            success: false,
            error: m.system_ipc_openDiffVscodeFailed_error({ error: String(error) }),
          };
        }
      },
      VSCODE_CHANNELS.OPEN_DIFF,
    ),
  );

  // Settings (`settings:get/set/update/getAll`) — the main-side
  // electron-store facade is retired (PROTOCOL.md §5.12). The
  // renderer-side mock-IPC bridge (`settings-legacy-bridge-seeder.ts`)
  // routes every legacy `settings:*` call to the daemon settings catalog
  // (or to namespaced localStorage for the FE-only keys); no main-side
  // handler is needed in the daemon-backed build. The `SETTINGS_CHANNELS`
  // constants remain exported for the bridge seeder + its tests.

  // Run interactive OAuth for a daemon-saved hosted MCP server. The OAuth
  // target URL is resolved from the daemon's server record by `serverId`
  // (PROTOCOL §5.22 `mcp.servers.list`); the renderer-supplied `url` is
  // advisory and rejected when it disagrees with the daemon record.
  ipcMain.handle(
    USER_MCP_CHANNELS.AUTHENTICATE,
    createValidatedHandler(
      UserMcpAuthenticateSchema,
      async (_event, validated) => {
        const { servers } = await getBackendClient().request<{
          servers?: Array<{ id?: string; url?: string }>;
        }>('mcp.servers.list');
        const record = servers?.find((server) => server.id === validated.serverId);
        if (!record) {
          return {
            success: false,
            error: {
              code: 'MCP_SERVER_NOT_FOUND',
              message: m.system_ipc_mcpAuthServerNotFound_error(),
            },
          };
        }
        if (typeof record.url !== 'string' || !record.url) {
          return {
            success: false,
            error: {
              code: 'MCP_SERVER_URL_MISSING',
              message: m.system_ipc_mcpAuthServerUrlMissing_error(),
            },
          };
        }
        if (validated.url !== undefined && validated.url !== record.url) {
          logger.warn('MCP OAuth URL from renderer disagrees with daemon record', {
            serverId: validated.serverId,
          });
          return {
            success: false,
            error: {
              code: 'MCP_SERVER_URL_MISMATCH',
              message: m.system_ipc_mcpAuthServerUrlMismatch_error(),
            },
          };
        }
        const { initiateMcpOAuth } = await import('../../mcp/main/mcp-oauth');
        const result = await initiateMcpOAuth(validated.serverId, record.url);
        return { success: true, data: result };
      },
      USER_MCP_CHANNELS.AUTHENTICATE,
    ),
  );

  // Check MCP server auth requirements
  ipcMain.handle(
    USER_MCP_CHANNELS.CHECK_AUTH,
    createValidatedHandler(
      UserMcpCheckAuthSchema,
      async (_event, validated) => {
        try {
          const { checkMcpAuthRequirement } = await import('../../mcp/main/mcp-auth-providers');
          const result = await checkMcpAuthRequirement(validated.url, validated.name);
          return { success: true, data: result };
        } catch (error) {
          logger.error('Error checking MCP auth requirement:', error);
          return { success: false, error: String(error) };
        }
      },
      USER_MCP_CHANNELS.CHECK_AUTH,
    ),
  );

  // Test connection to HTTP/SSE MCP server
  ipcMain.handle(
    USER_MCP_CHANNELS.TEST_CONNECTION,
    createValidatedHandler(
      UserMcpTestConnectionSchema,
      async (_event, validated) => {
        try {
          const { testMcpConnection } = await import('../../mcp/main/mcp-connection-test');
          const result = await testMcpConnection(validated.url, validated.headers, validated.name);
          return { success: true, data: result };
        } catch (error) {
          logger.error('Error testing MCP connection:', error);
          return { success: false, error: String(error) };
        }
      },
      USER_MCP_CHANNELS.TEST_CONNECTION,
    ),
  );

  // Get home directory
  ipcMain.handle(
    SYSTEM_CHANNELS.HOME_DIRECTORY,
    createValidatedHandler(
      EmptySchema,
      async () => {
        const os = require('os');
        return { success: true, data: os.homedir() };
      },
      SYSTEM_CHANNELS.HOME_DIRECTORY,
    ),
  );

  // Legacy: Get home directory (for backward compatibility)
  ipcMain.handle(
    LEGACY_CHANNELS.GET_HOME_DIRECTORY,
    createValidatedHandler(
      EmptySchema,
      async () => {
        const os = require('os');
        return os.homedir();
      },
      LEGACY_CHANNELS.GET_HOME_DIRECTORY,
    ),
  );

  // Deep links
  ipcMain.handle(
    DEEP_LINK_CHANNELS.HANDLE,
    createValidatedHandler(
      DeepLinkHandleSchema,
      async (_event, validated) => {
        // Parse and return URL components
        // Future: Integrate with DeepLinkHandler service for routing
        try {
          const parsed = new URL(validated.url);
          return {
            success: true,
            data: {
              protocol: parsed.protocol,
              hostname: parsed.hostname,
              pathname: parsed.pathname,
              search: parsed.search,
              hash: parsed.hash,
            },
          };
        } catch {
          return {
            success: false,
            error: m.system_ipc_invalidDeepLink_error(),
          };
        }
      },
      DEEP_LINK_CHANNELS.HANDLE,
    ),
  );

  // Execute command (with security warning) — delegated to the daemon
  // (`host.exec`, PROTOCOL.md §5.14). The wire schema is a shell-form command
  // string, so we wrap it via the host shell (`sh -c` on POSIX / `cmd /c` on
  // Windows) and let the daemon run it on the workspace host. `cwd` is
  // forwarded together with the caller's `workspaceId` so the daemon's
  // within-workspace containment guard (§5.14) can run — cwd-only payloads
  // are rejected by SystemExecuteCommandSchema's cwd⇒workspaceId refinement
  // before this handler runs (monorepo#578), mirroring `host.exec`'s -32602.
  ipcMain.handle(
    SYSTEM_CHANNELS.EXECUTE_COMMAND,
    createValidatedHandler(
      SystemExecuteCommandSchema,
      async (event, validated) => {
        try {
          const { command, cwd, workspaceId } = validated;

          // SECURITY WARNING: This executes arbitrary commands
          // This should only be used for trusted, internal operations
          logger.warn('Executing command - ensure input is trusted', {
            commandLength: command.length,
            hasCwd: typeof cwd === 'string' && cwd.length > 0,
          });

          const [shellCmd, shellFlag] =
            process.platform === 'win32' ? ['cmd.exe', '/c'] : ['/bin/sh', '-c'];
          const result = await hostExec(shellCmd, {
            args: [shellFlag, command],
            cwd,
            workspaceId,
            timeoutMs: 30_000,
            backendId: getBackendIdForIpcSender(event.sender),
          });

          if (result.exitCode === 0) {
            return {
              success: true,
              data: {
                stdout: result.stdout,
                stderr: result.stderr,
                code: 0,
              },
            };
          }
          return {
            success: false,
            error: m.system_ipc_commandExecutionFailed_error(), // Don't expose full error message
            data: {
              stdout: result.stdout,
              stderr: result.stderr,
              code: result.exitCode,
            },
          };
        } catch (error) {
          logger.error('Command execution failed', {
            commandLength: validated.command.length,
            hasCwd: typeof validated.cwd === 'string' && validated.cwd.length > 0,
            errorType: error instanceof Error ? error.name : typeof error,
          });
          return {
            success: false,
            error: m.system_ipc_commandExecutionFailed_error(), // Don't expose full error message
            data: {
              stdout: '',
              stderr: '',
              code: 1,
            },
          };
        }
      },
      SYSTEM_CHANNELS.EXECUTE_COMMAND,
    ),
  );

  // Execute command with streaming — delegated to the daemon
  // (`host.execStream`, PROTOCOL.md §5.14). The wire schema is a shell-form
  // command string, so we wrap it via the host shell (`sh -c` on POSIX /
  // `cmd /c` on Windows) and stream stdout/stderr/close back to the renderer
  // over the existing `auggie:stream:${sessionId}` channel.
  ipcMain.handle(
    SYSTEM_CHANNELS.EXECUTE_COMMAND_STREAMING,
    createValidatedHandler(
      SystemExecuteCommandStreamingSchema,
      async (event, validated) => {
        try {
          const { sessionId, command, cwd, workspaceId, stdin } = validated;
          const [shellCmd, shellFlag] =
            process.platform === 'win32' ? ['cmd.exe', '/c'] : ['/bin/sh', '-c'];

          const handle = await hostExecStream(shellCmd, {
            backendId: getBackendIdForIpcSender(event.sender),
            args: [shellFlag, command],
            cwd,
            workspaceId,
            stdin,
            onStdout: (chunk) => {
              event.sender.send(`auggie:stream:${sessionId}`, {
                sessionId,
                type: 'stdout',
                data: chunk.toString('utf8'),
              });
            },
            onStderr: (chunk) => {
              event.sender.send(`auggie:stream:${sessionId}`, {
                sessionId,
                type: 'stderr',
                data: chunk.toString('utf8'),
              });
            },
          });

          // Fire-and-forget: emit terminal `close` frame on exit, and surface
          // wire/transport failures as a `stderr` frame (matches the previous
          // spawn `error` handler shape).
          handle.done
            .then((result) => {
              event.sender.send(`auggie:stream:${sessionId}`, {
                sessionId,
                type: 'close',
                code: typeof result.exitCode === 'number' ? result.exitCode : null,
              });
            })
            .catch((err: Error) => {
              event.sender.send(`auggie:stream:${sessionId}`, {
                sessionId,
                type: 'stderr',
                data: err.message,
              });
              event.sender.send(`auggie:stream:${sessionId}`, {
                sessionId,
                type: 'close',
                code: null,
              });
            });

          return { success: true };
        } catch (error) {
          return {
            success: false,
            error: (error as Error).message,
          };
        }
      },
      SYSTEM_CHANNELS.EXECUTE_COMMAND_STREAMING,
    ),
  );

  // List available system fonts using font-list module
  ipcMain.handle(
    SYSTEM_CHANNELS.LIST_FONTS,
    createValidatedHandler(
      EmptySchema,
      async () => {
        try {
          const fontListModule = await import('font-list');
          // Handle CommonJS module - getFonts may be on default or directly on the module
          const getFonts =
            typeof fontListModule.getFonts === 'function'
              ? fontListModule.getFonts
              : (fontListModule.default?.getFonts ?? fontListModule.default);
          if (typeof getFonts !== 'function') {
            throw new Error('font-list module does not export getFonts function');
          }
          const allFonts = await getFonts();

          // Clean up font names (font-list returns them with quotes), remove duplicates,
          // and keep the response order deterministic without filtering installed families.
          const cleanedFonts = Array.from(
            new Set(allFonts.map((font: string) => font.trim().replace(/^["']|["']$/g, ''))),
          ).sort((a: string, b: string) => a.localeCompare(b));

          return { success: true, data: cleanedFonts };
        } catch (error) {
          logger.error('Failed to list fonts', { error });
          return { success: false, error: m.system_ipc_enumerateFontsFailed_error() };
        }
      },
      SYSTEM_CHANNELS.LIST_FONTS,
    ),
  );

  // Note: File operations (file:read, file:write, etc.) are handled in file.ipc.ts
}
