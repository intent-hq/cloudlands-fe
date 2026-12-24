/**
 * Browser Action Executor
 *
 * Executes a declarative sequence of browser actions instead of arbitrary code.
 * This is a secure alternative to executeCode() that validates each action
 * against a known schema before execution.
 *
 * Actions are executed sequentially, with each action's result available
 * to subsequent actions via variable references.
 */

import { z } from 'zod';
import { BROWSER_PROTOCOLS } from '../../../shared/constants';
import { Logger } from '../../../shared/logger';
import {
  AGENT_VIEWPORT_MAX_PX,
  AGENT_VIEWPORT_MIN_PX,
  DEFAULT_AGENT_VIEWPORT,
  embeddedBrowserCdp,
  type CaptureErrorCode,
} from './embedded-browser-cdp-service';
import { browserCapture } from './browser-capture-service';
import { INPUT_ACTIONS, INPUT_ERROR_CODES, type InputErrorCode } from './browser-input';
import type { SnapshotOptions, SessionOptions, CaptureStepOptions } from './browser-capture-types';
import {
  rewriteLoopbackUrl,
  type LoopbackRewriteContext,
  type LoopbackRewriteResult,
} from './loopback-rewrite';
import { resolveRewrittenRemoteTarget, type TunnelProvider } from './loopback-url-resolver';
import {
  LIST_TOOLS_EXPRESSION,
  callToolExpression,
  listWarning,
  parseCallOutcome,
  parseListOutcome,
} from './browser-webmcp';
// Visibility checks use ANY_HOST: the executor has no host for the workspace
// (the embedded browser service keys tabs by workspace id alone).
import {
  getWindowIdForWorkspace,
  getWindowIdsForWorkspace,
  sendToWorkspaceWindows,
} from '../../system/main/system.ipc';
import { ANY_HOST } from '../../system/main/window-workspace-tracking';
import { IPC_CHANNELS } from '../../../shared/ipc-registry';

const logger = new Logger('BrowserActionExecutor');

/**
 * Ask the windows hosting `workspaceId` to log their view of a tab whose
 * webview did not register in time (intent-hq/intent#7855): where it sits in
 * the layout, its URL and host, and why the offscreen host skips it.
 * Diagnostics only — never affects the action's result.
 */
function requestTabDiagnosis(workspaceId: string, tabId: string, stage: 'open' | 'mount'): void {
  try {
    sendToWorkspaceWindows(
      workspaceId,
      IPC_CHANNELS.BROWSER.DIAGNOSE_TAB,
      { workspaceId, tabId, stage },
      ANY_HOST,
    );
  } catch (err) {
    logger.debug('browser:diagnose-tab could not be sent', { workspaceId, tabId, err });
  }
}

/**
 * Registration-wait budget for the capture-path mount-on-demand
 * (intent-hq/monorepo#4103). Deliberately shorter than the service default:
 * intentd caps a browser.exec batch containing a screenshot at 20s
 * (SCREENSHOT_REVERSE_TIMEOUT), so the mount wait must leave room for the
 * CDP capture itself — otherwise a slow-but-successful mount would surface
 * as a generic transport timeout instead of a structured result.
 */
const CAPTURE_MOUNT_TIMEOUT_MS = 10_000;

/**
 * How long (ms) a capture op waits for a mounted guest that is still loading
 * (or mid-navigation) to settle before answering `still-loading`
 * (intent-hq/intent#4835). Clamped to the request deadline like every other
 * capture stage.
 */
const CAPTURE_LOAD_SETTLE_TIMEOUT_MS = 5_000;

/**
 * Timeout for one capture stage: its own cap, clamped to the time left until
 * the request `deadline` (epoch ms; never negative). Without a deadline the
 * cap applies unchanged.
 */
function stageBudgetMs(capMs: number, deadline?: number): number {
  return deadline === undefined ? capMs : Math.max(0, Math.min(capMs, deadline - Date.now()));
}

/** Structured cause carried by a capture-stage error thrown by the CDP service. */
function captureErrorCode(error: unknown): CaptureErrorCode | InputErrorCode | undefined {
  const code = (error as { errorCode?: unknown } | null)?.errorCode;
  return code === 'not-painting' ||
    code === 'deadline-exhausted' ||
    (INPUT_ERROR_CODES as readonly unknown[]).includes(code)
    ? (code as CaptureErrorCode | InputErrorCode)
    : undefined;
}

// ============================================================================
// Action Schemas
// ============================================================================

const ListTabsActionSchema = z.object({
  action: z.literal('listTabs'),
  scope: z.enum(['mine', 'unclaimed', 'all']).optional(),
});

const FocusTabActionSchema = z.object({
  action: z.literal('focusTab'),
  tabId: z.string().optional(),
});

// Reveal a hidden agent-owned tab into a panel (monorepo#3045). Owner-only;
// idempotent on an already-visible tab. `focus` defaults to false: the tab is
// mounted WITHOUT being activated and without moving panel focus;
// `focus: true` reveals AND activates (and still activates when already
// visible). tabId is explicit (no sequence-level default), like claimTab: a
// reveal is a significant state change and must name its target.
const ShowTabActionSchema = z.object({
  action: z.literal('showTab'),
  tabId: z.string(),
  focus: z.boolean().optional(),
});

const GetAccessibilityTreeActionSchema = z.object({
  action: z.literal('getAccessibilityTree'),
  tabId: z.string().optional(),
});

const ScreenshotActionSchema = z.object({
  action: z.literal('screenshot'),
  tabId: z.string().optional(),
});

const PreviewHtmlActionSchema = z.object({
  action: z.literal('previewHtml'),
  html: z.string().min(1).max(512_000),
  width: z.number().int().min(320).max(1600).optional(),
  appearance: z.enum(['light', 'dark']).optional(),
});

const EvaluateActionSchema = z.object({
  action: z.literal('evaluate'),
  expression: z.string(),
  tabId: z.string().optional(),
});

// WebMCP tools a page registered with document.modelContext.registerTool().
const ListToolsActionSchema = z
  .object({
    action: z.literal('listTools'),
    tabId: z.string().optional(),
  })
  .strict();

const CallToolActionSchema = z
  .object({
    action: z.literal('callTool'),
    name: z.string().min(1),
    input: z.record(z.string(), z.unknown()).optional(),
    tabId: z.string().optional(),
  })
  .strict();

const WaitForOptionsSchema = z.object({
  console: z.string().optional(),
  networkIdle: z.number().optional(),
  selector: z.string().optional(),
  timeout: z.number().optional(),
});

const SnapshotActionSchema = z
  .object({
    action: z.literal('snapshot'),
    tabId: z.string().optional(),
    name: z.string().optional(),
    reload: z.boolean().optional(),
    waitFor: WaitForOptionsSchema.optional(),
  })
  .strict();

const StartSessionActionSchema = z
  .object({
    action: z.literal('startSession'),
    tabId: z.string().optional(),
    name: z.string().optional(),
  })
  .strict();

const StartCaptureActionSchema = z.object({
  action: z.literal('startCapture'),
  sessionId: z.string(),
});

const EndCaptureActionSchema = z.object({
  action: z.literal('endCapture'),
  sessionId: z.string(),
});

const CaptureStepActionSchema = z.object({
  action: z.literal('captureStep'),
  sessionId: z.string(),
  stepName: z.string(),
  reload: z.boolean().optional(),
  waitFor: WaitForOptionsSchema.optional(),
});

const StartTraceActionSchema = z.object({
  action: z.literal('startTrace'),
  sessionId: z.string(),
  traceName: z.string(),
});

const StopTraceActionSchema = z.object({
  action: z.literal('stopTrace'),
  sessionId: z.string(),
  traceName: z.string(),
});

const EndSessionActionSchema = z.object({
  action: z.literal('endSession'),
  sessionId: z.string(),
});

const ResetTabActionSchema = z.object({
  action: z.literal('resetTab'),
  tabId: z.string().optional(),
});

const GetSummaryActionSchema = z
  .object({
    action: z.literal('getSummary'),
    captureId: z.string(),
  })
  .strict();

const ReadCaptureActionSchema = z
  .object({
    action: z.literal('readCapture'),
    captureId: z.string().min(1).max(512),
    artifact: z.enum(['console.jsonl', 'network.jsonl', 'summary.json', 'session.json']),
    offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
    maxBytes: z.number().int().min(1).max(65536).optional(),
  })
  .strict();

// Emulated viewport bounds for agent-owned tabs (monorepo#2857).
const ViewportDimensionSchema = z
  .number()
  .int()
  .min(AGENT_VIEWPORT_MIN_PX)
  .max(AGENT_VIEWPORT_MAX_PX);

const OpenTabActionSchema = z.object({
  action: z.literal('openTab'),
  // `position` only applies when a genuinely new tab is opened — when an
  // existing tab is reused (per-agent exact-URL dedupe) it is ignored and
  // the reused tab is focused in place.
  url: z.string(),
  position: z.enum(['adjacent', 'replace', 'same']).optional(),
  // Opt out of the per-agent exact-URL dedupe and always open a genuinely
  // new tab (intent-hq/monorepo#2541). Also forwarded to the renderer so
  // its own equivalent-tab dedupe doesn't coalesce the requested duplicate.
  allowDuplicate: z.boolean().optional(),
  // Pin the panel resolved by this open, including an existing reused panel.
  pin: z.boolean().optional(),
  // Emulated viewport for agent opens (monorepo#2857); omitting both
  // dimensions selects fit mode. Ignored on user
  // (agentId-less) opens, which stay native-sized and unowned. Like
  // `position`, also ignored when the per-agent exact-URL dedupe reuses an
  // existing tab — the reused tab keeps its current viewport (use resizeTab
  // to change it).
  width: ViewportDimensionSchema.optional(),
  height: ViewportDimensionSchema.optional(),
  // Agent opens are hidden by default (monorepo#3045): omitted or false
  // creates the tab in the workspace's hidden set — alive and
  // CDP-addressable offscreen, never mounted into a panel, no focus or
  // active-tab change. `visible: true` opts into today's panel-mounted
  // open — on FRESH opens only: a dedupe reuse never changes the reused
  // tab's visibility (a hidden tab stays hidden even with visible: true;
  // reveal is showTab-only). Ignored on user (agentId-less) opens, which
  // are always visible.
  visible: z.boolean().optional(),
});

// Atomically claim an unowned tab for the calling agent (monorepo#2857).
// `width` is deliberately REQUIRED: a successful claim transfers ownership
// and enables viewport emulation at the given size in one step — a claim
// without a width fails schema validation before any ownership change.
// tabId is explicit (no sequence-level default), like closeTab: a claim is
// a significant state change and must name its target.
const ClaimTabActionSchema = z.object({
  action: z.literal('claimTab'),
  tabId: z.string(),
  width: ViewportDimensionSchema,
  height: ViewportDimensionSchema.optional(),
});

