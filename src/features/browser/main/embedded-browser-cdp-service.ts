import { isDockLoopbackHostname } from '../../../shared/dock-shortcuts';
/**
 * Embedded Browser CDP Service
 *
 * Provides CDP (Chrome DevTools Protocol) access to embedded browser webviews
 * via Electron's webContents.debugger API.
 *
 * This is a secure alternative to --remote-debugging-port as it doesn't expose
 * a network port - only the main process can access the debugger.
 */

import { webContents, ipcMain, type WebContents } from 'electron';
import { getStrictBackendBindingForWebContents } from '../../../main/window-backend';
import { Logger } from '../../../shared/logger';
import { IPC_CHANNELS } from '../../../shared/ipc-registry';
import {
  BROWSER_VIEWPORT_MAX_PX,
  BROWSER_VIEWPORT_MIN_PX,
  clampBrowserViewportDimension,
  isBrowserEmulatedSize,
  isBrowserTabViewport,
  type BrowserTabViewport,
} from '../../../shared/ipc/workspace-command-payloads';
// Browser commands reach windows with ANY_HOST: this service has no host for
// a tab's workspace yet (tabs are keyed by workspace id alone). Threading the
// owning backend id through would let these sends target one host.
import {
  getRendererWebContentsForWorkspace,
  getWindowIdsForWorkspace,
  sendToWorkspaceWindows,
} from '../../system/main/system.ipc';
import { ANY_HOST } from '../../system/main/window-workspace-tracking';
import { type InputAction } from './browser-input';
import { runWebviewIsolatedInput } from './browser-webview-input';
import {
  answerFileChooser,
  enableFileChooserInterception,
  type FileChooserOpenedParams,
} from './browser-file-chooser';

const logger = new Logger('EmbeddedBrowserCdp');
/** Packaged-build breadcrumbs for agent background hosting (intent-hq/intent#7855). */
const hostingLogger = new Logger('BrowserHosting');

/**
 * Default emulated viewport for agent-owned tabs whose size is unknown
 * (agent openTab without an explicit width, or ownership rehydrated from a
 * persisted layout after restart) — the standard desktop viewport
 * (monorepo#2857).
 */
export const DEFAULT_AGENT_VIEWPORT = { width: 1280, height: 800 } as const;

/**
 * Emulated viewport dimension bounds for agent-owned tabs (docs/protocol
 * §5.9). Live openTab/claimTab/resizeTab requests are validated against
 * these by the action schema; rehydration from a persisted layout clamps
 * into the same range so a hand-edited/corrupt layout file cannot replay
 * extreme sizes into CDP emulation (monorepo#2857).
 */
export const AGENT_VIEWPORT_MIN_PX = BROWSER_VIEWPORT_MIN_PX;
export const AGENT_VIEWPORT_MAX_PX = BROWSER_VIEWPORT_MAX_PX;

const clampViewportDimension = clampBrowserViewportDimension;

/**
 * How long (ms) to wait for a tab's webview to mount and register after an
 * openTab/focusTab request. Registration fires on the webview's dom-ready,
 * so slow page loads (e.g. dev servers over a tunnel) need a generous bound.
 */
const TAB_REGISTRATION_TIMEOUT_MS = 15_000;

/**
 * How long (ms) to wait for the Page-domain screenshot CDP commands
 * (Page.getLayoutMetrics / Page.captureScreenshot) before falling back to
 * webContents.capturePage(). On some guests the debugger's Page domain never
 * answers even while Runtime/Accessibility commands work, hanging screenshot
 * until the caller's budget kills it (intent-hq/monorepo#3154).
 */
const SCREENSHOT_CDP_TIMEOUT_MS = 5_000;

/** Cap for the mouse-release cleanup of an input action (intent#9266). */
const INPUT_RELEASE_TIMEOUT_MS = 2_000;

/**
 * How long (ms) to wait for the webContents.capturePage() fallback. On a
 * guest whose compositor produces no frames (e.g. viewport-culled or
 * occluded surfaces) capturePage() never settles, so an unbounded fallback
 * would eat the caller's whole reverse-request budget after the CDP path
 * already burned its timeouts (intent-hq/monorepo#3366).
 */
const SCREENSHOT_CAPTURE_PAGE_TIMEOUT_MS = 5_000;

/**
 * Per-request options for the capture ops (screenshot / evaluate /
 * getAccessibilityTree). `deadline` is an absolute epoch-ms instant by which
 * the enclosing request must have answered (intent-hq/intent#4835): every
 * stage's timeout is clamped to the time remaining, so a slow mount + CDP +
 * fallback chain reports a truthful stage error before the daemon's reverse
 * deadline instead of overrunning into a bare "reverse request timed out".
 */
interface CaptureOptions {
  deadline?: number;
}

/** Structured cause of a failed capture stage (intent-hq/intent#4835). */
export type CaptureErrorCode = 'not-painting' | 'deadline-exhausted';

/**
 * A capture-stage failure carrying a structured `errorCode` so the action
 * executor can surface it alongside the message. `stage` names the command
 * or fallback that failed.
 */
class CaptureStageError extends Error {
  constructor(
    message: string,
    readonly errorCode: CaptureErrorCode,
    readonly stage: string,
  ) {
    super(message);
    this.name = 'CaptureStageError';
  }
}

/**
 * Timeout for one capture stage: its own cap, clamped to the time left until
 * `deadline` (never negative). `deadlineBound` is true when the deadline, not
 * the cap, is the binding constraint — a timeout then means the request
 * budget ran out, not that the stage itself is unhealthy.
 */
function stageBudget(
  capMs: number,
  deadline: number | undefined,
): { timeoutMs: number; deadlineBound: boolean } {
  if (deadline === undefined) return { timeoutMs: capMs, deadlineBound: false };
  const remaining = Math.max(0, deadline - Date.now());
  return remaining < capMs
    ? { timeoutMs: remaining, deadlineBound: true }
    : { timeoutMs: capMs, deadlineBound: false };
}

/** How long a tab-list request waits for the renderer's reply. */
const LIST_TABS_TIMEOUT_MS = 500;

/**
 * How long an agent-owned tab keeps drawing at full frame rate after its
 * owner's last action (see EmbeddedBrowserCdpService.beginAgentDrawing):
 * long enough to span an agent's gap between tool calls, short enough that
 * an idle background tab goes back to being throttled. @internal Exported for tests.
 */
export const AGENT_DRAWING_IDLE_MS = 30_000;

/**
 * Reply window for tab-list requests right after a window was asked to host
 * the workspace in the background: the reply waits for a cold layout
 * hydration (localStorage restore), which can exceed the usual window.
 */
const ADOPTED_LIST_TABS_TIMEOUT_MS = 5_000;

/** How long an adoption keeps the longer reply window without any reply. */
const ADOPTED_MARKER_TTL_MS = 30_000;

interface TabInfo {
  tabId: string;
  webContentsId: number;
  url?: string;
  requestedUrl?: string;
  title?: string;
}

/** Browser tab info from panel layout (may not have webContentsId if unmounted) */
interface PanelBrowserTab {
  tabId: string;
  url: string;
  /** Original URL before a loopback/tunnel rewrite; absent on legacy/plain tabs. */
  requestedUrl?: string;
  title: string;
  /** Whether the tab may be closed by the user/agent (defaults to true when absent) */
  closable?: boolean;
  /** Persisted owner when the tab is agent-owned (monorepo#2857); null/absent = unowned. */
  ownerAgentId?: string | null;
  /**
   * Persisted emulated viewport when the tab is agent-owned (monorepo#2857);
   * absent on unowned tabs and on layouts persisted before sizes were
   * recorded (those rehydrate at the default viewport).
   */
  emulatedSize?: { width: number; height: number };
  /** Persisted viewport mode; absent legacy values default to fit. */
  viewport?: BrowserTabViewport;
  /**
   * The tab is in the workspace's hidden set (monorepo#3045): alive and
   * CDP-addressable offscreen, but not mounted into any panel. Only
   * agent-owned tabs can be hidden; absent = visible.
   */
  hidden?: boolean;
  /**
   * The tab is its panel's active tab, i.e. the only one the panel can paint
   * (a mounted-but-inactive tab renders nothing in the tabless UI). A layout
   * fact, not a paint guarantee. Never set on hidden tabs; absent = not the
   * active tab.
   */
  active?: boolean;
}

/**
 * Persistent ownership record for an agent-owned tab (monorepo#2857).
 * Replaces the former time-based TabLease: ownership never expires and is
 * never transferred — it ends only when the tab is genuinely closed (or the
 * owning agent is deleted; lifecycle handled separately).
 */
interface TabOwnership {
  ownerAgentId: string;
  /**
   * Original URL the agent asked to open, recorded when it differs from the
   * final URL (tunneled opens, where the final URL embeds an ephemeral
   * forward port). Backs the openTab requested-URL dedupe fallback
   * (intent-hq/monorepo#2787).
   */
  requestedUrl?: string;
  /** Emulated viewport size (owned tabs are always emulated, monorepo#2857). */
  emulatedSize: { width: number; height: number };
}

/** Result of an atomic claim attempt (monorepo#2857). */
type ClaimTabResult =
  | { status: 'claimed'; alreadyOwned: boolean }
  | { status: 'already-claimed'; ownerAgentId: string };

/**
 * Browser-tab pages that main owns as a `WebContentsView` (BrowserViewService)
 * instead of a `<webview>` guest. Such a page has no `hostWebContents` and is
 * not of type `webview`, so the service asks this seam instead.
 */
export interface MainOwnedBrowserViews {
  /** Whether `webContentsId` is a live main-owned browser view. */
  owns(webContentsId: number): boolean;
  /** The app renderer that shows the view's tab (the machine view of its window). */
  hostFor(webContentsId: number): WebContents | undefined;
  /**
   * Keep a main-owned view painting while it is not on screen (parked in a
   * hidden window); returns the release, or undefined when not main-owned.
   */
  holdDrawing(webContentsId: number): (() => void) | undefined;
  /** Whether the page is currently parked in the hidden drawing window (not on screen). */
  isParked?(webContentsId: number): boolean;
}

/**
 * Service for managing CDP connections to embedded browser webviews.
 *
 * Responsibilities:
 * - Tab registry: tracks mounted webviews with live webContents
 * - Tab discovery: lists all browser tabs (mounted + unmounted) via panel layout
 * - CDP execution: runs scripts/commands on browser tabs via webContents.debugger
 * - Tab focus: brings unmounted tabs back to life by requesting UI switch
 */
/** Show the in-app open picker in `host`; resolves chosen paths or `null` on cancel. */
type InAppFileChooser = (
  host: WebContents,
  options: { multiple: boolean; accept?: string },
) => Promise<string[] | null>;

class EmbeddedBrowserCdpService {
  /** Map of tabId -> webContentsId */
  private tabRegistry = new Map<string, number>();
  /** Main-owned browser views, when the BrowserViewService is running. */
  private mainOwnedViews: MainOwnedBrowserViews | null = null;
  private registeredWorkspaceOwners = new Map<
    number,
    {
      workspaceId: string;
      host: WebContents;
      binding: NonNullable<ReturnType<typeof getStrictBackendBindingForWebContents>>;
    }
  >();

  /** Set of webContentsIds that have debugger attached */
  private attachedDebuggers = new Set<number>();
  /**
   * The in-app picker for website file choosers, set by main/index.ts only
   * under INTENT_IN_APP_PICKER (injected so this module does not import the
   * main-process dialog graph).
   */
  private inAppFileChooser: InAppFileChooser | null = null;
  /** Tabs whose website file choosers go to the in-app picker (INTENT_IN_APP_PICKER). */
  private fileChooserTabs = new Set<number>();
  /** Of those, the ones whose current CDP session has interception on. */
  private fileChooserArmed = new Set<number>();

  /**
   * Cache of browser tabs from panel layout (includes unmounted tabs),
   * keyed by the workspaceId the request targeted ('' for untargeted
   * broadcasts). Per-workspace keying keeps a timed-out request from
   * falling back to another workspace's tab list.
   */
  private panelBrowserTabsCache = new Map<string, PanelBrowserTab[]>();

  /** Pending resolvers for list-tabs requests, keyed by request ID */
  private pendingListTabsRequests = new Map<
    string,
    {
      workspaceId?: string;
      resolve: (tabs: PanelBrowserTab[]) => void;
      reject: (error: Error) => void;
    }
  >();

  /** Counter for generating unique request IDs */
  private listTabsRequestCounter = 0;

  /**
   * Workspaces a window was just asked to host in the background (see
   * {@link noteWorkspaceAdopted}), keyed to when the marker expires. Their
   * first tab-list request waits {@link ADOPTED_LIST_TABS_TIMEOUT_MS} for
   * the cold layout hydration instead of the usual short reply window.
   */
  private adoptedWorkspaceDeadlines = new Map<string, number>();

  /**
   * Persistent tab ownership registry (monorepo#2857). Key is tabId. Main is
   * the atomic claim arbiter; the renderer persists `ownerAgentId` on the
   * panel-layout tab, and {@link hydrateOwnershipFromPanelTabs} re-seeds this
   * map from renderer replies after a restart.
   */
  private tabOwnership = new Map<string, TabOwnership>();

  /** Per-tab viewport mode for owned and unowned tabs. */
  private tabViewports = new Map<string, BrowserTabViewport>();

  /**
   * Tabs whose current webContents has received a device-metrics override.
   * Cleared whenever that guest's CDP session detaches: Chromium drops the
   * emulation with the session, so a stale entry would misreport the scale
   * the tab is drawn at.
   */
  private tabsWithDeviceMetricsOverride = new Set<string>();

  /** In-flight emulation command per tab (always settles; see applyViewportEmulation). */
  private pendingViewportEmulation = new Map<string, Promise<void>>();

  /**
   * Background-throttling holds taken for in-flight screenshots, keyed by
   * webContents id: the throttling value to restore and how many captures
   * still need the page drawing (see {@link holdCaptureDrawing}).
   */
  private captureDrawingHolds = new Map<
    number,
    { wc: Electron.WebContents; previous: boolean; count: number }
  >();

