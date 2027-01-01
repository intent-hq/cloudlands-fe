import { showOpenDialog } from './file-dialogs';
import { m } from '../shared/paraglide/messages.js';
import { z } from 'zod';
import { InstalledViewService } from './installed-view-service';
import { viewRequestSchema, type InstalledView } from '../shared/installed-views';
import { setInstalledViews, trustedShellDigest } from '../shared/desktop-views';
import { isTrustedRendererUrl } from './ipc-authorization';

let installedViewService: InstalledViewService | undefined;
let installedViews: InstalledView[] = [];
// Unmounting cannot revoke callbacks already registered by privileged code.
const activatedShells = new Set<string>();
function refreshInstalledViews(views: InstalledView[], rebuilding = false): void {
  const previous = installedViews;
  installedViews = views;
  setInstalledViews(views);
  for (const frame of getAppWindows()) {
    if (frame.isDestroyed() || !isFrameWindow(frame)) continue;
    if (desktopView(getWindowViewId(frame)).id !== getWindowViewId(frame)) {
      setWindowViewId(frame, 'default');
      layoutViews(frame);
    }
    broadcastState(frame);
  }
  deps?.refreshViewMenu?.();
  let unloaded = false;
  for (const { shellDigest } of previous) {
    if (
      shellDigest &&
      !views.some((next) => next.shellDigest === shellDigest) &&
      activatedShells.delete(shellDigest)
    )
      unloaded = true;
  }
  if (unloaded && !rebuilding) {
    // A forced reload can discard unsaved work in any connected machine.
    void dialog
      .showMessageBox({
        type: 'warning',
        message: m.settings_views_shellRestart(),
        buttons: [m.agent_attentionToast_later_label(), m.modals_featureCode_restartNow_label()],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      })
      .then(({ response }) => {
        if (response === 1) deps?.restartForViewChange?.();
      });
  }
}