// Change an owned tab's emulated viewport (docs/protocol §5.9). Omitted
// height keeps the tab's current emulated height; there is no
// reset-to-native form. tabId is explicit (no sequence-level default),
// like claimTab: a resize is a significant state change and must name its
// target.
const ResizeTabActionSchema = z.object({
  action: z.literal('resizeTab'),
  tabId: z.string(),
  width: ViewportDimensionSchema,
  height: ViewportDimensionSchema.optional(),
});

const NavigateActionSchema = z.object({
  action: z.literal('navigate'),
  url: z.string(),
  tabId: z.string().optional(),
});

// tabId is deliberately REQUIRED (no fallback to the sequence-level default):
// closing is destructive, so an explicit id per action avoids accidentally
// closing the wrong tab (intent-hq/monorepo#1931).
const CloseTabActionSchema = z.object({
  action: z.literal('closeTab'),
  tabId: z.string(),
});

const TunnelPortSchema = z.number().int().min(1).max(65535);

// Programmatic tunnel actions (intent-hq/monorepo#2537): explicit, tab-free
// control of daemon-port forwards. Uniform semantics regardless of transport
// — remote ws/wss forwards ride the daemon /tunnel mux ("tunnel" backend),
// local UDS/TCP get a direct FE-side loopback relay ("direct" backend).
const OpenTunnelActionSchema = z
  .object({
    action: z.literal('openTunnel'),
    remotePort: TunnelPortSchema,
  })
  .strict();

const ListTunnelsActionSchema = z
  .object({
    action: z.literal('listTunnels'),
  })
  .strict();

const CloseTunnelActionSchema = z
  .object({
    action: z.literal('closeTunnel'),
    remotePort: TunnelPortSchema,
  })
  .strict();

// Trusted input actions (intent#9266). Pointer actions take exactly one
// target: a CSS selector in the top document, or viewport CSS-pixel x/y.
const pointTargetFields = {
  tabId: z.string().optional(),
  selector: z.string().min(1).optional(),
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
};
const hasOnePointTarget = (a: { selector?: string; x?: number; y?: number }) =>
  a.selector !== undefined
    ? a.x === undefined && a.y === undefined
    : a.x !== undefined && a.y !== undefined;
const POINT_TARGET_MESSAGE = 'Pass either selector or both x and y'; // i18n-ignore (agent-facing protocol error, not user-facing)

const ClickActionSchema = z
  .object({
    action: z.literal('click'),
    ...pointTargetFields,
    button: z.enum(['left', 'right', 'middle']).optional(),
    clickCount: z.number().int().min(1).max(3).optional(),
  })
  .strict()
  .refine(hasOnePointTarget, POINT_TARGET_MESSAGE);

const HoverActionSchema = z
  .object({ action: z.literal('hover'), ...pointTargetFields })
  .strict()
  .refine(hasOnePointTarget, POINT_TARGET_MESSAGE);

const TypeActionSchema = z
  .object({
    action: z.literal('type'),
    tabId: z.string().optional(),
    selector: z.string().min(1).optional(),
    text: z.string(),
    clear: z.boolean().optional(),
    mode: z.enum(['keys', 'insert']).optional(),
  })
  .strict();

const PressActionSchema = z
  .object({
    action: z.literal('press'),
    tabId: z.string().optional(),
    key: z.string().min(1),
    modifiers: z.array(z.enum(['Alt', 'Control', 'Meta', 'Shift', 'ControlOrMeta'])).optional(),
  })
  .strict();

const SelectOptionActionSchema = z
  .object({
    action: z.literal('selectOption'),
    tabId: z.string().optional(),
    selector: z.string().min(1),
    value: z.union([z.string(), z.array(z.string()).min(1)]),
  })
  .strict();

// Union of all action schemas
const BrowserActionSchema = z.discriminatedUnion('action', [
  ListTabsActionSchema,
  FocusTabActionSchema,
  ShowTabActionSchema,
  GetAccessibilityTreeActionSchema,
  ScreenshotActionSchema,
  PreviewHtmlActionSchema,
  EvaluateActionSchema,
  ListToolsActionSchema,
  CallToolActionSchema,
  SnapshotActionSchema,
  StartSessionActionSchema,
  StartCaptureActionSchema,
  EndCaptureActionSchema,
  CaptureStepActionSchema,
  StartTraceActionSchema,
  StopTraceActionSchema,
  EndSessionActionSchema,
  ResetTabActionSchema,
  GetSummaryActionSchema,
  ReadCaptureActionSchema,
  OpenTabActionSchema,
  ClaimTabActionSchema,
  ResizeTabActionSchema,
  NavigateActionSchema,
  CloseTabActionSchema,
  OpenTunnelActionSchema,
  ListTunnelsActionSchema,
  CloseTunnelActionSchema,
  ClickActionSchema,
  HoverActionSchema,
  TypeActionSchema,
  PressActionSchema,
  SelectOptionActionSchema,
]);

type BrowserAction = z.infer<typeof BrowserActionSchema>;

/**
 * Validate that a URL is safe to load in the embedded browser.
 * Uses shared protocol constants from src/shared/constants.ts.
 * Returns an error message if invalid, or null if valid.
 */
function validateBrowserUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (!BROWSER_PROTOCOLS.NAVIGATION_ALLOWED.includes(parsed.protocol)) {
      // i18n-ignore (agent-facing protocol error, not user-facing)
      return `Protocol "${parsed.protocol}" is not allowed. Supported protocols: ${BROWSER_PROTOCOLS.NAVIGATION_ALLOWED.join(', ')}`;
    }
    return null;
  } catch {
    // i18n-ignore (agent-facing protocol error, not user-facing)
    return `Invalid URL: "${url}". Please provide a valid URL with one of these protocols: ${BROWSER_PROTOCOLS.NAVIGATION_ALLOWED.join(', ')}`;
  }
}

function requireWorkspaceId(workspaceId: string | undefined, action: string): string {
  if (!workspaceId) {
    throw new Error(`Action '${action}' requires workspace context`);
  }
  return workspaceId;
}

/**
 * Workspace-inactive semantics (monorepo#3045): focus-bearing actions
 * (showTab with focus: true, focusTab, openTab with visible: true) still
 * succeed when no window is currently displaying the workspace — their
 * persisted-layout state effects apply (windows hosting the workspace in a
 * background tab receive the IPC) — but the renderer skips the actual UI
 * focus attempt, and the action result carries this warning so the caller
 * knows nothing was brought to the front.
 */
function workspaceNotVisibleWarning(workspaceId: string | undefined): { warning?: string } {
  if (!workspaceId || getWindowIdForWorkspace(workspaceId, ANY_HOST) !== undefined) return {};
  return {
    // i18n-ignore (agent-facing protocol warning, not user-facing)
    warning: `Workspace ${workspaceId} is not currently visible in the app, so no UI focus was attempted; the tab and layout state were still updated.`,
  };
}

/**
 * Whether `tabId` is displayed in the saved layout: visible AND its panel's
 * active tab. A visible-but-inactive tab is mounted in a panel yet renders
 * nothing, so a screenshot of it comes back empty. This is a layout fact, not
 * a paint guarantee: a displayed tab still paints only while its workspace is
 * in view and its panel is not hidden (e.g. by zoom). Read from the layout, never inferred
 * from the request; `undefined` when the renderer could not confirm (stale
 * or unavailable tab list, unknown tab) so the caller omits the field rather
 * than guessing.
 */
async function readTabDisplayed(
  workspaceId: string | undefined,
  tabId: string,
): Promise<boolean | undefined> {
  try {
    const { tabs, stale } = await embeddedBrowserCdp.listAllTabs(workspaceId);
    const tab = tabs.find((t) => t.tabId === tabId);
    if (stale || !tab) return undefined;
    return tab.hidden !== true && tab.active === true;
  } catch {
    return undefined;
  }
}

/**
 * Ensure a capture op's target tab has a mounted, CDP-addressable webview,
 * mounting it on demand when possible (intent-hq/monorepo#4103).
 *
 * A tab opened while its workspace is not visible (or whose hosting window
 * never visited the workspace this session) has no mounted webview, so
 * capture ops would fail with a "not mounted" error whose focusTab guidance
 * is a dead end for hidden tabs. Requesting a fresh tab list hydrates the
 * workspace's persisted panel layout in every hosting window, which puts the
 * tab into OffscreenWebviewHost's candidate set — the webview mounts
 * offscreen and registers. The bounded registration wait below then settles
 * the outcome truthfully instead of letting the capture op hang.
 *
 * Returns `{}` to proceed unchanged (tab already mounted, or no target/
 * workspace context — the action fails with its own descriptive error), a
 * `warning` to merge into the success result when the tab was mounted on
 * demand for a not-visible workspace, or a structured `failure` result when
 * the mount is impossible (workspace open nowhere, tab gone, or the webview
 * never registered). `registryUrl` echoes the tab list's URL when the tab
 * was mounted on demand, so the caller can detect a guest that moved away.
 *
 * The registration wait is clamped to the request `deadline` (#4835).
 */
