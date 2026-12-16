/**
 * IPC for main-owned browser views (BrowserViewService, Labs: off by default).
 *
 * Only an app renderer bound to a machine may call these, and only for its own
 * window and machine: a page is created in the sender's window, and later calls
 * must come from the renderer of the window and machine that own the page.
 */

import { BaseWindow, ipcMain, WebContentsView, type IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import { createValidatedHandler } from '../../../main/ipc-validation-middleware';
import { deleteLocalPref, getLocalPref, setLocalPref } from '../../../main/local-prefs';
import { intentOsBooleanDefault, isIntentOs } from '../../../shared/intent-os';
import { getWindowMachineInsetPx } from '../../../main/machine-rail-state';
import { mainEvents } from '../../../main/main-events';
import {
  notifyMainOwnedBrowserPageMoved,
  setMainOwnedBrowserPageOwners,
} from '../../../main/browser-panel-pages';
import { rendererFor, shownMachine } from '../../../main/frames';
import {
  buildBrowserViewWebPreferences,
  isBrowserGuestNavigationAllowed,
  secureMainOwnedBrowserContents,
} from '../../../main/webview-security';
import { getStrictBackendBindingForWebContents } from '../../../main/window-backend';
import { IPC_CHANNELS } from '../../../shared/ipc-registry';
import { Logger } from '../../../shared/logger';
import { BrowserViewService } from './browser-view-service';
import { embeddedBrowserCdp } from './embedded-browser-cdp-service';

const logger = new Logger('BrowserViewIPC');
const CHANNELS = IPC_CHANNELS.BROWSER_VIEW;

const TabIdSchema = z.string().min(1).max(256);
const RectSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().min(0),
  height: z.number().finite().min(0),
});

const CommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('navigate'), url: z.string().min(1).max(32_768) }),
  z.object({ type: z.literal('back') }),
  z.object({ type: z.literal('forward') }),
  z.object({ type: z.literal('reload'), ignoreCache: z.boolean().optional() }),
  z.object({ type: z.literal('stop') }),
  z.object({ type: z.literal('set-zoom'), factor: z.number().finite().positive() }),
  z.object({
    type: z.literal('find'),
    text: z.string().max(1_000),
    forward: z.boolean().optional(),
    findNext: z.boolean().optional(),
    matchCase: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('stop-find'),
    action: z.enum(['clearSelection', 'keepSelection', 'activateSelection']),
  }),
  z.object({ type: z.literal('open-devtools') }),
  z.object({ type: z.literal('toggle-devtools') }),
  z.object({ type: z.literal('focus') }),
  z.object({ type: z.literal('set-audio-muted'), muted: z.boolean() }),
  z.object({ type: z.literal('execute-javascript'), code: z.string().min(1).max(262_144) }),
  z.object({ type: z.literal('capture'), rect: RectSchema.optional() }),
]);

const BrowserViewSchemas = {
  setLab: z.object({ enabled: z.boolean() }),
  create: z.object({
    tabId: TabIdSchema,
    workspaceId: z.string().min(1).max(256),
    url: z.string().min(1).max(32_768),
    pinned: z.boolean().optional(),
    keepAlive: z.boolean().optional(),
  }),
  tab: z.object({ tabId: TabIdSchema }),
  workspace: z.object({ workspaceId: z.string().min(1).max(256) }),
  placement: z.object({ tabId: TabIdSchema, rect: RectSchema.nullable(), visible: z.boolean() }),
  command: z.object({ tabId: TabIdSchema, command: CommandSchema }),
};

let labEnabled = false;
/**
 * The setting as it was when the app started. The renderer picks the
 * `<webview>` or main-owned path once per run, so a change applies after a
 * restart and pages are only created while the run's value is on.
 */
let labActive = false;
let service: BrowserViewService | null = null;
/** The Labs setting read at start (resolved once it is known). */
let labReady: Promise<void> = Promise.resolve();

/** The sender's window and machine; throws for anything but a bound app renderer's main frame. */
function senderBinding(event: IpcMainInvokeEvent) {
  const binding = getStrictBackendBindingForWebContents(event.sender);
  if (!binding || event.senderFrame !== event.sender.mainFrame) {
    throw new Error('Browser views need a bound app renderer');
  }
  return binding;
}