export async function initializeInstalledViews(root: string): Promise<void> {
  installedViewService = new InstalledViewService(
    root,
    async ({ repository, manifest, digest }) => {
      const result = await dialog.showMessageBox({
        type: 'warning',
        title: m.settings_views_shellTrustTitle(),
        message: m.settings_views_shellTrustMessage({ name: manifest.name }),
        detail: m.settings_views_shellTrustDetail({
          repository,
          version: manifest.version,
          digest,
        }),
        buttons: [m.settings_views_shellTrustCancel(), m.settings_views_shellTrustApprove()],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      return result.response === 1;
    },
  );
  refreshInstalledViews((await installedViewService.request({ action: 'list' })).views);
  const check = async () => {
    if (!customViewsEnabled() || !installedViewService) return;
    try {
      if (await installedViewService.checkUpdates())
        refreshInstalledViews((await installedViewService.request({ action: 'list' })).views);
    } catch (error) {
      logger.warn('Installed view update failed', { error });
    }
  };
  let refreshing = false;
  const service = installedViewService;
  const watcher = setInterval(async () => {
    if (service !== installedViewService) {
      clearInterval(watcher);
      return;
    }
    if (refreshing || !customViewsEnabled() || !installedViews.some((v) => v.developmentRevision))
      return;
    refreshing = true;
    try {
      if (await service.refreshDevelopment(installedViews))
        refreshInstalledViews((await service.request({ action: 'list' })).views, true);
    } catch (error) {
      logger.warn('Development view refresh failed', { error });
    } finally {
      refreshing = false;
    }
  }, 1000);
  watcher.unref();
  void check();
  const timer = setInterval(
    () => {
      void check();
    },
    60 * 60 * 1000,
  );
  timer.unref();
}

import { desktopView, routeForView, type DesktopViewId } from '../shared/desktop-views';
/**
 * Machine rail — frames' machine views, main process.
 *
 * A frame (app window) holds one or more machines and shows one at a time;
 * with the rail lab off it holds one. Every machine, the local one included,
 * gets its own renderer: a WebContentsView filling the window, bound to that
 * machine's backend (see `bindMachineViewToBackend`) and created when the
 * frame opens on it or the machine is first selected. The window's own web
 * contents is the frame page, which only paints the backdrop under the views.
 * Selecting a machine only changes which view is visible, so each machine
 * keeps its tabs, drafts and scroll position. Removing a frame's last machine
 * closes the frame.
 *
 * Connections are pooled in backend.ipc.ts; this module asks for them through
 * {@link MachineRailDeps} so it never imports that module graph.
 */

import { WINDOW_TITLEBAR_HEIGHT_PX } from '../shared/window-titlebar';
import { dialog, ipcMain, Menu, WebContentsView } from 'electron';
import type { BrowserWindow as BrowserWindowType, MenuItemConstructorOptions } from 'electron';
import { IPC_CHANNELS } from '../shared/ipc-registry';
import { compareToPinnedVersion } from '../shared/intentd-version-compare';
import { Logger } from '../shared/logger';
import { LOCAL_CONNECTION_ID, type ConnectionRecord } from '../shared/types/connections';
import type { GuestSessionRecord } from '../shared/types/guest-sessions';
import {
  addRailMachine,
  MACHINE_RAIL_MAX_MACHINES,
  MACHINE_RAIL_WIDTH_PX,
  removeRailMachine,
  reorderRailMachines,
  type FrameMachineSession,
  type FrameRailItem,
  type FrameRailItemStatus,
  type FrameRailPopupCommand,
  type FrameRailSnapshot,
  type MachineRailBackdrop,
  type MachineRailState,
  type MachineRailToastEvent,
} from '../shared/types/machine-rail';
import type {
  BenchFrameCommand,
  BenchRendererReport,
  BenchSidebarRow,
  BenchViewMode,
  BenchWorkspace,
  FrameBenchAction,
  FrameBenchSnapshot,
  LocalAssistantMessage,
} from '../shared/types/bench';
import {
  BenchActionSchema,
  BenchReportSchema,
  LocalAssistantResultSchema,
  SendLocalAssistantSchema,
  EmptySchema,
  MachineRailBackdropSchema,
  MachineRailForwardToastSchema,
  MachineRailHealthSchema,
  MachineRailMachineSchema,
  MachineRailOpenAddMenuSchema,
  MachineRailOpenItemMenuSchema,
  MachineRailReorderSchema,
  MachineRailSetEnabledSchema,
  MachineRailSetTooltipSchema,
} from './ipc-schemas';
import { createValidatedHandler } from './ipc-validation-middleware';
import { getStrictLocalPref, setLocalPref } from './local-prefs';
import {
  clearWindowRail,
  emptyFrameForClose,
  getFrameMachinesAside,
  setFrameMachinesAside,
  getWindowViewId,
  setWindowViewId,
  hasWorkspaceSidebar,
  customViewsEnabled,
  getBenchSidebarWidthPx,
  getWindowMachineInsetPx,
  setBenchSidebarWidthPx,
  setCustomViewsEnabled,
  isMachineRailEnabled,
  readWindowRail,
  setMachineRailEnabledFlag,
  setPendingSelection,
  setFrameMachineCommands,
  setFrameOpener,
  setMachineRailRendererStarter,
  setMachineRailShower,
  writeWindowRail,
  type ShownRailMachine,
} from './machine-rail-state';
import { mainEvents } from './main-events';
import { getAppWindows } from './offscreen-window';
import { isChatWindow } from './chat-window-identity';
import { routeFromRendererUrl } from './frame-sessions';
import { framesHolding, frameToShow, isMachineInUse, isMachineRendered } from './frames';
import { attachRendererHangMonitor } from './renderer-hang-monitor';
import { isTabWindow } from './tab-window-identity';
import { decorateWindowTitle } from './utils/resolve-app-title';
import { queueDeepLinkForRenderer } from '../features/deeplink/main/pending-deep-links';
import type { DeepLinkAction } from '../features/deeplink/deep-link-handler';
import { isDesktopOverlayRoute } from '../shared/desktop-overlay';
import { isDevConsoleRoute } from '../shared/dev-console-route';
import { FRAME_ROUTE } from '../shared/frame-route';
import {
  buildLoadUrl,
  buildRendererWebPreferences,
  forwardRendererConsoleToMainLog,
} from './window';
import {
  bindMachineViewToBackend,
  getBackendIdForWebContents,
  getRendererWebContents,
  getWindowForWebContents,
  getShownRendererWebContents,
  isFrameWindow,
  isMachineViewOf,
  isShownRenderer,
  setShownMachineView,
} from './window-backend';

const logger = new Logger('MachineRail');
const MACHINE_RAIL = IPC_CHANNELS.MACHINE_RAIL;
const ENABLED_PREF = 'machineRailEnabled';

export interface MachineRailDirectory {
  connections: ConnectionRecord[];
  connectedIds: string[];
  pinnedVersion: string | null;
  guestSessions: GuestSessionRecord[];
  guestConnectedIds: string[];
  updatingIds: string[];
}

export interface MachineRailDeps {
  refreshViewMenu?: () => void;
  restartForViewChange?: () => void;
  /** Ids of the machines a window may show: saved machines (no nodes) and guest hosts. */
  listMachineIds(): Promise<string[]>;
  /** Connect (or reuse) the pooled client of a saved machine. */
  connect(id: string): Promise<unknown>;
  /** Whether the machine's pooled client is connected right now. */
  isConnected(id: string): boolean;
  /** Call `listener` each time a machine's pooled client connects; returns a disposer. */
  onConnected(listener: (id: string) => void): () => void;
  /** Dial the machine now; `true` once connected, `false` once that attempt fails. */
  retry(id: string): Promise<boolean>;
  /** Drop the pooled client of a machine no window or rail uses any more. */
  disconnect(id: string): void;
  /** Token-free connections + guest sessions snapshot for the standalone frame rail. */
  readDirectory?(): Promise<MachineRailDirectory>;
  /** Fetch active ranked workspaces for another machine in Bench. */
  fetchBenchWorkspaces?(
    sender: Electron.WebContents,
    id: string,
    summaryOnly?: boolean,
  ): Promise<BenchWorkspace[]>;
  /** Request a daemon update (used by the native fallback menu when the shown view is unready). */
  updateBackend?(id: string): Promise<unknown>;
}

const EMPTY_DIRECTORY: MachineRailDirectory = {
  connections: [],
  connectedIds: [],
  pinnedVersion: null,
  guestSessions: [],
  guestConnectedIds: [],
  updatingIds: [],
};

let deps: MachineRailDeps | null = null;
/** Machines whose daemon a renderer reported degraded. */
const degradedMachines = new Set<string>();
const viewsByWindow = new WeakMap<BrowserWindowType, Map<string, WebContentsView>>();
const observedWindows = new WeakSet<BrowserWindowType>();
/** Per-window sequence for async frame-rail snapshot pushes, dropping stale results. */
const frameRailSeq = new WeakMap<BrowserWindowType, number>();
const frameBenchSeq = new WeakMap<BrowserWindowType, number>();
const benchReports = new WeakMap<Electron.WebContents, BenchRendererReport>();
const pendingAssistant = new WeakMap<BrowserWindowType, Electron.WebContents>();

function deliverAssistant(window: BrowserWindowType, target: Electron.WebContents) {
  if (pendingAssistant.get(window) !== target || window.isDestroyed()) return;
  const report = benchReports.get(target);
  if (!report || readWindowRail(window).selectedId !== report.connectionId) return;
  pendingAssistant.delete(window);
  if (hasWorkspaceSidebar(window) && report.view !== 'assistant')
    sendBenchCommand(window, { type: 'setView', view: 'assistant' }, target);
}
const lastBenchMachine = new WeakMap<BrowserWindowType, string>();
const benchOptimisticSelection = new WeakMap<
  BrowserWindowType,
  { connectionId: string; workspaceId: string; view: BenchViewMode; setAt: number }
>();
const benchRemoteCache = new Map<
  string,
  { rows: BenchSidebarRow[]; host: string; updatedAt: number; retryAfter: number }
>();
export function updateBenchRemoteRow(
  id: string,
  workspaceId: string,
  update: (row: BenchSidebarRow) => BenchSidebarRow,
) {
  const apply = (rows: BenchSidebarRow[]) =>
    rows.map((row) => (row.id === workspaceId ? update(row) : row));
  const cached = benchRemoteCache.get(id);
  if (cached) cached.rows = apply(cached.rows);
  for (const frame of getAppWindows()) {
    if (frame.isDestroyed() || !hasWorkspaceSidebar(frame)) continue;
    const view = viewsOf(frame).get(id)?.webContents;
    const report = view && benchReports.get(view);
    if (view && report) benchReports.set(view, { ...report, rows: apply(report.rows) });
    pushFrameBench(frame);
  }
}
// Track removals during each list request so an older reply cannot undo them.
const benchRemotePending = new Map<string, Set<string>>();

export function handleBenchWorkspaceEvent(
  id: string,
  notification: { method: string; params?: unknown },
) {
  if (notification.method !== 'events.event') return;
  const event = (
    notification.params as
      | {
          event?: {
            type?: string;
            data?: { workspaceId?: unknown; changes?: { archived?: boolean; retired?: boolean } };
          };
        }
      | undefined
  )?.event;
  const changes = event?.data?.changes;
  if (
    event?.type !== 'workspace:deleted' &&
    event?.type !== 'workspace:retired' &&
    !(
      event?.type === 'workspace:updated' &&
      (changes?.archived === true || changes?.retired === true)
    )
  )
    return;
  const workspaceId = event.data?.workspaceId;
  if (typeof workspaceId !== 'string') return;
  benchRemotePending.get(id)?.add(workspaceId);
  const keep = (row: BenchSidebarRow) => row.id !== workspaceId;
  const cached = benchRemoteCache.get(id);
  if (cached) cached.rows = cached.rows.filter(keep);
  for (const frame of getAppWindows()) {
    if (frame.isDestroyed() || !hasWorkspaceSidebar(frame)) continue;
    const view = viewsOf(frame).get(id)?.webContents;
    const report = view && benchReports.get(view);
    if (view && report) benchReports.set(view, { ...report, rows: report.rows.filter(keep) });
    pushFrameBench(frame);
  }
}
const benchRemoteUnavailable = new Map<string, string>();
const benchPollTimers = new WeakMap<BrowserWindowType, ReturnType<typeof setInterval>>();
const BENCH_REMOTE_TTL_MS = 60_000;
const BENCH_REMOTE_BACKOFF_MS = 60_000;
let directoryListenersDisposer: (() => void) | null = null;

function viewsOf(window: BrowserWindowType): Map<string, WebContentsView> {
  let views = viewsByWindow.get(window);
  if (!views) {
    views = new Map();
    viewsByWindow.set(window, views);
  }
  return views;
}

/**
 * A window's switch in progress: the machine on screen (it trails the
 * selection until the selected renderer has painted) and a machine the user
 * asked for whose renderer is still starting.
 */
interface Transition {
  shownId: string;
  pendingId: string;
  pendingShown?: Promise<boolean>;
  settlePending?: (shown: boolean) => void;
  revealTimer?: NodeJS.Timeout;
  pendingTimer?: NodeJS.Timeout;
}

const transitions = new WeakMap<BrowserWindowType, Transition>();
/** Machine views whose renderer has finished starting up. */
const readyViews = new WeakSet<Electron.WebContents>();
/** Callers waiting for a renderer to report ready. */
const readyWaiters = new WeakMap<Electron.WebContents, Array<() => void>>();
/** When each machine view started loading. */
const viewStartedAt = new WeakMap<Electron.WebContents, number>();

function transitionOf(window: BrowserWindowType): Transition {
  let transition = transitions.get(window);
  if (!transition) {
    transition = { shownId: readWindowRail(window).selectedId, pendingId: '' };
    transitions.set(window, transition);
  }
  return transition;
}

function clearTransition(window: BrowserWindowType): void {
  const transition = transitions.get(window);
  if (!transition) return;
  transition.settlePending?.(false);
  clearTimeout(transition.revealTimer);
  clearTimeout(transition.pendingTimer);
  transitions.delete(window);
  setPendingSelection(window, '');
}

function stateOf(window: BrowserWindowType): MachineRailState {
  const rail = readWindowRail(window);
  const transition = transitions.get(window);
  const listed = (id: string | undefined): id is string => !!id && rail.machineIds.includes(id);
  return {
    enabled: !hasWorkspaceSidebar(window) && isMachineRailEnabled(),
    customViews: customViewsEnabled(),
    installedViews,
    viewId: getWindowViewId(window),
    bench: hasWorkspaceSidebar(window),
    machineIds: [...rail.machineIds],
    selectedId: rail.selectedId,
    shownId: listed(transition?.shownId) ? transition.shownId : rail.selectedId,
    pendingId: listed(transition?.pendingId) ? transition.pendingId : '',
    degradedIds: rail.machineIds.filter((id) => degradedMachines.has(id)),
  };
}

function isRailShown(window: BrowserWindowType): boolean {
  const rail = readWindowRail(window);
  return !hasWorkspaceSidebar(window) && isMachineRailEnabled() && rail.machineIds.length > 1;
}

function isRecordUpdatable(
  record: ConnectionRecord,
  connectedIds: readonly string[],
  pinnedVersion: string | null,
): boolean {
  if (!record.daemonVersion || !pinnedVersion) return false;
  if (compareToPinnedVersion(record.daemonVersion, pinnedVersion) !== 'older') return false;
  if (record.updateSupported !== true) return false;
  return connectedIds.includes(record.id);
}

function buildFrameRailSnapshot(
  window: BrowserWindowType,
  directory: MachineRailDirectory,
): FrameRailSnapshot {
  const state = stateOf(window);
  const connectionsById = new Map(directory.connections.map((c) => [c.id, c]));
  const guestsById = new Map(directory.guestSessions.map((g) => [g.id, g]));
  const updating = new Set(directory.updatingIds);
  const items = state.machineIds.map((id): FrameRailItem => {
    const record = connectionsById.get(id) ?? null;
    const guest = record ? null : (guestsById.get(id) ?? null);
    const status: FrameRailItemStatus = guest
      ? directory.guestConnectedIds.includes(id)
        ? 'connected'
        : id === state.pendingId
          ? 'connecting'
          : 'disconnected'
      : !record || record.status === 'connecting'
        ? 'connecting'
        : record.status === 'connected'
          ? 'connected'
          : 'disconnected';
    return {
      id,
      isLocal: record ? record.isLocal : id === LOCAL_CONNECTION_ID,
      guest: guest !== null,
      label: guest ? guest.label : (record?.label ?? ''),
      hostname: guest ? guest.hostname : (record?.hostname ?? null),
      host: guest ? guest.host : (record?.host ?? null),
      port: guest ? guest.port : (record?.port ?? null),
      accent: record?.accent,
      deviceIcon: guest ? guest.deviceIcon : record?.deviceIcon,
      detectedDeviceKind: guest ? guest.detectedDeviceKind : record?.detectedDeviceKind,
      os: record?.hostOs ?? null,
      known: record !== null || guest !== null,
      ...(record?.cloud ? { cloudProblem: record.cloud.problem } : {}),
      selected: id === state.selectedId,
      status,
      offline: record !== null || guest !== null ? status !== 'connected' : false,
      degraded: status === 'connected' && state.degradedIds.includes(id),
      updatable:
        record !== null &&
        isRecordUpdatable(record, directory.connectedIds, directory.pinnedVersion),
      updating: updating.has(id),
      pending: id === state.pendingId && id !== state.selectedId,
    };
  });
  return {
    enabled: state.enabled,
    shown: state.enabled && state.machineIds.length > 1,
    items: [...items.filter((item) => !item.guest), ...items.filter((item) => item.guest)],
  };
}

async function readDirectorySafe(): Promise<MachineRailDirectory> {
  if (!deps?.readDirectory) return EMPTY_DIRECTORY;
  try {
    return await deps.readDirectory();
  } catch (error) {
    logger.warn('Failed to read machine rail directory', {
      error: error instanceof Error ? error.message : String(error),
    });
    return EMPTY_DIRECTORY;
  }
}

function pushFrameRail(window: BrowserWindowType): void {
  if (window.isDestroyed() || !isFrameWindow(window) || window.webContents.isDestroyed()) return;
  const seq = (frameRailSeq.get(window) ?? 0) + 1;
  frameRailSeq.set(window, seq);
  void readDirectorySafe().then((directory) => {
    if (
      frameRailSeq.get(window) !== seq ||
      window.isDestroyed() ||
      window.webContents.isDestroyed()
    ) {
      return;
    }
    try {
      window.webContents.send(
        MACHINE_RAIL.FRAME_RAIL_CHANGED,
        buildFrameRailSnapshot(window, directory),
      );
    } catch (error) {
      logger.warn('Failed to send frame machine rail snapshot', {
        windowId: window.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
}

function refreshAllFrameRails(): void {
  for (const window of getAppWindows()) {
    if (!window.isDestroyed() && isFrameWindow(window)) pushFrameRail(window);
  }
}

function sendPopupCommand(
  window: BrowserWindowType,
  command: FrameRailPopupCommand,
  target?: Electron.WebContents,
): boolean {
  if (window.isDestroyed()) return false;
  const contents = target ?? getShownRendererWebContents(window);
  if (contents === window.webContents || contents.isDestroyed()) return false;
  try {
    contents.send(MACHINE_RAIL.POPUP_COMMAND, command);
    return true;
  } catch {
    return false;
  }
}

function broadcastState(window: BrowserWindowType): void {
  const state = stateOf(window);
  mainEvents.emit('frame-layout-changed', window);
  pushFrameRail(window);
  pushFrameBench(window);
  for (const renderer of getRendererWebContents(window)) {
    try {
      renderer.send(MACHINE_RAIL.CHANGED, state);
    } catch (error) {
      logger.warn('Failed to send machine rail state', {
        windowId: window.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

function connectionDisplayLabel(record: ConnectionRecord): string {
  if (record.isLocal) return 'Local';
  return record.label || record.hostname || record.host || record.id;
}

/** Select `id` with its Assistant as the expected view; `shown` settles once it is on screen. */
function showAssistantMachine(
  window: BrowserWindowType,
  id: string,
): { target: Electron.WebContents; shown: Promise<boolean> } {
  const rail = readWindowRail(window);
  const machineIds = addRailMachine(rail.machineIds, id);
  if (!machineIds.includes(id)) throw new MachineRailFullError();
  writeWindowRail(window, { machineIds, selectedId: rail.selectedId });
  const target = ensureView(window, id).webContents;
  benchOptimisticSelection.set(window, {
    connectionId: id,
    workspaceId: '',
    view: 'assistant',
    setAt: Date.now(),
  });
  selectMachine(window, id);
  return { target, shown: transitions.get(window)?.pendingShown ?? Promise.resolve(true) };
}

/** How long the local view may take to show the Assistant and send. */
const LOCAL_ASSISTANT_SEND_MS = 40_000;
/** Longer than a view waits for its daemon to answer a send made at the deadline. */
const LOCAL_ASSISTANT_REPLY_GRACE_MS = 15_000;
const localAssistantReplies = new Map<
  string,
  { target: Electron.WebContents; settle: (ok: boolean) => void }
>();

async function sendLocalAssistantMessage(
  window: BrowserWindowType,
  text: string,
): Promise<{ ok: boolean }> {
  if (!hasWorkspaceSidebar(window)) return { ok: false };
  const deadline = Date.now() + LOCAL_ASSISTANT_SEND_MS;
  pendingAssistant.delete(window);
  const { target, shown } = showAssistantMachine(window, LOCAL_CONNECTION_ID);
  if (!(await shown)) return { ok: false };
  await whenReady(target);
  if (
    window.isDestroyed() ||
    target.isDestroyed() ||
    !readyViews.has(target) ||
    readWindowRail(window).selectedId !== LOCAL_CONNECTION_ID
  )
    return { ok: false };
  const requestId = crypto.randomUUID();
  return new Promise((resolve) => {
    const settle = (ok: boolean): void => {
      clearTimeout(timer);
      localAssistantReplies.delete(requestId);
      resolve({ ok });
    };
    const timer = setTimeout(
      () => settle(false),
      deadline - Date.now() + LOCAL_ASSISTANT_REPLY_GRACE_MS,
    );
    localAssistantReplies.set(requestId, { target, settle });
    const message: LocalAssistantMessage = { requestId, text, deadline };
    target.send(MACHINE_RAIL.LOCAL_ASSISTANT_MESSAGE, message);
  });
}

function sendBenchCommand(
  window: BrowserWindowType,
  command: BenchFrameCommand,
  target?: Electron.WebContents,
): boolean {
  if (window.isDestroyed() || !isFrameWindow(window)) return false;
  const contents = target ?? getShownRendererWebContents(window);
  if (contents === window.webContents || contents.isDestroyed()) return false;
  try {
    contents.send(MACHINE_RAIL.BENCH_COMMAND, command);
    return true;
  } catch {
    return false;
  }
}

function buildFrameBenchSnapshot(
  window: BrowserWindowType,
  directory: MachineRailDirectory,
): FrameBenchSnapshot {
  const shown = hasWorkspaceSidebar(window);
  const sidebarWidth = getBenchSidebarWidthPx(window);
  if (!shown) {
    lastBenchMachine.delete(window);
    return {
      shown: false,
      sidebarWidth,
      shownConnectionId: '',
      hostLabel: '',
      isLocalHost: true,
      principalId: null,
      workspaceId: '',
      view: 'assistant',
      inboxCount: 0,
      collaboratorOnly: false,
      onboarding: false,
      health: 'healthy',
      canZoomToggle: false,
      canNewBrowser: false,
      canNewTerminal: false,
      rows: [],
      unavailable: [],
      multiMachine: false,
    };
  }
  const rail = readWindowRail(window);
  const shownView = getShownRendererWebContents(window);
  const shownReport = shownView !== window.webContents ? benchReports.get(shownView) : undefined;
  const rawOptimistic = benchOptimisticSelection.get(window);
  const optimistic =
    rawOptimistic && Date.now() - rawOptimistic.setAt < 4000 ? rawOptimistic : undefined;
  if (
    optimistic &&
    shownReport &&
    shownReport.connectionId === optimistic.connectionId &&
    (optimistic.view !== 'workspace'
      ? shownReport.view === optimistic.view
      : shownReport.workspaceId === optimistic.workspaceId)
  ) {
    benchOptimisticSelection.delete(window);
  }

  const shownConnectionId =
    optimistic?.connectionId || rail.selectedId || shownReport?.connectionId || LOCAL_CONNECTION_ID;
  const eligible = directory.connections.filter((c) => c.daemonMode !== 'node' && !c.displayOnly);
  const liveByConnection = new Map<string, BenchRendererReport>();
  for (const [id, view] of viewsOf(window)) {
    if (view.webContents.isDestroyed()) continue;
    const report = benchReports.get(view.webContents);
    if (report?.connectionId === id) liveByConnection.set(id, report);
  }
  const activeReport = liveByConnection.get(shownConnectionId);
  if (activeReport) lastBenchMachine.set(window, shownConnectionId);
  const hostMap = new Map(eligible.map((c) => [c.id, c]));
  const previousId = lastBenchMachine.get(window);
  const chrome =
    activeReport ??
    (previousId && hostMap.has(previousId) ? liveByConnection.get(previousId) : undefined);
  const shownRecord = hostMap.get(shownConnectionId);
  const hostLabel =
    activeReport?.hostLabel || (shownRecord ? connectionDisplayLabel(shownRecord) : 'Local');
  const isLocalHost = activeReport?.isLocalHost ?? shownRecord?.isLocal ?? true;

  // Background renderers can retain stale unread flags. The active renderer
  // also computes the Inbox count, so use its remote unread set for the dots.
  const remoteUnread = activeReport?.remoteUnreadKeys
    ? new Set(activeReport.remoteUnreadKeys)
    : undefined;
  const seenConnections = new Set<string>();
  const mergedRows: BenchSidebarRow[] = [];
  const recordsById = new Map(directory.connections.map((c) => [c.id, c]));
  const pushRows = (connectionId: string, rows: BenchSidebarRow[], hostName: string) => {
    seenConnections.add(connectionId);
    const isShown = connectionId === shownConnectionId;
    const record = recordsById.get(connectionId);
    const device: BenchSidebarRow['device'] = record
      ? {
          deviceIcon: record.deviceIcon,
          detectedDeviceKind: record.detectedDeviceKind ?? null,
          os: record.hostOs ?? null,
        }
      : undefined;
    for (const row of rows) {
      mergedRows.push({
        ...row,
        connection: connectionId,
        host: row.host || hostName,
        isShownMachine: isShown,
        ...(device ? { device } : {}),
        waiting:
          !isShown && remoteUnread
            ? remoteUnread.has(JSON.stringify([connectionId, row.id]))
            : row.waiting,
      });
    }
  };

  // Machine selection changes the highlight, not the input order for tied rows.
  for (const connection of eligible) {
    if (seenConnections.has(connection.id)) continue;
    const label = connectionDisplayLabel(connection);
    const live = liveByConnection.get(connection.id);
    // A retained renderer may be asleep. For background hosts the latest
    // successful list owns membership, including an empty result.
    const cached = benchRemoteCache.get(connection.id);
    if (live && (connection.id === shownConnectionId || !cached)) {
      pushRows(connection.id, live.rows, live.hostLabel || label);
      continue;
    }
    if (cached) pushRows(connection.id, cached.rows, cached.host || label);
  }
  if (activeReport && !seenConnections.has(shownConnectionId)) {
    pushRows(shownConnectionId, activeReport.rows, hostLabel);
  }

  const unavailable: string[] = [];
  for (const connection of eligible) {
    if (connection.id === shownConnectionId) continue;
    const failedLabel = benchRemoteUnavailable.get(connection.id);
    if (failedLabel) unavailable.push(failedLabel);
  }

  return {
    shown: true,
    shellDigest: trustedShellDigest(installedViews, getWindowViewId(window)),
    sidebarWidth,
    shownConnectionId,
    hostLabel,
    isLocalHost,
    principalId: chrome?.principalId ?? null,
    workspaceId: optimistic?.workspaceId ?? activeReport?.workspaceId ?? '',
    view: optimistic?.view ?? activeReport?.view ?? 'assistant',
    inboxCount: chrome?.inboxCount ?? 0,
    collaboratorOnly: chrome?.collaboratorOnly ?? false,
    onboarding: chrome?.onboarding ?? false,
    health: activeReport?.health ?? 'healthy',
    canZoomToggle: activeReport?.canZoomToggle ?? false,
    canNewBrowser: activeReport?.canNewBrowser ?? false,
    canNewTerminal: activeReport?.canNewTerminal ?? false,
    rows: mergedRows,
    unavailable,
    multiMachine: eligible.length > 1 || seenConnections.size > 1,
    assistantMachines: eligible
      .filter((machine) => machine.id !== LOCAL_CONNECTION_ID)
      .map((machine) => ({ id: machine.id, label: connectionDisplayLabel(machine) })),
  };
}

function pushFrameBench(window: BrowserWindowType): void {
  if (window.isDestroyed() || !isFrameWindow(window) || window.webContents.isDestroyed()) return;
  const seq = (frameBenchSeq.get(window) ?? 0) + 1;
  frameBenchSeq.set(window, seq);
  void readDirectorySafe().then((directory) => {
    if (
      window.isDestroyed() ||
      window.webContents.isDestroyed() ||
      frameBenchSeq.get(window) !== seq
    ) {
      return;
    }
    window.webContents.send(
      MACHINE_RAIL.FRAME_BENCH_CHANGED,
      buildFrameBenchSnapshot(window, directory),
    );
  });
}

function refreshBenchRemoteHosts(window: BrowserWindowType, force = false): void {
  if (!hasWorkspaceSidebar(window) || window.isDestroyed() || !deps?.fetchBenchWorkspaces) return;
  const fetchWorkspaces = deps.fetchBenchWorkspaces;
  void readDirectorySafe().then((directory) => {
    if (!hasWorkspaceSidebar(window) || window.isDestroyed()) return;
    const shownId = readWindowRail(window).selectedId;
    const sender = window.webContents;
    const now = Date.now();
    const eligible = directory.connections.filter(
      (c) => c.id !== shownId && c.daemonMode !== 'node' && !c.displayOnly,
    );
    for (const connection of eligible) {
      if (benchRemotePending.has(connection.id)) continue;
      const existing = benchRemoteCache.get(connection.id);
      if (!force) {
        if (existing && now - existing.updatedAt < BENCH_REMOTE_TTL_MS) continue;
        if (existing && existing.retryAfter > now) continue;
      }
      const removed = new Set<string>();
      benchRemotePending.set(connection.id, removed);
      const label = connectionDisplayLabel(connection);
      const summaryOnly = !existing?.rows.length;
      void fetchWorkspaces(sender, connection.id, summaryOnly)
        .then((rawRows) => {
          benchRemoteUnavailable.delete(connection.id);
          const rows: BenchSidebarRow[] = rawRows
            .filter((row) => !removed.has(row.id))
            .map((row) => ({
              ...row,
              connection: connection.id,
              host: label,
              pinned: row.label === 'pinned',
            }));
          benchRemoteCache.set(connection.id, {
            rows,
            host: label,
            updatedAt: Date.now(),
            retryAfter: 0,
          });
          for (const frame of getAppWindows()) {
            if (!frame.isDestroyed() && hasWorkspaceSidebar(frame)) pushFrameBench(frame);
          }
        })
        .catch(() => {
          benchRemoteUnavailable.set(connection.id, label);
          const prev = benchRemoteCache.get(connection.id);
          benchRemoteCache.set(connection.id, {
            rows: prev?.rows ?? [],
            host: label,
            updatedAt: prev?.updatedAt ?? 0,
            retryAfter: Date.now() + BENCH_REMOTE_BACKOFF_MS,
          });
          for (const frame of getAppWindows()) {
            if (!frame.isDestroyed() && hasWorkspaceSidebar(frame)) pushFrameBench(frame);
          }
        })
        .finally(() => {
          benchRemotePending.delete(connection.id);
        });
    }
  });
}

function ensureBenchPolling(window: BrowserWindowType): void {
  if (!hasWorkspaceSidebar(window) || window.isDestroyed()) return;
  refreshBenchRemoteHosts(window, false);
  if (benchPollTimers.has(window)) return;
  const timer = setInterval(() => {
    if (window.isDestroyed() || !hasWorkspaceSidebar(window)) {
      clearInterval(timer);
      benchPollTimers.delete(window);
      return;
    }
    refreshBenchRemoteHosts(window, false);
  }, BENCH_REMOTE_TTL_MS);
  benchPollTimers.set(window, timer);
  window.once('closed', () => {
    clearInterval(timer);
    benchPollTimers.delete(window);
  });
}

/** The backdrop each machine view last reported for its machine. */
const backdrops = new WeakMap<Electron.WebContents, MachineRailBackdrop>();

/** What the frame page paints: the shown machine's backdrop while the rail or Bench is on. */
function frameBackdrop(window: BrowserWindowType): MachineRailBackdrop | null {
  if ((!isMachineRailEnabled() && !hasWorkspaceSidebar(window)) || window.isDestroyed())
    return null;
  const shown = getShownRendererWebContents(window);
  return shown === window.webContents ? null : (backdrops.get(shown) ?? null);
}

function pushBackdrop(window: BrowserWindowType): void {
  if (window.isDestroyed() || !isFrameWindow(window) || window.webContents.isDestroyed()) return;
  window.webContents.send(MACHINE_RAIL.BACKDROP_CHANGED, frameBackdrop(window));
}

/**
 * Load the frame page under `window`'s views once it has something to paint:
 * while the rail lab is on or this window is in Bench mode.
 */
function ensureFramePage(window: BrowserWindowType): void {
  if (
    (!isMachineRailEnabled() && !hasWorkspaceSidebar(window)) ||
    window.isDestroyed() ||
    !isFrameWindow(window)
  )
    return;
  const page = window.webContents;
  if (page.isDestroyed() || page.getURL() !== '' || framePageState.get(window) === 'loaded') return;
  const load = (): void => {
    if (
      (!isMachineRailEnabled() && !hasWorkspaceSidebar(window)) ||
      window.isDestroyed() ||
      page.isDestroyed() ||
      framePageState.get(window) === 'loaded'
    ) {
      return;
    }
    framePageState.set(window, 'loaded');
    page
      .loadURL(buildLoadUrl(FRAME_ROUTE))
      .catch((error: unknown) => logger.error('Failed to load the frame page', error as Error));
  };
  // Multi-machine frames and Bench windows show frame chrome immediately on the left edge,
  // so boot the lightweight frame page right away (upgrading any deferred load).
  if (isRailShown(window) || hasWorkspaceSidebar(window)) {
    load();
    return;
  }
  if (framePageState.get(window) === 'deferred') return;
  framePageState.set(window, 'deferred');
  const shown = getShownRendererWebContents(window);
  if (shown === page || shown.isDestroyed() || !shown.isLoading()) load();
  else shown.once('did-finish-load', load);
}

const framePageState = new WeakMap<BrowserWindowType, 'deferred' | 'loaded'>();

function layoutViews(window: BrowserWindowType): void {
  if (window.isDestroyed()) return;
  const [width, height] = window.getContentSize();
  const inset = getWindowMachineInsetPx(window);
  const viewWidth = Math.max(0, width - inset);
  for (const view of viewsOf(window).values()) {
    view.setBounds({ x: inset, y: 0, width: viewWidth, height });
  }
}

function releaseMachine(id: string): void {
  if (id === LOCAL_CONNECTION_ID || isMachineInUse(id)) return;
  try {
    deps?.disconnect(id);
  } catch (error) {
    logger.warn('Failed to disconnect a machine no window uses', {
      backendId: id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

function destroyView(window: BrowserWindowType, id: string): void {
  const views = viewsOf(window);
  const view = views.get(id);
  if (!view) return;
  views.delete(id);
  try {
    if (!window.isDestroyed()) window.contentView.removeChildView(view);
  } catch {
    /* The window is already tearing its views down. */
  }
  settleReadyWaiters(view.webContents);
  // A view's web contents outlives its window unless it is closed here.
  if (!view.webContents.isDestroyed()) view.webContents.close({ waitForBeforeUnload: false });
  forgetHealthWithoutRenderer(id);
}

/** Broadcast to every frame that holds `id`. */
function broadcastToRailsOf(id: string): void {
  for (const window of framesHolding(id)) broadcastState(window);
}

/** Health is reported by a machine's renderers: with none left, its report is stale. */
function forgetHealthWithoutRenderer(id: string): void {
  if (!degradedMachines.has(id) || isMachineRendered(id)) return;
  degradedMachines.delete(id);
  broadcastToRailsOf(id);
}

function observeWindow(window: BrowserWindowType): void {
  if (observedWindows.has(window)) return;
  observedWindows.add(window);
  const relayout = (): void => {
    layoutViews(window);
    if (hasWorkspaceSidebar(window)) pushFrameBench(window);
  };
  window.on('resize', relayout);
  window.on('enter-full-screen', relayout);
  window.on('leave-full-screen', relayout);
  // A window that becomes active again focuses its frame page; hand keyboard
  // focus to the machine on screen, so its shortcuts work without a click.
  // webContents.focus() also raises its window (macOS, Linux/X11). Skip it when
  // the view already has focus, or when the event is stale and the user has
  // since moved to another window: otherwise two frames trade focus without end.
  window.on('focus', () => {
    if (!window.isFocused()) return;
    const shown = getShownRendererWebContents(window);
    if (shown !== window.webContents && !shown.isDestroyed() && !shown.isFocused()) {
      shown.focus();
    }
  });
  window.on('blur', () => {
    sendPopupCommand(window, { kind: 'close' });
  });
  // The machines go with the frame; a machine no other window uses is released.
  window.once('closed', () => {
    // A frame emptied by removing its last machine still has that view.
    const held = new Set([...readWindowRail(window).machineIds, ...viewsOf(window).keys()]);
    clearTransition(window);
    for (const id of [...viewsOf(window).keys()]) destroyView(window, id);
    clearWindowRail(window);
    restoredRoutes.delete(window);
    for (const id of held) releaseMachine(id);
  });
}

function ensureView(window: BrowserWindowType, id: string): WebContentsView {
  const views = viewsOf(window);
  const existing = views.get(id);
  if (existing && !existing.webContents.isDestroyed()) return existing;
  observeWindow(window);
  const view = new WebContentsView({ webPreferences: buildRendererWebPreferences() });
  bindMachineViewToBackend(window, view.webContents, id);
  // The frame page paints the shell background and accent tint under every
  // view, so the tint can cross-fade between machines.
  view.setBackgroundColor('#00000000');
  view.setVisible(false);
  forwardRendererConsoleToMainLog(window, view.webContents);
  attachRendererHangMonitor(window, {}, view.webContents);
  const layoutChanged = (): void => {
    mainEvents.emit('frame-layout-changed', window);
  };
  view.webContents.on('did-navigate', layoutChanged);
  view.webContents.on('did-navigate-in-page', layoutChanged);
  // The window is titled after the machine it shows.
  view.webContents.on('page-title-updated', (_event, title) => {
    if (!window.isDestroyed() && getShownRendererWebContents(window) === view.webContents) {
      window.setTitle(decorateWindowTitle(title));
    }
  });
  // A crashed renderer, or one loading a new document, is starting again: it
  // is not ready until it reports so (a reload from the View menu recovers it).
  const restarting = (): void => {
    readyViews.delete(view.webContents);
    viewStartedAt.set(view.webContents, Date.now());
  };
  view.webContents.on('render-process-gone', restarting);
  view.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
    if (mainFrame && !inPlace) restarting();
  });
  views.set(id, view);
  viewStartedAt.set(view.webContents, Date.now());
  window.contentView.addChildView(view);
  layoutViews(window);
  view.webContents
    .loadURL(buildLoadUrl(takeRestoredRoute(window, id)))
    .catch((error: unknown) => logger.error('Failed to load a machine view', error as Error));
  return view;
}

/** Pages a restored window's machines showed, used once by each machine's first view. */
const restoredRoutes = new WeakMap<BrowserWindowType, Map<string, string>>();

function takeRestoredRoute(window: BrowserWindowType, id: string): string | undefined {
  const routes = restoredRoutes.get(window);
  const route = routes?.get(id);
  routes?.delete(id);
  return route;
}

/** Longest the previous machine stays up waiting for the selected renderer to paint. */
const REVEAL_TIMEOUT_MS = 250;
/** Longest a machine's startup keeps its rail item spinning before it is shown anyway. */
const READY_TIMEOUT_MS = 20_000;

/** The selected renderer is on screen: take the others away. */
function finishReveal(window: BrowserWindowType): void {
  if (window.isDestroyed()) return;
  const transition = transitionOf(window);
  clearTimeout(transition.revealTimer);
  transition.revealTimer = undefined;
  const { selectedId } = readWindowRail(window);
  for (const [id, view] of viewsOf(window)) view.setVisible(id === selectedId);
  if (transition.shownId === selectedId) return;
  transition.shownId = selectedId;
  broadcastState(window);
}

/** The selected renderer reports that it has painted. */
function completeReveal(window: BrowserWindowType, sender: Electron.WebContents): void {
  const transition = transitions.get(window);
  if (!transition?.revealTimer || getShownRendererWebContents(window) !== sender) return;
  finishReveal(window);
}

/**
 * Put the selected machine's renderer on top. The one on screen stays up
 * under it until the selected renderer has painted, so a switch never shows
 * an empty window. The frame page is always at the bottom.
 */
function applySelection(window: BrowserWindowType): void {
  if (window.isDestroyed()) return;
  const { selectedId } = readWindowRail(window);
  if (!selectedId) return;
  const transition = transitionOf(window);
  const previousShown = getShownRendererWebContents(window);
  const selected = ensureView(window, selectedId);
  if (previousShown !== selected.webContents) {
    sendPopupCommand(window, { kind: 'close' }, previousShown);
  }
  setShownMachineView(window, selected.webContents);
  mainEvents.emit('machine-rail-shown-changed', window);
  pushBackdrop(window);
  selected.setVisible(true);
  // Adding a child view again moves it to the top.
  window.contentView.addChildView(selected);
  const title = selected.webContents.getTitle();
  if (title && !selected.webContents.isLoading()) window.setTitle(decorateWindowTitle(title));
  clearTimeout(transition.revealTimer);
  transition.revealTimer = undefined;
  if (transition.shownId === selectedId) finishReveal(window);
  else transition.revealTimer = setTimeout(() => finishReveal(window), REVEAL_TIMEOUT_MS);
  // A view coming on screen learns the frame's focus state now; it may have
  // missed the last focus change while hidden.
  if (!selected.webContents.isDestroyed()) {
    selected.webContents.send('window:focus', window.isFocused());
  }
  if (window.isFocused() && !selected.webContents.isDestroyed()) selected.webContents.focus();
}

function clearPending(window: BrowserWindowType, shownId?: string): void {
  const transition = transitionOf(window);
  transition.settlePending?.(transition.pendingId === shownId);
  transition.settlePending = undefined;
  transition.pendingShown = undefined;
  clearTimeout(transition.pendingTimer);
  transition.pendingTimer = undefined;
  transition.pendingId = '';
  setPendingSelection(window, '');
}

/** Show `id` in place of the machine on screen, ready or not. */
function showMachine(window: BrowserWindowType, id: string): MachineRailState {
  const rail = readWindowRail(window);
  clearPending(window, id);
  writeWindowRail(window, { machineIds: rail.machineIds, selectedId: id });
  applySelection(window);
  broadcastState(window);
  return stateOf(window);
}

/**
 * Wait for `id` to finish starting while the machine on screen stays; its rail
 * item spins meanwhile. A machine that never reports ready is shown anyway.
 */
function awaitMachine(window: BrowserWindowType, id: string): void {
  clearPending(window);
  const transition = transitionOf(window);
  transition.pendingId = id;
  transition.pendingShown = new Promise((resolve) => {
    transition.settlePending = resolve;
  });
  setPendingSelection(window, id);
  transition.pendingTimer = setTimeout(() => {
    if (window.isDestroyed() || transitions.get(window)?.pendingId !== id) return;
    if (readWindowRail(window).machineIds.includes(id)) showMachine(window, id);
  }, READY_TIMEOUT_MS);
}

function isMachineReady(window: BrowserWindowType, id: string): boolean {
  const view = viewsOf(window).get(id);
  return !!view && !view.webContents.isDestroyed() && readyViews.has(view.webContents);
}

/** A machine's renderer finished starting: show it if the user is waiting for it. */
function markReady(window: BrowserWindowType, sender: Electron.WebContents): void {
  const entry = [...viewsOf(window)].find(([, view]) => view.webContents === sender);
  if (!entry) return;
  sender.send('window:focus', window.isFocused());
  readyViews.add(sender);
  settleReadyWaiters(sender);
  if (
    (hasWorkspaceSidebar(window) || isMachineRailEnabled()) &&
    transitions.get(window)?.pendingId === entry[0]
  ) {
    showMachine(window, entry[0]);
  }
}

function settleReadyWaiters(contents: Electron.WebContents): void {
  for (const resolve of readyWaiters.get(contents) ?? []) resolve();
  readyWaiters.delete(contents);
}

/** Settles once `contents` reports ready or is dropped, or after the longest a start may take. */
function whenReady(contents: Electron.WebContents): Promise<void> {
  if (contents.isDestroyed() || readyViews.has(contents)) return Promise.resolve();
  return new Promise((resolve) => {
    const settle = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      const waiters = readyWaiters.get(contents);
      const index = waiters?.indexOf(settle) ?? -1;
      if (index >= 0) waiters?.splice(index, 1);
      resolve();
    }, READY_TIMEOUT_MS);
    readyWaiters.set(contents, [...(readyWaiters.get(contents) ?? []), settle]);
  });
}

/**
 * Start `id`'s renderer, hidden, in a frame that holds it (the focused, else most recently focused
 * one first) unless one runs already, then wait until it is ready or
 * `deadline` passes. A renderer still not ready after its startup budget is
 * not waited for again. Settles with whether a rail lists the machine.
 */
async function startRendererFor(id: string, deadline: number): Promise<boolean> {
  const rails = framesHolding(id);
  if (rails.length === 0) return false;
  const running = rails
    .map((window) => viewsOf(window).get(id))
    .find((view) => view && !view.webContents.isDestroyed());
  const host = frameToShow(id) ?? rails[0];
  const contents = (running ?? ensureView(host, id)).webContents;
  const started = viewStartedAt.get(contents) ?? 0;
  if (readyViews.has(contents) || Date.now() - started >= READY_TIMEOUT_MS) return true;
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    whenReady(contents),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, Math.max(0, deadline - Date.now()));
    }),
  ]).finally(() => clearTimeout(timer));
  return true;
}

/** Pick `id` in a frame that holds it (the focused one, else the most recently focused). */
function showRailMachineFor(id: string): ShownRailMachine | null {
  const window = frameToShow(id);
  return window ? selectMachineInFrame(window, id) : null;
}

/**
 * Show `id` in `window` as a rail click would, starting its renderer when it
 * has not started yet. Returns that renderer and when it is ready for
 * messages; null when `window` does not hold the machine.
 */
export function selectMachineInFrame(
  window: BrowserWindowType,
  id: string,
): ShownRailMachine | null {
  if (window.isDestroyed()) return null;
  if (!readWindowRail(window).machineIds.includes(id)) return null;
  selectMachine(window, id);
  const contents = ensureView(window, id).webContents;
  // A pending selection settles false when another pick replaces it.
  const selected = transitionOf(window).pendingShown ?? Promise.resolve(true);
  const rendererReady = whenReady(contents).then(() => readyViews.has(contents));
  return {
    window,
    contents,
    ready: selected
      .then((shown) => shown && rendererReady)
      .then(
        (ready) =>
          ready &&
          !window.isDestroyed() &&
          !contents.isDestroyed() &&
          getShownRendererWebContents(window) === contents,
      ),
  };
}

/** Longest the background start waits for a machine that is still connecting. */
const PRELOAD_CONNECT_WAIT_MS = 60_000;

/** Background starts waiting for one of their machines to connect. */
const connectionWaits = new Set<{ ids: string[]; finish: (id: string | null) => void }>();
let connectedFeed: (() => void) | null = null;

/** Settles with the first of `ids` to connect, or `null` once the wait runs out. */
function nextConnection(ids: string[]): Promise<string | null> {
  if (!deps) return Promise.resolve(null);
  connectedFeed ??= deps.onConnected((id) => {
    for (const wait of [...connectionWaits]) if (wait.ids.includes(id)) wait.finish(id);
  });
  return new Promise((resolve) => {
    const wait = {
      ids,
      finish: (id: string | null) => {
        clearTimeout(timer);
        connectionWaits.delete(wait);
        resolve(id);
      },
    };
    const timer = setTimeout(() => wait.finish(null), PRELOAD_CONNECT_WAIT_MS);
    connectionWaits.add(wait);
  });
}

/**
 * Start each machine's renderer in the background, hidden and one at a time,
 * as it connects, so picking it later shows it at once. One that is still
 * offline once the wait runs out starts when picked, as before.
 */
async function preloadMachines(window: BrowserWindowType, ids: string[]): Promise<void> {
  const remaining = new Set(ids);
  while (remaining.size > 0) {
    if (window.isDestroyed() || !isMachineRailEnabled()) return;
    const inRail = readWindowRail(window).machineIds;
    for (const id of remaining) if (!inRail.includes(id)) remaining.delete(id);
    const next = [...remaining].find((id) => deps?.isConnected(id) ?? false);
    if (next === undefined) {
      if (remaining.size === 0 || (await nextConnection([...remaining])) === null) return;
      continue;
    }
    remaining.delete(next);
    await whenReady(ensureView(window, next).webContents);
  }
}

/** A started machine that is offline: try it once more, then show it either way. */
async function retryThenShow(window: BrowserWindowType, id: string): Promise<void> {
  try {
    await deps?.retry(id);
  } catch (error) {
    logger.warn('Machine in the rail could not be retried', {
      backendId: id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  if (window.isDestroyed() || transitions.get(window)?.pendingId !== id) return;
  if (readWindowRail(window).machineIds.includes(id)) showMachine(window, id);
}

/**
 * Show `id` at once when it is started and connected. Otherwise the machine
 * on screen stays while `id` starts, or (started but offline) dials once
 * more; then `id` shows, connected or with its usual cannot-connect dialog.
 */
function selectMachine(window: BrowserWindowType, id: string): MachineRailState {
  const rail = readWindowRail(window);
  if (!rail.machineIds.includes(id)) throw new Error('Machine is not in this window');
  const started = isMachineReady(window, id);
  if (rail.selectedId === id || (started && (deps?.isConnected(id) ?? true))) {
    return showMachine(window, id);
  }
  if (!started) {
    // A machine whose client could not be built when the frame opened gets
    // another try, so it can come back without being added again.
    void connectQuietly(id);
    ensureView(window, id);
  }
  if (transitionOf(window).pendingId !== id) {
    awaitMachine(window, id);
    if (started) void retryThenShow(window, id);
  }
  broadcastState(window);
  return stateOf(window);
}

async function connectQuietly(id: string): Promise<void> {
  try {
    await deps?.connect(id);
  } catch (error) {
    // The machine stays in the rail, greyed out; its own view owns recovery.
    logger.warn('Machine in the rail could not connect', {
      backendId: id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export function openBenchWorkspaceInFrame(
  window: BrowserWindowType,
  id: string,
  workspaceId: string,
  source: Electron.WebContents,
  agentId?: string,
): boolean {
  if (!hasWorkspaceSidebar(window)) return false;
  if (window.isDestroyed() || getShownRendererWebContents(window) !== source) return true;
  const rail = readWindowRail(window);
  const machineIds = addRailMachine(rail.machineIds, id);
  if (!machineIds.includes(id)) return false;
  const existing = viewsOf(window).get(id)?.webContents;
  if (!existing || existing.isDestroyed()) {
    const routes = restoredRoutes.get(window) ?? new Map<string, string>();
    routes.set(
      id,
      routeForView(
        '/workspace/' +
          encodeURIComponent(workspaceId) +
          (agentId ? '?agent=' + encodeURIComponent(agentId) : ''),
        getWindowViewId(window),
      ),
    );
    restoredRoutes.set(window, routes);
  }
  writeWindowRail(window, { machineIds, selectedId: rail.selectedId });
  const view = ensureView(window, id).webContents;
  if (view === existing)
    queueDeepLinkForRenderer(view, {
      type: 'open',
      params: { id: workspaceId, ...(agentId ? { agentId } : {}) },
    });
  if (isMachineReady(window, id)) showMachine(window, id);
  else {
    awaitMachine(window, id);
    broadcastState(window);
  }
  return true;
}

class MachineRailFullError extends Error {
  constructor() {
    super('This window has no room for another machine');
    this.name = 'MachineRailFullError';
  }
}

async function addMachine(
  window: BrowserWindowType,
  id: string,
  mayOpen: () => boolean = () => true,
): Promise<MachineRailState> {
  if (!deps || !(await deps.listMachineIds()).includes(id)) throw new Error('Unknown machine');
  if (!mayOpen() || window.isDestroyed()) throw new Error('Invitation is no longer current');
  const rail = readWindowRail(window);
  const machineIds = addRailMachine(rail.machineIds, id);
  if (!machineIds.includes(id)) throw new MachineRailFullError();
  observeWindow(window);
  writeWindowRail(window, { machineIds, selectedId: rail.selectedId });
  layoutViews(window);
  ensureFramePage(window);
  awaitMachine(window, id);
  broadcastState(window);
  await connectQuietly(id);
  if (window.isDestroyed()) throw new Error('Window closed');
  // The user may have picked another machine (or removed this one) meanwhile.
  if (!mayOpen()) {
    if (transitions.get(window)?.pendingId === id) clearPending(window);
    return stateOf(window);
  }
  if (transitions.get(window)?.pendingId !== id) return stateOf(window);
  return selectMachine(window, id);
}

/** Open a joined host in the original window only when its machine rail is enabled. */
export async function openInvitedMachineInWindow(
  window: BrowserWindowType,
  id: string,
  open?: string | DeepLinkAction,
  mayOpen: () => boolean = () => true,
): Promise<boolean> {
  if (!isMachineRailEnabled() || !isChatWindow(window) || !mayOpen()) return false;
  // A frame that holds the machine already (this one first) shows it there.
  const holder = frameToShow(id, window);
  if (holder) {
    const shown = selectMachineInFrame(holder, id);
    if (!shown) return false;
    showOpenedMachine(holder, shown.contents, open);
    return true;
  }
  // A machine that cannot be in a rail (this app's own daemon, a node) keeps its own window.
  if (!deps || !(await deps.listMachineIds()).includes(id)) return false;
  const canContinue = () => isMachineRailEnabled() && !window.isDestroyed() && mayOpen();
  try {
    await addMachine(window, id, canContinue);
  } catch (error) {
    // A full rail, or a window closed meanwhile, leaves the caller to open the backend window.
    if (error instanceof MachineRailFullError || window.isDestroyed()) return false;
    throw error;
  }
  // The rail was turned off or the window closed meanwhile: the machine still needs a window.
  if (!isMachineRailEnabled() || window.isDestroyed()) return false;
  if (!mayOpen()) return true;
  showOpenedMachine(window, ensureView(window, id).webContents, open);
  return true;
}

/**
 * Queue `open` (a workspace id, or a deep link such as a notification click)
 * for the opened machine's view and bring its frame to the front.
 */
function showOpenedMachine(
  window: BrowserWindowType,
  contents: Electron.WebContents,
  open: string | DeepLinkAction | undefined,
): void {
  if (typeof open === 'string')
    queueDeepLinkForRenderer(contents, { type: 'open', params: { id: open } });
  else if (open) queueDeepLinkForRenderer(contents, open);
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

/** Remove `id` from `window`; removing its last machine closes the frame. */
function removeMachine(window: BrowserWindowType, id: string): MachineRailState {
  const rail = readWindowRail(window);
  if (!rail.machineIds.includes(id)) return stateOf(window);
  const next = removeRailMachine(rail, id);
  if (transitionOf(window).pendingId === id) clearPending(window);
  if (next.machineIds.length === 0) {
    const state = stateOf(window);
    // Empty the frame first: the close listener saves the layout, and the
    // removed machine must not come back on the next launch.
    clearTransition(window);
    emptyFrameForClose(window);
    window.close();
    return { ...state, machineIds: [], selectedId: '', shownId: '', pendingId: '' };
  }
  writeWindowRail(window, next);
  layoutViews(window);
  applySelection(window);
  destroyView(window, id);
  restoredRoutes.get(window)?.delete(id);
  broadcastState(window);
  releaseMachine(id);
  return stateOf(window);
}

function reorderMachines(window: BrowserWindowType, order: string[]): MachineRailState {
  const rail = readWindowRail(window);
  const machineIds = reorderRailMachines(rail.machineIds, order);
  writeWindowRail(window, { machineIds, selectedId: rail.selectedId });
  broadcastState(window);
  return stateOf(window);
}

/** A forgotten machine leaves every frame; a frame left with no machine closes. */
export function removeMachineFromAllRails(id: string): void {
  for (const window of framesHolding(id)) removeMachine(window, id);
  for (const window of getAppWindows()) {
    const aside = getFrameMachinesAside(window);
    if (!aside?.includes(id) || window.isDestroyed()) continue;
    setFrameMachinesAside(
      window,
      aside.filter((machineId) => machineId !== id),
    );
    mainEvents.emit('frame-layout-changed', window);
  }
}

function liveRestorableRouteOf(window: BrowserWindowType, id: string): string | undefined {
  const view = viewsOf(window).get(id);
  if (!view || view.webContents.isDestroyed()) return undefined;
  const route = routeFromRendererUrl(view.webContents.getURL(), '/workspace/new');
  if (!route || !route.startsWith('/') || route === FRAME_ROUTE) return undefined;
  if (
    isDevConsoleRoute(route) ||
    isDesktopOverlayRoute(route) ||
    route === '/dock' ||
    route.startsWith('/dock/') ||
    route === '/dock-annotation' ||
    route === '/dock-capture-editor'
  ) {
    return undefined;
  }
  return route;
}

/**
 * Collapse a saved self-connection id into `LOCAL_CONNECTION_ID` across every
 * live frame and aside list: when the frame already holds `local`, remove the
 * duplicate (selecting `local` first if the duplicate was selected); otherwise
 * replace `selfId` in place with `local`, preserving order, selection, and the
 * live (or pending restored) route. Live tab windows are skipped — they have no
 * rail and are remapped on next boot.
 */
export function coalesceMachineToLocal(selfId: string): void {
  if (selfId === LOCAL_CONNECTION_ID) return;
  for (const window of framesHolding(selfId)) {
    if (window.isDestroyed() || isTabWindow(window)) continue;
    const rail = readWindowRail(window);
    if (!rail.machineIds.includes(selfId)) continue;
    if (transitionOf(window).pendingId === selfId) clearPending(window);
    if (rail.machineIds.includes(LOCAL_CONNECTION_ID)) {
      if (rail.selectedId === selfId) {
        writeWindowRail(window, { machineIds: rail.machineIds, selectedId: LOCAL_CONNECTION_ID });
      }
      removeMachine(window, selfId);
      continue;
    }
    const machineIds = rail.machineIds.map((id) => (id === selfId ? LOCAL_CONNECTION_ID : id));
    const selectedId = rail.selectedId === selfId ? LOCAL_CONNECTION_ID : rail.selectedId;
    const routes = restoredRoutes.get(window);
    const preservedRoute = liveRestorableRouteOf(window, selfId) ?? routes?.get(selfId);
    if (preservedRoute) {
      const targetRoutes = routes ?? new Map<string, string>();
      if (!routes) restoredRoutes.set(window, targetRoutes);
      if (!targetRoutes.has(LOCAL_CONNECTION_ID)) {
        targetRoutes.set(LOCAL_CONNECTION_ID, preservedRoute);
      }
    }
    routes?.delete(selfId);
    writeWindowRail(window, { machineIds, selectedId });
    applySelection(window);
    destroyView(window, selfId);
    broadcastState(window);
    releaseMachine(selfId);
  }
  for (const window of getAppWindows()) {
    const aside = getFrameMachinesAside(window);
    if (!aside?.includes(selfId) || window.isDestroyed()) continue;
    const next: string[] = [];
    for (const rawId of aside) {
      const id = rawId === selfId ? LOCAL_CONNECTION_ID : rawId;
      if (!next.includes(id)) next.push(id);
    }
    setFrameMachinesAside(window, next);
    mainEvents.emit('frame-layout-changed', window);
  }
}

/**
 * Open `machines` in `window`, a new frame: the shown machine's view starts at
 * once on its saved page; the others connect now and start in the background
 * once it is ready, as each one connects. With the rail lab off the frame
 * keeps only the machine it shows. Returns the shown machine's renderer.
 */
function openFrame(
  window: BrowserWindowType,
  machines: FrameMachineSession[],
  selectedId: string,
): Electron.WebContents | null {
  if (window.isDestroyed()) return null;
  const ids: string[] = [];
  const routes = new Map<string, string>();
  for (const machine of machines) {
    if (ids.includes(machine.id)) continue;
    if (ids.length >= MACHINE_RAIL_MAX_MACHINES) break;
    ids.push(machine.id);
    if (machine.route?.startsWith('/')) routes.set(machine.id, machine.route);
  }
  if (ids.length === 0) return null;
  const selected = ids.includes(selectedId) ? selectedId : ids[0];
  const machineIds = !hasWorkspaceSidebar(window) && isMachineRailEnabled() ? ids : [selected];
  observeWindow(window);
  clearTransition(window);
  restoredRoutes.set(window, routes);
  writeWindowRail(window, { machineIds, selectedId: selected });
  // With the rail off the frame still saves its other machines.
  setFrameMachinesAside(window, hasWorkspaceSidebar(window) || isMachineRailEnabled() ? null : ids);
  applySelection(window);
  broadcastState(window);
  ensureFramePage(window);
  if (hasWorkspaceSidebar(window)) ensureBenchPolling(window);
  const others = machineIds.filter((id) => id !== selected);
  if (others.length > 0) {
    void startOthers(window, selected, others).catch((error: unknown) =>
      logger.warn("Failed to start a frame's other machines", {
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  }
  return viewsOf(window).get(selected)?.webContents ?? null;
}

/** Connect a new frame's other machines, then preload them once the shown one is ready. */
async function startOthers(
  window: BrowserWindowType,
  selected: string,
  others: string[],
): Promise<void> {
  for (const id of others) void connectQuietly(id);
  const shown = viewsOf(window).get(selected);
  if (shown) await whenReady(shown.webContents);
  await preloadMachines(window, others);
}

/**
 * The rail lab was turned off: a frame keeps only the machine it shows, and
 * keeps the others aside for its saved layout and for the rail's return.
 */
function resetWindow(window: BrowserWindowType): void {
  const rail = readWindowRail(window);
  if (rail.machineIds.length === 0) return;
  const keep = rail.machineIds.includes(rail.selectedId) ? rail.selectedId : rail.machineIds[0];
  clearTransition(window);
  writeWindowRail(window, { machineIds: [keep], selectedId: keep });
  setFrameMachinesAside(window, rail.machineIds);
  layoutViews(window);
  applySelection(window);
  for (const id of [...viewsOf(window).keys()]) if (id !== keep) destroyView(window, id);
  for (const id of rail.machineIds) if (id !== keep) releaseMachine(id);
}

async function setEnabled(next: boolean): Promise<void> {
  if (next === isMachineRailEnabled()) return;
  await setLocalPref(ENABLED_PREF, next);
  setMachineRailEnabledFlag(next);
  for (const window of getAppWindows()) {
    if (window.isDestroyed() || hasWorkspaceSidebar(window)) continue;
    if (!next) resetWindow(window);
    else {
      restoreMachinesAside(window);
      ensureFramePage(window);
    }
    broadcastState(window);
    pushBackdrop(window);
  }
}

/** The rail is back on: a frame takes back the machines it kept aside, loading them in the background. */
function restoreMachinesAside(window: BrowserWindowType): void {
  const aside = getFrameMachinesAside(window);
  setFrameMachinesAside(window, null);
  const rail = readWindowRail(window);
  if (!aside || !aside.includes(rail.selectedId)) return;
  const machineIds = aside.slice(0, MACHINE_RAIL_MAX_MACHINES);
  if (!machineIds.includes(rail.selectedId)) machineIds[machineIds.length - 1] = rail.selectedId;
  writeWindowRail(window, { machineIds, selectedId: rail.selectedId });
  layoutViews(window);
  const others = machineIds.filter((id) => id !== rail.selectedId);
  void startOthers(window, rail.selectedId, others).catch((error: unknown) =>
    logger.warn("Failed to start a frame's other machines", {
      error: error instanceof Error ? error.message : String(error),
    }),
  );
}

/** Reads the persisted setting once at startup: on unless turned off; a failed read keeps it off. */
export async function loadMachineRailEnabled(): Promise<void> {
  try {
    setMachineRailEnabledFlag((await getStrictLocalPref(ENABLED_PREF)) !== false);
  } catch {
    setMachineRailEnabledFlag(false);
  }
}

function windowOf(sender: Electron.WebContents): BrowserWindowType {
  const window = getWindowForWebContents(sender);
  if (!window || window.isDestroyed()) throw new Error('No window for this request');
  return window;
}

/**
 * The frame whose machine view sent a request. Requests that report a machine
 * view's own progress (ready, shown, health, backdrop) must come from one of
 * its machine views, never the frame page.
 */
function viewWindowOf(sender: Electron.WebContents): BrowserWindowType {
  const window = windowOf(sender);
  if (!isFrameWindow(window) || !isMachineViewOf(window, sender)) {
    throw new Error('Only a machine view may send this request');
  }
  return window;
}

/**
 * The frame whose standalone frame page sent a request.
 */
function framePageWindowOf(sender: Electron.WebContents): BrowserWindowType {
  const window = windowOf(sender);
  if (!isFrameWindow(window) || window.webContents !== sender) {
    throw new Error('Only the frame page may send this request');
  }
  return window;
}

/**
 * The frame whose frame page OR one of its machine views sent a rail command
 * (e.g. select/reorder from the standalone rail, or keyboard shortcuts from a view).
 */
function railCallerWindowOf(sender: Electron.WebContents): BrowserWindowType {
  const window = windowOf(sender);
  if (
    !isFrameWindow(window) ||
    (window.webContents !== sender && !isMachineViewOf(window, sender))
  ) {
    throw new Error('Only this frame or one of its machine views may send this request');
  }
  return window;
}

function formatFallbackMachineLabel(record: {
  id: string;
  isLocal: boolean;
  guest?: boolean;
  label: string;
  hostname?: string | null;
  host?: string | null;
  port?: number | null;
}): string {
  if (record.guest) return record.hostname?.trim() || record.label || record.id;
  if (record.isLocal) return 'This computer';
  const label = record.label.trim();
  const address = record.host && record.port != null ? `${record.host}:${record.port}` : '';
  const configured = label && label !== address ? label : '';
  return configured || record.hostname?.trim() || label || address || record.id;
}

async function popupNativeAddMenu(window: BrowserWindowType, y: number): Promise<void> {
  if (window.isDestroyed()) return;
  const directory = await readDirectorySafe();
  if (window.isDestroyed()) return;
  const rail = readWindowRail(window);
  const inRail = new Set(rail.machineIds);
  const template: MenuItemConstructorOptions[] = [];
  const candidates = directory.connections.filter(
    (c) => !c.displayOnly && c.daemonMode !== 'node' && !inRail.has(c.id),
  );
  if (candidates.length > 0) {
    template.push({ label: 'Add machine', enabled: false });
    for (const candidate of candidates) {
      template.push({
        label: formatFallbackMachineLabel(candidate),
        click: () => void addMachine(window, candidate.id).catch(() => {}),
      });
    }
  }
  const guestCandidates = directory.guestSessions.filter((g) => !inRail.has(g.id));
  if (guestCandidates.length > 0) {
    if (template.length > 0) template.push({ type: 'separator' });
    template.push({ label: 'Guest sessions', enabled: false });
    for (const guest of guestCandidates) {
      template.push({
        label: guest.hostname?.trim() || guest.label || guest.id,
        click: () => void addMachine(window, guest.id).catch(() => {}),
      });
    }
  }
  if (rail.machineIds.length > 0) {
    if (template.length > 0) template.push({ type: 'separator' });
    template.push({ label: 'Remove from rail', enabled: false });
    const snapshot = buildFrameRailSnapshot(window, directory);
    for (const item of snapshot.items) {
      template.push({
        label: formatFallbackMachineLabel(item),
        click: () => removeMachine(window, item.id),
      });
    }
  }
  if (template.length === 0) return;
  Menu.buildFromTemplate(template).popup({
    window,
    x: MACHINE_RAIL_WIDTH_PX,
    y: Math.max(0, Math.round(y)),
  });
}

async function popupNativeItemMenu(
  window: BrowserWindowType,
  id: string,
  y: number,
): Promise<void> {
  if (window.isDestroyed()) return;
  const directory = await readDirectorySafe();
  if (window.isDestroyed()) return;
  const item = buildFrameRailSnapshot(window, directory).items.find((entry) => entry.id === id);
  if (!item) return;
  const statusLabel =
    item.status === 'connected'
      ? 'Connected'
      : item.status === 'connecting'
        ? 'Connecting'
        : 'Standby';
  const template: MenuItemConstructorOptions[] = [
    { label: `Status: ${statusLabel}`, enabled: false },
    { type: 'separator' },
  ];
  if (item.updatable && deps?.updateBackend) {
    template.push({
      label: item.updating ? 'Updating…' : 'Update daemon',
      enabled: !item.updating,
      click: () => void deps?.updateBackend?.(id).catch(() => {}),
    });
  }
  template.push({
    label: 'Remove from rail',
    click: () => removeMachine(window, id),
  });
  Menu.buildFromTemplate(template).popup({
    window,
    x: MACHINE_RAIL_WIDTH_PX,
    y: Math.max(0, Math.round(y)),
  });
}

function assertEnabled(): void {
  if (!isMachineRailEnabled()) throw new Error('The machine rail is turned off');
}

function setDesktopView(window: BrowserWindowType, viewId: DesktopViewId) {
  if (!customViewsEnabled() || stateOf(window).pendingId || getWindowViewId(window) === viewId)
    return;
  setWindowViewId(window, viewId);
  if (hasWorkspaceSidebar(window)) {
    ensureFramePage(window);
    ensureBenchPolling(window);
  }
  layoutViews(window);
  pushBackdrop(window);
  broadcastState(window);
  deps?.refreshViewMenu?.();
}

export function windowViewOptions(window: BrowserWindowType | null) {
  if (!customViewsEnabled() || !window || window.isDestroyed() || !isFrameWindow(window))
    return undefined;
  return {
    viewId: getWindowViewId(window),
    setView(id: DesktopViewId) {
      if (!window.isDestroyed() && window.isFocused() && !stateOf(window).pendingId)
        setDesktopView(window, id);
      else deps?.refreshViewMenu?.();
    },
  };
}

export function registerMachineRailHandlers(railDeps: MachineRailDeps): void {
  connectedFeed?.();
  connectedFeed = null;
  directoryListenersDisposer?.();
  directoryListenersDisposer = null;
  for (const wait of [...connectionWaits]) wait.finish(null);
  deps = railDeps;
  const onDirectoryChanged = (): void => refreshAllFrameRails();
  const disposers = [
    mainEvents.on('connections-changed', onDirectoryChanged),
    mainEvents.on('guest-sessions-changed', onDirectoryChanged),
    mainEvents.on('machine-rail-updating-changed', onDirectoryChanged),
  ];
  directoryListenersDisposer = () => {
    for (const dispose of disposers) dispose();
  };
  setMachineRailRendererStarter(startRendererFor);
  setMachineRailShower(showRailMachineFor);
  setFrameOpener(openFrame);
  setFrameMachineCommands({
    select: selectMachineInFrame,
    add: (window, id) => openInvitedMachineInWindow(window, id),
  });
  ipcMain.handle(
    MACHINE_RAIL.SET_CUSTOM_VIEWS,
    createValidatedHandler(
      MachineRailSetEnabledSchema,
      async (event, { enabled }) => {
        const sender = windowOf(event.sender);
        await setLocalPref('labsCustomViews', enabled);
        setCustomViewsEnabled(enabled);
        for (const frame of getAppWindows()) {
          if (frame.isDestroyed() || !isFrameWindow(frame)) continue;
          if (!enabled && getWindowViewId(frame) !== 'default') {
            setWindowViewId(frame, 'default');
            layoutViews(frame);
          }
          broadcastState(frame);
        }
        railDeps.refreshViewMenu?.();
        return stateOf(sender);
      },
      MACHINE_RAIL.SET_CUSTOM_VIEWS,
    ),
  );
  ipcMain.handle(
    MACHINE_RAIL.SET_DESKTOP_VIEW,
    createValidatedHandler(
      z.object({ viewId: z.string().optional() }).optional(),
      async (event, data) => {
        const window = windowOf(event.sender);
        if (getShownRendererWebContents(window) === event.sender)
          setDesktopView(
            window,
            data?.viewId
              ? desktopView(data.viewId).id
              : hasWorkspaceSidebar(window)
                ? 'default'
                : 'bench',
          );
        return stateOf(window);
      },
      MACHINE_RAIL.SET_DESKTOP_VIEW,
    ),
  );
  ipcMain.handle(
    MACHINE_RAIL.GET_STATE,
    createValidatedHandler(
      EmptySchema,
      async (event) => stateOf(windowOf(event.sender)),
      MACHINE_RAIL.GET_STATE,
    ),
  );
  ipcMain.handle(
    MACHINE_RAIL.GET_FRAME_RAIL,
    createValidatedHandler(
      EmptySchema,
      async (event) => {
        const window = framePageWindowOf(event.sender);
        const directory = await readDirectorySafe();
        return buildFrameRailSnapshot(window, directory);
      },
      MACHINE_RAIL.GET_FRAME_RAIL,
    ),
  );
  ipcMain.handle(
    MACHINE_RAIL.SELECT,
    createValidatedHandler(
      MachineRailMachineSchema,
      async (event, { id }) => {
        assertEnabled();
        return selectMachine(railCallerWindowOf(event.sender), id);
      },
      MACHINE_RAIL.SELECT,
    ),
  );
  ipcMain.handle(
    MACHINE_RAIL.ADD,
    createValidatedHandler(
      MachineRailMachineSchema,
      async (event, { id }) => {
        assertEnabled();
        return addMachine(viewWindowOf(event.sender), id);
      },
      MACHINE_RAIL.ADD,
    ),
  );
  ipcMain.handle(
    MACHINE_RAIL.REMOVE,
    createValidatedHandler(
      MachineRailMachineSchema,
      async (event, { id }) => {
        assertEnabled();
        return removeMachine(viewWindowOf(event.sender), id);
      },
      MACHINE_RAIL.REMOVE,
    ),
  );
  ipcMain.handle(
    MACHINE_RAIL.REORDER,
    createValidatedHandler(
      MachineRailReorderSchema,
      async (event, { machineIds }) => {
        assertEnabled();
        return reorderMachines(railCallerWindowOf(event.sender), machineIds);
      },
      MACHINE_RAIL.REORDER,
    ),
  );
  ipcMain.handle(
    MACHINE_RAIL.OPEN_APPLICATION_MENU,
    createValidatedHandler(
      EmptySchema,
      async (event) => {
        const window = framePageWindowOf(event.sender);
        if (process.platform === 'win32' && window.isFocused() && isRailShown(window)) {
          getShownRendererWebContents(window).focus();
          Menu.getApplicationMenu()?.popup({ window, x: 0, y: WINDOW_TITLEBAR_HEIGHT_PX });
        }
        return { ok: true };
      },
      MACHINE_RAIL.OPEN_APPLICATION_MENU,
    ),
  );
  ipcMain.handle(
    MACHINE_RAIL.OPEN_ADD_MENU,
    createValidatedHandler(
      MachineRailOpenAddMenuSchema,
      async (event, { y }) => {
        assertEnabled();
        const window = framePageWindowOf(event.sender);
        const { selectedId } = readWindowRail(window);
        if (
          isMachineReady(window, selectedId) &&
          sendPopupCommand(window, { kind: 'add-menu', y })
        ) {
          const shown = getShownRendererWebContents(window);
          if (window.isFocused() && shown !== window.webContents && !shown.isDestroyed()) {
            shown.focus();
          }
          return { ok: true };
        }
        await popupNativeAddMenu(window, y);
        return { ok: true };
      },
      MACHINE_RAIL.OPEN_ADD_MENU,
    ),
  );
  ipcMain.handle(
    MACHINE_RAIL.OPEN_ITEM_MENU,
    createValidatedHandler(
      MachineRailOpenItemMenuSchema,
      async (event, { id, y }) => {
        assertEnabled();
        const window = framePageWindowOf(event.sender);
        const { selectedId, machineIds } = readWindowRail(window);
        if (!machineIds.includes(id)) return { ok: true };
        if (
          isMachineReady(window, selectedId) &&
          sendPopupCommand(window, { kind: 'item-menu', id, y })
        ) {
          const shown = getShownRendererWebContents(window);
          if (window.isFocused() && shown !== window.webContents && !shown.isDestroyed()) {
            shown.focus();
          }
          return { ok: true };
        }
        await popupNativeItemMenu(window, id, y);
        return { ok: true };
      },
      MACHINE_RAIL.OPEN_ITEM_MENU,
    ),
  );
  ipcMain.handle(
    MACHINE_RAIL.SET_TOOLTIP,
    createValidatedHandler(
      MachineRailSetTooltipSchema,
      async (event, { tooltip }) => {
        const window = framePageWindowOf(event.sender);
        sendPopupCommand(
          window,
          tooltip
            ? { kind: 'tooltip', label: tooltip.label, y: tooltip.y }
            : { kind: 'tooltip-clear' },
        );
        return { ok: true };
      },
      MACHINE_RAIL.SET_TOOLTIP,
    ),
  );
  ipcMain.handle(
    MACHINE_RAIL.CLOSE_POPUPS,
    createValidatedHandler(
      EmptySchema,
      async (event) => {
        const window = framePageWindowOf(event.sender);
        sendPopupCommand(window, { kind: 'close' });
        return { ok: true };
      },
      MACHINE_RAIL.CLOSE_POPUPS,
    ),
  );
  ipcMain.handle(
    MACHINE_RAIL.FOCUS_SHOWN,
    createValidatedHandler(
      EmptySchema,
      async (event) => {
        const window = framePageWindowOf(event.sender);
        const shown = getShownRendererWebContents(window);
        if (shown !== window.webContents && !shown.isDestroyed()) shown.focus();
        return { ok: true };
      },
      MACHINE_RAIL.FOCUS_SHOWN,
    ),
  );
  ipcMain.handle(
    MACHINE_RAIL.SHOWN,
    createValidatedHandler(
      EmptySchema,
      async (event) => {
        completeReveal(viewWindowOf(event.sender), event.sender);
        return { ok: true };
      },
      MACHINE_RAIL.SHOWN,
    ),
  );
  ipcMain.handle(
    MACHINE_RAIL.HEALTH,
    createValidatedHandler(
      MachineRailHealthSchema,
      async (event, { degraded }) => {
        const id = getBackendIdForWebContents(event.sender);
        if (degradedMachines.has(id) === degraded) return { ok: true };
        if (degraded) degradedMachines.add(id);
        else degradedMachines.delete(id);
        if (isMachineRailEnabled()) broadcastToRailsOf(id);
        return { ok: true };
      },
      MACHINE_RAIL.HEALTH,
    ),
  );
  ipcMain.handle(
    MACHINE_RAIL.READY,
    createValidatedHandler(
      EmptySchema,
      async (event) => {
        markReady(viewWindowOf(event.sender), event.sender);
        return { ok: true };
      },
      MACHINE_RAIL.READY,
    ),
  );
  // A toast from a machine that is not shown appears in the one that is.
  ipcMain.handle(
    MACHINE_RAIL.FORWARD_TOAST,
    createValidatedHandler(
      MachineRailForwardToastSchema,
      async (event, { kind, message, description }) => {
        const window = windowOf(event.sender);
        if (!isMachineRailEnabled() || isShownRenderer(window, event.sender)) {
          return { forwarded: false };
        }
        const toast: MachineRailToastEvent = {
          kind,
          message,
          ...(description !== undefined ? { description } : {}),
          machineId: getBackendIdForWebContents(event.sender),
        };
        getShownRendererWebContents(window).send(MACHINE_RAIL.TOAST, toast);
        return { forwarded: true };
      },
      MACHINE_RAIL.FORWARD_TOAST,
    ),
  );
  ipcMain.handle(
    MACHINE_RAIL.BACKDROP,
    createValidatedHandler(
      MachineRailBackdropSchema,
      async (event, backdrop) => {
        backdrops.set(event.sender, backdrop);
        const window = viewWindowOf(event.sender);
        if (isShownRenderer(window, event.sender)) pushBackdrop(window);
        return { ok: true };
      },
      MACHINE_RAIL.BACKDROP,
    ),
  );
  ipcMain.handle(
    MACHINE_RAIL.GET_BACKDROP,
    createValidatedHandler(
      EmptySchema,
      async (event) => frameBackdrop(windowOf(event.sender)),
      MACHINE_RAIL.GET_BACKDROP,
    ),
  );
  ipcMain.handle(
    MACHINE_RAIL.GET_FRAME_BENCH,
    createValidatedHandler(
      EmptySchema,
      async (event) => {
        const window = framePageWindowOf(event.sender);
        if (hasWorkspaceSidebar(window)) ensureBenchPolling(window);
        const directory = await readDirectorySafe();
        return buildFrameBenchSnapshot(window, directory);
      },
      MACHINE_RAIL.GET_FRAME_BENCH,
    ),
  );
  ipcMain.handle(
    MACHINE_RAIL.TRUSTED_SHELL,
    createValidatedHandler(
      z.object({ digest: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
      async (event, { digest }) => {
        const window = railCallerWindowOf(event.sender);
        if (
          !customViewsEnabled() ||
          !installedViewService ||
          !hasWorkspaceSidebar(window) ||
          !event.senderFrame ||
          event.senderFrame !== event.sender.mainFrame ||
          !isTrustedRendererUrl(event.senderFrame.url) ||
          trustedShellDigest(installedViews, getWindowViewId(window)) !== digest
        )
          throw new Error('Trusted shells require an active approved Bench window');
        const frame = event.senderFrame;
        const shell = await installedViewService.trustedShell(digest);
        if (
          event.sender.isDestroyed() ||
          frame !== event.sender.mainFrame ||
          !isTrustedRendererUrl(frame.url) ||
          !customViewsEnabled() ||
          !hasWorkspaceSidebar(window) ||
          trustedShellDigest(installedViews, getWindowViewId(window)) !== digest
        )
          throw new Error('Shell no longer active');
        // Register only the approved factory in the requesting document. No
        // renderer eval, script URL, or relaxation of the production CSP.
        activatedShells.add(digest);
        await frame.executeJavaScript(
          '"use strict"; globalThis[Symbol.for("intent.view.' +
            digest +
            '")] = (' +
            shell.js +
            '\n);void 0;',
        );
        return { digest, css: shell.css };
      },
      MACHINE_RAIL.TRUSTED_SHELL,
    ),
  );
  ipcMain.handle(
    MACHINE_RAIL.INSTALLED_VIEWS,
    createValidatedHandler(
      viewRequestSchema,
      async (event, request) => {
        const window = viewWindowOf(event.sender);
        if (
          !customViewsEnabled() ||
          !installedViewService ||
          event.senderFrame !== event.sender.mainFrame ||
          !isTrustedRendererUrl(event.senderFrame.url) ||
          (request.action !== 'load' && getShownRendererWebContents(window) !== event.sender)
        )
          throw new Error(
            'Installed views require the shown app renderer and enabled Labs setting',
          );
        if (request.action === 'development') {
          const selected = await showOpenDialog(window, { properties: ['openDirectory'] });
          if (!selected.canceled && selected.filePaths[0]) {
            await installedViewService.installDevelopment(
              selected.filePaths[0],
              async ({ repository, manifest }) => {
                const answer = await dialog.showMessageBox(window, {
                  type: 'warning',
                  message: m.settings_views_developmentTrust(),
                  detail: [
                    repository,
                    manifest.name,
                    manifest.shellApi
                      ? m.settings_views_developmentFull()
                      : manifest.permissions.join(', '),
                  ].join('\n'),
                  buttons: [
                    m.settings_views_shellTrustCancel(),
                    m.settings_views_shellTrustApprove(),
                  ],
                  defaultId: 0,
                  cancelId: 0,
                  noLink: true,
                });
                return (
                  answer.response === 1 &&
                  customViewsEnabled() &&
                  !window.isDestroyed() &&
                  getShownRendererWebContents(window) === event.sender &&
                  event.senderFrame === event.sender.mainFrame &&
                  isTrustedRendererUrl(event.senderFrame.url)
                );
              },
            );
          }
          const result = await installedViewService.request({ action: 'list' });
          refreshInstalledViews(result.views);
          return result;
        }
        const response = await installedViewService.request(request);
        if (request.action !== 'list' && request.action !== 'load' && request.action !== 'preview')
          refreshInstalledViews(response.views);
        return response;
      },
      MACHINE_RAIL.INSTALLED_VIEWS,
    ),
  );
  ipcMain.handle(
    MACHINE_RAIL.BENCH_REPORT,
    createValidatedHandler(
      BenchReportSchema,
      async (event, report) => {
        const window = viewWindowOf(event.sender);
        const normalized: BenchRendererReport = {
          ...report,
          rows: report.rows.map((row) => ({
            ...row,
            status: row.status as BenchSidebarRow['status'],
          })),
        };
        benchReports.set(event.sender, normalized);
        deliverAssistant(window, event.sender);
        if (
          normalized.connectionId &&
          normalized.connectionId === readWindowRail(window).selectedId
        ) {
          benchRemoteCache.set(normalized.connectionId, {
            rows: normalized.rows.map((row) => ({
              ...row,
              connection: normalized.connectionId,
              host: normalized.hostLabel,
            })),
            host: normalized.hostLabel,
            updatedAt: Date.now(),
            retryAfter: 0,
          });
          benchRemoteUnavailable.delete(normalized.connectionId);
        }
        if (hasWorkspaceSidebar(window)) {
          ensureBenchPolling(window);
          pushFrameBench(window);
        }
        return { ok: true };
      },
      MACHINE_RAIL.BENCH_REPORT,
    ),
  );
  ipcMain.handle(
    MACHINE_RAIL.BENCH_ACTION,
    createValidatedHandler(
      BenchActionSchema,
      async (event, action: FrameBenchAction) => {
        const window = framePageWindowOf(event.sender);
        if (!hasWorkspaceSidebar(window) || window.isDestroyed()) return { ok: true };
        const shown = getShownRendererWebContents(window);
        const shownId = readWindowRail(window).selectedId;
        switch (action.type) {
          case 'openAssistant': {
            const id = action.connection ?? LOCAL_CONNECTION_ID;
            if (id !== LOCAL_CONNECTION_ID && !(await deps?.listMachineIds())?.includes(id))
              throw new Error('Unknown Assistant machine');
            if (window.isDestroyed() || !hasWorkspaceSidebar(window)) return { ok: false };
            const { target, shown } = showAssistantMachine(window, id);
            pendingAssistant.set(window, target);
            void shown.then((selected) => {
              if (selected) deliverAssistant(window, target);
              else if (pendingAssistant.get(window) === target) pendingAssistant.delete(window);
            });
            return { ok: true };
          }
          case 'setSidebarWidth': {
            setBenchSidebarWidthPx(window, action.width);
            layoutViews(window);
            pushFrameBench(window);
            return { ok: true };
          }
          case 'openWorkspace': {
            pendingAssistant.delete(window);
            const targetConnection = action.connection || shownId;
            benchOptimisticSelection.set(window, {
              connectionId: targetConnection,
              workspaceId: action.workspaceId,
              view: 'workspace',
              setAt: Date.now(),
            });
            pushFrameBench(window);
            if (!targetConnection || targetConnection === shownId) {
              sendBenchCommand(
                window,
                {
                  type: 'openWorkspace',
                  workspaceId: action.workspaceId,
                  ...(action.agentId ? { agentId: action.agentId } : {}),
                },
                shown,
              );
            } else {
              void connectQuietly(targetConnection);
              openBenchWorkspaceInFrame(
                window,
                targetConnection,
                action.workspaceId,
                shown,
                action.agentId,
              );
            }
            return { ok: true };
          }
          case 'setView': {
            pendingAssistant.delete(window);
            const current = benchReports.get(shown);
            benchOptimisticSelection.set(window, {
              connectionId: shownId,
              workspaceId: current?.workspaceId ?? '',
              view: action.view,
              setAt: Date.now(),
            });
            pushFrameBench(window);
            sendBenchCommand(window, { type: 'setView', view: action.view }, shown);
            return { ok: true };
          }
          case 'newWorkspace':
          case 'openSettings':
          case 'zoomToggle':
          case 'newBrowser':
          case 'newTerminal':
          case 'toggleVoice': {
            sendBenchCommand(window, { type: action.type }, shown);
            return { ok: true };
          }
          case 'togglePin': {
            if (!action.connection || action.connection === shownId) {
              sendBenchCommand(
                window,
                { type: 'togglePin', workspaceId: action.workspaceId },
                shown,
              );
            }
            return { ok: true };
          }
          case 'reconnectRemote': {
            refreshBenchRemoteHosts(window, true);
            return { ok: true };
          }
          case 'setWorkspaceLabel': {
            sendBenchCommand(window, {
              type: 'workspaceMenuAction',
              connection: action.connection,
              workspaceId: action.workspaceId,
              action: action.label === null ? 'label-clear' : 'label:' + action.label,
            });
            return { ok: true };
          }
          case 'openWorkspaceMenu': {
            const template: MenuItemConstructorOptions[] = action.items.map((item) =>
              item.separator
                ? { type: 'separator' }
                : {
                    label: item.label,
                    type: item.checked !== undefined ? 'checkbox' : 'normal',
                    checked: item.checked,
                    enabled: item.enabled ?? true,
                    click: () => {
                      // Rename and New label open a text prompt in the machine view;
                      // move keyboard focus off the frame page so the field takes
                      // typing. The click comes from this window, so raising it is fine.
                      if (item.id === 'rename' || item.id === 'label-new') {
                        const contents = getShownRendererWebContents(window);
                        if (contents !== window.webContents && !contents.isDestroyed())
                          contents.focus();
                      }
                      sendBenchCommand(window, {
                        type: 'workspaceMenuAction',
                        connection: action.connection,
                        workspaceId: action.workspaceId,
                        action: item.id,
                        title: action.title,
                      });
                    },
                  },
            );
            Menu.buildFromTemplate(template).popup({
              window,
              x: Math.round(action.x),
              y: Math.round(action.y),
            });
            return { ok: true };
          }
        }
      },
      MACHINE_RAIL.BENCH_ACTION,
    ),
  );
  ipcMain.handle(
    MACHINE_RAIL.SEND_LOCAL_ASSISTANT,
    createValidatedHandler(
      SendLocalAssistantSchema,
      async (event, { text }) => sendLocalAssistantMessage(viewWindowOf(event.sender), text),
      MACHINE_RAIL.SEND_LOCAL_ASSISTANT,
    ),
  );
  ipcMain.handle(
    MACHINE_RAIL.LOCAL_ASSISTANT_RESULT,
    createValidatedHandler(
      LocalAssistantResultSchema,
      async (event, { requestId, ok }) => {
        const reply = localAssistantReplies.get(requestId);
        if (reply?.target === event.sender) reply.settle(ok);
        return { ok: true };
      },
      MACHINE_RAIL.LOCAL_ASSISTANT_RESULT,
    ),
  );
  ipcMain.handle(
    MACHINE_RAIL.SET_ENABLED,
    createValidatedHandler(
      MachineRailSetEnabledSchema,
      async (event, { enabled }) => {
        await setEnabled(enabled);
        return stateOf(windowOf(event.sender));
      },
      MACHINE_RAIL.SET_ENABLED,
    ),
  );
}