async function ensureCaptureTabMounted(
  actionName: string,
  tabId: string | undefined,
  workspaceId: string | undefined,
  deadline?: number,
): Promise<{ failure?: ActionResult; warning?: string; registryUrl?: string }> {
  if (!tabId || !workspaceId || embeddedBrowserCdp.isTabMounted(tabId)) return {};

  const exhaustedBeforeMount = (): { failure: ActionResult } => ({
    failure: {
      action: actionName,
      success: false,
      errorCode: 'deadline-exhausted',
      // i18n-ignore (agent-facing protocol error, not user-facing)
      error: `Cannot run '${actionName}' on tab ${tabId}: the request deadline was exhausted before the tab's webview could be mounted. Retry the capture.`,
    },
  });
  if (stageBudgetMs(CAPTURE_MOUNT_TIMEOUT_MS, deadline) <= 0) return exhaustedBeforeMount();

  let listed: Awaited<ReturnType<typeof embeddedBrowserCdp.listAllTabs>>;
  try {
    // Listing alone only hydrates layouts. An explicit navigation also asks
    // the host to replace a dead guest; passive listing/capture must not
    // repeatedly reopen a page that closed itself.
    listed =
      actionName === 'navigate'
        ? await embeddedBrowserCdp.listAllTabs(workspaceId, tabId)
        : deadline === undefined
          ? await embeddedBrowserCdp.listAllTabs(workspaceId)
          : await embeddedBrowserCdp.listAllTabs(workspaceId, undefined, { deadline });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    const notVisible = getWindowIdForWorkspace(workspaceId, ANY_HOST) === undefined;
    return {
      failure: {
        action: actionName,
        success: false,
        ...(notVisible ? { errorCode: 'workspace-not-visible' as const } : {}),
        // i18n-ignore (agent-facing protocol error, not user-facing)
        error: `Cannot run '${actionName}' on tab ${tabId}: the tab has no mounted webview and it cannot be mounted on demand (${detail}). Open workspace ${workspaceId} in a window and retry.`,
      },
    };
  }
  if (!listed.stale && !listed.tabs.some((t) => t.tabId === tabId)) {
    return {
      failure: {
        action: actionName,
        success: false,
        // i18n-ignore (agent-facing protocol error, not user-facing)
        error: `Tab ${tabId} not found in workspace ${workspaceId} — check { action: "listTabs" }.`,
      },
    };
  }
  // A stale (cached) list with no window hosting the workspace means the
  // hydration nudge reached no renderer — a mount can never happen, so fail
  // fast instead of burning the full registration wait.
  if (listed.stale && getWindowIdsForWorkspace(workspaceId, ANY_HOST).length === 0) {
    return {
      failure: {
        action: actionName,
        success: false,
        errorCode: 'workspace-not-visible' as const,
        // i18n-ignore (agent-facing protocol error, not user-facing)
        error: `Cannot run '${actionName}' on tab ${tabId}: the tab has no mounted webview and no app window is available to host workspace ${workspaceId} (it is not open in any window and none could host it in the background), so it cannot be mounted on demand. Open an Intent window and retry.`,
      },
    };
  }

  // The tab-list request hydrated the layout; the offscreen host mounts the
  // tab and its registerTab settles this bounded wait (never rejects). The
  // wait is the mount cap or the request budget remaining now — after the
  // listing round-trip, not before it — whichever is less.
  const mountBudgetMs = stageBudgetMs(CAPTURE_MOUNT_TIMEOUT_MS, deadline);
  if (mountBudgetMs <= 0) return exhaustedBeforeMount();
  const mounted = await embeddedBrowserCdp.waitForTabRegistration(tabId, mountBudgetMs);
  if (!mounted) {
    requestTabDiagnosis(workspaceId, tabId, 'mount');
    const notVisible = getWindowIdForWorkspace(workspaceId, ANY_HOST) === undefined;
    const deadlineBound = mountBudgetMs < CAPTURE_MOUNT_TIMEOUT_MS;
    const registryUrl = listed.tabs.find((t) => t.tabId === tabId)?.url;
    return {
      failure: {
        action: actionName,
        success: false,
        ...(deadlineBound
          ? { errorCode: 'deadline-exhausted' as const }
          : notVisible
            ? { errorCode: 'workspace-not-visible' as const }
            : {}),
        error: deadlineBound
          ? `Cannot run '${actionName}' on tab ${tabId}: the tab's webview did not mount within the ${mountBudgetMs}ms left of the request deadline. Retry the capture, or use { action: "listTabs" } to verify the tab still exists.` // i18n-ignore (agent-facing protocol error, not user-facing)
          : notVisible
            ? notVisibleMountTimeoutError(actionName, tabId, workspaceId, registryUrl)
            : `Cannot run '${actionName}' on tab ${tabId}: the tab's webview did not mount within the wait budget. Use { action: "focusTab", tabId: "${tabId}" } to mount it, or { action: "listTabs" } to verify the tab still exists.`, // i18n-ignore (agent-facing protocol error, not user-facing)
      },
    };
  }
  // Mounted on demand: when the workspace is not displayed, surface the
  // standard not-visible caveat so the caller knows the capture ran against
  // an offscreen webview (a hidden tab in a displayed workspace mounts with
  // no warning).
  const registryUrl = listed.tabs.find((t) => t.tabId === tabId)?.url;
  return {
    ...workspaceNotVisibleWarning(workspaceId),
    ...(registryUrl ? { registryUrl } : {}),
  };
}

/**
 * The mount-timeout error for a workspace no window displays (intent#7855).
 * "Not displayed" covers two different situations: no window hosts the
 * workspace at all, or a window hosts it in the background (an adoption,
 * not a view) and its guest has not registered. A guest registers for
 * automation only once its first page load reaches dom-ready, so in the
 * hosted case the page is usually still loading or unreachable.
 */
function notVisibleMountTimeoutError(
  actionName: string,
  tabId: string,
  workspaceId: string,
  registryUrl: string | undefined,
): string {
  const [hostWindowId] = getWindowIdsForWorkspace(workspaceId, ANY_HOST);
  if (hostWindowId === undefined) {
    // i18n-ignore (agent-facing protocol error, not user-facing)
    return `Cannot run '${actionName}' on tab ${tabId}: the tab's webview did not mount within the wait budget because no app window hosts workspace ${workspaceId} (it is not displayed in any window and none hosts it in the background). Open an Intent window and retry, or use { action: "listTabs" } to verify the tab still exists.`;
  }
  const page = registryUrl ? ` (${registryUrl})` : '';
  // i18n-ignore (agent-facing protocol error, not user-facing)
  return `Cannot run '${actionName}' on tab ${tabId}: workspace ${workspaceId} is not displayed but is hosted in the background by app window ${hostWindowId}, and the tab's webview did not register within the wait budget — either its offscreen mount has not started or its first page load has not reached dom-ready. The page${page} may be slow or unreachable from the app; retry shortly, or use { action: "listTabs" } to verify the tab still exists.`;
}

/** Actions that capture the workspace's default tab when given no `tabId`. */
const DEFAULT_TAB_CAPTURE_ACTIONS = new Set(['snapshot', 'startSession']);

/**
 * The tab a `snapshot` / `startSession` without a `tabId` captures: the
 * workspace's first listed tab (the capture service's own default), so the
 * mount-on-demand step can mount that same tab first. Undefined when the
 * list is unavailable — the capture then fails with its own error.
 */
async function defaultCaptureTabId(
  workspaceId: string,
  deadline?: number,
): Promise<string | undefined> {
  try {
    const { tabs } =
      deadline === undefined
        ? await embeddedBrowserCdp.listAllTabs(workspaceId)
        : await embeddedBrowserCdp.listAllTabs(workspaceId, undefined, { deadline });
    return tabs[0]?.tabId;
  } catch {
    return undefined;
  }
}

/** Whether two URLs name different origins; false when either does not parse. */
function originMoved(registryUrl: string, guestUrl: string): boolean {
  try {
    return new URL(registryUrl).origin !== new URL(guestUrl).origin;
  } catch {
    return false;
  }
}

/**
 * Settle the capture target's guest before a capture op runs
 * (intent-hq/intent#4835). A request that lands while the guest is loading
 * (offscreen mount just fired dom-ready, or a navigation is in flight) waits
 * a bounded time for the load to finish; if it is still loading, or the
 * guest now shows a different origin than the tab list recorded, the op
 * answers with a structured `still-loading` / `navigated-away` failure
 * instead of falling through to the paint timeout or capturing the wrong
 * page. Returns `{}` when the target is unknown or not mounted — the capture
 * op then fails with its own descriptive error.
 */
async function ensureCaptureGuestSettled(
  actionName: string,
  tabId: string | undefined,
  registryUrl: string | undefined,
  deadline?: number,
): Promise<{ failure?: ActionResult }> {
  const targetTabId = tabId ?? embeddedBrowserCdp.getFirstTab()?.tabId;
  if (!targetTabId) return {};
  const settleBudgetMs = stageBudgetMs(CAPTURE_LOAD_SETTLE_TIMEOUT_MS, deadline);
  const guest = await embeddedBrowserCdp.waitForTabLoad(targetTabId, settleBudgetMs);
  if (!guest) return {};
  if (guest.loading) {
    return {
      failure: {
        action: actionName,
        success: false,
        errorCode: 'still-loading',
        // i18n-ignore (agent-facing protocol error, not user-facing)
        error: `Cannot run '${actionName}' on tab ${targetTabId}: the page (${guest.url || 'about:blank'}) is still loading after waiting ${settleBudgetMs}ms. Retry shortly, or use { action: "snapshot", tabId: "${targetTabId}", waitFor: { networkIdle: 500 } } to wait for the load to settle.`,
      },
    };
  }
  if (registryUrl && guest.url && originMoved(registryUrl, guest.url)) {
    return {
      failure: {
        action: actionName,
        success: false,
        errorCode: 'navigated-away',
        // i18n-ignore (agent-facing protocol error, not user-facing)
        error: `Cannot run '${actionName}' on tab ${targetTabId}: the tab now shows ${guest.url}, not the ${registryUrl} the tab list recorded — the guest navigated away. Use { action: "navigate", tabId: "${targetTabId}", url: "${registryUrl}" } to return to it, or { action: "listTabs" } to re-check the tab.`,
      },
    };
  }
  return {};
}

/**
 * Echo fields merged into an action's result when its URL was rewritten by
 * the loopback-hostname table (intent-hq/monorepo#2323). Empty for
 * non-rewritten URLs so their result shape is unchanged. `tunneled` adds a
 * `tunneled: true` marker when the URL was further redirected through a
 * daemon tunnel forward after a failed reachability probe.
 */
function rewriteEcho(rewrite: LoopbackRewriteResult, tunneled = false): Record<string, unknown> {
  if (!rewrite.rewritten) return {};
  return {
    ...(tunneled ? { tunneled: true } : {}),
    requestedUrl: rewrite.requestedUrl,
    finalUrl: rewrite.url,
    rewritten: true,
    reason: rewrite.reason,
    ...(rewrite.warning ? { warning: rewrite.warning } : {}),
  };
}

// Schema for the full action sequence
const ActionSequenceSchema = z.object({
  actions: z.array(BrowserActionSchema),
  tabId: z.string().optional(), // Default tabId for all actions
});

// ============================================================================
// Execution Result Types
// ============================================================================

interface ActionResult {
  action: string;
  success: boolean;
  result?: unknown;
  error?: string;
  /** Successful result with a caveat (e.g. listTabs answered from a stale cache). */
  warning?: string;
  /**
   * Structured error code: ownership errors (monorepo#2857), a capture op
   * whose target tab could not be mounted because its workspace is not
   * visible in the app (monorepo#4103), or a capture op that answered
   * truthfully within the request deadline (intent-hq/intent#4835): the
   * guest was still loading or had navigated to another origin, the tab is
   * not painting, or the deadline ran out at a named stage.
   */
  errorCode?:
    | 'not-owner'
    | 'already-claimed'
    | 'workspace-not-visible'
    | 'still-loading'
    | 'navigated-away'
    | CaptureErrorCode
    | InputErrorCode;
  /** Owning agent for ownership errors; null when the tab is unowned. */
  ownerAgentId?: string | null;
  /** Owning agent's display name for ownership errors, when resolvable. */
  ownerAgentName?: string;
}

export interface ExecutionResult {
  success: boolean;
  results: ActionResult[];
  error?: string;
}

// ============================================================================
// Action Executor
// ============================================================================

/** WebMCP tool actions (document.modelContext). */
const WEBMCP_ACTIONS = new Set(['listTools', 'callTool']);