  /**
   * Agent-activity drawing, keyed by tabId: an agent-owned tab keeps drawing
   * at full frame rate while its owner acts on it and for
   * {@link AGENT_DRAWING_IDLE_MS} after the last action ends (see
   * {@link beginAgentDrawing}). `guest` is the hold on the tab's current
   * webContents; it is absent while the tab is not mounted, and taken as
   * soon as it mounts.
   */
  private agentDrawing = new Map<
    string,
    {
      agentId: string;
      workspaceId?: string;
      inFlight: number;
      timer: ReturnType<typeof setTimeout> | undefined;
      guest?: {
        webContentsId: number;
        host: Electron.WebContents | undefined;
        release: () => void;
        detach: () => void;
      };
      pendingHosts?: {
        hosts: Electron.WebContents[];
        release: () => void;
      };
    }
  >();

  /** WebContents whose debugger 'detach' event is already observed. */
  private debuggerDetachListeners = new Set<number>();
  /** WebContents whose CDP JS dialog suppressor listener is already installed. */
  private dialogSuppressorListeners = new Set<number>();
  /** WebContents whose current CDP session has Page.enable armed for dialog suppression. */
  private dialogPageDomainEnabled = new Set<number>();

  /**
   * Agents whose owned tabs were destroyed via {@link clearAgentTabs}
   * (deletion committed, monorepo#2857). An in-flight LIST_TABS_RESPONSE
   * produced before the renderer purge could otherwise re-hydrate their
   * ownership records; hydration skips tombstoned owners.
   */
  private clearedAgentTombstones = new Set<string>();

  /** Pending resolvers waiting for a tabId to register, keyed by tabId. */
  private registrationWaiters = new Map<string, Set<(registered: boolean) => void>>();

  /**
   * Bounds in device-independent pixels of each tab's visible webview element,
   * converted from renderer CSS pixels using the sending window's zoom factor,
   * keyed by tabId. Used to scale-to-fit emulated (agent-owned) tabs when
   * they are visible in a panel — the emulated viewport keeps its size, only
   * the displayed image is scaled (docs/protocol §5.9). Entries are dropped
   * with the registration when the backing webContents is destroyed and
   * re-reported on remount.
   */
  private tabViewBounds = new Map<string, { width: number; height: number }>();

  constructor() {
    // Listen for browser tab list responses from renderer
    ipcMain.handle(
      IPC_CHANNELS.BROWSER.LIST_TABS_RESPONSE,
      (_event, data: { tabs?: PanelBrowserTab[]; requestId?: string; error?: string } | null) => {
        if (!data || typeof data !== 'object') return;
        logger.debug('Received browser tab list from renderer', {
          count: data.tabs?.length,
          requestId: data.requestId,
          error: data.error,
        });
        if (typeof data.error === 'string') {
          // Truthful error from the renderer (e.g. background layout
          // hydration failed, monorepo#2789): reject the matching request
          // instead of letting it time out as "renderer did not respond".
          // The cache is left untouched. Unlike the resolve path below, an
          // error without a requestId is deliberately dropped (no
          // reject-all-pending semantics): one window's hydration failure
          // must not fail other windows' healthy pending requests.
          if (data.requestId) {
            const pending = this.pendingListTabsRequests.get(data.requestId);
            if (pending) {
              this.pendingListTabsRequests.delete(data.requestId);
              this.adoptedWorkspaceDeadlines.delete(pending.workspaceId ?? '');
              pending.reject(new Error(data.error));
            }
          }
          return;
        }
        if (!Array.isArray(data.tabs)) return;
        // Drop tabs owned by tombstoned (deletion-committed) agents: a
        // reply produced before the renderer purge must not re-enter the
        // cache or re-hydrate ownership (monorepo#2857).
        const tabs = data.tabs.filter(
          (tab) =>
            typeof tab.ownerAgentId !== 'string' ||
            !this.clearedAgentTombstones.has(tab.ownerAgentId),
        );
        // Re-seed the ownership registry from the renderer's persisted
        // layout so ownership survives an app restart (monorepo#2857).
        this.hydrateOwnershipFromPanelTabs(tabs);
        if (data.requestId) {
          // Resolve only the request this reply answers, so concurrent
          // requests for different workspaces never consume each other's
          // tab lists.
          const pending = this.pendingListTabsRequests.get(data.requestId);
          if (pending) {
            this.pendingListTabsRequests.delete(data.requestId);
            this.adoptedWorkspaceDeadlines.delete(pending.workspaceId ?? '');
            this.panelBrowserTabsCache.set(pending.workspaceId ?? '', tabs);
            pending.resolve(tabs);
          }
        } else {
          // Reply without a requestId — resolve all pending requests
          for (const [requestId, pending] of this.pendingListTabsRequests) {
            this.pendingListTabsRequests.delete(requestId);
            this.adoptedWorkspaceDeadlines.delete(pending.workspaceId ?? '');
            this.panelBrowserTabsCache.set(pending.workspaceId ?? '', tabs);
            pending.resolve(tabs);
          }
        }
      },
    );
  }

  /**
   * Request browser tab list from renderer and wait for response.
   *
   * Requires a workspaceId: an untargeted request used to broadcast to ALL
   * windows, letting a caller enumerate tabs in unrelated workspaces'
   * windows (intent-hq/monorepo#2602).
   *
   * Resolves `{ tabs, stale: false }` on a fresh renderer reply. When no
   * reply is coming (nothing received the request, or it timed out), the
   * same-workspace cache answers with `stale: true`; with no cache entry
   * either, this REJECTS instead of fabricating an empty list — "renderer
   * never answered" and "zero tabs" are different answers
   * (intent-hq/monorepo#2756 RC4).
   */
  async requestPanelBrowserTabs(
    workspaceId?: string,
    recoverTabId?: string,
    options: { deadline?: number } = {},
  ): Promise<{ tabs: PanelBrowserTab[]; stale: boolean }> {
    if (typeof workspaceId !== 'string' || workspaceId.length === 0) {
      // i18n-ignore (agent-facing protocol error, not user-facing)
      throw new Error('workspaceId is required to list browser tabs');
    }

    // Generate unique request ID to avoid race conditions
    const requestId = `req-${++this.listTabsRequestCounter}-${Date.now()}`;

    // Create promise that will be resolved when response arrives (or
    // rejected when the renderer reports a truthful error, monorepo#2789).
    const requestPromise = new Promise<{ tabs: PanelBrowserTab[]; stale: boolean }>(
      (resolve, reject) => {
        this.pendingListTabsRequests.set(requestId, {
          workspaceId,
          resolve: (tabs) => resolve({ tabs, stale: false }),
          reject,
        });
      },
    );

    // Send only to windows displaying the requested workspace. The renderer
    // echoes requestId back so the reply resolves this request specifically,
    // not whichever request happens to be pending.
    const delivery = sendToWorkspaceWindows(
      workspaceId,
      IPC_CHANNELS.BROWSER.LIST_TABS_REQUEST,
      {
        requestId,
        workspaceId,
        ...(recoverTabId ? { recoverTabId } : {}),
      },
      ANY_HOST,
    );
    if (!delivery.delivered) {
      // Nothing received the request, so no reply is coming — answer from the
      // same-workspace cache right away instead of waiting for the timeout.
      this.pendingListTabsRequests.delete(requestId);
      const cached = this.panelBrowserTabsCache.get(workspaceId);
      if (!cached) {
        throw new Error(
          // i18n-ignore (agent-facing protocol error, not user-facing)
          `Cannot list browser tabs: workspace ${workspaceId} is not open in any window.`,
        );
      }
      logger.warn('LIST_TABS_REQUEST reached no window; using cached data', {
        workspaceId,
        requestId,
      });
      return { tabs: cached, stale: true };
    }
    logger.debug('Sent LIST_TABS_REQUEST', { workspaceId, requestId });
    const timeoutMs = this.listTabsTimeoutMs(workspaceId, options.deadline);

    // Create per-request timeout promise. The fallback only consults the
    // cache entry for the SAME workspace target, so a timed-out request
    // never answers with another workspace's tab list; without a cache
    // entry it rejects instead of fabricating an empty list.
    const timeoutPromise = new Promise<{ tabs: PanelBrowserTab[]; stale: boolean }>(
      (resolve, reject) => {
        setTimeout(() => {
          if (!this.pendingListTabsRequests.has(requestId)) return;
          this.pendingListTabsRequests.delete(requestId);
          const cached = this.panelBrowserTabsCache.get(workspaceId);
          if (cached) {
            logger.warn('Browser tab list request timed out, using cached data', {
              requestId,
              workspaceId,
            });
            resolve({ tabs: cached, stale: true });
            return;
          }
          logger.warn('Browser tab list request timed out with no cached data', {
            requestId,
            workspaceId,
          });
          reject(
            new Error(
              // i18n-ignore (agent-facing protocol error, not user-facing)
              `Tab list for workspace ${workspaceId} is unavailable: the renderer did not respond and no cached tab list exists.`,
            ),
          );
        }, timeoutMs);
      },
    );

    // Race between response and timeout - each request gets independent timeout
    return Promise.race([requestPromise, timeoutPromise]);
  }

  /**
   * Record that a window was just asked to host `workspaceId` in the
   * background (no window had it open). Its next tab-list requests allow
   * the cold layout hydration up to {@link ADOPTED_LIST_TABS_TIMEOUT_MS}
   * to reply, until a reply arrives or the marker expires.
   */
  noteWorkspaceAdopted(workspaceId: string): void {
    this.adoptedWorkspaceDeadlines.set(workspaceId, Date.now() + ADOPTED_MARKER_TTL_MS);
  }

  /**
   * Reply window for a tab-list request: longer right after an adoption,
   * but never more than half the time left until the caller's `deadline`
   * (the rest is the mount and capture budget), and never below the usual
   * window.
   */
  private listTabsTimeoutMs(workspaceId: string, deadline?: number): number {
    const expiresAt = this.adoptedWorkspaceDeadlines.get(workspaceId);
    if (expiresAt === undefined) return LIST_TABS_TIMEOUT_MS;
    if (Date.now() >= expiresAt) {
      this.adoptedWorkspaceDeadlines.delete(workspaceId);
      return LIST_TABS_TIMEOUT_MS;
    }
    if (deadline === undefined) return ADOPTED_LIST_TABS_TIMEOUT_MS;
    const halfRemaining = Math.floor((deadline - Date.now()) / 2);
    return Math.max(LIST_TABS_TIMEOUT_MS, Math.min(ADOPTED_LIST_TABS_TIMEOUT_MS, halfRemaining));
  }

  /** Connect (or, with null, disconnect) the main-owned browser views. */
  setMainOwnedBrowserViews(views: MainOwnedBrowserViews | null): void {
    this.mainOwnedViews = views;
  }

  /** A browser-tab page: a `<webview>` guest or a main-owned browser view. */
  private isBrowserTabContents(wc: WebContents): boolean {
    return wc.getType() === 'webview' || (this.mainOwnedViews?.owns(wc.id) ?? false);
  }

  /** The app renderer showing a tab page: the guest's host, or the view's machine view. */
  private hostOf(wc: WebContents): WebContents | undefined {
    const host = wc.hostWebContents ?? this.mainOwnedViews?.hostFor(wc.id);
    return host && !host.isDestroyed() ? host : undefined;
  }