/** Throws unless the sender is the renderer of the window and machine that own the page. */
function requireOwner(event: IpcMainInvokeEvent, views: BrowserViewService, tabId: string): void {
  const binding = senderBinding(event);
  const key = views.keyOf(tabId);
  if (!key) throw new Error('This browser tab is closed');
  if (key.backendId !== binding.backendId || views.windowOf(tabId) !== binding.window) {
    throw new Error('This browser tab belongs to another window');
  }
}

function requireService(): BrowserViewService {
  if (!service) throw new Error('Browser views are not ready');
  return service;
}

/**
 * The saved Labs value. On Intent OS an off saved before it became the
 * default there is dropped once, so the default applies; a later off sticks.
 */
async function loadSavedBrowserViewLab(): Promise<unknown> {
  const saved = await getLocalPref<unknown>('browserViewsInMainEnabled');
  if (!isIntentOs() || (await getLocalPref<unknown>('browserViewsInMainIntentOsReset')) === true) {
    return saved;
  }
  await setLocalPref('browserViewsInMainIntentOsReset', true);
  if (saved !== false) return saved;
  await deleteLocalPref('browserViewsInMainEnabled');
  return undefined;
}

/**
 * Read the saved Labs setting. Unsaved, it is off, except on Intent OS (tab
 * windows need it); a saved value wins, so turning it off in Labs sticks. A
 * read failure keeps it off.
 */
async function loadBrowserViewLab(): Promise<void> {
  try {
    labEnabled = intentOsBooleanDefault(await loadSavedBrowserViewLab(), false, true);
  } catch {
    labEnabled = false;
  }
  labActive = labEnabled;
}

/**
 * Start the service, connect it to the CDP registry, and register its IPC.
 * The Labs setting gates only creating new pages; it is off until read.
 */