/**
 * Actions that manipulate a specific tab and are therefore ownership-enforced
 * for agent callers (monorepo#2857). `openTab` (creates/reuses own tabs),
 * `claimTab` (the claiming op itself), `listTabs`, and the session/tunnel
 * actions (scoped at session start / tab-free) are deliberately absent.
 * `showTab` (monorepo#3045) enforces ownership in its own handler so an
 * unknown tabId reports "not found" instead of a misleading not-owner error.
 */
const OWNERSHIP_ENFORCED_ACTIONS = new Set([
  'focusTab',
  'getAccessibilityTree',
  'screenshot',
  'evaluate',
  'listTools',
  'callTool',
  'snapshot',
  'startSession',
  'resetTab',
  'resizeTab',
  'navigate',
  'closeTab',
  ...INPUT_ACTIONS,
]);

/**
 * Content actions that keep the agent's own tab drawing at full frame rate
 * while they run and for a short idle window after (see
 * EmbeddedBrowserCdpService.beginAgentDrawing), so animation and timing
 * measured across consecutive actions are real. Every entry is
 * ownership-enforced; the service also re-checks that the caller owns the
 * tab.
 */
const AGENT_DRAWING_ACTIONS = new Set([
  'focusTab',
  'getAccessibilityTree',
  'screenshot',
  'evaluate',
  'listTools',
  'callTool',
  'snapshot',
  'startSession',
  'navigate',
  ...INPUT_ACTIONS,
]);

/**
 * Capture-session actions that drive the session's tab and so take the same
 * hold. Teardown and read-only ones (endSession, stopTrace, endCapture,
 * readCapture, getSummary) deliberately do not: they would keep an idle tab
 * and its window unthrottled for another idle window.
 */
const SESSION_DRAWING_ACTIONS = new Set(['startCapture', 'captureStep', 'startTrace']);

/**
 * Per-`executeActions` memo of the owner display-name lookup, keyed by agent
 * id and single-flight per id (a shared in-flight promise), so a batch with N
 * distinct owners costs at most N `agent.get` point reads — never a
 * whole-workspace `agent.list` frame (intent#5531).
 */
type OwnerNameCache = Map<string, Promise<string | undefined>>;

/**
 * Dynamic import of the backend client (mirroring browser-exec-reverse)
 * avoids a static main-process dependency cycle and keeps the executor
 * unit-testable. Memoized so the concurrent per-owner reads of one tab list
 * share a single module load instead of racing separate `import()` calls.
 */
type BackendIpcModule = typeof import('../../backend/main/backend.ipc');
let backendIpcModule: Promise<BackendIpcModule> | undefined;
function loadBackendIpc(): Promise<BackendIpcModule> {
  backendIpcModule ??= import('../../backend/main/backend.ipc').catch((error: unknown) => {
    backendIpcModule = undefined;
    throw error;
  });
  return backendIpcModule;
}

/**
 * Best-effort owner display-name lookup for a single agent via the daemon's
 * `agent.get` (PROTOCOL.md §5.5), so ownership errors can name the owner.
 * Any failure resolves `undefined` — callers still carry the owner id.
 */
async function resolveAgentDisplayName(
  agentId: string,
  workspaceId?: string,
  cache?: OwnerNameCache,
): Promise<string | undefined> {
  if (!workspaceId) return undefined;
  const cached = cache?.get(agentId);
  if (cached) return cached;
  const pending = fetchAgentDisplayName(agentId, workspaceId);
  cache?.set(agentId, pending);
  return pending;
}

async function fetchAgentDisplayName(
  agentId: string,
  workspaceId: string,
): Promise<string | undefined> {
  try {
    const { getBackendClient } = await loadBackendIpc();
    const result = (await getBackendClient().request('agent.get', { agentId, workspaceId })) as
      { agent?: { name?: unknown } } | undefined;
    const name = result?.agent?.name;
    return typeof name === 'string' && name.length > 0 ? name : undefined;
  } catch {
    // best-effort — the owner keeps its id
    return undefined;
  }
}

/**
 * Best-effort owner display names for a set of owner ids — one memoized
 * `agent.get` per distinct id; owners that fail to resolve are absent.
 */
async function resolveAgentDisplayNames(
  agentIds: Iterable<string>,
  workspaceId?: string,
  cache?: OwnerNameCache,
): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  await Promise.all(
    [...new Set(agentIds)].map(async (agentId) => {
      const name = await resolveAgentDisplayName(agentId, workspaceId, cache);
      if (name !== undefined) names.set(agentId, name);
    }),
  );
  return names;
}

/**
 * Structured `not-owner` result for an agent action on a tab it does not own
 * (monorepo#2857). `ownerAgentId` is null for unowned (user) tabs.
 */
async function notOwnerResult(
  actionName: string,
  tabId: string,
  ownerAgentId: string | undefined,
  workspaceId?: string,
  ownerNameCache?: OwnerNameCache,
): Promise<ActionResult> {
  const ownerAgentName = ownerAgentId
    ? await resolveAgentDisplayName(ownerAgentId, workspaceId, ownerNameCache)
    : undefined;
  const ownerLabel = ownerAgentName ? `${ownerAgentName} (${ownerAgentId})` : ownerAgentId;
  let error: string;
  if (ownerAgentId) {
    // i18n-ignore (agent-facing protocol error, not user-facing)
    error = `Tab ${tabId} is owned by agent ${ownerLabel}. Agents may only manipulate tabs they own — use { action: "listTabs" } to see tabs and their owners, or open your own tab with { action: "openTab" }.`;
  } else {
    // i18n-ignore (agent-facing protocol error, not user-facing)
    error = `Tab ${tabId} is not owned by you (it is unowned). Claim it first with { action: "claimTab", tabId: "${tabId}", width: <px> } or open your own tab with { action: "openTab" }.`;
  }
  return {
    action: actionName,
    success: false,
    errorCode: 'not-owner',
    ownerAgentId: ownerAgentId ?? null,
    ...(ownerAgentName !== undefined ? { ownerAgentName } : {}),
    error,
  };
}

/**
 * Execute a single browser action.
 * Agent callers (agentId present) are ownership-enforced: tab-manipulating
 * actions on tabs the agent does not own fail with a structured `not-owner`
 * error. Calls without agentId are the user and are unrestricted
 * (monorepo#2857). `deadline` (epoch ms) bounds every capture stage to the
 * remaining request budget (#4835).
 */
