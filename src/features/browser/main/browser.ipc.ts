import { isDockLoopbackHostname } from '../../../shared/dock-shortcuts';
/**
 * Browser IPC Handlers
 *
 * Provides IPC handlers for browser CDP access via a declarative action DSL.
 * Instead of executing arbitrary code, we validate and execute a sequence
 * of known browser actions.
 */

import { ipcMain, webContents } from 'electron';
import { z } from 'zod';
import { createValidatedHandler } from '../../../main/ipc-validation-middleware';
import { BROWSER_PROTOCOLS } from '../../../shared/constants';
import { IPC_CHANNELS } from '../../../shared/ipc-registry';
import { workspaceCommandPayload } from '../../../shared/ipc/workspace-command-payloads';
import { Logger } from '../../../shared/logger';
import { describeUrlForLog } from '../../../shared/utils/sanitize-credentials';
import { executeActions, type ExecutionResult } from './browser-action-executor';
import type { BrowserExecutionBackendContext } from './browser-exec-reverse';
import { registerBrowserViewHandlers } from './browser-view.ipc';
import { embeddedBrowserCdp } from './embedded-browser-cdp-service';
import { loopbackContextFromTransport, type LoopbackRewriteContext } from './loopback-rewrite';
import {
  resolveBrowserUrl,
  type ResolvedBrowserUrl,
  type TunnelProvider,
} from './loopback-url-resolver';
import {
  ForwardOwnershipRegistry,
  wrapTunnelProviderWithOwnership,
} from './tunnel-forward-ownership';
import {
  disposeWorkspaceForwardCleanupForClient,
  ensureWorkspaceForwardCleanup,
  resetWorkspaceForwardCleanup,
} from './workspace-forward-cleanup.service';
import {
  getBackendClientForId,
  getBackendClientForConnection,
  getBackendIdForIpcSender,
  getConnectedDaemonProtocolVersion,
  getLiveBackendIds,
  isConnectedWorkspaceGuest,
} from '../../backend/main/backend.ipc';
import { mainEvents } from '../../../main/main-events';
import { getFocusedWindowBackendId } from '../../../main/window';
import {
  destroyBackgroundBrowserHost,
  getBackgroundBrowserHostBackendIds,
  startBackgroundBrowserHost,
} from '../../../main/background-browser-host';
import { startRailMachineRenderer } from '../../../main/machine-rail-state';
import { DirectRelay } from '../../backend/main/direct-relay';
import { supportsGuestServicePreview, TunnelManager } from '../../backend/main/tunnel-manager';
import {
  adoptWorkspaceForBackgroundHosting,
  hasWorkspaceShellFor,
  sendToWorkspaceWindows,
} from '../../system/main/system.ipc';
import { LOCAL_CONNECTION_ID } from '../../../shared/types/connections';
import type { BrowserTabListing } from '../../../shared/types/browser-clients';

const logger = new Logger('BrowserIPC');
/** Packaged-build breadcrumbs for agent background hosting (intent-hq/intent#7855). */
const hostingLogger = new Logger('BrowserHosting');
/** Last background-hosting state logged per workspace (log on change only). */
const lastLoggedHostingState = new Map<string, string>();

/** Confirm renderer reporting reached the same daemon that will route follow-up actions. */
async function waitForDaemonTab(
  context: BrowserExecutionBackendContext,
  workspaceId: string | undefined,
  tabId: string,
  agentId: string | undefined,
  deadline?: number,
): Promise<boolean> {
  if (!workspaceId) return false;
  // This identity represents the client's acknowledged socket/hello lifetime.
  const connection = context.client.getRepositoryConnection();
  if (!connection) return false;
  const expires = Math.min(deadline ?? Infinity, Date.now() + 5_000);
  while (Date.now() < expires) {
    const timeoutMs = expires - Date.now();
    if (timeoutMs <= 0) return false;
    const { tabs } = await context.client.requestOnCapturedConnection<{
      tabs: BrowserTabListing[];
    }>(connection, 'browser.listTabs', { workspaceId }, { timeoutMs });
    if (context.client.getRepositoryConnection() !== connection) return false;
    if (
      tabs.some(
        (tab) =>
          tab.tabId === tabId &&
          tab.workspaceId === workspaceId &&
          tab.hostConnected &&
          (!agentId || tab.ownerAgentId === agentId),
      )
    ) {
      // A local close can overtake the daemon listing. Refresh the layout,
      // within the same budget, before confirming that row is still usable.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const local = await Promise.race([
        embeddedBrowserCdp.listAllTabs(workspaceId),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), Math.max(0, expires - Date.now()));
        }),
      ]).finally(() => clearTimeout(timer));
      return (
        Date.now() < expires &&
        context.client.getRepositoryConnection() === connection &&
        !!local &&
        !local.stale &&
        local.tabs.some((tab) => tab.tabId === tabId && (!agentId || tab.ownerAgentId === agentId))
      );
    }
    const remaining = expires - Date.now();
    if (remaining > 0)
      await new Promise((resolve) => setTimeout(resolve, Math.min(100, remaining)));
  }
  return false;
}