export function registerBrowserViewHandlers(): void {
  const labLoaded = loadBrowserViewLab();
  labReady = labLoaded;

  const views = new BrowserViewService({
    createView: (webPreferences) => new WebContentsView({ webPreferences }),
    createParkingWindow: ({ width, height }) =>
      new BaseWindow({
        width,
        height,
        show: false,
        focusable: false,
        skipTaskbar: true,
        useContentSize: true,
        enableLargerThanScreen: true,
        frame: false,
        hasShadow: false,
        hiddenInMissionControl: true,
      }),
    webPreferences: buildBrowserViewWebPreferences,
    secureContents: secureMainOwnedBrowserContents,
    isNavigationAllowed: isBrowserGuestNavigationAllowed,
    machineViewFor: rendererFor,
    shownMachine,
    machineInsetPx: getWindowMachineInsetPx,
    cdp: embeddedBrowserCdp,
    send: (target, message) => target.send(CHANNELS.EVENT, message),
    onPageMoved: notifyMainOwnedBrowserPageMoved,
  });
  service = views;
  embeddedBrowserCdp.setMainOwnedBrowserViews(views);
  // Passkeys in main-owned pages: the guest IPC guard reads page owners here.
  setMainOwnedBrowserPageOwners(views);
  mainEvents.on('machine-rail-shown-changed', (window) => {
    views.handleShownMachineChanged(window);
  });
  mainEvents.on('frame-layout-changed', (window) => {
    views.handleShownMachineChanged(window);
  });

  ipcMain.handle(
    CHANNELS.GET_LAB,
    createValidatedHandler(
      z.unknown(),
      async () => {
        await labLoaded;
        return { enabled: labEnabled, active: labActive };
      },
      CHANNELS.GET_LAB,
    ),
  );
  ipcMain.handle(
    CHANNELS.SET_LAB,
    createValidatedHandler(
      BrowserViewSchemas.setLab,
      async (event, request) => {
        senderBinding(event);
        await labLoaded;
        await setLocalPref('browserViewsInMainEnabled', request.enabled);
        labEnabled = request.enabled;
        logger.info('Browser views in main (Labs) changed', { enabled: labEnabled });
        return { enabled: labEnabled, active: labActive };
      },
      CHANNELS.SET_LAB,
    ),
  );
  ipcMain.handle(
    CHANNELS.CREATE,
    createValidatedHandler(
      BrowserViewSchemas.create,
      async (event, request) => {
        await labLoaded;
        if (!labActive) throw new Error('Browser views in main are off');
        const binding = senderBinding(event);
        return requireService().create(
          {
            backendId: binding.backendId,
            workspaceId: request.workspaceId,
            tabId: request.tabId,
          },
          binding.window,
          request.url,
          {
            ...(request.pinned === undefined ? {} : { pinned: request.pinned }),
            ...(request.keepAlive ? { keepAlive: true } : {}),
          },
        );
      },
      CHANNELS.CREATE,
    ),
  );
  ipcMain.handle(
    CHANNELS.STATE,
    createValidatedHandler(
      BrowserViewSchemas.tab,
      async (event, { tabId }) => {
        const views = requireService();
        if (!views.keyOf(tabId)) return { state: null };
        requireOwner(event, views, tabId);
        return { state: views.stateOf(tabId) ?? null };
      },
      CHANNELS.STATE,
    ),
  );
  ipcMain.handle(
    CHANNELS.DESTROY,
    createValidatedHandler(
      BrowserViewSchemas.tab,
      async (event, { tabId }) => {
        const views = requireService();
        if (!views.keyOf(tabId)) return { success: true };
        requireOwner(event, views, tabId);
        views.destroy(tabId);
        return { success: true };
      },
      CHANNELS.DESTROY,
    ),
  );
  ipcMain.handle(
    CHANNELS.DESTROY_WORKSPACE,
    createValidatedHandler(
      BrowserViewSchemas.workspace,
      async (event, { workspaceId }) => {
        const binding = senderBinding(event);
        requireService().destroyWorkspace(binding.backendId, workspaceId);
        return { success: true };
      },
      CHANNELS.DESTROY_WORKSPACE,
    ),
  );
  ipcMain.handle(
    CHANNELS.SET_PLACEMENT,
    createValidatedHandler(
      BrowserViewSchemas.placement,
      async (event, { tabId, rect, visible }) => {
        const views = requireService();
        requireOwner(event, views, tabId);
        views.setPlacement(tabId, rect, visible);
        return { placement: views.placementOf(tabId) };
      },
      CHANNELS.SET_PLACEMENT,
    ),
  );
  ipcMain.handle(
    CHANNELS.DETACH,
    createValidatedHandler(
      BrowserViewSchemas.tab,
      async (event, { tabId }) => {
        const views = requireService();
        if (!views.keyOf(tabId)) return { success: true };
        requireOwner(event, views, tabId);
        views.detach(tabId);
        return { success: true };
      },
      CHANNELS.DETACH,
    ),
  );
  ipcMain.handle(
    CHANNELS.COMMAND,
    createValidatedHandler(
      BrowserViewSchemas.command,
      async (event, { tabId, command }) => {
        const views = requireService();
        requireOwner(event, views, tabId);
        return await views.command(tabId, command);
      },
      CHANNELS.COMMAND,
    ),
  );
}

/**
 * Move a browser tab's main-owned page to `window` (a tab window, or the
 * window it goes back to) with the same webContents: no reload. A no-op
 * without the service or a page for the tab (the `<webview>` path reloads).
 */
export function moveMainOwnedBrowserPage(tabId: string, window: Electron.BrowserWindow): void {
  if (!service?.keyOf(tabId)) return;
  service.moveToWindow(tabId, window);
}

/** Close a browser tab's main-owned page: its tab closed in a tab window. */
export function destroyMainOwnedBrowserPage(tabId: string): void {
  service?.destroy(tabId);
}

/** Whether this run uses main-owned browser pages (the Labs setting tab windows are part of). */
export async function isMainOwnedBrowserPagesActive(): Promise<boolean> {
  await labReady;
  return labActive;
}

/**
 * The machine, workspace and window of a tab's main-owned page, or null
 * when main has no page for it.
 */
export function mainOwnedBrowserPageOwner(
  tabId: string,
): { backendId: string; workspaceId: string; window: Electron.BrowserWindow | null } | null {
  const key = service?.keyOf(tabId);
  if (!key || !service) return null;
  return {
    backendId: key.backendId,
    workspaceId: key.workspaceId,
    window: service.windowOf(tabId) ?? null,
  };
}