async function executeAction(
  action: BrowserAction,
  defaultTabId?: string,
  openTabFn?: (
    url: string,
    position?: 'adjacent' | 'replace' | 'same',
    allowDuplicate?: boolean,
    requestedUrl?: string,
    pin?: boolean,
    ownerAgentId?: string,
    replaceTabId?: string,
    emulatedSize?: { width: number; height: number },
    visible?: boolean,
    ownerAgentName?: string,
  ) => { success: boolean; message: string; tabId?: string },
  agentId?: string,
  workspaceId?: string,
  getLoopbackContext?: () => LoopbackRewriteContext,
  getTunnelProvider?: () => TunnelProvider | null,
  ownerNameCache?: OwnerNameCache,
  deadline?: number,
): Promise<ActionResult> {
  let tabId = ('tabId' in action ? action.tabId : undefined) || defaultTabId;
  // A tab-less snapshot / startSession captures the workspace's default
  // (first) tab, which may not be mounted yet. Resolve it up front so the
  // ownership check below, the mount on demand and the capture all target
  // that same tab.
  if (!tabId && workspaceId && DEFAULT_TAB_CAPTURE_ACTIONS.has(action.action)) {
    tabId = await defaultCaptureTabId(workspaceId, deadline);
    // Fail closed for agents: without a resolved target the capture service
    // would pick its own first tab later, one the ownership check never saw.
    if (!tabId && agentId) {
      return {
        action: action.action,
        success: false,
        // i18n-ignore (agent-facing protocol error, not user-facing)
        error: `No browser tab to capture in workspace ${workspaceId}: the tab list is unavailable or empty. Pass the tabId of a tab you own (see { action: "listTabs", scope: "mine" }) and retry.`,
      };
    }
  }

  // Input and WebMCP tool calls act on the page: pin a tab-less action to the
  // tab checked below so a tab change during the mount/settle wait cannot
  // redirect it to a tab whose ownership was never checked.
  if (!tabId && (INPUT_ACTIONS.has(action.action) || WEBMCP_ACTIONS.has(action.action))) {
    tabId = embeddedBrowserCdp.getFirstTab()?.tabId;
  }

  // Ownership enforcement (monorepo#2857): resolve the tab the action will
  // actually hit — including the first-tab fallback the underlying service
  // methods apply — and reject agent calls on tabs the agent does not own.
  // A missing target falls through so the action fails with its own
  // descriptive "no tabs" error.
  let drawingTabId: string | undefined;
  if (agentId && OWNERSHIP_ENFORCED_ACTIONS.has(action.action)) {
    const targetTabId = tabId ?? embeddedBrowserCdp.getFirstTab()?.tabId;
    if (targetTabId) {
      const owner = await embeddedBrowserCdp.resolveTabOwner(targetTabId, workspaceId);
      if (owner !== agentId) {
        return notOwnerResult(action.action, targetTabId, owner, workspaceId, ownerNameCache);
      }
      if (AGENT_DRAWING_ACTIONS.has(action.action)) drawingTabId = targetTabId;
    }
  }

  // Agent activity keeps the owned tab drawing at full frame rate for the
  // whole action (including a tab it mounts on demand), and for an idle
  // window after it ends.
  let endDrawing: (() => void) | undefined;
  if (drawingTabId && agentId) {
    endDrawing = embeddedBrowserCdp.beginAgentDrawing(drawingTabId, agentId, workspaceId);
  }
  try {
    if ('sessionId' in action) {
      const sessionWorkspaceId = requireWorkspaceId(workspaceId, action.action);
      browserCapture.assertSessionOwner(action.sessionId, sessionWorkspaceId, agentId);
      if (agentId && !endDrawing && SESSION_DRAWING_ACTIONS.has(action.action)) {
        const sessionTabId = browserCapture.getSessionTabId(action.sessionId, sessionWorkspaceId);
        if (sessionTabId)
          endDrawing = embeddedBrowserCdp.beginAgentDrawing(
            sessionTabId,
            agentId,
            sessionWorkspaceId,
          );
      }
    }
    switch (action.action) {
      case 'listTabs': {
        const scope = action.scope ?? 'all';
        if (scope === 'mine' && !agentId) {
          return {
            action: 'listTabs',
            success: false,
            // i18n-ignore (agent-facing protocol error, not user-facing)
            error: `listTabs scope "mine" requires an agent caller (agentId), but this call carries none — user calls have no owned tabs. Use scope "all" or "unclaimed" instead.`,
          };
        }
        // listAllTabs rejects when the tab list is unavailable (renderer
        // never answered and no cache) — the catch below surfaces that as an
        // action error instead of a silent empty list (monorepo#2756 RC4).
        const { tabs, stale } = await embeddedBrowserCdp.listAllTabs(workspaceId);
        const scoped =
          scope === 'mine'
            ? tabs.filter((t) => t.ownerAgentId === agentId)
            : scope === 'unclaimed'
              ? tabs.filter((t) => !t.ownerAgentId)
              : tabs;
        // Owner display info + effective sizing per §5.9: ownerAgentId is
        // nullable (null = unowned), fit user tabs are native, and fixed or
        // owned tabs are emulated. One memoized agent.get per distinct owner
        // resolves the display names; best-effort — unresolvable owners keep
        // their id.
        const ownerNames = await resolveAgentDisplayNames(
          scoped.flatMap((t) => (t.ownerAgentId ? [t.ownerAgentId] : [])),
          workspaceId,
          ownerNameCache,
        );
        const result = scoped.map(({ emulatedSize, viewport, hidden, active, ...tab }) => {
          const ownerAgentId = tab.ownerAgentId ?? null;
          const ownerAgentName = ownerAgentId ? ownerNames.get(ownerAgentId) : undefined;
          const effectiveSize = embeddedBrowserCdp.getTabEffectiveViewportSize(tab.tabId);
          const fixedViewportSize = viewport && viewport.mode !== 'fit' ? viewport : undefined;
          const fallbackSize = ownerAgentId
            ? (emulatedSize ?? DEFAULT_AGENT_VIEWPORT)
            : fixedViewportSize;
          const size = effectiveSize ?? fallbackSize;
          return {
            ...tab,
            ownerAgentId,
            ...(ownerAgentName !== undefined ? { ownerAgentName } : {}),
            ...(size
              ? { mode: 'emulated' as const, width: size.width, height: size.height }
              : { mode: 'native' as const }),
            // Hidden is an agent-owned-tab state only (monorepo#3045):
            // unowned (user) tabs are always visible.
            visibility:
              ownerAgentId && hidden === true ? ('hidden' as const) : ('visible' as const),
            // Layout fact, not a paint guarantee: visible AND its panel's
            // active tab. A visible-but-inactive tab is mounted in a panel
            // yet renders nothing, so screenshots of it come back empty —
            // showTab activates it without stealing focus. A displayed tab
            // still paints only while its workspace is in view and its
            // panel is not hidden by zoom.
            displayed: !(ownerAgentId && hidden === true) && active === true,
          };
        });
        if (stale) {
          return {
            action: 'listTabs',
            success: true,
            result,
            // i18n-ignore (agent-facing protocol error, not user-facing)
            warning: `The renderer did not answer the tab list request for workspace ${workspaceId}; this list is from a cached snapshot and may be outdated.`,
          };
        }
        return { action: 'listTabs', success: true, result };
      }

      case 'focusTab': {
        // focusTab never reveals a hidden tab (monorepo#3045): reveal is
        // showTab-only, so a hidden target fails with a directive error.
        // Best-effort guard — an unavailable/stale tab list cannot prove
        // hiddenness, so the focus proceeds as before.
        if (tabId) {
          try {
            const { tabs, stale } = await embeddedBrowserCdp.listAllTabs(workspaceId);
            if (!stale && tabs.some((t) => t.tabId === tabId && t.hidden === true)) {
              return {
                action: 'focusTab',
                success: false,
                // i18n-ignore (agent-facing protocol error, not user-facing)
                error: `Tab ${tabId} is hidden — focusTab does not reveal hidden tabs. Use { action: "showTab", tabId: "${tabId}", focus: true } to reveal and activate it.`,
              };
            }
          } catch {
            // Tab list unavailable — fall through to the focus attempt.
          }
        }
        // Resolves true only once the tab's webview is mounted and
        // registered (bounded wait) — not merely when the focus message was
        // delivered (intent-hq/monorepo#2756).
        const result = await embeddedBrowserCdp.focusTab(tabId || '', workspaceId);
        if (!result) {
          const error = tabId
            ? `Could not focus tab ${tabId}: the tab never mounted. Either workspace ${workspaceId} is not open in any window, or no tab with this id exists — check { action: "listTabs" }.` // i18n-ignore (agent-facing protocol error, not user-facing)
            : 'focusTab requires a tabId.'; // i18n-ignore (agent-facing protocol error, not user-facing)
          return { action: 'focusTab', success: false, error };
        }
        return {
          action: 'focusTab',
          success: true,
          result,
          ...workspaceNotVisibleWarning(workspaceId),
        };
      }

      case 'showTab': {
        // Reveal a hidden agent-owned tab, or activate one that is already in
        // the layout but not its panel's active tab (monorepo#3045). Checks
        // run existence-first against a fresh tab list so an unknown tabId
        // reports "not found" (never a misleading not-owner error), then
        // owner-only enforcement for agent callers.
        const { tabs, stale } = await embeddedBrowserCdp.listAllTabs(workspaceId);
        const target = tabs.find((t) => t.tabId === action.tabId);
        if (!target || stale) {
          return {
            action: 'showTab',
            success: false,
            error: stale
              ? `Cannot show tab ${action.tabId}: the tab list for workspace ${workspaceId} could not be refreshed (renderer unavailable), so the tab's existence cannot be verified. Retry shortly.` // i18n-ignore (agent-facing protocol error, not user-facing)
              : `Tab ${action.tabId} not found in workspace ${workspaceId} — check { action: "listTabs" }.`, // i18n-ignore (agent-facing protocol error, not user-facing)
          };
        }
        if (agentId && target.ownerAgentId !== agentId) {
          return notOwnerResult(
            'showTab',
            action.tabId,
            target.ownerAgentId,
            workspaceId,
            ownerNameCache,
          );
        }
        const focus = action.focus === true;
        // Always forwarded: the renderer activates a visible-but-inactive
        // tab in place (no panel-focus change) and treats an already-active
        // tab as an idempotent no-op.
        await embeddedBrowserCdp.showTab(action.tabId, workspaceId, focus);
        return {
          action: 'showTab',
          success: true,
          result: { tabId: action.tabId, visibility: 'visible', focused: focus },
          // A focus-bearing reveal on a not-visible workspace applies its
          // layout-state effects but attempts no UI focus (monorepo#3045).
          ...(focus ? workspaceNotVisibleWarning(workspaceId) : {}),
        };
      }

      case 'getAccessibilityTree': {
        const mount = await ensureCaptureTabMounted(action.action, tabId, workspaceId, deadline);
        if (mount.failure) return mount.failure;
        const guest = await ensureCaptureGuestSettled(
          action.action,
          tabId,
          mount.registryUrl,
          deadline,
        );
        if (guest.failure) return guest.failure;
        const result = await embeddedBrowserCdp.getAccessibilityTree(tabId, { deadline });
        return {
          action: 'getAccessibilityTree',
          success: true,
          result,
          ...(mount.warning ? { warning: mount.warning } : {}),
        };
      }

      case 'previewHtml': {
        requireWorkspaceId(workspaceId, action.action);
        const { previewInlineHtml } = await import('./inline-html-preview-service');
        return {
          action: 'previewHtml',
          success: true,
          result: await previewInlineHtml(action, deadline),
        };
      }

      case 'screenshot': {
        const mount = await ensureCaptureTabMounted(action.action, tabId, workspaceId, deadline);
        if (mount.failure) return mount.failure;
        const guest = await ensureCaptureGuestSettled(
          action.action,
          tabId,
          mount.registryUrl,
          deadline,
        );
        if (guest.failure) return guest.failure;
        const result = await embeddedBrowserCdp.screenshot(tabId, { deadline });
        return {
          action: 'screenshot',
          success: true,
          result,
          ...(mount.warning ? { warning: mount.warning } : {}),
        };
      }

      case 'evaluate': {
        const mount = await ensureCaptureTabMounted(action.action, tabId, workspaceId, deadline);
        if (mount.failure) return mount.failure;
        const guest = await ensureCaptureGuestSettled(
          action.action,
          tabId,
          mount.registryUrl,
          deadline,
        );
        if (guest.failure) return guest.failure;
        const result = await embeddedBrowserCdp.evaluate(tabId, action.expression, { deadline });
        return {
          action: 'evaluate',
          success: true,
          result,
          ...(mount.warning ? { warning: mount.warning } : {}),
        };
      }

      case 'click':
      case 'hover':
      case 'type':
      case 'press':
      case 'selectOption': {
        const mount = await ensureCaptureTabMounted(action.action, tabId, workspaceId, deadline);
        if (mount.failure) return mount.failure;
        const guest = await ensureCaptureGuestSettled(
          action.action,
          tabId,
          mount.registryUrl,
          deadline,
        );
        if (guest.failure) return guest.failure;
        const result = await embeddedBrowserCdp.input(tabId, action, { deadline });
        return {
          action: action.action,
          success: true,
          result,
          ...(mount.warning ? { warning: mount.warning } : {}),
        };
      }

      case 'listTools':
      case 'callTool': {
        const mount = await ensureCaptureTabMounted(action.action, tabId, workspaceId, deadline);
        if (mount.failure) return mount.failure;
        const guest = await ensureCaptureGuestSettled(
          action.action,
          tabId,
          mount.registryUrl,
          deadline,
        );
        if (guest.failure) return guest.failure;
        const expression =
          action.action === 'listTools'
            ? LIST_TOOLS_EXPRESSION
            : callToolExpression(action.name, action.input);
        const raw = await embeddedBrowserCdp.evaluate(tabId, expression, {
          deadline,
          awaitPromise: true,
        });
        if (action.action === 'listTools') {
          const outcome = parseListOutcome(raw);
          const warning = listWarning(outcome) ?? mount.warning;
          return {
            action: 'listTools',
            success: true,
            result: { tools: outcome.available ? outcome.tools : [] },
            ...(warning ? { warning } : {}),
          };
        }
        const outcome = parseCallOutcome(raw, action.name);
        if (!outcome.ok) return { action: 'callTool', success: false, error: outcome.error };
        return {
          action: 'callTool',
          success: true,
          result: outcome.output,
          ...(mount.warning ? { warning: mount.warning } : {}),
        };
      }

      case 'snapshot': {
        const captureWorkspaceId = requireWorkspaceId(workspaceId, action.action);
        // Snapshots capture a screenshot + accessibility tree, so they mount
        // an unmounted tab on demand and let a loading guest settle, like
        // the capture ops above.
        const targetTabId = tabId;
        const mount = await ensureCaptureTabMounted(
          action.action,
          targetTabId,
          captureWorkspaceId,
          deadline,
        );
        if (mount.failure) return mount.failure;
        if (!action.reload) {
          const guest = await ensureCaptureGuestSettled(
            action.action,
            targetTabId,
            mount.registryUrl,
            deadline,
          );
          if (guest.failure) return guest.failure;
        }
        const options: SnapshotOptions = {
          workspaceId: captureWorkspaceId,
          tabId: targetTabId,
          name: action.name,
          reload: action.reload,
          waitFor: action.waitFor,
        };
        const result = await browserCapture.snapshot(options);
        return {
          action: 'snapshot',
          success: true,
          result,
          ...(mount.warning ? { warning: mount.warning } : {}),
        };
      }

      case 'startSession': {
        const captureWorkspaceId = requireWorkspaceId(workspaceId, action.action);
        const targetTabId = tabId;
        const mount = await ensureCaptureTabMounted(
          action.action,
          targetTabId,
          captureWorkspaceId,
          deadline,
        );
        if (mount.failure) return mount.failure;
        const guest = await ensureCaptureGuestSettled(
          action.action,
          targetTabId,
          mount.registryUrl,
          deadline,
        );
        if (guest.failure) return guest.failure;
        const options: SessionOptions = {
          ownerAgentId: agentId,
          workspaceId: captureWorkspaceId,
          tabId: targetTabId,
          name: action.name,
        };
        const result = await browserCapture.startSession(options);
        return {
          action: 'startSession',
          success: true,
          result,
          ...(mount.warning ? { warning: mount.warning } : {}),
        };
      }

      case 'startCapture': {
        const captureWorkspaceId = requireWorkspaceId(workspaceId, action.action);
        const mount = await ensureCaptureTabMounted(
          action.action,
          browserCapture.getSessionTabId(action.sessionId, captureWorkspaceId),
          captureWorkspaceId,
          deadline,
        );
        if (mount.failure) return mount.failure;
        await browserCapture.startCapture(action.sessionId, captureWorkspaceId);
        return {
          action: 'startCapture',
          success: true,
          ...(mount.warning ? { warning: mount.warning } : {}),
        };
      }

      case 'endCapture': {
        await browserCapture.endCapture(
          action.sessionId,
          requireWorkspaceId(workspaceId, action.action),
        );
        return { action: 'endCapture', success: true };
      }

      case 'captureStep': {
        const captureWorkspaceId = requireWorkspaceId(workspaceId, action.action);
        const sessionTabId = browserCapture.getSessionTabId(action.sessionId, captureWorkspaceId);
        const mount = await ensureCaptureTabMounted(
          action.action,
          sessionTabId,
          captureWorkspaceId,
          deadline,
        );
        if (mount.failure) return mount.failure;
        if (!action.reload && sessionTabId) {
          const guest = await ensureCaptureGuestSettled(
            action.action,
            sessionTabId,
            mount.registryUrl,
            deadline,
          );
          if (guest.failure) return guest.failure;
        }
        const options: CaptureStepOptions | undefined =
          action.reload || action.waitFor
            ? { reload: action.reload, waitFor: action.waitFor }
            : undefined;
        const result = await browserCapture.captureStep(
          action.sessionId,
          captureWorkspaceId,
          action.stepName,
          options,
        );
        return {
          action: 'captureStep',
          success: true,
          result,
          ...(mount.warning ? { warning: mount.warning } : {}),
        };
      }

      case 'startTrace': {
        const captureWorkspaceId = requireWorkspaceId(workspaceId, action.action);
        const mount = await ensureCaptureTabMounted(
          action.action,
          browserCapture.getSessionTabId(action.sessionId, captureWorkspaceId),
          captureWorkspaceId,
          deadline,
        );
        if (mount.failure) return mount.failure;
        const result = await browserCapture.startTrace(
          action.sessionId,
          captureWorkspaceId,
          action.traceName,
        );
        return {
          action: 'startTrace',
          success: true,
          result,
          ...(mount.warning ? { warning: mount.warning } : {}),
        };
      }

      case 'stopTrace': {
        const result = await browserCapture.stopTrace(
          action.sessionId,
          requireWorkspaceId(workspaceId, action.action),
          action.traceName,
        );
        return { action: 'stopTrace', success: true, result };
      }

      case 'endSession': {
        const result = await browserCapture.endSession(
          action.sessionId,
          requireWorkspaceId(workspaceId, action.action),
        );
        return { action: 'endSession', success: true, result };
      }

      case 'resetTab': {
        const result = await browserCapture.resetTab(tabId, workspaceId);
        return { action: 'resetTab', success: true, result };
      }

      case 'readCapture': {
        const result = await browserCapture.readCapture(
          requireWorkspaceId(workspaceId, action.action),
          action.captureId,
          action.artifact,
          agentId,
          action.offset,
          action.maxBytes,
        );
        return { action: 'readCapture', success: true, result };
      }

      case 'getSummary': {
        const result = await browserCapture.getSummary(
          requireWorkspaceId(workspaceId, action.action),
          action.captureId,
          agentId,
        );
        return { action: 'getSummary', success: true, result };
      }

      case 'openTab': {
        // Validate URL protocol before attempting to open
        const openTabUrlError = validateBrowserUrl(action.url);
        if (openTabUrlError) {
          return { action: 'openTab', success: false, error: openTabUrlError };
        }

        // Loopback-hostname rewrite (daemon.localhost / client.localhost /
        // bare loopback) — a no-op for non-loopback URLs and local daemons.
        const rewrite = rewriteLoopbackUrl(
          action.url,
          getLoopbackContext?.() ?? { daemonIsRemote: false },
        );

        // Rewritten to a remote host: verify reachability before opening a
        // tab, falling back to a daemon tunnel forward when unreachable.
        const openTabTarget = await resolveRewrittenRemoteTarget(rewrite, getTunnelProvider);
        if (openTabTarget.error) {
          return { action: 'openTab', success: false, error: openTabTarget.error };
        }
        const finalRewrite = openTabTarget.rewrite;
        const echo = rewriteEcho(finalRewrite, openTabTarget.tunneled);

        // When called by an agent, reuse one of the AGENT'S OWN tabs whose
        // current URL exactly matches instead of opening a duplicate
        // (intent-hq/monorepo#2541). Dedupe is strictly per-agent
        // (monorepo#2857): other agents' and user-opened tabs are never
        // considered — across agents a new tab is opened. Hidden tabs are
        // candidates too (both finders match on the live webview, and hidden
        // owned tabs stay mounted offscreen). A dedupe hit is a PURE reuse
        // with no visibility side effect (monorepo#3045): a hidden tab stays
        // hidden EVEN WHEN the open carried visible: true, and a visible tab
        // stays visible — revealing an existing tab is showTab-only, so the
        // reuse paths never focus. `visible` affects fresh opens only.
        if (agentId && !action.allowDuplicate) {
          const duplicateTabId = await embeddedBrowserCdp.findModelTabByExactUrl(
            finalRewrite.url,
            agentId,
            workspaceId,
          );
          if (duplicateTabId) {
            logger.info('Reusing own tab with matching URL', {
              tabId: duplicateTabId,
              url: finalRewrite.url,
              requestedUrl: action.url,
              agentId,
            });
            // Re-record the ownership identity for this open: tunneled opens
            // set the requested URL backing the requested-URL dedupe fallback
            // below; non-tunneled opens clear any stale identity from the
            // tab's prior use (intent-hq/monorepo#2787).
            embeddedBrowserCdp.setTabOwner(
              duplicateTabId,
              agentId,
              openTabTarget.tunneled ? action.url : null,
            );
            // No focus: the reused tab is already mounted (the finder only
            // returns mounted tabs — hidden ones offscreen), so it stays
            // addressable without any focus/reveal. A visible: true request
            // reports the reused tab's real display state, since the reuse
            // may have handed back a hidden or inactive tab.
            const reusedDisplayed =
              action.visible === true
                ? await readTabDisplayed(workspaceId, duplicateTabId)
                : undefined;
            return {
              action: 'openTab',
              success: true,
              result: {
                reused: true,
                focused: false,
                tabId: duplicateTabId,
                url: finalRewrite.url,
                ...(reusedDisplayed !== undefined ? { displayed: reusedDisplayed } : {}),
                ...echo,
              },
            };
          }
        }

        // Tunneled opens: the final URL embeds the tunnel-local forward
        // port, so if the forward was re-minted since the first open the
        // exact-URL match above can never hit. Fall back to matching the
        // ownership-recorded original requested URL and re-point the tab at
        // the fresh tunnel URL (intent-hq/monorepo#2787).
        if (agentId && !action.allowDuplicate && openTabTarget.tunneled) {
          const requestedTabId = await embeddedBrowserCdp.findModelTabByRequestedUrl(
            action.url,
            agentId,
            workspaceId,
          );
          if (requestedTabId) {
            logger.info('Reusing own tab with matching requested URL', {
              tabId: requestedTabId,
              url: finalRewrite.url,
              requestedUrl: action.url,
              agentId,
            });
            try {
              await embeddedBrowserCdp.evaluate(
                requestedTabId,
                `window.location.href = ${JSON.stringify(finalRewrite.url)}`,
              );
              // Persist the navigated tab's new URL + requested URL in the
              // panel layout so a restart re-runs the rewrite (monorepo#2789).
              embeddedBrowserCdp.notifyTabNavigated(
                requestedTabId,
                workspaceId,
                finalRewrite.url,
                finalRewrite.rewritten ? finalRewrite.requestedUrl : undefined,
              );
              // Like the exact-URL reuse above: a pure reuse with no
              // visibility side effect — never focus, even on visible: true
              // (reveal is showTab-only, monorepo#3045).
              const reusedDisplayed =
                action.visible === true
                  ? await readTabDisplayed(workspaceId, requestedTabId)
                  : undefined;
              return {
                action: 'openTab',
                success: true,
                result: {
                  reused: true,
                  focused: false,
                  tabId: requestedTabId,
                  url: finalRewrite.url,
                  ...(reusedDisplayed !== undefined ? { displayed: reusedDisplayed } : {}),
                  ...echo,
                },
              };
            } catch (err) {
              // The tab stays owned by the agent (ownership is persistent);
              // this open just falls through to creating a new tab.
              logger.warn('Failed to reuse requested-URL tab, falling back to opening new tab', {
                tabId: requestedTabId,
                error: (err as Error).message,
              });
            }
          }
        }

        // NOTE: the former 3-minute idle-lease reuse (repurposing another
        // agent's inactive tab) is gone — ownership is persistent and tabs
        // are never transferred between agents (monorepo#2857).

        if (!openTabFn) {
          return {
            action: 'openTab',
            success: false,
            error: 'openTab not available in this context',
          };
        }
        // With position "replace" and an existing browser tab, the renderer
        // updates that tab in place and never creates the pre-generated
        // tabId — so resolve the adoption target up front and track it
        // instead of a phantom id whose registration wait would always time
        // out. The renderer replaces the first browser tab in the workspace
        // layout, which is the first entry of the panel tab list here.
        let replaceTargetTabId: string | undefined;
        if (action.position === 'replace') {
          try {
            const { tabs } = await embeddedBrowserCdp.listAllTabs(workspaceId);
            replaceTargetTabId = tabs[0]?.tabId;
          } catch {
            // Tab list unavailable — assume the renderer creates a new tab.
          }
          // A replace adopts an existing tab, which is a manipulation of that
          // tab — agents may only replace tabs they own (monorepo#2857).
          // The checked target is bound into the open payload below
          // (replaceTabId) so the renderer replaces exactly this tab — a
          // layout change between this check and the renderer handling the
          // open cannot redirect the replace onto a different (possibly
          // other-agent-owned) tab.
          if (agentId && replaceTargetTabId) {
            const owner = await embeddedBrowserCdp.resolveTabOwner(replaceTargetTabId, workspaceId);
            if (owner !== agentId) {
              return notOwnerResult(
                'openTab',
                replaceTargetTabId,
                owner,
                workspaceId,
                ownerNameCache,
              );
            }
          }
        }
        // For agent-driven opens the executor is the dedupe authority — it
        // already checked the agent's own tabs above — so the renderer must
        // create a genuinely new tab rather than coalesce onto an equivalent
        // one (which could silently hand the agent a user-opened tab).
        // Rewritten opens pass the original requested URL so the renderer
        // persists it with the tab and a restart can re-run the rewrite
        // (intent-hq/monorepo#2789). Agent opens pass the owner and, when
        // explicitly requested, a custom viewport so the renderer persists
        // the mode and a restart rehydrates it (monorepo#2857).
        // The resolved replace target (when any) is bound into the payload
        // so the renderer adopts exactly the checked tab (TOCTOU, #2857).
        const emulatedSize =
          agentId && (action.width !== undefined || action.height !== undefined)
            ? {
                width: action.width ?? DEFAULT_AGENT_VIEWPORT.width,
                height: action.height ?? DEFAULT_AGENT_VIEWPORT.height,
              }
            : undefined;
        // Agent opens are hidden by default (monorepo#3045): without an
        // explicit visible: true the tab is created straight into the
        // workspace's hidden set (offscreen webview, no panel mount, no
        // focus). User (agentId-less) opens are always visible and never
        // carry the flag.
        const visible = agentId ? action.visible === true : undefined;
        // Owner display name for agent opens (monorepo#3438), best-effort:
        // persisted with the tab so the sidebar owner group can label it
        // without an agent-store lookup.
        const openOwnerName = agentId
          ? await resolveAgentDisplayName(agentId, workspaceId, ownerNameCache)
          : undefined;
        // The short call form is for user (agentId-less) opens only. Agent
        // opens take the long form even in fit mode so `visible` rides through.
        const result =
          agentId === undefined && replaceTargetTabId === undefined && emulatedSize === undefined
            ? openTabFn(
                finalRewrite.url,
                action.position,
                agentId ? true : action.allowDuplicate,
                finalRewrite.rewritten ? finalRewrite.requestedUrl : undefined,
                action.pin,
                agentId,
              )
            : openTabFn(
                finalRewrite.url,
                action.position,
                agentId ? true : action.allowDuplicate,
                finalRewrite.rewritten ? finalRewrite.requestedUrl : undefined,
                action.pin,
                agentId,
                replaceTargetTabId,
                emulatedSize,
                visible,
                openOwnerName,
              );
        // The id the caller can address: the adopted existing tab on a
        // replace, otherwise the pre-generated id of the new tab.
        const effectiveTabId =
          result.success && replaceTargetTabId ? replaceTargetTabId : result.tabId;
        // Agent opens create owned, viewport-emulated tabs (monorepo#2857):
        // record ownership right away — a repeat openTab for the same URL
        // then dedupes onto it (intent-hq/monorepo#2541) — with the emulated
        // optional custom size (omitting both dimensions selects fit mode).
        // Tunneled opens record the original requested URL,
        // backing the requested-URL dedupe fallback above; non-tunneled
        // opens clear any stale identity (a replace-position open adopts an
        // existing tab whose record may carry one) (intent-hq/monorepo#2787).
        // The renderer persists the owner from the open payload; main's
        // registry is seeded here.
        if (agentId && result.success && effectiveTabId) {
          embeddedBrowserCdp.setTabOwner(
            effectiveTabId,
            agentId,
            openTabTarget.tunneled ? action.url : null,
            emulatedSize,
          );
          // Lift host throttling and offscreen opacity while the new guest
          // attaches and loads (intent-hq/intent#11974).
          endDrawing = embeddedBrowserCdp.beginAgentDrawing(effectiveTabId, agentId, workspaceId);
          // A replace adopted an existing tab the renderer never saw an
          // ownerAgentId open-payload for — sync it so the layout persists
          // the ownership (monorepo#2857).
          if (replaceTargetTabId) {
            embeddedBrowserCdp.notifyTabOwnerChanged(
              effectiveTabId,
              workspaceId,
              agentId,
              openOwnerName,
            );
          }
        }
        // Await the renderer's registration of the tab so the returned
        // handle is immediately addressable — returning before the webview
        // mounts made follow-up actions fail with "not found" (RC3,
        // intent-hq/monorepo#2756). Bounded wait; a timeout fails the
        // action truthfully instead of handing back an unusable id.
        if (result.success && effectiveTabId) {
          const registered = await embeddedBrowserCdp.waitForTabRegistration(effectiveTabId);
          if (!registered) {
            if (workspaceId) requestTabDiagnosis(workspaceId, effectiveTabId, 'open');
            return {
              action: 'openTab',
              success: false,
              result: { ...result, tabId: effectiveTabId, ...echo },
              // i18n-ignore (agent-facing protocol error, not user-facing)
              error: `Tab ${effectiveTabId} was requested but its webview did not mount in time. The page may be very slow to load — retry with { action: "focusTab", tabId: "${effectiveTabId}" } or check { action: "listTabs" }.`,
            };
          }
        }
        // A visible open reports whether the tab is displayed in the layout
        // (its panel's active tab) so the caller knows up front whether it
        // sits behind a sibling; painting additionally needs the workspace
        // in view and the panel not hidden by zoom.
        const displayed =
          result.success && effectiveTabId && visible === true
            ? await readTabDisplayed(workspaceId, effectiveTabId)
            : undefined;
        return {
          action: 'openTab',
          success: result.success,
          result: {
            ...result,
            ...(effectiveTabId ? { tabId: effectiveTabId } : {}),
            ...(result.success ? { url: finalRewrite.url } : {}),
            ...(result.success && replaceTargetTabId ? { replaced: true } : {}),
            ...(displayed !== undefined ? { displayed } : {}),
            ...echo,
          },
          // Surface the failure message (e.g. "workspace not open in any
          // window", intent-hq/monorepo#2602) as the action error so the
          // sequence-level error is descriptive instead of "undefined".
          ...(result.success ? {} : { error: result.message }),
          // A visible (panel-mounted) agent open on a not-visible workspace
          // applies its layout-state effects but attempts no UI focus
          // (monorepo#3045).
          ...(result.success && visible === true ? workspaceNotVisibleWarning(workspaceId) : {}),
        };
      }

      case 'claimTab': {
        // Atomically claim an unowned tab for the calling agent
        // (monorepo#2857). Schema validation already rejected claims without
        // a width, before any ownership change.
        if (!agentId) {
          return {
            action: 'claimTab',
            success: false,
            error:
              // i18n-ignore (agent-facing protocol error, not user-facing)
              'claimTab requires an agent caller: user-initiated calls are unrestricted and never need to claim a tab.',
          };
        }
        // Verify the tab exists in the requesting workspace's panel layout
        // (also hydrates persisted ownership after a restart). The
        // check-and-set inside claimTab stays synchronous, so a competing
        // claim cannot interleave after this point. A stale (cached) tab
        // list is not proof the tab still exists — the tab may have been
        // closed while the renderer was unavailable — so a claim must not
        // record ownership from it; the persistence event would be a no-op
        // and the "claimed" tab may be gone.
        const { tabs, stale } = await embeddedBrowserCdp.listAllTabs(workspaceId);
        if (stale) {
          return {
            action: 'claimTab',
            success: false,
            // i18n-ignore (agent-facing protocol error, not user-facing)
            error: `Cannot claim tab ${action.tabId}: the tab list for workspace ${workspaceId} could not be refreshed (renderer unavailable), so the tab's existence cannot be verified. Retry shortly.`,
          };
        }
        if (!tabs.some((t) => t.tabId === action.tabId)) {
          return {
            action: 'claimTab',
            success: false,
            // i18n-ignore (agent-facing protocol error, not user-facing)
            error: `Tab ${action.tabId} not found in workspace ${workspaceId} — check { action: "listTabs" }.`,
          };
        }
        const size = {
          width: action.width,
          height: action.height ?? DEFAULT_AGENT_VIEWPORT.height,
        };
        const claim = embeddedBrowserCdp.claimTab(action.tabId, agentId, size);
        if (claim.status === 'already-claimed') {
          const ownerAgentName = await resolveAgentDisplayName(
            claim.ownerAgentId,
            workspaceId,
            ownerNameCache,
          );
          const ownerLabel = ownerAgentName
            ? `${ownerAgentName} (${claim.ownerAgentId})`
            : claim.ownerAgentId;
          return {
            action: 'claimTab',
            success: false,
            errorCode: 'already-claimed',
            ownerAgentId: claim.ownerAgentId,
            ...(ownerAgentName !== undefined ? { ownerAgentName } : {}),
            // i18n-ignore (agent-facing protocol error, not user-facing)
            error: `Tab ${action.tabId} is already claimed by agent ${ownerLabel}. Claims are first-claim-wins with no stealing — open your own tab with { action: "openTab" }.`,
          };
        }
        // Persist the new owner on the panel-layout tab so ownership
        // survives restart (monorepo#2857), with the owner's display name
        // (best-effort) for the sidebar owner group (monorepo#3438).
        embeddedBrowserCdp.notifyTabOwnerChanged(
          action.tabId,
          workspaceId,
          agentId,
          await resolveAgentDisplayName(agentId, workspaceId, ownerNameCache),
        );
        return {
          action: 'claimTab',
          success: true,
          result: {
            tabId: action.tabId,
            ownerAgentId: agentId,
            alreadyOwned: claim.alreadyOwned,
            ...size,
          },
        };
      }

      case 'resizeTab': {
        // Ownership enforcement above already rejected agent calls on tabs
        // the agent does not own. What remains: only agent-owned tabs are
        // emulated and resizable — unowned (user) tabs are always native
        // with no size op (docs/protocol §5.9), which a user-initiated
        // (agentId-less) call can still reach.
        const size = embeddedBrowserCdp.resizeTab(action.tabId, action.width, action.height);
        if (!size) {
          return {
            action: 'resizeTab',
            success: false,
            // i18n-ignore (agent-facing protocol error, not user-facing)
            error: `Tab ${action.tabId} is not agent-owned, so it has no emulated viewport to resize — unowned (user) tabs are always native. Claim it first with { action: "claimTab", tabId: "${action.tabId}", width: <px> }.`,
          };
        }
        // Persist the new size on the panel-layout tab so it survives
        // restart alongside the owner, keeping the renderer's record of the
        // emulated size live for the UI (monorepo#2857). The tab is owned
        // (resizeTab just succeeded), so an owner is always present.
        const sizeOwner = embeddedBrowserCdp.getTabOwner(action.tabId);
        if (sizeOwner) {
          embeddedBrowserCdp.notifyTabOwnerChanged(action.tabId, workspaceId, sizeOwner);
        }
        return {
          action: 'resizeTab',
          success: true,
          result: { tabId: action.tabId, ...size },
        };
      }

      case 'closeTab': {
        // Explicit action.tabId only — never the sequence-level default (see schema note).
        const result = await embeddedBrowserCdp.closeTab(action.tabId, workspaceId);
        return { action: 'closeTab', success: true, result };
      }

      case 'navigate': {
        // Validate URL protocol before attempting to navigate
        const navUrlError = validateBrowserUrl(action.url);
        if (navUrlError) {
          return { action: 'navigate', success: false, error: navUrlError };
        }

        // Resolve the target tab: explicit tabId > sequence-level default > first available tab
        const resolvedTabId = tabId ?? embeddedBrowserCdp.getFirstTab()?.tabId;
        if (!resolvedTabId) {
          return {
            action: 'navigate',
            success: false,
            error:
              // i18n-ignore (agent-facing protocol error, not user-facing)
              'No browser tabs available. Use { action: "openTab", url: "..." } to open a tab first.',
          };
        }

        // Navigate runs through evaluate(), so it needs a mounted webview too
        // (intent-hq/monorepo#4103).
        const mount = await ensureCaptureTabMounted(action.action, resolvedTabId, workspaceId);
        if (mount.failure) return mount.failure;

        // Loopback-hostname rewrite (daemon.localhost / client.localhost /
        // bare loopback) — a no-op for non-loopback URLs and local daemons.
        const rewrite = rewriteLoopbackUrl(
          action.url,
          getLoopbackContext?.() ?? { daemonIsRemote: false },
        );

        // Rewritten to a remote host: verify reachability before navigating,
        // falling back to a daemon tunnel forward when unreachable.
        const navigateTarget = await resolveRewrittenRemoteTarget(rewrite, getTunnelProvider);
        if (navigateTarget.error) {
          return { action: 'navigate', success: false, error: navigateTarget.error };
        }

        await embeddedBrowserCdp.evaluate(
          resolvedTabId,
          `window.location.href = ${JSON.stringify(navigateTarget.rewrite.url)}`,
        );
        // Persist the navigated tab's new URL + requested URL in the panel
        // layout so a restart re-runs the rewrite instead of restoring a
        // dead ephemeral forward port (monorepo#2789).
        embeddedBrowserCdp.notifyTabNavigated(
          resolvedTabId,
          workspaceId,
          navigateTarget.rewrite.url,
          navigateTarget.rewrite.rewritten ? navigateTarget.rewrite.requestedUrl : undefined,
        );
        // The tab's content changed, so refresh its ownership identity:
        // tunneled navigations record the requested URL (a later openTab for
        // it can dedupe onto this tab), non-tunneled ones clear any stale
        // identity — otherwise a later tunneled openTab for the tab's OLD
        // requested URL could match it and navigate away from the new page
        // (intent-hq/monorepo#2787). The enforcement gate above guarantees
        // the agent already owns this tab.
        if (agentId) {
          embeddedBrowserCdp.setTabOwner(
            resolvedTabId,
            agentId,
            navigateTarget.tunneled ? action.url : null,
          );
        }
        return {
          action: 'navigate',
          success: true,
          result: {
            tabId: resolvedTabId,
            url: navigateTarget.rewrite.url,
            ...rewriteEcho(navigateTarget.rewrite, navigateTarget.tunneled),
          },
          ...(mount.warning ? { warning: mount.warning } : {}),
        };
      }

      case 'openTunnel': {
        const tunnel = getTunnelProvider?.() ?? null;
        if (!tunnel) {
          return {
            action: 'openTunnel',
            success: false,
            // i18n-ignore (agent-facing protocol error, not user-facing)
            error: 'Tunneling is not available in this context (no tunnel provider).',
          };
        }
        const backend = tunnel.backend ?? 'tunnel';
        // Best-effort echo: true when a READY forward for the port already
        // existed when the action ran. Concurrent openTunnel calls racing
        // forward creation share one forward (the providers dedupe pending
        // creates) but may each report reused: false, and a provider without
        // activeForwards always reports false — don't branch on this flag
        // for correctness, only for diagnostics.
        const reused =
          tunnel.activeForwards?.().some((f) => f.remotePort === action.remotePort) ?? false;
        const localPort = await tunnel.forwardPort(action.remotePort);
        return {
          action: 'openTunnel',
          success: true,
          result: { remotePort: action.remotePort, localPort, backend, reused },
        };
      }

      case 'listTunnels': {
        const tunnel = getTunnelProvider?.() ?? null;
        if (!tunnel) {
          return { action: 'listTunnels', success: true, result: { tunnels: [] } };
        }
        const backend = tunnel.backend ?? 'tunnel';
        const tunnels = (tunnel.activeForwards?.() ?? []).map((f) => ({ ...f, backend }));
        return { action: 'listTunnels', success: true, result: { tunnels } };
      }

      case 'closeTunnel': {
        const tunnel = getTunnelProvider?.() ?? null;
        if (!tunnel?.closeForward) {
          return {
            action: 'closeTunnel',
            success: false,
            // i18n-ignore (agent-facing protocol error, not user-facing)
            error: 'Tunneling is not available in this context (no tunnel provider).',
          };
        }
        const closed = tunnel.closeForward(action.remotePort);
        if (!closed) {
          return {
            action: 'closeTunnel',
            success: false,
            // i18n-ignore (agent-facing protocol error, not user-facing)
            error: `No active tunnel forward for remote port ${action.remotePort}. Use { action: "listTunnels" } to see active forwards.`,
          };
        }
        return {
          action: 'closeTunnel',
          success: true,
          result: { remotePort: action.remotePort, closed: true },
        };
      }

      default: {
        // TypeScript exhaustiveness check
        const _exhaustive: never = action;
        return {
          action: 'unknown',
          success: false,
          // i18n-ignore (agent-facing protocol error, not user-facing)
          error: `Unknown action: ${(_exhaustive as any).action}`,
        };
      }
    }
  } catch (error) {
    logger.error('Action execution failed', { action: action.action, error });
    const errorCode = captureErrorCode(error);
    return {
      action: action.action,
      success: false,
      ...(errorCode ? { errorCode } : {}),
      // i18n-ignore (agent-facing protocol error, not user-facing)
      error: error instanceof Error ? error.message : 'Unknown error',
    };
  } finally {
    endDrawing?.();
  }
}