/**
 * Open a browser tab in the renderer.
 * Validates the URL protocol before sending to the renderer.
 * Requires workspaceId and sends only to windows displaying that workspace.
 *
 * The tab id is generated here (main) and passed to the renderer so the
 * caller can record ownership of the new tab immediately — the executor
 * needs the id to mark agent-opened tabs for exact-URL dedupe
 * (intent-hq/monorepo#2541). `allowDuplicate` is forwarded so the renderer's
 * own equivalent-tab dedupe doesn't override an explicit request for a
 * genuinely new tab. `ownerAgentId` (agent opens) is persisted with the tab
 * so ownership survives restart (monorepo#2857), and `emulatedSize` (agent
 * opens) rides along so the emulated viewport survives restart too.
 * `ownerAgentName` (agent opens, best-effort) is persisted so the sidebar
 * owner group can label the tab without an agent-store lookup
 * (monorepo#3438). `visible: false` (agent opens, monorepo#3045) creates the
 * tab hidden — no panel mount, webview kept alive offscreen.
 * `backendId` is the host that owns `workspaceId`: only that host's windows
 * receive the open-tab command (workspace ids are only unique per host).
 */
function openBrowserTab(
  backendId: string,
  url: string,
  position: 'adjacent' | 'replace' | 'same' = 'adjacent',
  workspaceId?: string,
  allowDuplicate?: boolean,
  requestedUrl?: string,
  pin?: boolean,
  ownerAgentId?: string,
  replaceTabId?: string,
  emulatedSize?: { width: number; height: number },
  visible?: boolean,
  ownerAgentName?: string,
): { success: boolean; message: string; tabId?: string } {
  const workspacePayload = workspaceCommandPayload(workspaceId);
  if (!workspacePayload) {
    return { success: false, message: 'workspaceId is required to open a browser tab' };
  }

  // Validate URL before sending to renderer
  try {
    const parsed = new URL(url);
    if (!BROWSER_PROTOCOLS.NAVIGATION_ALLOWED.includes(parsed.protocol)) {
      // i18n-ignore (agent-facing protocol error, not user-facing)
      const msg = `Protocol "${parsed.protocol}" is not allowed. Supported: ${BROWSER_PROTOCOLS.NAVIGATION_ALLOWED.join(', ')}`;
      logger.warn('Rejected browser:open-tab with disallowed protocol', {
        url,
        protocol: parsed.protocol,
      });
      return { success: false, message: msg };
    }
  } catch {
    // i18n-ignore (agent-facing protocol error, not user-facing)
    const msg = `Invalid URL: "${url}"`;
    logger.warn('Rejected browser:open-tab with invalid URL', { url });
    return { success: false, message: msg };
  }

  // Pre-generate the tab id so main knows the id of the tab the renderer
  // will create (same shape as the renderer's own generateTabId()).
  const tabId = `tab-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;

  // Send only to windows displaying the requested workspace.
  // Include workspaceId in the payload so the renderer can open the browser tab
  // in the correct workspace's panel layout — not just whichever workspace the
  // user happens to be viewing at the moment.
  const delivery = sendToWorkspaceWindows(
    workspacePayload.workspaceId,
    IPC_CHANNELS.BROWSER.OPEN_TAB,
    {
      url,
      position,
      ...workspacePayload,
      tabId,
      ...(allowDuplicate === undefined ? {} : { allowDuplicate }),
      ...(requestedUrl === undefined ? {} : { requestedUrl }),
      ...(pin === undefined ? {} : { pin }),
      ...(ownerAgentId === undefined ? {} : { ownerAgentId }),
      ...(ownerAgentName === undefined ? {} : { ownerAgentName }),
      ...(replaceTabId === undefined ? {} : { replaceTabId }),
      ...(emulatedSize === undefined ? {} : { emulatedSize }),
      ...(visible === undefined ? {} : { visible }),
    },
    backendId,
  );
  if (!delivery.delivered) {
    // No window (or browser-mode client) received the message, so no tab was
    // created — returning the pre-generated tabId here would hand the caller
    // a phantom tab (intent-hq/monorepo#2602).
    logger.warn('browser:open-tab reached no window', { url, workspaceId });
    return {
      success: false,
      // i18n-ignore (agent-facing protocol error, not user-facing)
      message: `Cannot open browser tab: workspace ${workspacePayload.workspaceId} is not open in any window.`,
    };
  }
  logger.info('Sent browser:open-tab', { url, position, workspaceId, tabId, allowDuplicate, pin });
  hostingLogger.info('open-tab sent', {
    tabId,
    workspaceId,
    windows: delivery.windowCount,
    hidden: visible === false,
    owned: ownerAgentId !== undefined,
    url: describeUrlForLog(url),
  });
  // i18n-ignore (agent-facing protocol message, not user-facing)
  return { success: true, message: `Opening browser tab with URL: ${url}`, tabId };
}

// Schemas for IPC validation
const RegisterTabSchema = z.object({
  tabId: z.string(),
  webContentsId: z.number(),
  workspaceId: z.string().min(1).optional(),
});

const UnregisterTabSchema = z.object({
  tabId: z.string(),
});

// Omitted width/height is an explicit clear: the reporting element stopped
// displaying the tab (unmount/handoff), so its bounds no longer apply.
const ReportTabBoundsSchema = z.object({
  tabId: z.string(),
  width: z.number().positive().optional(),
  height: z.number().positive().optional(),
});

const ViewportSizeSchema = z.number().int().positive();
const SetTabViewportSchema = z.object({
  tabId: z.string().min(1),
  viewport: z.discriminatedUnion('mode', [
    z.object({ mode: z.literal('fit') }).strict(),
    z
      .object({
        mode: z.literal('preset'),
        presetId: z.string().min(1),
        width: ViewportSizeSchema,
        height: ViewportSizeSchema,
      })
      .strict(),
    z
      .object({ mode: z.literal('custom'), width: ViewportSizeSchema, height: ViewportSizeSchema })
      .strict(),
  ]),
});

const OpenDevToolsPanelSchema = z.object({
  tabId: z.string().min(1),
  panel: z.enum(['console', 'sources', 'elements']),
});

const ClearAgentTabsSchema = z.object({
  agentId: z.string(),
});

const ExecSchema = z.object({
  actions: z.array(z.record(z.string(), z.unknown())),
  tabId: z.string().optional(),
  // i18n-ignore (agent-facing IPC validation message, not user-facing)
  workspaceId: z.string().refine((value) => value.trim().length > 0, 'Workspace ID is required'),
});

const ResolveUrlSchema = z.object({
  url: z.string(),
  /** `rewrite-only` applies the loopback rewrite with no probe and no tunnel (display-only). */
  mode: z.enum(['full', 'rewrite-only']).optional(),
  /** Workspace the link was opened from; selects a guest's service preview tunnel. */
  workspaceId: z.string().min(1).optional(),
});

/**
 * Resolve the daemon loopback locality from the active backend connection so
 * `navigate`/`openTab` URLs can be rewritten per the loopback-hostname table
 * (intent-hq/monorepo#2323). Falls back to a local daemon (no bare-loopback
 * rewriting; `*.localhost` aliases still resolve to `127.0.0.1`) if the
 * connection state cannot be read.
 */
function getDaemonLoopbackContext(
  backendContext: BrowserExecutionBackendContext,
): LoopbackRewriteContext {
  try {
    const config = backendContext.client.getConfig();
    return loopbackContextFromTransport(
      !backendContext.savedRemote && config.transport === 'uds',
      config,
      backendContext.savedRemote,
    );
  } catch (err) {
    logger.warn('Could not resolve daemon loopback context; assuming local daemon', {
      error: (err as Error).message,
    });
    return { daemonIsRemote: false };
  }
}

/**
 * Lazy singleton tunnel backends behind the executor's provider seam
 * (intent-hq/monorepo#2323, #2537). Remote daemons (ws/wss transports)
 * forward ports over the daemon's `/tunnel` WebSocket mux (TunnelManager);
 * local daemons (UDS / loopback ws / tcp) get a direct FE-side loopback
 * relay instead (DirectRelay) — routing locally through the daemon would be
 * a pointless double hop, and `/tunnel` does not exist for UDS transports.
 * Both are reset on backend switch (see `registerBrowserHandlers`) so
 * forwards never outlive the connection they were opened against.
 */
const tunnelManagers = new Map<BrowserExecutionBackendContext['client'], TunnelManager>();
/**
 * Guest service preview tunnels: a workspace guest on a daemon advertising
 * exact `guestServicePreview: 1` binds each `/tunnel` to one workspace
 * (`?workspaceId=`), so it keeps one manager per (connection, workspace).
 */
const guestTunnelManagers = new Map<
  BrowserExecutionBackendContext['client'],
  Map<string, TunnelManager>
>();
let directRelay: DirectRelay | null = null;

/** Every remote tunnel manager of one client: host-level plus guest per-workspace. */
function tunnelManagersForClient(
  client: BrowserExecutionBackendContext['client'],
): TunnelManager[] {
  const host = tunnelManagers.get(client);
  return [...(host ? [host] : []), ...(guestTunnelManagers.get(client)?.values() ?? [])];
}

/** Every remote tunnel manager across clients. */
function allTunnelManagers(): TunnelManager[] {
  return [
    ...tunnelManagers.values(),
    ...[...guestTunnelManagers.values()].flatMap((byWorkspace) => [...byWorkspace.values()]),
  ];
}

/**
 * The workspace a guest tunnel binds to, or undefined for the host-level
 * tunnel. Only a workspace guest on a daemon advertising exact
 * `server.capabilities.guestServicePreview: 1` sends `workspaceId`
 * (docs/protocol/methods/client-hello.md → "Guest service preview"); without
 * it the guest keeps the host-level tunnel and its 403.
 */
export function guestTunnelWorkspaceId(
  isWorkspaceGuest: boolean,
  hello: unknown,
  workspaceId: string | undefined,
): string | undefined {
  if (!isWorkspaceGuest || !workspaceId) return undefined;
  return supportsGuestServicePreview(hello) ? workspaceId : undefined;
}

/** Read only: translate a current listener on this backend, never create a forward. */
export function dockServiceAddress(url: string, backendId: string): string | undefined {
  try {
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol)) return;
    if (!isDockLoopbackHostname(parsed.hostname)) return parsed.href;
    const client = getBackendClientForConnection(backendId);
    if (!client) return;
    const config = client.getConfig();
    const remote = loopbackContextFromTransport(
      backendId === LOCAL_CONNECTION_ID && config.transport === 'uds',
      config,
      backendId !== LOCAL_CONNECTION_ID,
    ).daemonIsRemote;
    const providers = remote ? tunnelManagersForClient(client) : directRelay ? [directRelay] : [];
    const forward = providers
      .flatMap((provider) => provider.activeForwards())
      .find(
        (row) => row.localPort === Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80)),
      );
    if (forward) {
      parsed.hostname = '127.0.0.1';
      parsed.port = String(forward.remotePort);
      return parsed.href;
    }
    if (remote || parsed.hostname === 'daemon.localhost') return;
    return parsed.href;
  } catch {
    return;
  }
}

/**
 * The daemon host of every pooled backend (reconnecting ones included), so
 * View → Darken Websites can leave that machine's dev servers alone. Tailcat
 * backends report no host: their pages load through a loopback tunnel port.
 * Throws when a connection is unreadable, so the caller leaves pages light.
 */
export function connectedRemoteDaemonHosts(): string[] {
  const hosts: string[] = [];
  for (const backendId of getLiveBackendIds()) {
    const config = getBackendClientForConnection(backendId)?.getConfig();
    if (!config) continue;
    const { daemonHost } = loopbackContextFromTransport(
      backendId === LOCAL_CONNECTION_ID && config.transport === 'uds',
      config,
      backendId !== LOCAL_CONNECTION_ID,
    );
    if (daemonHost) hosts.push(daemonHost);
  }
  return hosts;
}

function getBrowserTunnelProvider(
  backendContext: BrowserExecutionBackendContext,
  workspaceId?: string,
): TunnelManager | DirectRelay {
  // Unlike `getDaemonLoopbackContext()`'s assume-local fallback (benign for
  // URL rewriting), the backend choice decides WHICH MACHINE a forward lands
  // on: assuming local here would silently relay to the CLIENT's loopback and
  // report success on a misdirected forward. Unknown locality must fail the
  // tunnel action instead (the resolver's probe-fallback paths catch getter
  // throws and degrade to their explanatory error).
  let daemonIsRemote: boolean;
  try {
    const config = backendContext.client.getConfig();
    daemonIsRemote = loopbackContextFromTransport(
      !backendContext.savedRemote && config.transport === 'uds',
      config,
      backendContext.savedRemote,
    ).daemonIsRemote;
  } catch (err) {
    throw new Error(
      // i18n-ignore (agent-facing protocol error, not user-facing)
      `Cannot select a tunnel backend: the backend connection state is unreadable (${(err as Error).message}).`,
    );
  }
  if (daemonIsRemote) {
    const guestWorkspaceId =
      workspaceId && isConnectedWorkspaceGuest(backendContext.backendId)
        ? guestTunnelWorkspaceId(true, backendContext.client.getAcknowledgedHello(), workspaceId)
        : undefined;
    const byWorkspace = guestWorkspaceId
      ? (guestTunnelManagers.get(backendContext.client) ?? new Map<string, TunnelManager>())
      : undefined;
    const existing = byWorkspace
      ? byWorkspace.get(guestWorkspaceId!)
      : tunnelManagers.get(backendContext.client);
    if (existing) return existing;
    const tunnelManager = new TunnelManager({
      ...(guestWorkspaceId ? { workspaceId: guestWorkspaceId } : {}),
      getConfig: () => {
        try {
          return backendContext.client.getConfig();
        } catch (err) {
          logger.warn('Could not resolve backend config for the browser tunnel', {
            error: (err as Error).message,
          });
          return null;
        }
      },
      // Read before granting credit so a late reconnect hello can enable CREDIT
      // once its protocolVersion confirms support (intent-hq/intent#5972).
      getProtocolVersion: () => getConnectedDaemonProtocolVersion(backendContext.backendId),
    });
    if (byWorkspace) {
      byWorkspace.set(guestWorkspaceId!, tunnelManager);
      guestTunnelManagers.set(backendContext.client, byWorkspace);
    } else {
      tunnelManagers.set(backendContext.client, tunnelManager);
    }
    return tunnelManager;
  }
  if (!directRelay) {
    directRelay = new DirectRelay();
  }
  return directRelay;
}

/**
 * Workspace → forward ownership registry (refcount semantics): forwards a
 * workspace opened are closed when its last owning workspace is archived or
 * deleted (see workspace-forward-cleanup.service.ts). Reset on backend
 * switch alongside the providers.
 */
const forwardOwnership = new ForwardOwnershipRegistry();

// Wrapper memo per provider + workspace id ('' = app-lifetime). Pooled clients
// may own the same remote port independently, so their wrappers must remain
// stable without replacing one another.
const ownershipWrappers = new Map<TunnelProvider, Map<string, TunnelProvider>>();

/** Dispose only the browser tunnel state owned by one departing pooled client. */
function disposeTunnelManagerForClient(
  backendClient: BrowserExecutionBackendContext['client'],
): void {
  disposeWorkspaceForwardCleanupForClient(backendClient);
  const managers = tunnelManagersForClient(backendClient);
  tunnelManagers.delete(backendClient);
  guestTunnelManagers.delete(backendClient);
  for (const tunnelManager of managers) {
    tunnelManager.dispose();
    // dispose() drops every active forward, whose onForwardDropped hook clears
    // its ownership entry. Remove wrappers that would otherwise retain/reuse
    // the disposed manager after this saved remote is re-paired.
    ownershipWrappers.delete(tunnelManager);
  }
}

/** Close a forward on its owning provider; never constructs one. */
function closeOwnedForward(remotePort: number, provider?: TunnelProvider): void {
  if (provider?.closeForward) {
    provider.closeForward(remotePort);
    return;
  }
  // Compatibility for registry entries recorded without a provider.
  for (const tunnelManager of allTunnelManagers()) tunnelManager.closeForward(remotePort);
  directRelay?.closeForward(remotePort);
}

/**
 * The ownership-recording provider seam: every handout goes through the
 * wrapper so all forwardPort paths (explicit `openTunnel`, the implicit
 * navigate/openTab tunnel fallback, `browser:resolve-url`) record ownership
 * — for `workspaceId` when present, app-lifetime otherwise. Also (re)arms
 * the cleanup subscription lazily.
 */
function getOwnedBrowserTunnelProvider(
  backendContext: BrowserExecutionBackendContext,
  workspaceId?: string,
  tunnelWorkspaceId: string | undefined = workspaceId,
): TunnelProvider {
  const inner = getBrowserTunnelProvider(backendContext, tunnelWorkspaceId);
  ensureWorkspaceForwardCleanup({
    registry: forwardOwnership,
    closeForward: closeOwnedForward,
    client: backendContext.client,
    backendId: backendContext.backendId,
    provider: inner,
  });
  const key = workspaceId ?? '';
  let wrappers = ownershipWrappers.get(inner);
  if (!wrappers) {
    wrappers = new Map();
    ownershipWrappers.set(inner, wrappers);
  }
  const cached = wrappers.get(key);
  if (cached) return cached;
  const wrapper = wrapTunnelProviderWithOwnership(inner, forwardOwnership, workspaceId);
  wrappers.set(key, wrapper);
  return wrapper;
}

/**
 * Execute a sequence of browser actions.
 *
 * This is a secure alternative to arbitrary code execution - each action
 * is validated against a known schema before execution.
 *
 * Exported for use by MCP tools. `deadline` (epoch ms) is the caller's
 * transport deadline minus margin; capture stages are clamped to it (#4835).
 */
export async function executeBrowserActions(
  actions: unknown[],
  tabId?: string,
  agentId?: string,
  workspaceId?: string,
  backendContext?: BrowserExecutionBackendContext,
  deadline?: number,
): Promise<ExecutionResult> {
  const resolvedBackendContext = backendContext ?? getFocusedBrowserBackendContext();
  await ensureBrowserWorkspaceHost(
    actions,
    workspaceId,
    resolvedBackendContext.backendId,
    deadline,
  );
  return executeActions(
    { actions, tabId },
    (
      url,
      position,
      allowDuplicate,
      requestedUrl,
      pin,
      ownerAgentId,
      replaceTabId,
      emulatedSize,
      visible,
      ownerAgentName,
    ) =>
      openBrowserTab(
        resolvedBackendContext.backendId,
        url,
        position,
        workspaceId,
        allowDuplicate,
        requestedUrl,
        pin,
        ownerAgentId,
        replaceTabId,
        emulatedSize,
        visible,
        ownerAgentName,
      ),
    agentId,
    workspaceId,
    () => getDaemonLoopbackContext(resolvedBackendContext),
    () => getOwnedBrowserTunnelProvider(resolvedBackendContext, workspaceId),
    deadline,
    (tabId, requestDeadline) =>
      waitForDaemonTab(resolvedBackendContext, workspaceId, tabId, agentId, requestDeadline),
  );
}

/** Longest a browser op waits for a rail machine's renderer to start. */
const RAIL_RENDERER_START_MS = 20_000;

async function waitForWorkspaceShell(backendId: string, startBy: number): Promise<void> {
  if (hasWorkspaceShellFor(backendId)) return;
  await new Promise<void>((resolve) => {
    const finish = (): void => {
      clearTimeout(timer);
      off();
      resolve();
    };
    const check = (): void => {
      if (hasWorkspaceShellFor(backendId)) finish();
    };
    const timer = setTimeout(finish, Math.max(0, startBy - Date.now()));
    const off = mainEvents.on('window-workspace-state-changed', check);
  });
}

function shellStartBudgetMs(deadline?: number): number {
  return deadline === undefined
    ? RAIL_RENDERER_START_MS
    : Math.min(RAIL_RENDERER_START_MS, (deadline - Date.now()) / 2);
}

/**
 * A machine in a window's machine rail that was never opened has no renderer
 * to host its workspaces: start one, hidden, and wait until it reports its
 * workspace shell. Half the request budget at most, so the actions keep the
 * rest.
 */
async function startRailMachineShell(backendId: string, deadline?: number): Promise<boolean> {
  const budget = shellStartBudgetMs(deadline);
  if (budget <= 0) return false;
  const startBy = Date.now() + budget;
  if (!(await startRailMachineRenderer(backendId, startBy))) return false;
  await waitForWorkspaceShell(backendId, startBy);
  return true;
}

/**
 * When no visible window or machine rail holds `backendId` (e.g. macOS with
 * all windows closed), spin up a hidden background browser host window for
 * that backend and wait until its workspace shell registers.
 */
async function startHiddenBrowserHostShell(backendId: string, deadline?: number): Promise<void> {
  const budget = shellStartBudgetMs(deadline);
  if (budget <= 0) return;
  const startBy = Date.now() + budget;
  if (!(await startBackgroundBrowserHost(backendId))) return;
  await waitForWorkspaceShell(backendId, startBy);
}

/**
 * Actions that never touch a tab — tunnels, and capture bookkeeping main
 * answers from its own session state and the capture directory — so they
 * need no window hosting the workspace.
 */
const TAB_FREE_ACTIONS = new Set([
  'openTunnel',
  'listTunnels',
  'closeTunnel',
  'endCapture',
  'stopTrace',
  'endSession',
  'readCapture',
  'getSummary',
]);

/**
 * Make sure a window on the owning backend hosts the batch's workspace
 * before any action routes to it. With no hosting window (the workspace's
 * tab was closed, or it was not reopened since a restart) every browser op
 * used to fail with "not open in any window"; now one window hosts it in
 * the background — no tab, no navigation, no focus — so its saved layout
 * hydrates and its tabs mount offscreen. The CDP service is told so its
 * first tab-list request waits for that cold hydration. A machine in a
 * window's machine rail that has no renderer yet (never opened) gets one,
 * hidden, first. When no window is connected to the backend at all, nothing
 * changes and the ops fail with their existing not-open /
 * workspace-not-visible errors.
 */
async function ensureBrowserWorkspaceHost(
  actions: unknown[],
  workspaceId: string | undefined,
  backendId: string,
  deadline?: number,
): Promise<void> {
  const payload = workspaceCommandPayload(workspaceId);
  if (!payload) return;
  // Malformed actions fail validation without touching a tab.
  const touchesTabs = actions.some((action) => {
    const name = (action as { action?: unknown } | null)?.action;
    return typeof name === 'string' && !TAB_FREE_ACTIONS.has(name);
  });
  if (!touchesTabs) return;
  if (!hasWorkspaceShellFor(backendId)) {
    const startedRail = await startRailMachineShell(backendId, deadline);
    if (!startedRail && !hasWorkspaceShellFor(backendId)) {
      await startHiddenBrowserHostShell(backendId, deadline);
    }
  }
  const { windowId, adopted } = adoptWorkspaceForBackgroundHosting(payload.workspaceId, backendId);
  if (adopted) embeddedBrowserCdp.noteWorkspaceAdopted(payload.workspaceId);
  // Log the hosting state per workspace only when it changes: agents retry
  // browser actions in loops, and an unchanged state adds nothing.
  const hostingState =
    windowId === undefined ? 'none' : adopted ? `adopted:${windowId}` : `hosted:${windowId}`;
  if (lastLoggedHostingState.get(payload.workspaceId) !== hostingState) {
    lastLoggedHostingState.set(payload.workspaceId, hostingState);
    if (windowId === undefined) {
      hostingLogger.info('no window can host workspace', {
        workspaceId: payload.workspaceId,
        backendId,
      });
    } else if (adopted) {
      hostingLogger.info('workspace adopted for background hosting', {
        workspaceId: payload.workspaceId,
        windowId,
      });
    }
  }
}

/**
 * Fallback context for callers without an invoke event (MCP tools): keyed
 * off the FOCUSED window's backend (local fallback when no window), not the
 * app-primary client.
 */
function getFocusedBrowserBackendContext(): BrowserExecutionBackendContext {
  const backendId = getFocusedWindowBackendId();
  return {
    client: getBackendClientForId(backendId),
    backendId,
    savedRemote: backendId !== LOCAL_CONNECTION_ID,
  };
}

function getRendererBrowserBackendContext(
  event: Electron.IpcMainInvokeEvent,
): BrowserExecutionBackendContext {
  const backendId = getBackendIdForIpcSender(event.sender);
  const client = getBackendClientForId(backendId);
  return { client, backendId, savedRemote: backendId !== LOCAL_CONNECTION_ID };
}

// Re-export types for MCP tools
export type { ExecutionResult };

/**
 * Register browser IPC handlers
 */
export function registerBrowserHandlers(): void {
  // Main-owned browser views (Labs, off by default).
  registerBrowserViewHandlers();
  logger.info('Registering browser IPC handlers');

  mainEvents.on('backend-client-disconnected', (client) => {
    disposeTunnelManagerForClient(client);
    for (const id of getBackgroundBrowserHostBackendIds()) {
      const live = getBackendClientForConnection(id);
      if (!live || live === client) destroyBackgroundBrowserHost(id);
    }
  });

  // A backend switch invalidates every tunnel forward (they target the old
  // daemon's loopback); dispose both backends so the next use rebuilds them
  // against the new connection.
  mainEvents.on('backend-connection-changed', () => {
    for (const tunnelManager of allTunnelManagers()) {
      tunnelManager.dispose();
    }
    tunnelManagers.clear();
    guestTunnelManagers.clear();
    if (directRelay) {
      directRelay.dispose();
      directRelay = null;
    }
    forwardOwnership.reset();
    ownershipWrappers.clear();
    resetWorkspaceForwardCleanup();
  });

  // Register a browser tab for CDP access
  ipcMain.handle(
    IPC_CHANNELS.BROWSER.REGISTER_TAB,
    createValidatedHandler(
      RegisterTabSchema,
      async (event, validated) => {
        const guest = webContents.fromId(validated.webContentsId);
        if (
          !guest ||
          guest.isDestroyed() ||
          guest.hostWebContents !== event.sender ||
          event.senderFrame !== event.sender.mainFrame
        ) {
          throw new Error('Browser registration requires its live host main frame');
        }
        embeddedBrowserCdp.registerTab(
          validated.tabId,
          validated.webContentsId,
          validated.workspaceId,
        );
        return { success: true };
      },
      IPC_CHANNELS.BROWSER.REGISTER_TAB,
    ),
  );

  // Unregister a browser tab
  ipcMain.handle(
    IPC_CHANNELS.BROWSER.UNREGISTER_TAB,
    createValidatedHandler(
      UnregisterTabSchema,
      async (_event, validated) => {
        embeddedBrowserCdp.unregisterTab(validated.tabId);
        return { success: true };
      },
      IPC_CHANNELS.BROWSER.UNREGISTER_TAB,
    ),
  );

  // Visible webview element bounds, reported by the renderer so emulated
  // (agent-owned) tabs scale-to-fit their panel (docs/protocol §5.9).
  ipcMain.handle(
    IPC_CHANNELS.BROWSER.REPORT_TAB_BOUNDS,
    createValidatedHandler(
      ReportTabBoundsSchema,
      async (event, validated) => {
        if (validated.width !== undefined && validated.height !== undefined) {
          const zoomFactor = event.sender.getZoomFactor();
          embeddedBrowserCdp.reportTabViewBounds(
            validated.tabId,
            validated.width * zoomFactor,
            validated.height * zoomFactor,
          );
        } else {
          embeddedBrowserCdp.clearTabViewBounds(validated.tabId);
        }
        return { success: true };
      },
      IPC_CHANNELS.BROWSER.REPORT_TAB_BOUNDS,
    ),
  );

  ipcMain.handle(
    IPC_CHANNELS.BROWSER.SET_TAB_VIEWPORT,
    createValidatedHandler(
      SetTabViewportSchema,
      async (_event, validated) => {
        embeddedBrowserCdp.setTabViewport(validated.tabId, validated.viewport);
        return { success: true };
      },
      IPC_CHANNELS.BROWSER.SET_TAB_VIEWPORT,
    ),
  );

  ipcMain.handle(
    IPC_CHANNELS.BROWSER.OPEN_DEVTOOLS_PANEL,
    createValidatedHandler(
      OpenDevToolsPanelSchema,
      async (_event, validated) => {
        await embeddedBrowserCdp.openDevToolsPanel(validated.tabId, validated.panel);
        return { success: true };
      },
      IPC_CHANNELS.BROWSER.OPEN_DEVTOOLS_PANEL,
    ),
  );

  // Clear main's registrations (CDP registry + ownership + tab cache) for a
  // deleted agent's owned tabs — the renderer already removed them from the
  // layout on the agent:deleted commit (monorepo#2857).
  ipcMain.handle(
    IPC_CHANNELS.BROWSER.CLEAR_AGENT_TABS,
    createValidatedHandler(
      ClearAgentTabsSchema,
      async (_event, validated) => {
        const tabIds = embeddedBrowserCdp.clearAgentTabs(validated.agentId);
        return { success: true, tabIds };
      },
      IPC_CHANNELS.BROWSER.CLEAR_AGENT_TABS,
    ),
  );

  // Execute browser actions
  ipcMain.handle(
    IPC_CHANNELS.BROWSER.EXEC,
    createValidatedHandler(
      ExecSchema,
      async (event, validated) =>
        // executeBrowserActions returns { success, results, error? } directly
        executeBrowserActions(
          validated.actions,
          validated.tabId,
          undefined,
          validated.workspaceId,
          getRendererBrowserBackendContext(event),
        ),
      IPC_CHANNELS.BROWSER.EXEC,
    ),
  );

  // Resolve a URL through the shared rewrite → probe → tunnel pipeline so
  // programmatic renderer entry points (script URL clicks, terminal links)
  // reach the same target `browser.exec` navigate/openTab would — the
  // address bar never resolves (intent-hq/monorepo#2404). `mode:
  // "rewrite-only"` skips the probe/tunnel stage for display-only callers.
  // Never throws: probe+tunnel failures return the rewritten URL plus a
  // structured `error`, and unexpected failures degrade to a non-rewritten
  // passthrough.
  ipcMain.handle(
    IPC_CHANNELS.BROWSER.RESOLVE_URL,
    createValidatedHandler(
      ResolveUrlSchema,
      async (event, validated): Promise<ResolvedBrowserUrl> => {
        try {
          const backendContext = getRendererBrowserBackendContext(event);
          return await resolveBrowserUrl(
            validated.url,
            getDaemonLoopbackContext(backendContext),
            // Forwards minted on this renderer-facing path stay app-lifetime
            // (never workspace-cleaned); the optional workspaceId only picks
            // a workspace guest's service preview tunnel.
            () => getOwnedBrowserTunnelProvider(backendContext, undefined, validated.workspaceId),
            { rewriteOnly: validated.mode === 'rewrite-only' },
          );
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err);
          logger.warn('browser:resolve-url failed; passing the URL through unresolved', {
            url: validated.url,
            error: detail,
          });
          return {
            url: validated.url,
            rewritten: false,
            // i18n-ignore (agent/renderer-facing protocol error, not user-facing)
            error: `URL resolution failed: ${detail}`,
          };
        }
      },
      IPC_CHANNELS.BROWSER.RESOLVE_URL,
    ),
  );

  logger.info('Browser IPC handlers registered');
}