  /**
   * Register a browser tab for CDP access. A main-owned view registers when
   * it is created and again after it moves to another window, so the
   * workspace binding follows the new host.
   */
  registerTab(tabId: string, webContentsId: number, workspaceId?: string): void {
    // A dom-ready registration can arrive after its guest has already died.
    // Never replace a live mapping or settle mount waiters with that stale id.
    const wc = webContents.fromId(webContentsId);
    if (!wc || wc.isDestroyed()) return;
    logger.info('Registering browser tab', { tabId, webContentsId });
    if (this.tabRegistry.get(tabId) !== webContentsId) {
      this.tabsWithDeviceMetricsOverride.delete(tabId);
      hostingLogger.info('tab registered', { tabId, webContentsId });
    }
    this.tabRegistry.set(tabId, webContentsId);
    const host = this.hostOf(wc);
    const binding = host && getStrictBackendBindingForWebContents(host);
    if (workspaceId && host && binding) {
      this.registeredWorkspaceOwners.set(webContentsId, { workspaceId, host, binding });
    } else {
      this.registeredWorkspaceOwners.delete(webContentsId);
    }
    // An agent acting on this tab (possibly the action that mounted it on
    // demand) keeps the new guest drawing too.
    if (this.agentDrawing.has(tabId)) this.attachAgentDrawing(tabId);

    // Intent OS: route this page's file uploads through the in-app picker.
    if (this.inAppFileChooser) {
      this.armFileChooser(webContentsId).catch((error: unknown) => {
        logger.warn('Could not intercept file choosers for browser tab', {
          webContentsId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }

    // Owned tabs are always emulated (docs/protocol §5.9): (re)apply the
    // recorded viewport on every registration so emulation survives
    // unmount/remount and offscreen↔visible host handoffs.
    this.applyViewportEmulation(tabId);

    // Resolve any callers waiting for this tab to mount (openTab/focusTab).
    const waiters = this.registrationWaiters.get(tabId);
    if (waiters) {
      this.registrationWaiters.delete(tabId);
      for (const resolve of waiters) resolve(true);
    }

    // Automatically clean up when webContents is destroyed. Only drop the
    // registry entry if the tab still points at THIS webContents — a tab
    // handed off between hosts (offscreen keep-alive ↔ visible panel,
    // monorepo#2789) re-registers with a new webContentsId before the old
    // guest's destroyed event fires, and that newer mapping must survive.
    // Ownership is deliberately NOT cleared here: a destroyed webContents
    // also happens on unmount (panel caching), and ownership is persistent —
    // it ends only on a confirmed tab close (monorepo#2857).
    if (wc && !wc.isDestroyed()) {
      wc.once('destroyed', () => {
        logger.info('WebContents destroyed, cleaning up tab registry', { tabId, webContentsId });
        if (this.tabRegistry.get(tabId) === webContentsId) {
          this.tabRegistry.delete(tabId);
          this.tabsWithDeviceMetricsOverride.delete(tabId);
          // Bounds belong to the destroyed webview element; a remount
          // re-reports them.
          this.tabViewBounds.delete(tabId);
        }
        this.registeredWorkspaceOwners.delete(webContentsId);
        this.attachedDebuggers.delete(webContentsId);
        this.debuggerDetachListeners.delete(webContentsId);
      });
    }
  }

  /**
   * Wait for a tabId to register (its webview to mount and fire dom-ready).
   *
   * Resolves immediately when the tab is already registered with a live
   * webContents. Otherwise resolves `true` on the next `registerTab(tabId)`
   * call, or `false` after `timeoutMs` — never rejects, so callers can
   * degrade to a truthful failure message.
   */
  waitForTabRegistration(
    tabId: string,
    timeoutMs: number = TAB_REGISTRATION_TIMEOUT_MS,
  ): Promise<boolean> {
    if (this.resolveTabId(tabId) !== undefined) {
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve) => {
      let waiters = this.registrationWaiters.get(tabId);
      if (!waiters) {
        waiters = new Set();
        this.registrationWaiters.set(tabId, waiters);
      }
      const settle = (registered: boolean) => {
        clearTimeout(timer);
        resolve(registered);
      };
      const timer = setTimeout(() => {
        const pending = this.registrationWaiters.get(tabId);
        if (pending) {
          pending.delete(settle);
          if (pending.size === 0) this.registrationWaiters.delete(tabId);
        }
        logger.warn('Timed out waiting for browser tab registration', { tabId, timeoutMs });
        settle(false);
      }, timeoutMs);
      waiters.add(settle);
    });
  }

  /**
   * Whether a tab currently has a live, CDP-addressable webContents
   * (registered, or discoverable via a `webview-<id>` fallback id). Capture
   * ops consult this before deciding to mount the tab on demand
   * (intent-hq/monorepo#4103).
   */
  isTabMounted(tabId: string): boolean {
    return this.resolveTabId(tabId) !== undefined;
  }

  /**
   * Wait (at most `timeoutMs`) for a mounted tab's guest to stop loading and
   * report its live state: whether it is still loading and the URL it shows.
   * Resolves immediately when the guest is not loading; resolves `undefined`
   * when the tab is not mounted. Never rejects. Capture ops consult this so a
   * request landing mid-navigation is answered truthfully instead of falling
   * through to the paint timeout (intent-hq/intent#4835).
   */
  waitForTabLoad(
    tabId: string,
    timeoutMs: number,
  ): Promise<{ loading: boolean; url: string } | undefined> {
    const webContentsId = this.resolveTabId(tabId);
    const wc = webContentsId === undefined ? undefined : webContents.fromId(webContentsId);
    if (!wc || wc.isDestroyed()) return Promise.resolve(undefined);
    const state = () =>
      wc.isDestroyed()
        ? { loading: false, url: '' }
        : { loading: wc.isLoading(), url: wc.getURL() };
    if (!wc.isLoading() || timeoutMs <= 0) return Promise.resolve(state());
    return new Promise((resolve) => {
      const settle = () => {
        clearTimeout(timer);
        wc.removeListener('did-stop-loading', settle);
        wc.removeListener('destroyed', settle);
        resolve(state());
      };
      const timer = setTimeout(settle, timeoutMs);
      wc.once('did-stop-loading', settle);
      wc.once('destroyed', settle);
    });
  }

  /**
   * Unregister a browser tab (called when tab is closed).
   * Ownership is NOT cleared here — unregistration also covers unmounts;
   * use {@link clearTabOwnership} on a genuine close (monorepo#2857).
   */
  unregisterTab(tabId: string): void {
    this.detachAgentDrawing(tabId);
    this.tabsWithDeviceMetricsOverride.delete(tabId);
    const webContentsId = this.tabRegistry.get(tabId);
    if (webContentsId !== undefined) {
      logger.info('Unregistering browser tab', { tabId, webContentsId });
      this.detachDebugger(webContentsId);
      this.tabRegistry.delete(tabId);
      this.registeredWorkspaceOwners.delete(webContentsId);
    }
  }

  /** Open DevTools for a mounted tab and select the requested built-in panel. */
  async openDevToolsPanel(tabId: string, panel: 'console' | 'sources' | 'elements'): Promise<void> {
    const webContentsId = this.resolveTabId(tabId);
    if (webContentsId === undefined) {
      throw new Error(`Browser tab ${tabId} is not mounted`);
    }
    const wc = webContents.fromId(webContentsId);
    if (!wc || wc.isDestroyed()) {
      throw new Error(`WebContents ${webContentsId} not found or destroyed`);
    }

    const selectPanel = async () => {
      const devTools = wc.devToolsWebContents;
      if (!devTools || devTools.isDestroyed()) return;
      await devTools.executeJavaScript(`DevToolsAPI.showPanel(${JSON.stringify(panel)})`);
    };

    wc.openDevTools();
    if (wc.devToolsWebContents) {
      try {
        await selectPanel();
      } catch (error) {
        logger.warn('Failed to select DevTools panel; leaving plain DevTools open', {
          tabId,
          panel,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return;
    }

    wc.once('devtools-opened', () => {
      void selectPanel().catch((error) => {
        logger.warn('Failed to select DevTools panel; leaving plain DevTools open', {
          tabId,
          panel,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    });
  }

  /**
   * Get all browser tabs (discovers all webviews, not just registered ones)
   *
   * This uses webContents.getAllWebContents() to find all webviews dynamically,
   * which is more robust than relying on registration since tabs may be
   * unmounted/remounted by the panel caching system.
   */
  liveUrlOwners(url: string, backendId: string): string[] {
    // A listening process may have changed while an old preview is still open.
    // Only direct focused-tab ownership is authoritative for dev-server URLs.
    try {
      const parsed = new URL(url);
      if (parsed.port || isDockLoopbackHostname(parsed.hostname)) return [];
    } catch {
      return [];
    }
    const owners = new Set<string>();
    for (const tab of this.listTabs()) {
      // Match the live effective URL only. A stale requested URL is not evidence.
      if (tab.url !== url) continue;
      const owner = this.focusedTabOwner(tab.webContentsId);
      if (owner?.backendId === backendId) owners.add(owner.workspaceId);
    }
    return [...owners];
  }

  focusedTabOwner(
    webContentsId: number,
  ): { workspaceId: string; backendId: string; url: string; tabId: string } | null {
    const tab = this.listTabs().find((row) => row.webContentsId === webContentsId);
    const contents = webContents.fromId(webContentsId);
    if (!tab || !contents || contents.isDestroyed()) return null;
    const owner = this.registeredWorkspaceOwners.get(webContentsId);
    const host = this.hostOf(contents);
    if (
      !owner ||
      !host ||
      owner.host !== host ||
      getStrictBackendBindingForWebContents(host) !== owner.binding
    )
      return null;
    if (
      !getWindowIdsForWorkspace(owner.workspaceId, owner.binding.backendId).includes(
        owner.binding.window.id,
      )
    )
      return null;
    return {
      tabId: tab.tabId,
      workspaceId: owner.workspaceId,
      backendId: owner.binding.backendId,
      url: contents.getURL(),
    };
  }

  listTabs(): TabInfo[] {
    const tabs: TabInfo[] = [];
    const allWebContents = webContents.getAllWebContents();

    for (const wc of allWebContents) {
      // Only include webviews (not the main window or other webContents)
      if (!wc.isDestroyed() && this.isBrowserTabContents(wc)) {
        const webContentsId = wc.id;

        // Try to find the registered tabId, or generate a fallback
        let tabId = this.findTabIdByWebContentsId(webContentsId);
        if (!tabId) {
          // Use a consistent fallback ID based on webContentsId
          tabId = `webview-${webContentsId}`;
        }

        tabs.push({
          tabId,
          webContentsId,
          url: wc.getURL(),
          title: wc.getTitle(),
        });
      }
    }
    return tabs;
  }

  /**
   * Find tabId by webContentsId (reverse lookup)
   */
  private findTabIdByWebContentsId(webContentsId: number): string | undefined {
    for (const [tabId, wcId] of this.tabRegistry) {
      if (wcId === webContentsId) {
        return tabId;
      }
    }
    return undefined;
  }

  /**
   * Get all browser tabs including unmounted ones from panel layout.
   * This is the preferred method for agents as it shows all tabs the user has open.
   *
   * The panel layout is the single source of truth for which tabs exist —
   * the same source closeTab() validates against — so every listed tab is a
   * valid closeTab target. Live webviews whose tabId is not in the panel
   * list (e.g. a tab closed in the UI whose webContents hasn't been torn
   * down yet, or a webview belonging to another workspace's layout) are NOT
   * listed: appending them used to resurrect UI-closed tabs as
   * `mounted: true` entries that closeTab then rejected as not found.
   *
   * Returns `{ tabs, stale }`: `stale: true` means the renderer did not
   * answer and the tabs came from the same-workspace cache. Rejects when
   * the tab list is unavailable (no reply AND no cache) — callers must not
   * treat that as "zero tabs" (intent-hq/monorepo#2756 RC4).
   *
   * Each tab carries:
   * - webContentsId: number if mounted (can run CDP commands)
   * - webContentsId: -1 if unmounted (need to focusTab first)
   */
  async listAllTabs(
    workspaceId?: string,
    recoverTabId?: string,
    options: { deadline?: number } = {},
  ): Promise<{
    tabs: (TabInfo & {
      mounted: boolean;
      ownerAgentId?: string;
      emulatedSize?: { width: number; height: number };
      viewport: BrowserTabViewport;
      hidden?: boolean;
      active?: boolean;
    })[];
    stale: boolean;
  }> {
    // Get panel layout tabs (includes unmounted)
    const { tabs: panelTabs, stale } = await this.requestPanelBrowserTabs(
      workspaceId,
      recoverTabId,
      options,
    );

    // Get mounted webviews
    const mountedTabs = this.listTabs();

    const orphaned = mountedTabs.filter((t) => !panelTabs.some((p) => p.tabId === t.tabId));
    if (orphaned.length > 0) {
      logger.debug('Ignoring live webviews not present in panel layout', {
        tabIds: orphaned.map((t) => t.tabId),
        workspaceId,
      });
    }

    // Panel tabs only, marking whether each is backed by a live webview.
    // Each tab is annotated with its owner from the ownership registry
    // (rehydrated from the panel reply above) so agents can see which tabs
    // they may manipulate (monorepo#2857), with `hidden` when the tab sits
    // in the workspace's hidden set (monorepo#3045), and with `active` when
    // it is its panel's active tab.
    const tabs = panelTabs.map((panelTab) => {
      const ownership = this.tabOwnership.get(panelTab.tabId);
      const owner = ownership
        ? { ownerAgentId: ownership.ownerAgentId, emulatedSize: ownership.emulatedSize }
        : {};
      const hidden = panelTab.hidden === true ? { hidden: true } : {};
      const active = panelTab.active === true ? { active: true } : {};
      const viewport = this.tabViewports.get(panelTab.tabId) ?? { mode: 'fit' as const };
      const mounted = mountedTabs.find((t) => t.tabId === panelTab.tabId);
      const requestedUrl = ownership?.requestedUrl ?? panelTab.requestedUrl;
      const requested = requestedUrl === undefined ? {} : { requestedUrl };
      if (mounted) {
        return {
          ...mounted,
          mounted: true,
          ...requested,
          ...owner,
          viewport,
          ...hidden,
          ...active,
        };
      }
      return {
        tabId: panelTab.tabId,
        webContentsId: -1, // Not mounted
        url: panelTab.url,
        ...requested,
        title: panelTab.title,
        mounted: false,
        viewport,
        ...owner,
        ...hidden,
        ...active,
      };
    });
    return { tabs, stale };
  }

  /**
   * Agent-owned tabs across ALL workspaces, answered purely from main-process
   * state (ownership registry + mounted webviews + per-workspace tab cache) —
   * no renderer round-trip, so it never blocks and never throws. Used by the
   * quit-confirmation flow to tell the user which agent browser sessions
   * quitting would destroy; title/url/workspaceId are best-effort enrichment
   * and may be absent for tabs the caches have not seen.
   */
  listAgentOwnedTabs(): {
    tabId: string;
    ownerAgentId: string;
    title?: string;
    url?: string;
    workspaceId?: string;
  }[] {
    const mountedById = new Map(this.listTabs().map((tab) => [tab.tabId, tab]));
    const result: {
      tabId: string;
      ownerAgentId: string;
      title?: string;
      url?: string;
      workspaceId?: string;
    }[] = [];
    for (const [tabId, ownership] of this.tabOwnership) {
      let title: string | undefined;
      let url: string | undefined;
      let workspaceId: string | undefined;
      for (const [cacheWorkspaceId, tabs] of this.panelBrowserTabsCache) {
        const cached = tabs.find((t) => t.tabId === tabId);
        if (cached) {
          title = cached.title;
          url = cached.url;
          if (cacheWorkspaceId.length > 0) workspaceId = cacheWorkspaceId;
          break;
        }
      }
      // A live webview beats the cache for title/url freshness.
      const mounted = mountedById.get(tabId);
      if (mounted) {
        title = mounted.title ?? title;
        url = mounted.url ?? url;
      }
      result.push({
        tabId,
        ownerAgentId: ownership.ownerAgentId,
        ...(title !== undefined ? { title } : {}),
        ...(url !== undefined ? { url } : {}),
        ...(workspaceId !== undefined ? { workspaceId } : {}),
      });
    }
    return result;
  }

  /**
   * Get the first available tab
   */
  getFirstTab(): TabInfo | null {
    const tabs = this.listTabs();
    return tabs.length > 0 ? tabs[0] : null;
  }

  /**
   * Focus a browser tab (bring it to the front in the UI) and wait for its
   * webview to actually mount and register.
   *
   * This sends an IPC message to the renderer to activate the tab, then
   * awaits the tab's `registerTab` (fired on the webview's dom-ready) so a
   * successful focus means the tab is genuinely addressable — remounting
   * unmounted tabs is the whole point of focusTab() (RC3,
   * intent-hq/monorepo#2756).
   *
   * Note: We don't validate the tabId here because the renderer's panel
   * layout knows about all tabs (including unmounted ones), so unknown tabs
   * simply never register and resolve false after the bounded wait.
   *
   * Requires a workspaceId: an untargeted focus used to broadcast to ALL
   * windows, so any window whose layout knew the tabId acted on it
   * regardless of the calling agent's workspace (intent-hq/monorepo#2602).
   *
   * @returns true when the tab is mounted and registered; false when the
   *          message reached no window or the tab never mounted within the
   *          bounded wait; throws when workspaceId is missing
   */
  async focusTab(tabId: string, workspaceId?: string, pin?: boolean): Promise<boolean> {
    if (!tabId) {
      logger.warn('Cannot focus tab - no tabId provided');
      return false;
    }
    if (typeof workspaceId !== 'string' || workspaceId.length === 0) {
      // i18n-ignore (agent-facing protocol error, not user-facing)
      throw new Error('workspaceId is required to focus a browser tab');
    }

    // Send only to windows displaying the requested workspace. Include
    // workspaceId so the renderer focuses the tab in the owning workspace's
    // panel layout, not whichever workspace is currently visible.
    const delivery = sendToWorkspaceWindows(
      workspaceId,
      IPC_CHANNELS.BROWSER.FOCUS_TAB,
      {
        tabId,
        workspaceId,
        ...(pin === undefined ? {} : { pin }),
      },
      ANY_HOST,
    );
    if (!delivery.delivered) {
      logger.warn('Focus request for browser tab reached no window', { tabId, workspaceId });
      return false;
    }
    logger.info('Sent focus request for browser tab', { tabId, workspaceId, pin });

    // Success means "the tab is now addressable": already-mounted tabs
    // resolve immediately, unmounted-but-listed tabs resolve when the
    // remounted webview registers, and nonexistent tabs time out to false.
    const registered = await this.waitForTabRegistration(tabId);
    if (!registered) {
      // Ask the hosting windows to log their view of the stuck tab
      // (intent-hq/intent#7855). Diagnostics only.
      sendToWorkspaceWindows(
        workspaceId,
        IPC_CHANNELS.BROWSER.DIAGNOSE_TAB,
        { workspaceId, tabId, stage: 'focus' },
        ANY_HOST,
      );
    }
    return registered;
  }

  /**
   * Activate an agent-owned tab in a visible panel (monorepo#3045). A hidden
   * tab is revealed into a panel; a visible-but-inactive tab is brought to
   * the front of its panel. With `focus: false` (the default) the tab becomes
   * its panel's active tab (`displayed`) without moving panel/keyboard
   * focus; `focus: true` activates and focuses the panel. Both are idempotent
   * on an already-displayed tab (`focus: true` still focuses its panel).
   *
   * The reveal is confirmed against a fresh renderer tab list (the same
   * confirm-by-list discipline closeTab uses): only a fresh reply that lists
   * the tab as not hidden AND as its panel's active tab counts — a
   * visible-but-inactive listing means the activation has not applied yet
   * (or was lost), so returning success there would let an immediate
   * screenshot fail. Existence/ownership validation lives in the action
   * executor — this method only delivers and confirms.
   *
   * @returns void on success; throws when no window received the request or
   *          the activation could not be confirmed
   */
  async showTab(tabId: string, workspaceId?: string, focus?: boolean): Promise<void> {
    if (!tabId) {
      // i18n-ignore (agent-facing protocol error, not user-facing)
      throw new Error('showTab requires a tabId.');
    }
    if (typeof workspaceId !== 'string' || workspaceId.length === 0) {
      // i18n-ignore (agent-facing protocol error, not user-facing)
      throw new Error('workspaceId is required to show a browser tab');
    }

    const delivery = sendToWorkspaceWindows(
      workspaceId,
      IPC_CHANNELS.BROWSER.SHOW_TAB,
      {
        tabId,
        workspaceId,
        ...(focus === undefined ? {} : { focus }),
      },
      ANY_HOST,
    );
    if (!delivery.delivered) {
      throw new Error(
        `Cannot show tab ${tabId}: workspace ${workspaceId} is not open in any window.`, // i18n-ignore (agent-facing protocol error, not user-facing)
      );
    }
    logger.info('Sent show request for browser tab', { tabId, workspaceId, focus });

    // Confirm the renderer activated the tab: only a fresh (non-stale) reply
    // listing the tab without the hidden marker and with the active marker
    // counts.
    for (let attempt = 0; attempt < 3; attempt++) {
      const after = await this.requestPanelBrowserTabs(workspaceId);
      if (!after.stale) {
        const tab = after.tabs.find((t) => t.tabId === tabId);
        if (tab && tab.hidden !== true && tab.active === true) return;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(
      // i18n-ignore (agent-facing protocol error, not user-facing)
      `Tab ${tabId} could not be shown (the UI did not confirm the tab as its panel's active tab).`,
    );
  }

  /**
   * Tell the renderer that main navigated an existing tab (agent `navigate`
   * or an openTab reuse branch) so the panel layout persists the new URL and
   * its pre-rewrite requested URL — otherwise only the webview's
   * `did-navigate` fires and a rewritten navigation would persist just the
   * ephemeral tunneled URL, restoring a dead port after restart
   * (monorepo#2789). Fire-and-forget: an undelivered event only means the
   * layout keeps the webview-reported URL, matching pre-notify behavior.
   */
  notifyTabNavigated(
    tabId: string,
    workspaceId?: string,
    url?: string,
    requestedUrl?: string,
  ): void {
    if (!tabId || typeof workspaceId !== 'string' || workspaceId.length === 0 || !url) return;
    sendToWorkspaceWindows(
      workspaceId,
      IPC_CHANNELS.BROWSER.TAB_NAVIGATED,
      {
        tabId,
        workspaceId,
        url,
        ...(requestedUrl === undefined ? {} : { requestedUrl }),
      },
      ANY_HOST,
    );
  }

  /**
   * Close a browser tab (remove it from the panel layout in the UI).
   *
   * Validates against the panel layout's tab list first so unknown /
   * already-closed tabs and non-closable tabs fail with a descriptive error
   * instead of silently no-oping, then confirms the renderer actually removed
   * the tab before reporting success — the renderer intentionally ignores
   * closes for tabs that vanished or became non-closable after the pre-check,
   * and no window may receive the event at all. On success the renderer
   * removes the tab; unmounting the webview fires the `destroyed` hook from
   * registerTab, which cleans the registry, debugger attachment, and lease —
   * we also clean up proactively here for the unmounted-tab case.
   *
   * @returns the closed tabId on success; throws on unknown or non-closable
   *          tabs, or when the close could not be confirmed
   */
  async closeTab(tabId: string, workspaceId?: string): Promise<{ tabId: string }> {
    if (typeof workspaceId !== 'string' || workspaceId.length === 0) {
      throw new Error('workspaceId is required to close a browser tab');
    }
    const { tabs: panelTabs, stale } = await this.requestPanelBrowserTabs(workspaceId);
    const tab = panelTabs.find((t) => t.tabId === tabId);
    if (!tab) {
      if (stale) {
        // A stale cache that lacks the tab proves nothing about whether it
        // is closed — only a fresh renderer reply can (monorepo#2756 RC4).
        throw new Error(
          // i18n-ignore (agent-facing protocol error, not user-facing)
          `Cannot close tab ${tabId}: the tab list for workspace ${workspaceId} is unavailable (the renderer did not respond), so whether the tab exists cannot be determined.`,
        );
      }
      // i18n-ignore (agent-facing protocol error, not user-facing)
      throw new Error(`Tab ${tabId} not found. It may already be closed.`);
    }
    if (tab.closable === false) {
      // i18n-ignore (agent-facing protocol error, not user-facing)
      throw new Error(`Tab ${tabId} is not closable.`);
    }

    // Send only to windows displaying the requested workspace. Include
    // workspaceId so the renderer closes the tab in the owning workspace's
    // panel layout, not whichever workspace is currently visible.
    const delivery = sendToWorkspaceWindows(
      workspaceId,
      IPC_CHANNELS.BROWSER.CLOSE_TAB,
      {
        tabId,
        workspaceId,
      },
      ANY_HOST,
    );
    if (!delivery.delivered) {
      throw new Error(
        `Cannot close tab ${tabId}: workspace ${workspaceId} is not open in any window.`, // i18n-ignore (agent-facing protocol error, not user-facing)
      );
    }
    logger.info('Sent close request for browser tab', { tabId, workspaceId });

    // Confirm the renderer removed the tab. If no window received the event,
    // the fresh list request times out to the (still-uncleaned) cache; if the
    // renderer ignored the close, the tab is still in the reply — either way
    // the tab remains listed and we fail instead of claiming success. Only a
    // fresh (non-stale) reply without the tab counts as confirmation.
    let confirmed = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      const after = await this.requestPanelBrowserTabs(workspaceId);
      if (!after.stale && !after.tabs.some((t) => t.tabId === tabId)) {
        confirmed = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!confirmed) {
      // i18n-ignore (agent-facing protocol error, not user-facing)
      throw new Error(`Tab ${tabId} could not be closed (the UI did not confirm the close).`);
    }

    // Proactive CDP cleanup: detach debugger, drop registry entry and
    // ownership (the close is confirmed, so the tab is genuinely gone).
    // For mounted tabs the webContents `destroyed` hook covers the registry
    // too, but unmounted tabs have no webContents to fire it.
    this.unregisterTab(tabId);
    this.clearTabOwnership(tabId);
    this.tabViewBounds.delete(tabId);
    for (const [key, tabs] of this.panelBrowserTabsCache) {
      this.panelBrowserTabsCache.set(
        key,
        tabs.filter((t) => t.tabId !== tabId),
      );
    }

    return { tabId };
  }

  /**
   * Resolve a tabId to webContentsId, using both registry and discovery
   */
  private resolveTabId(tabId: string): number | undefined {
    // First try the registry (for registered tabs)
    const fromRegistry = this.tabRegistry.get(tabId);
    if (fromRegistry !== undefined) {
      const wc = webContents.fromId(fromRegistry);
      if (wc && !wc.isDestroyed()) {
        return fromRegistry;
      }
    }

    // Fall back to discovery (for tabs like "webview-5")
    if (tabId.startsWith('webview-')) {
      const webContentsId = parseInt(tabId.replace('webview-', ''), 10);
      const wc = webContents.fromId(webContentsId);
      if (wc && !wc.isDestroyed() && this.isBrowserTabContents(wc)) {
        return webContentsId;
      }
    }

    return undefined;
  }

  /**
   * Attach debugger to a webContents if not already attached.
   * Handles the case where another service (e.g., BrowserCaptureService) already attached.
   */
  private async attachDebugger(webContentsId: number): Promise<void> {
    const wc = webContents.fromId(webContentsId);
    if (!wc || wc.isDestroyed()) {
      throw new Error(`WebContents ${webContentsId} not found or destroyed`);
    }

    // Check both our tracking AND the actual debugger state
    // Another service might have attached without us knowing
    if (this.attachedDebuggers.has(webContentsId)) {
      return;
    }

    // Check if already attached by someone else (e.g., BrowserCaptureService)
    if (wc.debugger.isAttached()) {
      // Just update our tracking - the debugger is already usable
      this.attachedDebuggers.add(webContentsId);
      this.observeDebuggerDetach(wc, webContentsId);
      logger.info('Debugger already attached (by another service), tracking it', { webContentsId });
      return;
    }

    try {
      // Wrap attach operation with timeout to prevent indefinite blocking
      await Promise.race([
        new Promise<void>((resolve) => {
          wc.debugger.attach('1.3');
          resolve();
        }),
        new Promise<void>((_, reject) =>
          setTimeout(() => reject(new Error('Debugger attach timeout')), 5000),
        ),
      ]);

      this.attachedDebuggers.add(webContentsId);
      logger.info('Attached debugger', { webContentsId });
      this.observeDebuggerDetach(wc, webContentsId);
    } catch (error) {
      // Handle race condition: debugger might have been attached between our check and attach
      const errMsg = (error as Error).message || '';
      if (errMsg.includes('already attached')) {
        // That's fine - just track it
        this.attachedDebuggers.add(webContentsId);
        this.observeDebuggerDetach(wc, webContentsId);
        logger.info('Debugger attached by another service (race), tracking it', { webContentsId });
        return;
      }
      logger.error('Failed to attach debugger', { webContentsId, error });
      throw error;
    }
  }

  /** Clean up when the session ends, whoever attached it (once per webContents). */
  private observeDebuggerDetach(wc: WebContents, webContentsId: number): void {
    this.observeJavaScriptDialogs(wc, webContentsId);
    if (this.debuggerDetachListeners.has(webContentsId)) return;
    this.debuggerDetachListeners.add(webContentsId);
    wc.debugger.on('detach', (_event, reason) => {
      logger.info('Debugger detached', { webContentsId, reason });
      this.onDebuggerDetached(webContentsId);
    });
  }

  /** Auto-dismiss any CDP-visible JS dialog (defense-in-depth for srcdoc iframes). */
  private observeJavaScriptDialogs(wc: WebContents, webContentsId: number): void {
    if (
      !this.dialogSuppressorListeners.has(webContentsId) &&
      typeof wc.debugger.on === 'function'
    ) {
      this.dialogSuppressorListeners.add(webContentsId);
      wc.debugger.on('message', (_event, method) => {
        if (method !== 'Page.javascriptDialogOpening') return;
        Promise.resolve(
          wc.debugger.sendCommand('Page.handleJavaScriptDialog', { accept: false }),
        ).catch(() => {
          // Dialog may already be closed or the guest destroyed.
        });
      });
      wc.once('destroyed', () => {
        this.dialogSuppressorListeners.delete(webContentsId);
        this.dialogPageDomainEnabled.delete(webContentsId);
      });
    }
    if (
      !this.dialogPageDomainEnabled.has(webContentsId) &&
      typeof wc.debugger.sendCommand === 'function'
    ) {
      this.dialogPageDomainEnabled.add(webContentsId);
      Promise.resolve(wc.debugger.sendCommand('Page.enable')).catch(() => {
        this.dialogPageDomainEnabled.delete(webContentsId);
      });
    }
  }

  /**
   * Forget a guest's CDP session. Chromium disposes the session's handlers
   * on detach, which clears any device-metrics override with it, so the
   * tabs mapped to this webContents are no longer emulated until the next
   * applyViewportEmulation.
   */
  private onDebuggerDetached(webContentsId: number): void {
    this.attachedDebuggers.delete(webContentsId);
    this.dialogPageDomainEnabled.delete(webContentsId);
    // Interception lives in the CDP session; a later session must turn it on again.
    if (this.fileChooserArmed.delete(webContentsId) && this.fileChooserTabs.has(webContentsId)) {
      setTimeout(() => {
        if (!this.fileChooserTabs.has(webContentsId)) return;
        this.armFileChooser(webContentsId).catch(() => undefined);
      }, 1000);
    }
    for (const [tabId, mappedWebContentsId] of this.tabRegistry) {
      if (mappedWebContentsId === webContentsId) {
        this.tabsWithDeviceMetricsOverride.delete(tabId);
      }
    }
  }

  /**
   * Detach debugger from a webContents
   */
  private detachDebugger(webContentsId: number): void {
    if (!this.attachedDebuggers.has(webContentsId)) {
      return;
    }

    const wc = webContents.fromId(webContentsId);
    if (wc && !wc.isDestroyed()) {
      try {
        wc.debugger.detach();
      } catch {
        // Ignore errors during detach
      }
    }
    this.onDebuggerDetached(webContentsId);
  }

  /**
   * Force detach debugger from a webContents, regardless of our tracking state.
   * Use this to recover from stale CDP connections.
   * Returns true if a detach was attempted.
   */
  forceDetachDebugger(webContentsId: number): boolean {
    const wc = webContents.fromId(webContentsId);
    if (!wc || wc.isDestroyed()) {
      // Still clear our tracking state
      this.onDebuggerDetached(webContentsId);
      return false;
    }

    let didDetach = false;

    // Always try to detach, regardless of isAttached() or our tracking
    try {
      wc.debugger.detach();
      didDetach = true;
      logger.info('Force detached debugger', { webContentsId });
    } catch (err) {
      // May fail if not attached, that's fine
      logger.debug('Force detach failed (may not be attached)', {
        webContentsId,
        error: (err as Error).message,
      });
    }

    // Clear our tracking state
    this.onDebuggerDetached(webContentsId);

    return didDetach;
  }

  // ============================================================
  // TAB OWNERSHIP - Persistent agent ownership registry (monorepo#2857)
  // ============================================================

  /**
   * Record that an agent owns a tab (agent openTab, or a successful claim).
   * Ownership is persistent: it never expires and is never reassigned to a
   * different agent through this method — callers must consult
   * {@link getTabOwner} / {@link claimTab} first.
   *
   * `requestedUrl` records the agent's original requested URL (tunneled
   * opens): a string sets it, `null` clears it (the tab was repurposed for a
   * new non-tunneled target, so a stale identity must not linger), and
   * omitting it preserves a previously recorded value.
   *
   * `size` sets the tab's emulated viewport; omitting it preserves a
   * previously recorded size, defaulting to {@link DEFAULT_AGENT_VIEWPORT}.
   */
  setTabOwner(
    tabId: string,
    ownerAgentId: string,
    requestedUrl?: string | null,
    size?: { width: number; height: number },
  ): void {
    const previous = this.tabOwnership.get(tabId);
    const recorded = requestedUrl === null ? undefined : (requestedUrl ?? previous?.requestedUrl);
    this.tabOwnership.set(tabId, {
      ownerAgentId,
      ...(recorded !== undefined ? { requestedUrl: recorded } : {}),
      emulatedSize: size ?? previous?.emulatedSize ?? { ...DEFAULT_AGENT_VIEWPORT },
    });
    if (size) {
      this.tabViewports.set(tabId, { mode: 'custom', ...size });
    } else if (!this.tabViewports.has(tabId)) {
      this.tabViewports.set(tabId, { mode: 'fit' });
    }
    // Owned tabs are always emulated (docs/protocol §5.9): apply the size
    // right away when the tab is mounted (claims/adoptions of live tabs);
    // unmounted tabs get it on their next registerTab.
    this.applyViewportEmulation(tabId);
  }

  /**
   * The agent owning a tab, or undefined when the tab is unowned/unknown.
   */
  getTabOwner(tabId: string): string | undefined {
    return this.tabOwnership.get(tabId)?.ownerAgentId;
  }

  /** A tab's emulated viewport size, when it is agent-owned. */
  getTabEmulatedSize(tabId: string): { width: number; height: number } | undefined {
    return this.tabOwnership.get(tabId)?.emulatedSize;
  }

  /** Set a tab's renderer-selected viewport mode and apply it immediately. */
  setTabViewport(tabId: string, viewport: BrowserTabViewport): void {
    this.tabViewports.set(tabId, { ...viewport });
    const ownership = this.tabOwnership.get(tabId);
    if (ownership && viewport.mode !== 'fit') {
      ownership.emulatedSize = { width: viewport.width, height: viewport.height };
    }
    this.applyViewportEmulation(tabId);
  }

  /** Effective emulated size exposed by listTabs; undefined means native sizing. */
  getTabEffectiveViewportSize(tabId: string): { width: number; height: number } | undefined {
    const viewport = this.tabViewports.get(tabId) ?? { mode: 'fit' as const };
    if (viewport.mode !== 'fit') return { width: viewport.width, height: viewport.height };
    const ownership = this.tabOwnership.get(tabId);
    if (!ownership) return undefined;
    const bounds = this.tabViewBounds.get(tabId);
    return bounds
      ? {
          width: Math.max(1, Math.round(bounds.width)),
          height: Math.max(1, Math.round(bounds.height)),
        }
      : { ...ownership.emulatedSize };
  }

  /**
   * Change an owned tab's emulated viewport (docs/protocol §5.9 resizeTab).
   * Omitted `height` keeps the tab's current emulated height. The caller
   * (executor) enforces ownership; this records the new size and re-applies
   * emulation to the mounted webview (an unmounted tab picks the size up on
   * its next registration).
   *
   * @returns the recorded size, or undefined when the tab is not agent-owned
   *          (unowned tabs are always native — there is no size op for them).
   */
  resizeTab(
    tabId: string,
    width: number,
    height?: number,
  ): { width: number; height: number } | undefined {
    const ownership = this.tabOwnership.get(tabId);
    if (!ownership) return undefined;
    const size = { width, height: height ?? ownership.emulatedSize.height };
    ownership.emulatedSize = size;
    this.tabViewports.set(tabId, { mode: 'custom', ...size });
    logger.info('Resized agent tab viewport', { tabId, ...size });
    this.applyViewportEmulation(tabId);
    return size;
  }

  /**
   * Record the on-screen bounds (device-independent pixels) of a tab's visible
   * webview element and re-fit the emulation scale. Scale-to-fit
   * only shrinks (docs/protocol §5.9): an emulated viewport smaller than the
   * element renders 1:1.
   */
  reportTabViewBounds(tabId: string, width: number, height: number): void {
    if (!(width > 0) || !(height > 0)) return;
    const previous = this.tabViewBounds.get(tabId);
    if (previous && previous.width === width && previous.height === height) return;
    this.tabViewBounds.set(tabId, { width, height });
    this.applyViewportEmulation(tabId);
  }

  /**
   * Explicitly drop a tab's recorded view bounds and re-apply emulation at
   * scale 1. Sent by the renderer when the visible element stops displaying
   * the tab: a visible→offscreen handoff re-registers the tab with a new
   * webContents BEFORE the old guest's destroyed event fires, so the
   * destroyed-hook cleanup (guarded on the registry still pointing at the
   * destroyed webContents) cannot cover it — without this the offscreen host
   * would inherit a stale visible-panel scale.
   */
  clearTabViewBounds(tabId: string): void {
    if (!this.tabViewBounds.delete(tabId)) return;
    this.applyViewportEmulation(tabId);
  }

  /**
   * Emulated CSS size and scale-to-fit factor a tab's device-metrics override
   * uses (docs/protocol §5.9): fit mode and tabs without reported bounds draw
   * at scale 1; preset/custom sizes shrink to the reported bounds, never
   * upscale. Shared by emulation and the CDP screenshot clip so both agree on
   * the scale the tab is actually drawn at.
   */
  private resolveEmulationGeometry(tabId: string): {
    size: { width: number; height: number };
    scale: number;
  } {
    const ownership = this.tabOwnership.get(tabId);
    const viewport = this.tabViewports.get(tabId) ?? { mode: 'fit' as const };
    const bounds = this.tabViewBounds.get(tabId);
    const size =
      viewport.mode === 'fit'
        ? bounds
          ? {
              width: Math.max(1, Math.round(bounds.width)),
              height: Math.max(1, Math.round(bounds.height)),
            }
          : (ownership?.emulatedSize ?? DEFAULT_AGENT_VIEWPORT)
        : { width: viewport.width, height: viewport.height };
    const scale =
      viewport.mode === 'fit' || !bounds
        ? 1
        : Math.min(1, bounds.width / size.width, bounds.height / size.height);
    return { size, scale };
  }

  /**
   * Apply CDP device-metrics viewport emulation to a mounted tab. Fit follows
   * visible bounds for owned tabs and stays native for unowned tabs;
   * preset/custom use exact dimensions with scale-to-fit. Fire-and-forget:
   * unmounted tabs are skipped (registerTab
   * re-applies on mount) and CDP failures are logged, never thrown — sizing
   * must not fail the ownership bookkeeping that triggered it. The in-flight
   * command is recorded in pendingViewportEmulation so a screenshot issued
   * right behind it waits for the override bookkeeping to settle.
   */
  private applyViewportEmulation(tabId: string): void {
    const ownership = this.tabOwnership.get(tabId);
    const explicitViewport = this.tabViewports.get(tabId);
    if (!ownership && !explicitViewport && !this.tabViewBounds.has(tabId)) return;
    const webContentsId = this.resolveTabId(tabId);
    if (webContentsId === undefined) return;
    const viewport = explicitViewport ?? { mode: 'fit' as const };
    if (viewport.mode === 'fit' && !ownership) {
      if (!this.tabsWithDeviceMetricsOverride.has(tabId)) return;
      this.trackViewportEmulation(
        tabId,
        this.sendCommand(webContentsId, 'Emulation.clearDeviceMetricsOverride')
          .then(() => {
            this.tabsWithDeviceMetricsOverride.delete(tabId);
          })
          .catch((error) => {
            logger.warn('Failed to clear viewport emulation', {
              tabId,
              webContentsId,
              error: (error as Error).message,
            });
          }),
      );
      return;
    }
    const { size, scale } = this.resolveEmulationGeometry(tabId);
    this.trackViewportEmulation(
      tabId,
      this.sendCommand(webContentsId, 'Emulation.setDeviceMetricsOverride', {
        width: size.width,
        height: size.height,
        // 0 preserves the display's native device scale factor.
        deviceScaleFactor: 0,
        mobile: false,
        scale,
      })
        .then(() => {
          if (this.tabRegistry.get(tabId) !== webContentsId) return;
          this.tabsWithDeviceMetricsOverride.add(tabId);
          const currentViewport = this.tabViewports.get(tabId) ?? { mode: 'fit' as const };
          if (currentViewport.mode === 'fit' && !this.tabOwnership.has(tabId)) {
            this.applyViewportEmulation(tabId);
          }
        })
        .catch((error) => {
          logger.warn('Failed to apply viewport emulation', {
            tabId,
            webContentsId,
            ...size,
            scale,
            error: (error as Error).message,
          });
        }),
    );
  }

  private trackViewportEmulation(tabId: string, settled: Promise<void>): void {
    this.pendingViewportEmulation.set(tabId, settled);
    void settled.then(() => {
      if (this.pendingViewportEmulation.get(tabId) === settled) {
        this.pendingViewportEmulation.delete(tabId);
      }
    });
  }

  /**
   * Drop a tab's ownership record. Only for genuinely closed/destroyed tabs
   * (confirmed closeTab, agent deletion) — there is no release-to-unowned
   * path (monorepo#2857).
   */
  clearTabOwnership(tabId: string): void {
    this.releaseAgentDrawing(tabId);
    this.tabOwnership.delete(tabId);
    this.tabViewports.delete(tabId);
  }

  /**
   * Destroy-side cleanup for ALL tabs owned by an agent whose deletion
   * committed (monorepo#2857): detach debuggers, drop registry + ownership
   * records, and purge the tabs from the per-workspace tab cache so a stale
   * reply cannot resurrect them. The renderer removes the layout/hidden
   * entries itself (destroyTabsByOwnerAgent) and calls this over IPC.
   */
  clearAgentTabs(agentId: string): string[] {
    // Tombstone BEFORE clearing so an in-flight LIST_TABS_RESPONSE produced
    // pre-purge can never re-hydrate this agent's ownership records.
    this.clearedAgentTombstones.add(agentId);
    const tabIds: string[] = [];
    for (const [tabId, ownership] of this.tabOwnership) {
      if (ownership.ownerAgentId === agentId) tabIds.push(tabId);
    }
    for (const tabId of tabIds) {
      this.unregisterTab(tabId);
      this.clearTabOwnership(tabId);
      for (const [key, tabs] of this.panelBrowserTabsCache) {
        this.panelBrowserTabsCache.set(
          key,
          tabs.filter((t) => t.tabId !== tabId),
        );
      }
    }
    if (tabIds.length > 0) {
      logger.info('Cleared owned tabs for deleted agent', { agentId, tabIds });
    }
    return tabIds;
  }

  /**
   * Atomically claim an unowned tab for an agent (monorepo#2857).
   *
   * First claim wins: main's single-threaded event loop makes the
   * check-and-set below atomic — two concurrent claimants can never both
   * succeed. There is no stealing: a tab owned by another agent returns
   * `already-claimed` naming the owner; the current owner re-claiming its
   * own tab is an idempotent success (`alreadyOwned: true`, size updated).
   *
   * The caller (executor) validates the required `width` and verifies the
   * tab exists in the workspace's panel layout BEFORE calling this — the
   * check-and-set itself must stay synchronous so no await can interleave
   * a competing claim between check and set.
   */
  claimTab(
    tabId: string,
    agentId: string,
    size: { width: number; height: number },
  ): ClaimTabResult {
    const existing = this.tabOwnership.get(tabId);
    if (existing) {
      if (existing.ownerAgentId === agentId) {
        this.setTabOwner(tabId, agentId, undefined, size);
        return { status: 'claimed', alreadyOwned: true };
      }
      return { status: 'already-claimed', ownerAgentId: existing.ownerAgentId };
    }
    this.setTabOwner(tabId, agentId, undefined, size);
    logger.info('Tab claimed by agent', { tabId, agentId, ...size });
    return { status: 'claimed', alreadyOwned: false };
  }

  /**
   * Re-seed the ownership registry from a renderer tab-list reply so
   * persisted ownership survives an app restart (monorepo#2857). Existing
   * in-memory records win (they may carry a requestedUrl / size the layout
   * does not); rehydrated records restore the layout's persisted emulated
   * size, falling back to the default viewport when none was persisted
   * (pre-size layouts).
   */
  private hydrateOwnershipFromPanelTabs(tabs: PanelBrowserTab[]): void {
    for (const tab of tabs) {
      const viewport = isBrowserTabViewport(tab.viewport)
        ? tab.viewport.mode === 'fit'
          ? ({ mode: 'fit' } as const)
          : {
              ...tab.viewport,
              width: clampViewportDimension(tab.viewport.width),
              height: clampViewportDimension(tab.viewport.height),
            }
        : ({ mode: 'fit' } as const);
      this.tabViewports.set(tab.tabId, viewport);
      if (typeof tab.ownerAgentId !== 'string' || tab.ownerAgentId.length === 0) {
        this.applyViewportEmulation(tab.tabId);
        continue;
      }
      // A stale renderer reply may still list tabs of an agent whose
      // deletion already committed — never resurrect those (monorepo#2857).
      if (this.clearedAgentTombstones.has(tab.ownerAgentId)) continue;
      if (this.tabOwnership.has(tab.tabId)) {
        this.applyViewportEmulation(tab.tabId);
        continue;
      }
      // The persisted layout file is user-editable on disk, so clamp the
      // restored size into the same bounds the live action schema enforces —
      // a corrupt/hand-edited value must not replay an extreme viewport
      // into CDP emulation.
      const emulatedSize = isBrowserEmulatedSize(tab.emulatedSize)
        ? {
            width: clampViewportDimension(tab.emulatedSize.width),
            height: clampViewportDimension(tab.emulatedSize.height),
          }
        : { ...DEFAULT_AGENT_VIEWPORT };
      this.tabOwnership.set(tab.tabId, {
        ownerAgentId: tab.ownerAgentId,
        ...(tab.requestedUrl === undefined ? {} : { requestedUrl: tab.requestedUrl }),
        emulatedSize,
      });
      logger.info('Rehydrated tab ownership from panel layout', {
        tabId: tab.tabId,
        ownerAgentId: tab.ownerAgentId,
        ...emulatedSize,
      });
      // The tab may have registered before its ownership was known (restart
      // races dom-ready against the first tab-list reply) — apply now.
      this.applyViewportEmulation(tab.tabId);
    }
  }

  /**
   * Resolve a tab's owner, hydrating from the renderer's panel layout when
   * the tab is unknown to the in-memory registry (e.g. an enforcement check
   * right after a restart, before any tab list crossed the IPC boundary).
   * Best-effort: an unavailable tab list resolves to the in-memory answer.
   */
  async resolveTabOwner(tabId: string, workspaceId?: string): Promise<string | undefined> {
    const known = this.tabOwnership.get(tabId);
    if (known) return known.ownerAgentId;
    try {
      // listAllTabs → requestPanelBrowserTabs → LIST_TABS_RESPONSE hydrates
      // the ownership registry as a side effect.
      await this.listAllTabs(workspaceId);
    } catch {
      // Tab list unavailable — answer from what we know.
    }
    return this.tabOwnership.get(tabId)?.ownerAgentId;
  }

  /**
   * Notify the renderer that a tab's owner changed (successful claim) or its
   * emulated viewport changed (resizeTab) so the panel layout persists
   * `ownerAgentId` and `emulatedSize` with the tab (monorepo#2857).
   * Fire-and-forget, mirroring notifyTabNavigated. The tab's current
   * emulated size from the ownership registry rides along so the size
   * survives restart.
   */
  notifyTabOwnerChanged(
    tabId: string,
    workspaceId: string | undefined,
    ownerAgentId: string,
    ownerAgentName?: string,
  ): void {
    if (!tabId || typeof workspaceId !== 'string' || workspaceId.length === 0) {
      // Without a workspaceId there is no target window to notify, so the
      // owner/size change stays in-memory only and will not survive a
      // restart — log it so the gap is diagnosable (the caller's action
      // still reports success).
      logger.debug('Skipping tab owner/size persistence notification (no workspaceId)', {
        tabId,
      });
      return;
    }
    const emulatedSize = this.tabOwnership.get(tabId)?.emulatedSize;
    const viewport = this.tabViewports.get(tabId) ?? { mode: 'fit' as const };
    sendToWorkspaceWindows(
      workspaceId,
      IPC_CHANNELS.BROWSER.TAB_OWNER_CHANGED,
      {
        tabId,
        workspaceId,
        ownerAgentId,
        // Best-effort display name so the sidebar owner group can label the
        // tab without an agent-store lookup (monorepo#3438).
        ...(ownerAgentName === undefined ? {} : { ownerAgentName }),
        ...(emulatedSize === undefined ? {} : { emulatedSize: { ...emulatedSize } }),
        viewport: { ...viewport },
      },
      ANY_HOST,
    );
  }

  /**
   * Find a mounted tab OWNED BY THE REQUESTING AGENT whose current URL
   * exactly matches the requested URL.
   *
   * Used by openTab dedupe (intent-hq/monorepo#2541): opening a URL the
   * agent already has open focuses the existing tab instead of creating a
   * duplicate. Dedupe is strictly per-agent (monorepo#2857): another
   * agent's matching tab is never reused — across agents a new tab is
   * opened — and user-opened (unowned) tabs are never returned, so an
   * agent can never hijack a user tab.
   *
   * Candidates are restricted to tabs present in the requesting workspace's
   * panel layout (the same source of truth listAllTabs/closeTab use), so a
   * matching tab in another workspace is never reused or focused. Matching
   * is exact string equality on the live webview URL — no normalization.
   */
  async findModelTabByExactUrl(
    url: string,
    requestingAgentId: string,
    workspaceId?: string,
  ): Promise<string | undefined> {
    // Dedupe is best-effort: an unavailable tab list just means no reusable
    // tab was found — it must not fail the enclosing openTab.
    let tabs: (TabInfo & { mounted: boolean })[];
    try {
      ({ tabs } = await this.listAllTabs(workspaceId));
    } catch (error) {
      logger.debug('Tab list unavailable during openTab dedupe; skipping reuse', {
        workspaceId,
        error: (error as Error).message,
      });
      return undefined;
    }
    for (const tab of tabs) {
      if (!tab.mounted || tab.url !== url) continue;
      const ownership = this.tabOwnership.get(tab.tabId);
      if (ownership?.ownerAgentId !== requestingAgentId) continue;
      logger.info('Found own tab with exact URL match', {
        tabId: tab.tabId,
        url,
        requestingAgentId,
        workspaceId,
      });
      return tab.tabId;
    }
    return undefined;
  }

  /**
   * Find a mounted tab OWNED BY THE REQUESTING AGENT whose ownership record
   * carries the given requested URL.
   *
   * Fallback for openTab dedupe on tunneled opens (intent-hq/monorepo#2787):
   * when the tunnel forward was re-minted, the final URL differs per call and
   * {@link findModelTabByExactUrl} can never match — but the agent's original
   * requested URL is stable, so the recorded requestedUrl identifies the
   * logical duplicate. Same safety rules as the exact-URL variant: candidates
   * come from the requesting workspace's panel layout only, and dedupe is
   * strictly per-agent — unowned and other agents' tabs are never returned
   * (monorepo#2857).
   */
  async findModelTabByRequestedUrl(
    requestedUrl: string,
    requestingAgentId: string,
    workspaceId?: string,
  ): Promise<string | undefined> {
    // Dedupe is best-effort: an unavailable tab list just means no reusable
    // tab was found — it must not fail the enclosing openTab.
    let tabs: (TabInfo & { mounted: boolean })[];
    try {
      ({ tabs } = await this.listAllTabs(workspaceId));
    } catch (error) {
      logger.debug('Tab list unavailable during requestedUrl dedupe; skipping reuse', {
        workspaceId,
        error: (error as Error).message,
      });
      return undefined;
    }
    for (const tab of tabs) {
      if (!tab.mounted) continue;
      const ownership = this.tabOwnership.get(tab.tabId);
      if (ownership?.ownerAgentId !== requestingAgentId) continue;
      if (ownership.requestedUrl !== requestedUrl) continue;
      logger.info('Found own tab with matching requested URL', {
        tabId: tab.tabId,
        requestedUrl,
        requestingAgentId,
        workspaceId,
      });
      return tab.tabId;
    }
    return undefined;
  }

  // ============================================================
  // PUBLIC CDP API - Use these instead of accessing wc.debugger directly
  // ============================================================

  /**
   * Ensure debugger is attached to a webContents.
   * Safe to call multiple times - will only attach once.
   */
  async ensureAttached(webContentsId: number): Promise<void> {
    await this.attachDebugger(webContentsId);
  }

  /**
   * Send a CDP command to a webContents.
   * Automatically attaches debugger if needed.
   */
  async sendCdpCommand(
    webContentsId: number,
    method: string,
    params?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.sendCommand(webContentsId, method, params);
  }

  /**
   * Subscribe to CDP messages from a webContents.
   * Returns a cleanup function to unsubscribe.
   */
  onCdpMessage(
    webContentsId: number,
    handler: (method: string, params: unknown) => void,
  ): () => void {
    const wc = webContents.fromId(webContentsId);
    if (!wc || wc.isDestroyed()) {
      throw new Error(`WebContents ${webContentsId} not found or destroyed`);
    }

    const wrappedHandler = (_event: Electron.Event, method: string, params: unknown) => {
      handler(method, params);
    };

    wc.debugger.on('message', wrappedHandler);

    return () => {
      if (!wc.isDestroyed()) {
        wc.debugger.off('message', wrappedHandler);
      }
    };
  }

  /**
   * Check if debugger is currently attached to a webContents.
   */
  isDebuggerAttached(webContentsId: number): boolean {
    const wc = webContents.fromId(webContentsId);
    if (!wc || wc.isDestroyed()) {
      return false;
    }
    return wc.debugger.isAttached();
  }

  /**
   * Route browser-tab file choosers to the in-app picker from now on. Tabs
   * that registered earlier are armed on their next registration (dom-ready).
   */
  setInAppFileChooser(pick: InAppFileChooser | null): void {
    this.inAppFileChooser = pick;
  }

  /**
   * Intercept the tab's file choosers (once per CDP session) and answer them
   * with the in-app picker shown in the tab's app renderer.
   */
  private async armFileChooser(webContentsId: number): Promise<void> {
    const wc = webContents.fromId(webContentsId);
    if (!wc || wc.isDestroyed()) return;
    if (!this.fileChooserTabs.has(webContentsId)) {
      this.fileChooserTabs.add(webContentsId);
      wc.debugger.on('message', (_event, method, params, sessionId) => {
        if (sessionId || method !== 'Page.fileChooserOpened') return;
        void this.onFileChooserOpened(webContentsId, params as FileChooserOpenedParams);
      });
      wc.once('destroyed', () => {
        this.fileChooserTabs.delete(webContentsId);
        this.fileChooserArmed.delete(webContentsId);
      });
    }
    if (this.fileChooserArmed.has(webContentsId)) return;
    await enableFileChooserInterception({
      send: (method, params) => this.sendCommand(webContentsId, method, params),
    });
    this.fileChooserArmed.add(webContentsId);
  }

  private async onFileChooserOpened(
    webContentsId: number,
    params: FileChooserOpenedParams,
  ): Promise<void> {
    const wc = webContents.fromId(webContentsId);
    if (!wc || wc.isDestroyed()) return;
    const host = this.hostOf(wc);
    try {
      await answerFileChooser(
        { send: (method, commandParams) => this.sendCommand(webContentsId, method, commandParams) },
        params,
        (options) =>
          host && this.inAppFileChooser
            ? this.inAppFileChooser(host, options)
            : Promise.resolve(null),
      );
    } catch (error) {
      logger.warn('Browser tab file chooser failed', {
        webContentsId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Send a CDP command to a webContents
   */
  private async sendCommand(
    webContentsId: number,
    method: string,
    params?: Record<string, unknown>,
  ): Promise<unknown> {
    await this.attachDebugger(webContentsId);

    const wc = webContents.fromId(webContentsId);
    if (!wc || wc.isDestroyed()) {
      throw new Error(`WebContents ${webContentsId} not found or destroyed`);
    }

    return wc.debugger.sendCommand(method, params);
  }

  /**
   * Get the accessibility tree for a tab. With a `deadline`, each CDP command
   * is bounded by the remaining request budget (#4835).
   */
  async getAccessibilityTree(tabId?: string, options: CaptureOptions = {}): Promise<string> {
    const webContentsId = tabId ? this.resolveTabId(tabId) : this.getFirstTab()?.webContentsId;

    if (webContentsId === undefined) {
      throw new Error(
        tabId
          ? `Tab ${tabId} is not mounted. If it exists (check { action: "listTabs" }), { action: "focusTab", tabId: "${tabId}" } will remount it; if focusTab also fails, no tab with this id exists.` // i18n-ignore (agent-facing protocol error, not user-facing)
          : 'No browser tabs available. Open a browser tab in the app first.', // i18n-ignore (agent-facing protocol error, not user-facing)
      );
    }

    // Enable accessibility domain
    await this.withDeadline(
      this.sendCommand(webContentsId, 'Accessibility.enable'),
      'Accessibility.enable',
      options.deadline,
    );

    // Get the full accessibility tree
    const result = (await this.withDeadline(
      this.sendCommand(webContentsId, 'Accessibility.getFullAXTree'),
      'Accessibility.getFullAXTree',
      options.deadline,
    )) as {
      nodes: Array<{
        nodeId: string;
        role?: { value: string };
        name?: { value: string };
        childIds?: string[];
      }>;
    };

    // Convert to a simple YAML-like format (similar to uisnap)
    return this.formatAccessibilityTree(result.nodes);
  }

  /**
   * Format accessibility nodes as YAML-like string
   */
  private formatAccessibilityTree(
    nodes: Array<{
      nodeId: string;
      role?: { value: string };
      name?: { value: string };
      childIds?: string[];
    }>,
  ): string {
    // Build a map for quick lookup
    const nodeMap = new Map(nodes.map((n) => [n.nodeId, n]));

    // Find root nodes (nodes that aren't children of any other node)
    const childIds = new Set(nodes.flatMap((n) => n.childIds || []));
    const rootNodes = nodes.filter((n) => !childIds.has(n.nodeId));

    const lines: string[] = [];

    const formatNode = (node: (typeof nodes)[0], indent: number): void => {
      const role = node.role?.value || 'unknown';
      const name = node.name?.value || '';
      const prefix = '  '.repeat(indent);

      if (name) {
        lines.push(`${prefix}- ${role}: "${name}"`);
      } else {
        lines.push(`${prefix}- ${role}`);
      }

      // Process children
      for (const childId of node.childIds || []) {
        const child = nodeMap.get(childId);
        if (child) {
          formatNode(child, indent + 1);
        }
      }
    };

    for (const root of rootNodes) {
      formatNode(root, 0);
    }

    return lines.join('\n');
  }

  /**
   * Race a capture-stage promise against a bounded timeout. The promise is
   * returned as-is when it settles first. Rejections are prefixed with the
   * stage label so every failure names the stage (monorepo#3154); a timeout
   * caused by the request deadline (not the stage's own cap) rejects with a
   * `deadline-exhausted` {@link CaptureStageError} (#4835).
   */
  private async withStageTimeout<T>(
    promise: Promise<T>,
    label: string,
    budget: { timeoutMs: number; deadlineBound: boolean },
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                budget.deadlineBound
                  ? new CaptureStageError(
                      // i18n-ignore (agent-facing operational diagnostic, not user-facing)
                      `${label} timed out after ${budget.timeoutMs}ms: the request deadline was exhausted before this stage finished`,
                      'deadline-exhausted',
                      label,
                    )
                  : new Error(`${label} timed out after ${budget.timeoutMs}ms`),
              ),
            budget.timeoutMs,
          );
        }),
      ]);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw message.startsWith(label) ? error : new Error(`${label} failed: ${message}`);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Page-domain screenshot command bounded by its cap and the request deadline. */
  private withScreenshotCdpTimeout<T>(
    promise: Promise<T>,
    label: string,
    deadline?: number,
  ): Promise<T> {
    return this.withStageTimeout(promise, label, stageBudget(SCREENSHOT_CDP_TIMEOUT_MS, deadline));
  }

  /**
   * Bound a non-screenshot CDP command by the request deadline only: without
   * a deadline the command runs unbounded, as before (#4835).
   */
  private withDeadline<T>(promise: Promise<T>, label: string, deadline?: number): Promise<T> {
    if (deadline === undefined) return promise;
    return this.withStageTimeout(promise, label, {
      timeoutMs: Math.max(0, deadline - Date.now()),
      deadlineBound: true,
    });
  }

  /**
   * Fallback capture via webContents.capturePage(): works without the
   * debugger's Page domain (which on some guests never answers even while
   * Runtime/Accessibility commands work, monorepo#3154) and honors
   * offscreen painting. Captures the full visible view (no scroll clip).
   *
   * Fidelity caveats versus the CDP path: on viewport-emulated tabs whose
   * displayed image is scaled to fit the hosting view (scale < 1), this
   * captures the scaled-down composited view, so width/height can differ
   * from the tab's emulated size; and getSize() reports DIP dimensions
   * while toJPEG() encodes the physical-pixel bitmap, so on HiDPI displays
   * the encoded image can exceed the reported width/height by the display
   * scale factor. Acceptable degradation versus hanging the action.
   *
   * Bounded: on a guest whose compositor produces no frames capturePage()
   * never settles either, so it is raced against a timeout — failing fast
   * with a clear error beats eating the caller's 30s budget (#3366).
   * stayHidden: false lets a page whose window is minimized, hidden or
   * occluded count as visible for the capture so it paints (it may see a
   * brief visibilitychange); stayAwake keeps the system awake meanwhile.
   */
  private async capturePageFallback(
    webContentsId: number,
    deadline?: number,
  ): Promise<{ base64: string; width: number; height: number }> {
    const wc = webContents.fromId(webContentsId);
    if (!wc || wc.isDestroyed()) {
      throw new Error(`WebContents ${webContentsId} not found or destroyed`);
    }
    const captureOnce = async () => {
      const budget = stageBudget(SCREENSHOT_CAPTURE_PAGE_TIMEOUT_MS, deadline);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          // stayHidden: false — a page whose window is minimized or hidden is
          // treated as visible while it is captured, so it paints for it.
          wc.capturePage(undefined, { stayHidden: false, stayAwake: true }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () =>
                reject(
                  budget.deadlineBound
                    ? new CaptureStageError(
                        // i18n-ignore (agent-facing protocol error, not user-facing)
                        `capturePage timed out after ${budget.timeoutMs}ms: the request deadline was exhausted before the fallback capture finished; retry the capture`,
                        'deadline-exhausted',
                        'capturePage',
                      )
                    : new CaptureStageError(
                        // i18n-ignore (agent-facing protocol error, not user-facing)
                        `capturePage timed out after ${budget.timeoutMs}ms: the tab is not painting. A visible tab paints only while it is on screen: its panel's active tab (listTabs reports displayed: true — otherwise use { action: "showTab", tabId } to activate it without stealing focus, or focusTab to activate and focus), with its workspace in view in the app and its panel not hidden by zoom; then capture again.`,
                        'not-painting',
                        'capturePage',
                      ),
                ),
              budget.timeoutMs,
            );
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    };
    let image: Electron.NativeImage;
    try {
      image = await captureOnce();
    } catch (error) {
      if (!/UnknownVizError/i.test(error instanceof Error ? error.message : String(error))) {
        throw error;
      }
      if (wc.isDestroyed()) throw error;
      // A freshly parked WebContentsView can reject its first capturePage before
      // its Viz surface commits a frame in the hidden window; wait two frames and retry.
      const waitBudget = stageBudget(250, deadline).timeoutMs;
      await Promise.race([
        wc
          .executeJavaScript?.(
            'new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))',
          )
          .catch(() => new Promise((r) => setTimeout(r, 50))),
        new Promise((r) => setTimeout(r, waitBudget)),
      ]);
      if (wc.isDestroyed()) throw error;
      image = await captureOnce();
    }
    const size = image.getSize();
    if (image.isEmpty?.() || size.width <= 0 || size.height <= 0) {
      throw new CaptureStageError(
        // i18n-ignore (agent-facing operational diagnostic, not user-facing)
        `webContents.capturePage returned an empty image (${size.width}x${size.height}): the tab surface has not painted. A visible tab paints only while it is on screen: its panel's active tab (listTabs reports displayed: true — otherwise use { action: "showTab", tabId } to activate it without stealing focus, or focusTab to activate and focus), with its workspace in view in the app and its panel not hidden by zoom; then capture again.`,
        'not-painting',
        'capturePage',
      );
    }
    const jpeg = image.toJPEG(80);
    if (jpeg.length === 0) {
      throw new CaptureStageError(
        // i18n-ignore (agent-facing operational diagnostic, not user-facing)
        `webContents.capturePage encoded an empty image (${size.width}x${size.height}): the tab surface has not painted. A visible tab paints only while it is on screen: its panel's active tab (listTabs reports displayed: true — otherwise use { action: "showTab", tabId } to activate it without stealing focus, or focusTab to activate and focus), with its workspace in view in the app and its panel not hidden by zoom; then capture again.`,
        'not-painting',
        'capturePage',
      );
    }
    return {
      base64: jpeg.toString('base64'),
      width: size.width,
      height: size.height,
    };
  }

  /**
   * Take a screenshot of a tab. With a `deadline`, the CDP commands and the
   * capturePage fallback are each clamped to the remaining request budget,
   * and a failure carries the fallback stage's structured cause (#4835).
   */
  async screenshot(
    tabId?: string,
    options: CaptureOptions = {},
  ): Promise<{ base64: string; width: number; height: number }> {
    const firstTab = tabId ? undefined : this.getFirstTab();
    const webContentsId = tabId ? this.resolveTabId(tabId) : firstTab?.webContentsId;

    if (webContentsId === undefined) {
      throw new Error(
        tabId
          ? `Tab ${tabId} is not mounted. If it exists (check { action: "listTabs" }), { action: "focusTab", tabId: "${tabId}" } will remount it; if focusTab also fails, no tab with this id exists.` // i18n-ignore (agent-facing protocol error, not user-facing)
          : 'No browser tabs available. Open a browser tab in the app first.', // i18n-ignore (agent-facing protocol error, not user-facing)
      );
    }

    const releaseDrawing = this.holdCaptureDrawing(webContentsId);
    try {
      return await this.screenshotWithFallback(webContentsId, tabId ?? firstTab?.tabId, options);
    } finally {
      releaseDrawing();
    }
  }

  /**
   * Keep a guest and the window hosting it drawing frames for the duration
   * of one capture, even while that window is minimized or covered by other
   * apps: Chromium stops producing frames for a backgrounded window, so the
   * capture would otherwise hang until "not-painting". Background
   * throttling is turned off on the guest and its host webContents and
   * restored when the last overlapping capture releases, so an idle window
   * keeps its normal throttling. Returns the release function; never throws.
   */
  private holdWebContentsDrawing(
    targets: Array<{ wc: Electron.WebContents; isHost: boolean }>,
  ): () => void {
    const held: Array<{ wc: Electron.WebContents; isHost: boolean }> = [];
    const seen = new Set<number>();
    for (const { wc, isHost } of targets) {
      if (!wc || wc.isDestroyed() || seen.has(wc.id)) continue;
      seen.add(wc.id);
      try {
        const hold = this.captureDrawingHolds.get(wc.id);
        if (hold) {
          hold.count++;
        } else {
          // Tell the app window first, so its presence ignores the
          // visibility the lifted throttling causes; the message and the
          // visibility change reach the renderer in this order.
          if (isHost) wc.send(IPC_CHANNELS.BROWSER.CAPTURE_DRAWING, { active: true });
          this.captureDrawingHolds.set(wc.id, { wc, previous: wc.backgroundThrottling, count: 1 });
          wc.backgroundThrottling = false;
        }
        held.push({ wc, isHost });
      } catch (error) {
        logger.debug('Could not keep webContents drawing for capture', {
          webContentsId: wc.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      for (const { wc, isHost } of held) {
        const hold = this.captureDrawingHolds.get(wc.id);
        if (!hold || --hold.count > 0) continue;
        this.captureDrawingHolds.delete(wc.id);
        try {
          if (!hold.wc.isDestroyed()) {
            hold.wc.backgroundThrottling = hold.previous;
            if (isHost) {
              hold.wc.send(IPC_CHANNELS.BROWSER.CAPTURE_DRAWING, { active: false });
            }
          }
        } catch {
          // A webContents torn down mid-capture has nothing left to restore.
        }
      }
    };
  }

  private holdCaptureDrawing(webContentsId: number): () => void {
    const guest = webContents.fromId(webContentsId);
    if (!guest || guest.isDestroyed()) return () => {};
    // The guest and its host (the app window's own webContents). Lifting
    // the guest alone is not enough: on a minimized macOS window both CDP
    // and capturePage still timed out (live test, manual build 39607559335).
    // Electron draws a window whose own webContents is unthrottled. The
    // cost is that a hidden app UI reports itself visible for the duration
    // of the capture (presence is told to ignore it); a visible window is
    // unaffected.
    const host = this.hostOf(guest);
    const releaseThrottling = this.holdWebContentsDrawing([
      { wc: guest, isHost: false },
      ...(host ? [{ wc: host, isHost: true }] : []),
    ]);
    // A main-owned view that is not on screen does not paint at all: park
    // it in a hidden window for the hold (BrowserViewService).
    // Taken after the throttling holds above and released after them.
    let releaseParking: (() => void) | undefined;
    try {
      releaseParking = this.mainOwnedViews?.holdDrawing(webContentsId);
    } catch (error) {
      logger.debug('Could not park a browser view for drawing', {
        webContentsId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      releaseThrottling();
      releaseParking?.();
    };
  }

  /**
   * Keep an agent-owned tab drawing at full frame rate while its owner acts
   * on it, so an agent can measure animation, flicker and timing in its own
   * tab. Call when an action starts and call the returned `end` when it
   * finishes: the hold lasts while any action is in flight and
   * {@link AGENT_DRAWING_IDLE_MS} after the last one ends, then the tab
   * returns to normal throttling, so idle background tabs cost nothing.
   *
   * Two things slow a hidden tab, and the hold lifts both:
   * - The offscreen host parks hidden guests under an opacity-0 layer, and
   *   Chromium slows such a guest hard (measured: mostly 1 frame per
   *   second, uneven). The host window is told
   *   (`AGENT_DRAWING { tabId, active }`) to lift that layer and draw the
   *   guest's 1x1 box at a near-zero, still invisible opacity for the
   *   duration. While the layer is lifted, every other guest it hosts runs
   *   at about half rate (~30 fps measured) instead of ~1, so a longer
   *   idle window or more held actions costs battery for all of them.
   * - A minimized or covered app window stops drawing altogether. The
   *   capture hold ({@link holdCaptureDrawing}) keeps the guest and its
   *   window drawing, with the same presence handshake.
   *
   * Only a tab `agentId` owns is held; user tabs and other agents' tabs are
   * never touched. Never throws.
   */
  beginAgentDrawing(tabId: string, agentId: string, workspaceId?: string): () => void {
    if (this.tabOwnership.get(tabId)?.ownerAgentId !== agentId) return () => {};
    let entry = this.agentDrawing.get(tabId);
    if (entry && entry.agentId !== agentId) {
      this.releaseAgentDrawing(tabId);
      entry = undefined;
    }
    if (!entry) {
      entry = { agentId, workspaceId, inFlight: 0, timer: undefined };
      this.agentDrawing.set(tabId, entry);
    } else if (workspaceId) {
      entry.workspaceId = workspaceId;
    }
    entry.inFlight++;
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = undefined;
    }
    this.attachAgentDrawing(tabId);

    const current = entry;
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      if (this.agentDrawing.get(tabId) !== current || --current.inFlight > 0) return;
      current.timer = setTimeout(() => this.releaseAgentDrawing(tabId), AGENT_DRAWING_IDLE_MS);
      current.timer.unref?.();
    };
  }

  /** Whether a tab's guest or pre-mount host is held drawing for an agent (diagnostics/tests). */
  hasAgentDrawingHold(tabId: string): boolean {
    const entry = this.agentDrawing.get(tabId);
    return entry?.guest !== undefined || entry?.pendingHosts !== undefined;
  }

  /**
   * Release any pre-mount host hold (either handed off to a live guest hold,
   * or ended when the tab closed/idled out before mounting). `keepActiveHost`
   * is the guest's host that already owns the active AGENT_DRAWING state.
   */
  private releasePendingHosts(tabId: string, keepActiveHost?: Electron.WebContents): void {
    const entry = this.agentDrawing.get(tabId);
    const pending = entry?.pendingHosts;
    if (!entry || !pending) return;
    entry.pendingHosts = undefined;
    pending.release();
    for (const host of pending.hosts) {
      if (host === keepActiveHost) continue;
      try {
        if (!host.isDestroyed()) {
          host.send(IPC_CHANNELS.BROWSER.AGENT_DRAWING, { tabId, active: false });
        }
      } catch {
        // A window torn down mid-hold has no box left to shrink.
      }
    }
  }

  /**
   * Hold the tab's current guest for its agent drawing entry, moving the
   * hold when the tab was handed to a new guest (offscreen <-> panel), and
   * (re)announce the box to the host window, which is idempotent there and
   * restores a box whose renderer state was lost. While the tab has not yet
   * registered, hold the workspace's hosting renderer(s) unthrottled so an
   * offscreen guest in an occluded or hidden window can attach and load.
   * Never throws.
   */
  private attachAgentDrawing(tabId: string): void {
    const entry = this.agentDrawing.get(tabId);
    if (!entry) return;
    if (this.tabOwnership.get(tabId)?.ownerAgentId !== entry.agentId) {
      this.releaseAgentDrawing(tabId);
      return;
    }
    const webContentsId = this.resolveTabId(tabId);
    if (entry.guest) {
      // A new guest (offscreen <-> panel handoff), or the same main-owned
      // page moved to another window: its host changed, so the old host's
      // capture hold and drawing box are released and the new host is held.
      const current = webContentsId === undefined ? undefined : webContents.fromId(webContentsId);
      const hostNow = current && !current.isDestroyed() ? this.hostOf(current) : undefined;
      if (entry.guest.webContentsId !== webContentsId || entry.guest.host !== hostNow) {
        this.detachAgentDrawing(tabId);
      }
    }
    if (webContentsId === undefined) {
      if (entry.inFlight > 0 && entry.workspaceId) {
        try {
          if (!entry.pendingHosts && typeof getRendererWebContentsForWorkspace === 'function') {
            const hosts = getRendererWebContentsForWorkspace(entry.workspaceId, ANY_HOST).filter(
              (wc) => !!wc && !wc.isDestroyed(),
            );
            if (hosts.length > 0) {
              entry.pendingHosts = {
                hosts,
                release: this.holdWebContentsDrawing(hosts.map((wc) => ({ wc, isHost: true }))),
              };
            }
          }
          for (const host of entry.pendingHosts?.hosts ?? []) {
            if (!host.isDestroyed()) {
              host.send(IPC_CHANNELS.BROWSER.AGENT_DRAWING, { tabId, active: true });
            }
          }
        } catch (error) {
          logger.debug('Could not keep pending browser host drawing', {
            tabId,
            workspaceId: entry.workspaceId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      return;
    }
    try {
      if (!entry.guest) {
        const guest = webContents.fromId(webContentsId);
        if (!guest || guest.isDestroyed()) return;
        const onDestroyed = () => {
          if (this.agentDrawing.get(tabId)?.guest?.webContentsId === webContentsId) {
            this.detachAgentDrawing(tabId);
          }
        };
        guest.once('destroyed', onDestroyed);
        entry.guest = {
          webContentsId,
          host: this.hostOf(guest),
          release: this.holdCaptureDrawing(webContentsId),
          detach: () => guest.removeListener('destroyed', onDestroyed),
        };
      }
      entry.guest.host?.send(IPC_CHANNELS.BROWSER.AGENT_DRAWING, { tabId, active: true });
      this.releasePendingHosts(tabId, entry.guest.host);
    } catch (error) {
      logger.debug('Could not keep agent tab drawing', {
        tabId,
        webContentsId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Drop the hold on a tab's guest (unmount, guest destroyed, handoff) while
   * keeping the agent activity, so a remount is held again. Never throws.
   */
  private detachAgentDrawing(tabId: string): void {
    const entry = this.agentDrawing.get(tabId);
    if (!entry) return;
    this.releasePendingHosts(tabId);
    const held = entry.guest;
    if (!held) return;
    entry.guest = undefined;
    held.release();
    try {
      held.detach();
      if (held.host && !held.host.isDestroyed()) {
        held.host.send(IPC_CHANNELS.BROWSER.AGENT_DRAWING, { tabId, active: false });
      }
    } catch {
      // A window torn down mid-hold has no box left to shrink.
    }
  }

  /** End a tab's agent drawing entirely (idle window lapsed, tab closed). */
  private releaseAgentDrawing(tabId: string): void {
    const entry = this.agentDrawing.get(tabId);
    if (!entry) return;
    this.detachAgentDrawing(tabId);
    this.agentDrawing.delete(tabId);
    if (entry.timer) clearTimeout(entry.timer);
  }

  /** CDP capture, degrading to capturePage() (see screenshot()). */
  private async screenshotWithFallback(
    webContentsId: number,
    tabId: string | undefined,
    options: CaptureOptions,
  ): Promise<{ base64: string; width: number; height: number }> {
    // A main-owned page parked in the hidden parking window answers
    // capturePage({ stayHidden: false }) directly, whereas CDP
    // Page.captureScreenshot hangs on a hidden window compositor.
    if (this.mainOwnedViews?.isParked?.(webContentsId)) {
      const pendingEmulation =
        tabId === undefined ? undefined : this.pendingViewportEmulation.get(tabId);
      if (pendingEmulation) {
        await this.withScreenshotCdpTimeout(
          pendingEmulation,
          'Emulation.setDeviceMetricsOverride',
          options.deadline,
        );
      }
      return await this.capturePageFallback(webContentsId, options.deadline);
    }
    try {
      return await this.screenshotViaCdp(webContentsId, tabId, options.deadline);
    } catch (cdpError) {
      // The Page domain can hang (or fail) on some guests while the rest of
      // the debugger session works; degrade to capturePage() instead of
      // hanging the action until the caller's budget kills it (#3154).
      logger.warn('CDP screenshot failed; falling back to webContents.capturePage()', {
        webContentsId,
        error: cdpError instanceof Error ? cdpError.message : String(cdpError),
      });
      try {
        return await this.capturePageFallback(webContentsId, options.deadline);
      } catch (fallbackError) {
        const cdpMessage = cdpError instanceof Error ? cdpError.message : String(cdpError);
        const fallbackMessage =
          fallbackError instanceof Error ? fallbackError.message : String(fallbackError);
        // i18n-ignore (agent-facing operational diagnostic, not user-facing)
        const message = `Screenshot capture failed: CDP stage: ${cdpMessage}; Electron fallback stage: ${fallbackMessage}`;
        throw fallbackError instanceof CaptureStageError
          ? new CaptureStageError(message, fallbackError.errorCode, fallbackError.stage)
          : new Error(message);
      }
    }
  }

  /** Page-domain screenshot with per-command timeouts (see screenshot()). */
  private async screenshotViaCdp(
    webContentsId: number,
    tabId?: string,
    deadline?: number,
  ): Promise<{ base64: string; width: number; height: number }> {
    // An emulation command dispatched just before this capture (registerTab,
    // setViewport, a bounds report) already affects the guest when the
    // capture reaches it; wait for its bookkeeping so the clip scale below
    // matches. The promise always settles (failures are logged upstream).
    const pendingEmulation =
      tabId === undefined ? undefined : this.pendingViewportEmulation.get(tabId);
    if (pendingEmulation) {
      await this.withScreenshotCdpTimeout(
        pendingEmulation,
        'Emulation.setDeviceMetricsOverride',
        deadline,
      );
    }

    // Visible viewport in CSS px. The visual viewport is the visible area at
    // full precision (the layout viewport rounds down to whole CSS px, a lost
    // DIP once zoomed). The legacy layoutViewport is in DIP on some platforms
    // and CSS px on others, so it is only a fallback.
    const layoutMetrics = (await this.withScreenshotCdpTimeout(
      this.sendCommand(webContentsId, 'Page.getLayoutMetrics'),
      'Page.getLayoutMetrics',
      deadline,
    )) as {
      layoutViewport: { clientWidth: number; clientHeight: number };
      cssLayoutViewport?: { clientWidth: number; clientHeight: number };
      cssVisualViewport?: {
        clientWidth: number;
        clientHeight: number;
        pageX: number;
        pageY: number;
        zoom?: number;
      };
    };

    const layout = layoutMetrics.cssLayoutViewport ?? layoutMetrics.layoutViewport;
    const visual = layoutMetrics.cssVisualViewport;
    const cssWidth = visual && visual.clientWidth > 0 ? visual.clientWidth : layout.clientWidth;
    const cssHeight = visual && visual.clientHeight > 0 ? visual.clientHeight : layout.clientHeight;
    // Page zoom (CSS px → DIP). Guests inherit the app's zoom, so a zoomed-out
    // app gives an 1100 DIP tab a 1204 CSS px viewport.
    const zoom = visual?.zoom !== undefined && visual.zoom > 0 ? visual.zoom : 1;

    if (cssWidth <= 0 || cssHeight <= 0) {
      throw new Error(
        // i18n-ignore (agent-facing operational diagnostic, not user-facing)
        `Page.getLayoutMetrics returned an empty viewport (${cssWidth}x${cssHeight})`,
      );
    }

    // Request exactly the surface the guest draws. Page.captureScreenshot
    // takes its clip in DIP (CSS × page zoom) and returns clip × clip.scale ×
    // display DPR pixels, resizing the view to get them — but a <webview>
    // guest cannot be resized that way (its child-frame view ignores
    // SetSize), so Chromium repeats the existing surface to fill a larger
    // request. A scale-1 clip tiled tabs shrunk to fit their panel
    // (intent-hq/intent#4627), and a CSS-px clip tiled every tab of a
    // zoomed app on HiDPI displays.
    const fitScale =
      tabId !== undefined && this.tabsWithDeviceMetricsOverride.has(tabId)
        ? this.resolveEmulationGeometry(tabId).scale
        : 1;
    const width = cssWidth * zoom;
    const height = cssHeight * zoom;
    const result = (await this.withScreenshotCdpTimeout(
      this.sendCommand(webContentsId, 'Page.captureScreenshot', {
        format: 'jpeg',
        quality: 80,
        clip: {
          x: (visual?.pageX ?? 0) * zoom,
          y: (visual?.pageY ?? 0) * zoom,
          width,
          height,
          scale: fitScale,
        },
      }),
      'Page.captureScreenshot',
      deadline,
    )) as { data: string };

    if (!result.data) {
      throw new Error(
        // i18n-ignore (agent-facing operational diagnostic, not user-facing)
        `Page.captureScreenshot returned an empty image (${cssWidth}x${cssHeight})`,
      );
    }

    // The tab's size in DIP: the openTab/resizeTab size for an emulated tab.
    return { base64: result.data, width: Math.round(width), height: Math.round(height) };
  }

  /**
   * Evaluate JavaScript in a tab. With a `deadline`, the command is bounded
   * by the remaining request budget (#4835). `awaitPromise` returns the
   * settled value of a promise result.
   */
  async evaluate(
    tabId: string | undefined,
    expression: string,
    options: CaptureOptions & { awaitPromise?: boolean } = {},
  ): Promise<unknown> {
    const webContentsId = this.resolveActionTarget(tabId);
    const result = (await this.withDeadline(
      this.sendCommand(webContentsId, 'Runtime.evaluate', {
        expression,
        returnByValue: true,
        ...(options.awaitPromise ? { awaitPromise: true } : {}),
      }),
      'Runtime.evaluate',
      options.deadline,
    )) as { result: { value: unknown } };

    return result.result.value;
  }

  /**
   * Trusted click / hover / type / press / selectOption through the CDP
   * Input domain (intent#9266). Each command is bounded by the remaining
   * request budget.
   */
  async input(
    tabId: string | undefined,
    action: InputAction,
    options: CaptureOptions = {},
  ): Promise<unknown> {
    const webContentsId = this.resolveActionTarget(tabId);
    const wc = webContents.fromId(webContentsId);
    if (!wc || wc.isDestroyed()) {
      throw new Error(`WebContents ${webContentsId} not found or destroyed`);
    }
    // Same rule as the screenshot clip: only an applied override draws scaled.
    const scale =
      tabId !== undefined && this.tabsWithDeviceMetricsOverride.has(tabId)
        ? this.resolveEmulationGeometry(tabId).scale
        : 1;
    const { deadline } = options;
    return runWebviewIsolatedInput(
      wc,
      async (method, params) => {
        // Releasing a pressed button is cleanup, never new input: it ignores
        // the deadline so an expired request cannot leave the button held,
        // but has its own cap so an unresponsive guest cannot hang the action.
        if (method === 'Input.dispatchMouseEvent' && params?.type === 'mouseReleased') {
          return this.withStageTimeout(
            this.sendCommand(webContentsId, method, params),
            // i18n-ignore (CDP method label in an agent-facing diagnostic)
            'Input.dispatchMouseEvent mouseReleased',
            { timeoutMs: INPUT_RELEASE_TIMEOUT_MS, deadlineBound: false },
          );
        }
        await this.withDeadline(this.attachDebugger(webContentsId), method, deadline);
        // Checked after attaching, so an expired request injects nothing new.
        if (deadline !== undefined && Date.now() >= deadline) {
          throw new CaptureStageError(
            `Request deadline exhausted before ${method}`, // i18n-ignore (agent-facing protocol error, not user-facing)
            'deadline-exhausted',
            method,
          );
        }
        return this.withDeadline(this.sendCommand(webContentsId, method, params), method, deadline);
      },
      action,
      process.platform,
      scale,
      {
        beforeInput: (label) => {
          if (deadline !== undefined && Date.now() >= deadline) {
            throw new CaptureStageError(
              `Request deadline exhausted before ${label}`, // i18n-ignore (agent-facing protocol error, not user-facing)
              'deadline-exhausted',
              label,
            );
          }
        },
        bound: (promise, label) => this.withDeadline(promise, label, deadline),
      },
    );
  }

  private resolveActionTarget(tabId: string | undefined): number {
    const webContentsId = tabId ? this.resolveTabId(tabId) : this.getFirstTab()?.webContentsId;
    if (webContentsId === undefined) {
      throw new Error(
        tabId
          ? `Tab ${tabId} is not mounted. If it exists (check { action: "listTabs" }), { action: "focusTab", tabId: "${tabId}" } will remount it; if focusTab also fails, no tab with this id exists.` // i18n-ignore (agent-facing protocol error, not user-facing)
          : 'No browser tabs available. Open a browser tab in the app first.', // i18n-ignore (agent-facing protocol error, not user-facing)
      );
    }
    return webContentsId;
  }
}

// Singleton instance
export const embeddedBrowserCdp = new EmbeddedBrowserCdpService();