/**
 * Execute a sequence of browser actions.
 *
 * Actions are executed sequentially. If any action fails, execution stops
 * and the error is returned along with results from successful actions.
 *
 * @param agentId - If provided, enables tab lease tracking and idle tab reuse
 * @param getLoopbackContext - Injectable resolver for the daemon loopback
 *   locality (see `loopback-rewrite.ts`); defaults to a local daemon, so
 *   `daemon.localhost`/`client.localhost` resolve to `127.0.0.1` and bare
 *   loopback URLs pass through unchanged
 * @param getTunnelProvider - Injectable tunnel seam for the probe-failure
 *   fallback; when absent (non-Electron contexts) an unreachable rewritten
 *   remote origin keeps failing with the explanatory probe error
 * @param deadline - Absolute epoch-ms instant by which the whole batch must
 *   have answered (the reverse-request deadline minus transport margin,
 *   intent-hq/intent#4835); every capture stage is clamped to what remains.
 *   Absent for callers without a transport deadline (renderer IPC).
 */
export async function executeActions(
  input: unknown,
  openTabFn?: (
    url: string,
    position?: 'adjacent' | 'replace' | 'same',
    allowDuplicate?: boolean,
    requestedUrl?: string,
    pin?: boolean,
    ownerAgentId?: string,
    replaceTabId?: string,
    emulatedSize?: { width: number; height: number },
    visible?: boolean,
    ownerAgentName?: string,
  ) => { success: boolean; message: string; tabId?: string },
  agentId?: string,
  workspaceId?: string,
  getLoopbackContext?: () => LoopbackRewriteContext,
  getTunnelProvider?: () => TunnelProvider | null,
  deadline?: number,
  waitForRegistry?: (tabId: string, deadline?: number) => Promise<boolean>,
): Promise<ExecutionResult> {
  // Validate input against schema
  const parseResult = ActionSequenceSchema.safeParse(input);
  if (!parseResult.success) {
    logger.error('Invalid action sequence', { errors: parseResult.error.issues });
    return {
      success: false,
      results: [],
      // i18n-ignore (agent-facing protocol error, not user-facing)
      error: `Invalid action sequence: ${parseResult.error.issues.map((e) => `${e.path.join('.')}: ${e.message}`).join(', ')}`,
    };
  }

  const { actions, tabId: defaultTabId } = parseResult.data;
  const results: ActionResult[] = [];
  // Owner display names are resolved at most once per owner id per batch — a
  // multi-action sequence (e.g. N openTabs by one agent) shares one agent.get
  // round-trip per distinct owner (intent#5531).
  const ownerNameCache: OwnerNameCache = new Map();

  for (const action of actions) {
    let result = await executeAction(
      action,
      defaultTabId,
      openTabFn,
      agentId,
      workspaceId,
      getLoopbackContext,
      getTunnelProvider,
      ownerNameCache,
      deadline,
    );
    // Local webview registration does not make a tab addressable through
    // the daemon. Check every successful open, including reuse/replace,
    // before running the next action or returning the handle (#2756).
    if (result.action === 'openTab' && result.success && waitForRegistry) {
      const opened =
        result.result && typeof result.result === 'object'
          ? (result.result as Record<string, unknown>)
          : undefined;
      const tabId = typeof opened?.tabId === 'string' ? opened.tabId : undefined;
      let registered = false;
      try {
        registered = typeof tabId === 'string' && (await waitForRegistry(tabId, deadline));
      } catch (error) {
        logger.warn('Could not confirm daemon tab registration', { tabId, error });
      }
      if (!registered) {
        result = {
          ...result,
          success: false,
          result: { ...opened, success: false },
          // i18n-ignore (agent-facing protocol error, not user-facing)
          error: `Tab ${tabId ?? '(unknown)'} could not be confirmed in the daemon browser registry before the registration deadline. Check { action: "listTabs" } before retrying the open.`,
        };
      }
    }
    results.push(result);

    if (!result.success) {
      return {
        success: false,
        results,
        error: `Action '${action.action}' failed: ${result.error}`,
      };
    }
  }

  return { success: true, results };
}
