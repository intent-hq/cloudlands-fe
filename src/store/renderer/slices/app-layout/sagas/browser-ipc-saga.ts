import type { Task } from 'redux-saga';
import { all, call, join, put, takeEvery, type SagaGenerator } from 'typed-redux-saga';

import { invoke, isElectron } from '$lib/electron-bridge';
import { createLogger } from '$lib/utils/client-logger';
import { resolveBrowserLinkForOpen } from '$lib/utils/browser-link-open';
import { m } from '$shared/paraglide/messages.js';
import {
  isBrowserEmulatedSize,
  isBrowserTabViewport,
  isWorkspaceCommandPayload,
  type BrowserCloseTabPayload,
  type BrowserEmulatedSize,
  type BrowserTabViewport,
  type BrowserFocusTabPayload,
  type BrowserHostWorkspacePayload,
  type BrowserListTabsRequestPayload,
  type BrowserOpenLinkPayload,
  type BrowserOpenTabPayload,
  type BrowserShowTabPayload,
  type BrowserTabNavigatedPayload,
  type BrowserTabOwnerChangedPayload,
  type BrowserAgentDrawingPayload,
} from '$shared/ipc/workspace-command-payloads';
import { takeEveryFromElectronChannel } from '../../../utils/ipc-channel';
import { routedWorkspaceId } from '../../../utils/routed-workspace-id';
import {
  selectAllTabs,
  selectHiddenTabs,
  selectPanelLayoutWorkspaces,
  selectPanels,
  selectPendingPanelReveal,
} from '../../panel-layout/panel-layout-selectors';
import {
  hydrateWorkspaceLayout,
  waitForWorkspaceLayoutRestore,
} from '../../panel-layout/sagas/panel-layout-saga';
import { dropRevealIfWorkspaceNotDisplayed } from '../../panel-layout/sagas/reveal-suppression';
import {
  activateVisibleTab,
  browserTabRegistryReconcileRequested,
  closeTab,
  openHiddenTab,
  openTab,
  openTabBehindActive,
  openTabInRightmostColumnRequested,
  restoreHiddenTab,
  setActiveTab,
  setTabOwnerAgent,
  updateTabBrowserUrl,
} from '../../panel-layout/panel-layout-slice';
import type { PanelTab } from '../../panel-layout/panel-layout-types';
import {
  selectMountedBrowserTabLeases,
  selectWorkspaceTabOrder,
} from '../../tab-state/tab-state-selectors';
import {
  browserTabAgentDrawingChanged,
  observeBrowserTabNavigation,
  requestBrowserTabNavigation,
  requestBrowserTabRecovery,
} from '../../tab-state/tab-state-slice';
import {
  selectBrowserTabRegistryWorkspace,
  selectIsBrowserTabRegistryTornDown,
} from '../../browser-tab-registry/browser-tab-registry-selectors';
import { selectOwnClientId } from '../../browser-clients/browser-clients-selectors';
import { diagnoseOffscreenTab } from '../../panel-layout/offscreen-webview-eligibility';
import { workspaceDeleted } from '../../workspace-lifecycle/workspace-lifecycle-slice';
import { selectActiveBackendId } from '../../../utils/backend-storage-namespace';
import { focusBrowserTabRequested } from '../app-layout-slice';

let running = false;

/**
 * Workspaces main asked this window to host in the background
 * (`browser:host-workspace`), each with the backend it belongs to: no window
 * had them open, so this window hosts them without a tab or display so agent
 * browser ops keep working. A saga-local routing hint like the tab strip and
 * route checks below — it only widens which browser IPC requests this window
 * answers (and only while the window is still on that backend); the layout
 * itself lives in the panel-layout slice. Main forgets the adoption on a
 * renderer reload, matching this module state's lifetime.
 */
const backgroundHostedWorkspaces = new Map<string, string>();

/** Tab ids whose browser:open-tab is still being applied (diagnostics, #7855). */
const opensInFlight = new Set<string>();

/** Report the background-hosted set so main confirms (or drops) its adoptions. */
function* reportBackgroundHostedWorkspaces(): SagaGenerator<void> {
  try {
    yield* call(invoke, 'browser:background-hosted-workspaces', {
      workspaceIds: [...backgroundHostedWorkspaces.keys()],
    });
  } catch (error) {
    logger.warn('browser:background-hosted-workspaces report failed', { error });
  }
}

function* isBackgroundHosted(workspaceId: string): SagaGenerator<boolean> {
  const backendId = backgroundHostedWorkspaces.get(workspaceId);
  return backendId !== undefined && backendId === (yield* selectActiveBackendId());
}

const logger = createLogger('BrowserIpcSaga');
/** Packaged-build breadcrumbs for agent background hosting (intent-hq/intent#7855). */
const hostingLogger = createLogger('BrowserHosting');

function browserTab(
  url: string,
  requestedUrl?: string,
  ownerAgentId?: string,
  emulatedSize?: BrowserEmulatedSize,
  ownerAgentName?: string,
): Omit<PanelTab, 'id'> {
  const viewport: BrowserTabViewport = emulatedSize
    ? { mode: 'custom', ...emulatedSize }
    : { mode: 'fit' };
  return {
    type: 'browser',
    title: 'Browser',
    browserUrl: url,
    closable: true,
    // Persist the pre-rewrite URL so a restart can re-run the rewrite
    // (monorepo#2789).
    ...(requestedUrl === undefined ? {} : { browserRequestedUrl: requestedUrl }),
    // Persist the owning agent on agent opens so ownership survives restart
    // (monorepo#2857).
    ...(ownerAgentId === undefined ? {} : { ownerAgentId }),
    // Persist the owner's display name so the sidebar owner group can label
    // the tab without an agent-store lookup (monorepo#3438).
    ...(ownerAgentName === undefined ? {} : { ownerAgentName }),
    // Persist the emulated viewport alongside the owner so the tab
    // rehydrates at its actual size after restart (monorepo#2857).
    ...(emulatedSize === undefined ? {} : { emulatedSize }),
    viewport,
  };
}

/**
 * Build a `setTabOwnerAgent` action at the smallest arity carrying the
 * defined fields, so payload tuples do not grow trailing `undefined`s.
 */
function tabOwnerAction(
  workspaceId: string,
  tabId: string,
  ownerAgentId: string,
  emulatedSize?: BrowserEmulatedSize,
  ownerAgentName?: string,
  viewport?: BrowserTabViewport,
): ReturnType<typeof setTabOwnerAgent> {
  if (viewport !== undefined)
    return setTabOwnerAgent(
      workspaceId,
      tabId,
      ownerAgentId,
      emulatedSize,
      ownerAgentName,
      viewport,
    );
  if (ownerAgentName !== undefined)
    return setTabOwnerAgent(workspaceId, tabId, ownerAgentId, emulatedSize, ownerAgentName);
  if (emulatedSize !== undefined)
    return setTabOwnerAgent(workspaceId, tabId, ownerAgentId, emulatedSize);
  return setTabOwnerAgent(workspaceId, tabId, ownerAgentId);
}

type LayoutReadiness =
  { status: 'ready' } | { status: 'not-hosted' } | { status: 'hydration-failed'; message: string };

/**
 * Ensure the workspace's panel-layout state is usable for a browser IPC
 * request. A workspace sitting in this window's tab bar but never visited
 * this session has no layout entry yet — hydrate its persisted layout on
 * demand so state-level ops (listTabs, openTab, closeTab, focusTab routing)
 * work without the user activating it (monorepo#2789). A workspace this
 * window does not host is left alone: callers must stay silent for it so a
 * wrong-window reply can never poison main's per-workspace tab cache
 * (monorepo#2756 RC1, #2602).
 *
 * Never throws: hostedness is settled before any fallible work, and a
 * hydration failure is reported as a result so one poisoned persisted layout
 * cannot abort the whole browser IPC saga for the window.
 */

/**
 * A closed workspace keeps its layout settled in memory while its daemon
 * tab-registry rows are torn down, and only a new settle reloads them — so a
 * browser request for it (an agent op while it is background-hosted) asks
 * the registry to reconcile; otherwise tabs opened now are never reported
 * and the daemon cannot confirm them.
 */
function* requestRegistryReconcileIfTornDown(workspaceId: string): SagaGenerator<void> {
  if (yield* selectIsBrowserTabRegistryTornDown.effect(workspaceId)) {
    yield* put(browserTabRegistryReconcileRequested(workspaceId));
  }
}

function* ensureWorkspaceLayoutForRequest(workspaceId: string): SagaGenerator<LayoutReadiness> {
  const held = workspaceId in (yield* selectPanelLayoutWorkspaces.effect());
  if (
    !held &&
    !(yield* call(isBackgroundHosted, workspaceId)) &&
    !(yield* selectWorkspaceTabOrder.effect()).includes(workspaceId) &&
    routedWorkspaceId() !== workspaceId
  ) {
    return { status: 'not-hosted' };
  }
  try {
    if (held) {
      // The entry may have been created by a restore that is still in
      // flight (restoreStatus 'pending'); answer with post-restore state.
      yield* call(waitForWorkspaceLayoutRestore, workspaceId);
      const after = (yield* selectPanelLayoutWorkspaces.effect())[workspaceId];
      // Still 'pending' with no restore in flight means an earlier restore
      // failed or was cancelled and never delivered a layout — fall through
      // and retry the hydration instead of answering untruthfully from the
      // never-restored default state. Any other status (or a reducer-created
      // live entry) is usable as-is.
      if (after?.restoreStatus !== 'pending') {
        yield* call(requestRegistryReconcileIfTornDown, workspaceId);
        return { status: 'ready' };
      }
    }
    yield* call(hydrateWorkspaceLayout, workspaceId);
    yield* call(requestRegistryReconcileIfTornDown, workspaceId);
    return { status: 'ready' };
  } catch (error) {
    return {
      status: 'hydration-failed',
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * Host a workspace no window has open, in the background: record it as
 * hosted first (synchronously, so a request main sends right after this one
 * is answered rather than ignored as not-hosted), then hydrate its saved
 * layout. The offscreen webview host mounts the hydrated layout's browser
 * tabs because the workspace is not displayed here; nothing visible changes
 * (no workspace tab, navigation or focus).
 */
function* hostWorkspace(data: BrowserHostWorkspacePayload | null): SagaGenerator<void> {
  if (!isWorkspaceCommandPayload(data)) return;
  const workspaceId = data.workspaceId;
  const backendId =
    typeof data.backendId === 'string' && data.backendId.length > 0
      ? data.backendId
      : yield* selectActiveBackendId();
  backgroundHostedWorkspaces.set(workspaceId, backendId);
  const readiness = yield* call(ensureWorkspaceLayoutForRequest, workspaceId);
  hostingLogger.info('hosting workspace in background', {
    workspaceId,
    readiness: readiness.status,
  });
  if (readiness.status === 'hydration-failed') {
    // Stay hosted: requests for the workspace are answered with the
    // truthful hydration error instead of a silent timeout.
    logger.warn('Layout hydration failed while background-hosting a workspace', {
      workspaceId,
      error: readiness.message,
    });
  }
  yield* call(reportBackgroundHostedWorkspaces);
}

function* forgetBackgroundHostedWorkspace(
  action: ReturnType<typeof workspaceDeleted>,
): SagaGenerator<void> {
  if (!backgroundHostedWorkspaces.delete(action.payload[0])) return;
  yield* call(reportBackgroundHostedWorkspaces);
}

function* openBrowser(data: BrowserOpenTabPayload | null): SagaGenerator<void> {
  if (!isWorkspaceCommandPayload(data) || typeof data.url !== 'string') return;
  const workspaceId = data.workspaceId;
  // Hydrate a hosted-but-unvisited workspace first so the open lands on its
  // persisted layout (and the 'replace' branch can find existing browser
  // tabs) instead of a fresh default layout (monorepo#2789). A hydration
  // failure falls back to opening against the current (default) layout —
  // matching pre-hydration behavior — since main has already handed the
  // caller this tabId and dropping the open would create a phantom tab.
  const readiness = yield* call(ensureWorkspaceLayoutForRequest, workspaceId);
  if (readiness.status === 'hydration-failed') {
    logger.warn('Layout hydration failed before browser:open-tab; opening against current state', {
      workspaceId,
      error: readiness.message,
    });
  }

  // Main pre-generates the tab id so it can lease agent-opened tabs for
  // exact-URL dedupe (monorepo#2541); fall back to renderer generation for
  // payloads without one. allowDuplicate mirrors the agent's explicit opt-out
  // of dedupe so the panel layout's equivalent-tab reuse doesn't override it.
  const newTabId = typeof data.tabId === 'string' && data.tabId.length > 0 ? data.tabId : undefined;
  const allowDuplicate = data.allowDuplicate === true ? true : undefined;
  // Pre-rewrite URL for rewritten opens; persisted with the tab so a restart
  // can re-run the rewrite (monorepo#2789).
  const requestedUrl = typeof data.requestedUrl === 'string' ? data.requestedUrl : undefined;
  // Owning agent on agent opens; persisted with the tab (monorepo#2857).
  const ownerAgentId =
    typeof data.ownerAgentId === 'string' && data.ownerAgentId.length > 0
      ? data.ownerAgentId
      : undefined;
  // Owner display name on agent opens; persisted with the tab so the sidebar
  // owner group can label it without an agent-store lookup (monorepo#3438).
  const ownerAgentName =
    ownerAgentId !== undefined &&
    typeof data.ownerAgentName === 'string' &&
    data.ownerAgentName.length > 0
      ? data.ownerAgentName
      : undefined;
  // Emulated viewport on agent opens; persisted with the tab alongside the
  // owner so the size survives restart and the UI can surface it
  // (monorepo#2857, §5.9). Only meaningful for owned tabs.
  const emulatedSize =
    ownerAgentId !== undefined && isBrowserEmulatedSize(data.emulatedSize)
      ? data.emulatedSize
      : undefined;
  // Agent opens are hidden by default (monorepo#3045): visible: false
  // creates the tab straight into hiddenTabs — no panel mount, no focus or
  // active-tab change. Only owned tabs can be hidden (unowned tabs would be
  // invisible AND unrestorable — hide-on-close and the sidebar owner groups
  // are ownership-scoped).
  const hiddenOpen = ownerAgentId !== undefined && data.visible === false;

  const position = data.position ?? 'adjacent';
  if (position === 'replace') {
    const tabs = yield* selectAllTabs.effect(workspaceId);
    // Main resolves (and, for agent opens, ownership-checks) the adoption
    // target and binds it into the payload as replaceTabId; replace only
    // that exact tab so a layout change since the check cannot redirect the
    // replace onto a different (possibly other-agent-owned) tab
    // (monorepo#2857 TOCTOU). When it's gone — or on legacy payloads without
    // replaceTabId — a user open falls back to the first browser tab, while
    // an agent open must NOT (main never ownership-checked that tab): it
    // opens a new tab instead.
    const replaceTabId = typeof data.replaceTabId === 'string' ? data.replaceTabId : undefined;
    // An AGENT replace may target a hidden (user-closed) owned tab — the
    // per-agent dedupe still reuses it (monorepo#2857). Navigate it in place
    // and leave it hidden: the user's close is respected, the agent keeps
    // operating on the live offscreen webview. Unowned (user) opens never
    // take this branch: main resolves the target from a list that includes
    // hidden tabs, and navigating one in place would look like a no-op to
    // the user while retargeting an agent-owned tab — fall through and open
    // a visible tab instead.
    if (replaceTabId && ownerAgentId) {
      const hiddenTabs = yield* selectHiddenTabs.effect(workspaceId);
      const hidden = hiddenTabs.find((tab) => tab.type === 'browser' && tab.id === replaceTabId);
      if (hidden) {
        yield* put(requestBrowserTabNavigation(hidden.id, data.url));
        yield* put(updateTabBrowserUrl(workspaceId, hidden.id, data.url, requestedUrl ?? null));
        yield* put(
          tabOwnerAction(workspaceId, hidden.id, ownerAgentId, emulatedSize, ownerAgentName),
        );
        return;
      }
    }
    const existing = replaceTabId
      ? tabs.find((tab) => tab.type === 'browser' && tab.id === replaceTabId)
      : ownerAgentId
        ? undefined
        : tabs.find((tab) => tab.type === 'browser');
    if (existing) {
      yield* put(requestBrowserTabNavigation(existing.id, data.url));
      yield* put(updateTabBrowserUrl(workspaceId, existing.id, data.url, requestedUrl ?? null));
      // An agent replace adopts the existing tab — record its new owner
      // (main enforced ownership before sending this open, monorepo#2857).
      if (ownerAgentId) {
        yield* put(
          tabOwnerAction(workspaceId, existing.id, ownerAgentId, emulatedSize, ownerAgentName),
        );
      }
      // A hidden (default) agent open never changes the active tab or panel
      // focus — the adopted tab keeps its place, only its URL changed
      // (monorepo#3045). Adoption never hides a visible tab.
      if (hiddenOpen) return;
      // An agent visible replace activates the adopted tab in whichever
      // panel holds it without moving focus. This explicit replacement keeps
      // its activation behavior; only new agent tabs open behind. setActiveTab
      // only searches the focused panel and records focus history, so it is
      // reserved for user replaces.
      if (ownerAgentId) {
        yield* put(activateVisibleTab(workspaceId, existing.id));
        yield* dropRevealIfWorkspaceNotDisplayed(workspaceId, existing.id);
        return;
      }
      yield* put(setActiveTab(workspaceId, existing.id));
      return;
    }
  }
  // A hidden (default) agent open creates the tab straight into hiddenTabs:
  // no panel mount, no focus or active-tab change (monorepo#3045). The
  // webview mounts offscreen (OffscreenWebviewHost pins owned hidden tabs)
  // and registers, so the tab is CDP-addressable immediately. `position`
  // and `pin` only apply to visible opens.
  if (hiddenOpen) {
    yield* put(
      openHiddenTab(
        workspaceId,
        browserTab(data.url, requestedUrl, ownerAgentId, emulatedSize, ownerAgentName),
        newTabId,
      ),
    );
    return;
  }
  // New visible agent tabs enter the current panel's back stack without
  // replacing current content or requesting keyboard focus/scroll reveal.
  // Inactive owned tabs still mount through the panel's keep-alive cache.
  if (ownerAgentId !== undefined) {
    const openAction = openTabBehindActive(
      workspaceId,
      browserTab(data.url, requestedUrl, ownerAgentId, emulatedSize, ownerAgentName),
      newTabId,
    );
    yield* put(openAction);
    const reveal = yield* selectPendingPanelReveal.effect(workspaceId);
    if (reveal?.requestId === openAction.payload.newTabId) {
      yield* dropRevealIfWorkspaceNotDisplayed(workspaceId, openAction.payload.newTabId);
    }
    return;
  }
  if (position === 'adjacent' || position === 'replace') {
    const openAction = openTabInRightmostColumnRequested(
      workspaceId,
      browserTab(data.url, requestedUrl, ownerAgentId, emulatedSize, ownerAgentName),
      {
        newTabId,
        allowDuplicate,
      },
    );
    yield* put(openAction);
    return;
  }
  const openAction = openTab(
    workspaceId,
    browserTab(data.url, requestedUrl, ownerAgentId, emulatedSize, ownerAgentName),
    undefined,
    newTabId,
    undefined,
    undefined,
    allowDuplicate,
  );
  yield* put(openAction);
}

function* closeBrowser(data: BrowserCloseTabPayload | null): SagaGenerator<void> {
  if (!isWorkspaceCommandPayload(data) || typeof data.tabId !== 'string' || data.tabId.length === 0)
    return;
  const workspaceId = data.workspaceId;

  // The tab to close may live in a hosted-but-unvisited workspace's
  // persisted layout (monorepo#2789). When hydration fails the tab cannot be
  // in state, so stop here: main confirms closes via a fresh tab list and
  // will report the failure truthfully rather than "already closed".
  const readiness = yield* call(ensureWorkspaceLayoutForRequest, workspaceId);
  if (readiness.status === 'hydration-failed') {
    logger.warn('Layout hydration failed before browser:close-tab; ignoring close', {
      workspaceId,
      tabId: data.tabId,
      error: readiness.message,
    });
    return;
  }
  const tabs = yield* selectAllTabs.effect(workspaceId);
  const hiddenTabs = yield* selectHiddenTabs.effect(workspaceId);
  const existing =
    tabs.find((tab) => tab.id === data.tabId && tab.type === 'browser') ??
    hiddenTabs.find((tab) => tab.id === data.tabId && tab.type === 'browser');
  if (!existing || existing.closable === false) return;

  // Main-driven closes (the agent closeTab op) genuinely destroy the tab —
  // visible or hidden — never hide it (monorepo#2857): the hide-on-close
  // rule applies to user closes only.
  yield* put(closeTab(workspaceId, data.tabId, undefined, undefined, true));
}

function* focusBrowser(data: BrowserFocusTabPayload | null): SagaGenerator<void> {
  if (!isWorkspaceCommandPayload(data) || typeof data.tabId !== 'string' || data.tabId.length === 0)
    return;
  // Route by the payload's workspaceId so a request for a background
  // workspace (or a non-focused window) still focuses the right layout's
  // tab — the old PanelLayout listener gated on the active layout and
  // answered with its own workspaceId (monorepo#2756 RC2). Hydrate a
  // hosted-but-unvisited workspace first so the focus handler can find the
  // tab in its restored layout (monorepo#2789). A hydration failure still
  // dispatches the focus request — matching pre-hydration behavior — and the
  // handler no-ops if the tab is not in state.
  const readiness = yield* call(ensureWorkspaceLayoutForRequest, data.workspaceId);
  if (readiness.status === 'hydration-failed') {
    logger.warn('Layout hydration failed before browser:focus-tab', {
      workspaceId: data.workspaceId,
      tabId: data.tabId,
      error: readiness.message,
    });
  }
  // agentDriven: a main-driven focus on a workspace this window is not
  // displaying applies its layout-state effects but skips the actual UI
  // reveal (monorepo#3045).
  yield* put(focusBrowserTabRequested(data.workspaceId, data.tabId, data.pin, true));
}

function* showBrowser(data: BrowserShowTabPayload | null): SagaGenerator<void> {
  if (!isWorkspaceCommandPayload(data) || typeof data.tabId !== 'string' || data.tabId.length === 0)
    return;
  const workspaceId = data.workspaceId;
  const focus = data.focus === true;

  // Same hostedness/hydration discipline as focus-tab: hydrate a
  // hosted-but-unvisited workspace so the hidden tab can be found in its
  // restored layout (monorepo#2789). Main confirms the reveal against a
  // fresh tab list, so on hydration failure we stop and let it report
  // truthfully.
  const readiness = yield* call(ensureWorkspaceLayoutForRequest, workspaceId);
  if (readiness.status === 'hydration-failed') {
    logger.warn('Layout hydration failed before browser:show-tab; ignoring show', {
      workspaceId,
      tabId: data.tabId,
      error: readiness.message,
    });
    return;
  }

  const hiddenTabs = yield* selectHiddenTabs.effect(workspaceId);
  if (hiddenTabs.some((tab) => tab.id === data.tabId && tab.type === 'browser')) {
    // Reveal: activate into a visible fixed column. focus: false keeps panel
    // focus stable (monorepo#3045, #3112).
    yield* put(restoreHiddenTab(workspaceId, data.tabId, undefined, focus));
    // A reveal on a workspace this window is not displaying keeps its
    // layout-state effects but skips the actual UI reveal/scroll (its
    // requestId is the restored tab's id).
    yield* dropRevealIfWorkspaceNotDisplayed(workspaceId, data.tabId);
    return;
  }
  // Already in a panel: focus: true activates the tab and focuses its panel
  // (reusing the focusTab path); focus: false activates it in place without
  // moving panel focus, so a visible-but-inactive tab is displayed
  // (monorepo#3045). Both are idempotent on an already-active tab.
  if (focus) {
    yield* put(focusBrowserTabRequested(workspaceId, data.tabId, undefined, true));
    return;
  }
  yield* put(activateVisibleTab(workspaceId, data.tabId));
  yield* dropRevealIfWorkspaceNotDisplayed(workspaceId, data.tabId);
}

function* tabNavigated(data: BrowserTabNavigatedPayload | null): SagaGenerator<void> {
  if (
    !isWorkspaceCommandPayload(data) ||
    typeof data.tabId !== 'string' ||
    data.tabId.length === 0 ||
    typeof data.url !== 'string'
  )
    return;
  const workspaceId = data.workspaceId;
  // The navigated tab may live in a hosted-but-unvisited workspace's
  // persisted layout (monorepo#2789). A workspace this window does not host
  // is left alone (the hosting window applies the update), and when
  // hydration fails the tab cannot be in state so the update is dropped.
  const readiness = yield* call(ensureWorkspaceLayoutForRequest, workspaceId);
  if (readiness.status === 'not-hosted') return;
  if (readiness.status === 'hydration-failed') {
    logger.warn('Layout hydration failed before browser:tab-navigated; ignoring update', {
      workspaceId,
      tabId: data.tabId,
      error: readiness.message,
    });
    return;
  }
  // Main navigated the tab through the rewrite pipeline, so it is the
  // authority on the requested URL: present records it, absent clears it
  // (the tab no longer shows rewritten content) — mirroring the executor's
  // lease-identity semantics (monorepo#2789).
  const requestedUrl = typeof data.requestedUrl === 'string' ? data.requestedUrl : null;
  // This notification follows main's location assignment, potentially before
  // commit. Mark its URL update as an observation so offscreen DOM sync cannot
  // mistake it for a second navigation command (intent#6009).
  yield* put(observeBrowserTabNavigation(data.tabId, data.url));
  yield* put(updateTabBrowserUrl(workspaceId, data.tabId, data.url, requestedUrl));
}

function* listBrowserTabs(data: BrowserListTabsRequestPayload | null): SagaGenerator<void> {
  if (!isWorkspaceCommandPayload(data)) return;
  const workspaceId = data.workspaceId;
  const requestId = typeof data.requestId === 'string' ? data.requestId : undefined;

  // Only answer for workspaces this window actually hosts (layout state,
  // tab bar, or route). A window that does not host the requested workspace must never
  // resolve the requestId: an empty wrong-workspace reply poisons main's
  // per-workspace tab cache (monorepo#2756 RC1, #2602). A hosted workspace
  // that was never visited this session is hydrated on demand so its
  // persisted tab list answers instead of a silent timeout (monorepo#2789).
  // Hostedness is settled before any fallible work inside ensure…, so an
  // error reply below can only come from a window that hosts the workspace.
  const readiness = yield* call(ensureWorkspaceLayoutForRequest, workspaceId);
  if (readiness.status === 'not-hosted') return;
  if (readiness.status === 'hydration-failed') {
    // Truthful error: distinguish "hydration failed" from "renderer did not
    // respond" so main can reject instead of timing out (monorepo#2789).
    // Guarded: the reply invoke reaches the real ipcMain handler (bridged by
    // forwarded() in ipc-registry.ts, monorepo#2926), so a main-side throw would
    // otherwise cancel the whole browserIpcSaga — main times the request out
    // on a lost reply, which is the correct degraded outcome.
    try {
      yield* call(invoke, 'browser:list-tabs-response', {
        requestId,
        // i18n-ignore (agent-facing protocol error, not user-facing)
        error: `layout hydration failed: ${readiness.message}`,
      });
    } catch (error) {
      logger.warn('browser:list-tabs-response error reply failed', {
        workspaceId,
        requestId,
        error,
      });
    }
    return;
  }

  // Hidden (user-closed or hidden-opened) owned tabs stay in the list: they
  // are alive offscreen and their owner must keep seeing them
  // (monorepo#2857). They carry `hidden: true` so main can project the
  // listTabs `visibility` field and guard focusTab (monorepo#3045).
  // Panel-mounted tabs that are their panel's active tab carry
  // `active: true`: a mounted-but-inactive tab renders nothing in the
  // tabless UI, so main projects `displayed` from it and agents can tell a
  // front tab from one that merely sits behind a sibling in its panel. The
  // check is per panel — the tab must be the active tab of the panel that
  // holds it — so a stale activeTabId on another panel can never mark a
  // tab sitting behind a sibling as displayed.
  const panels = yield* selectPanels.effect(workspaceId);
  const activeTabIds = new Set(
    Object.values(panels)
      .filter(
        (panel) =>
          typeof panel.activeTabId === 'string' &&
          panel.tabs.some((tab) => tab.id === panel.activeTabId),
      )
      .map((panel) => panel.activeTabId as string),
  );
  const toReplyTab = (tab: PanelTab, hidden: boolean) => ({
    tabId: tab.id,
    url: tab.browserUrl || '',
    ...(tab.browserRequestedUrl === undefined ? {} : { requestedUrl: tab.browserRequestedUrl }),
    title: tab.title || m.layout_panelLayout_browser_fallback(),
    closable: tab.closable !== false,
    // Persisted owner so main's ownership registry can rehydrate after a
    // restart (monorepo#2857); absent for unowned (user) tabs. The
    // persisted emulated size rides along so the tab rehydrates at its
    // actual viewport instead of the default.
    ...(typeof tab.ownerAgentId === 'string' && tab.ownerAgentId.length > 0
      ? {
          ownerAgentId: tab.ownerAgentId,
          ...(isBrowserEmulatedSize(tab.emulatedSize) ? { emulatedSize: tab.emulatedSize } : {}),
        }
      : {}),
    ...(isBrowserTabViewport(tab.viewport) ? { viewport: tab.viewport } : {}),
    ...(hidden ? { hidden: true } : {}),
    ...(!hidden && activeTabIds.has(tab.id) ? { active: true } : {}),
  });
  const browserTabs = [
    ...(yield* selectAllTabs.effect(workspaceId))
      .filter((tab) => tab.type === 'browser')
      .map((tab) => toReplyTab(tab, false)),
    ...(yield* selectHiddenTabs.effect(workspaceId))
      .filter((tab) => tab.type === 'browser')
      .map((tab) => toReplyTab(tab, true)),
  ];

  if (
    requestId &&
    typeof data.recoverTabId === 'string' &&
    browserTabs.some((tab) => tab.tabId === data.recoverTabId)
  ) {
    yield* put(requestBrowserTabRecovery(data.recoverTabId, requestId));
  }

  // Echo the requestId back so main resolves the matching pending request
  // (concurrent requests must not consume each other's replies).
  // Guarded for the same reason as the error reply above: an unhandled
  // rejection here would cancel the whole saga and kill all six watchers.
  try {
    yield* call(invoke, 'browser:list-tabs-response', { tabs: browserTabs, requestId });
  } catch (error) {
    logger.warn('browser:list-tabs-response reply failed', { workspaceId, requestId, error });
  }
}

function* agentDrawingChanged(data: BrowserAgentDrawingPayload | null): SagaGenerator<void> {
  if (typeof data?.tabId !== 'string' || data.tabId.length === 0) return;
  yield* put(browserTabAgentDrawingChanged(data.tabId, data.active === true));
}

function* tabOwnerChanged(data: BrowserTabOwnerChangedPayload | null): SagaGenerator<void> {
  if (
    !isWorkspaceCommandPayload(data) ||
    typeof data.tabId !== 'string' ||
    data.tabId.length === 0 ||
    typeof data.ownerAgentId !== 'string' ||
    data.ownerAgentId.length === 0
  )
    return;
  const workspaceId = data.workspaceId;
  // Main is the atomic claim arbiter; this event persists the accepted
  // owner on the panel-layout tab (monorepo#2857). Same hostedness/hydration
  // discipline as tab-navigated: a non-hosting window leaves it alone.
  const readiness = yield* call(ensureWorkspaceLayoutForRequest, workspaceId);
  if (readiness.status === 'not-hosted') return;
  if (readiness.status === 'hydration-failed') {
    logger.warn('Layout hydration failed before browser:tab-owner-changed; ignoring update', {
      workspaceId,
      tabId: data.tabId,
      error: readiness.message,
    });
    return;
  }
  // The persisted emulated size rides along with the owner (claim size /
  // resizeTab) so it survives restart too (monorepo#2857), as does the
  // owner's display name for the sidebar owner group (monorepo#3438).
  const ownerAgentName =
    typeof data.ownerAgentName === 'string' && data.ownerAgentName.length > 0
      ? data.ownerAgentName
      : undefined;
  yield* put(
    tabOwnerAction(
      workspaceId,
      data.tabId,
      data.ownerAgentId,
      isBrowserEmulatedSize(data.emulatedSize) ? data.emulatedSize : undefined,
      ownerAgentName,
      isBrowserTabViewport(data.viewport) ? data.viewport : undefined,
    ),
  );
}

/**
 * Open the tab, then log where it landed (intent-hq/intent#7855): a tab that
 * main waits on but the layout never received, or received without a URL,
 * otherwise leaves no trace in a packaged build.
 */
function* openBrowserWithBreadcrumb(data: BrowserOpenTabPayload | null): SagaGenerator<void> {
  const tabId = typeof data?.tabId === 'string' ? data.tabId : undefined;
  if (tabId) opensInFlight.add(tabId);
  try {
    yield* call(openBrowser, data);
  } finally {
    if (tabId) opensInFlight.delete(tabId);
  }
  // openBrowser drops a payload without a workspace or URL; nothing landed.
  if (!isWorkspaceCommandPayload(data) || typeof data.url !== 'string' || !tabId) return;
  const { workspaceId } = data;
  const visible = (yield* selectAllTabs.effect(workspaceId)).find((tab) => tab.id === tabId);
  const hidden = visible
    ? undefined
    : (yield* selectHiddenTabs.effect(workspaceId)).find((tab) => tab.id === tabId);
  const tab = visible ?? hidden;
  const layout = (yield* selectPanelLayoutWorkspaces.effect())[workspaceId];
  hostingLogger.info('open-tab handled', {
    workspaceId,
    tabId,
    location: visible ? 'panel' : hidden ? 'hidden' : 'absent',
    hasUrl: Boolean(tab?.browserUrl),
    restoreStatus: layout?.restoreStatus ?? 'none',
    backgroundHosted: backgroundHostedWorkspaces.has(workspaceId),
  });
}

/**
 * A web link main kept out of the system browser (INTENT_NO_SYSTEM_BROWSER,
 * Intent OS): resolve loopback URLs like a terminal link, then open a user
 * (unowned) browser tab in the workspace this window shows.
 */
function* openLink(data: BrowserOpenLinkPayload | null): SagaGenerator<void> {
  if (!isWorkspaceCommandPayload(data) || typeof data.url !== 'string') return;
  const resolved = yield* call(resolveBrowserLinkForOpen, data.url);
  yield* call(openBrowser, {
    workspaceId: data.workspaceId,
    url: resolved.url,
    ...(resolved.requestedUrl === undefined ? {} : { requestedUrl: resolved.requestedUrl }),
  });
}

/** `browser:diagnose-tab` payload (main → renderer), validated on arrival. */
type BrowserDiagnoseTabPayload = { workspaceId?: unknown; tabId?: unknown; stage?: unknown };

/**
 * Main's wait for this tab's webview timed out (intent-hq/intent#7855): log
 * this window's whole view of the tab in one line — where the layout holds
 * it, whether it has a URL and host, why the offscreen host would skip it,
 * the registry's phase for the workspace, and whether a guest element exists.
 */
function* diagnoseTab(data: BrowserDiagnoseTabPayload | null): SagaGenerator<void> {
  const tabId = data?.tabId;
  const stage = data?.stage;
  if (!isWorkspaceCommandPayload(data)) return;
  if (typeof tabId !== 'string' || tabId.length === 0) return;
  const { workspaceId } = data;
  const registry = yield* selectBrowserTabRegistryWorkspace.effect(workspaceId);
  const host =
    typeof document === 'undefined'
      ? null
      : document.querySelector('[data-offscreen-webview-host]');
  // The host's own exclusion (the route workspace it renders panels for), so
  // the logged decision is the one the host made, not a re-derivation.
  const hostExcluded = host
    ?.getAttribute('data-offscreen-excluded-workspaces')
    ?.split(' ')
    .filter(Boolean);
  const offscreenElement =
    host !== null &&
    (typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
      ? host.querySelector(`[data-offscreen-webview-tab="${CSS.escape(tabId)}"]`) !== null
      : [...host.querySelectorAll('[data-offscreen-webview-tab]')].some(
          (element) => element.getAttribute('data-offscreen-webview-tab') === tabId,
        ));
  const diagnosis = diagnoseOffscreenTab({
    workspaceId,
    tabId,
    layout: (yield* selectPanelLayoutWorkspaces.effect())[workspaceId],
    ownClientId: yield* selectOwnClientId.effect(),
    leasedTabIds: (yield* selectMountedBrowserTabLeases.effect()) ?? {},
    workspaceDisplayed: hostExcluded
      ? hostExcluded.includes(workspaceId)
      : routedWorkspaceId() === workspaceId,
    backgroundHosted: backgroundHostedWorkspaces.has(workspaceId),
    registry,
    offscreenElement,
  });
  hostingLogger.info('tab diagnosis', {
    ...diagnosis,
    // An open still settling (layout hydration) explains an 'absent' tab.
    openInFlight: opensInFlight.has(tabId),
    stage: typeof stage === 'string' ? stage : undefined,
  });
}

export function* browserIpcSaga(): SagaGenerator<void> {
  if (!isElectron() || running) return;
  running = true;
  try {
    const tasks: Task[] = [
      yield* takeEveryFromElectronChannel<BrowserHostWorkspacePayload | null>(
        'browser:host-workspace',
        hostWorkspace,
        {
          bufferPolicy: {
            kind: 'lossless',
            rationale:
              'Every background-hosting request must be honoured before the requests main sends after it.',
          },
        },
      ),
      yield* takeEvery(workspaceDeleted, forgetBackgroundHostedWorkspace),
      yield* takeEveryFromElectronChannel<BrowserDiagnoseTabPayload | null>(
        'browser:diagnose-tab',
        diagnoseTab,
        {
          bufferPolicy: {
            kind: 'lossless',
            rationale: 'A diagnosis request is rare and each one names a distinct stuck tab.',
          },
        },
      ),
      yield* takeEveryFromElectronChannel<BrowserOpenTabPayload | null>(
        'browser:open-tab',
        openBrowserWithBreadcrumb,
        {
          bufferPolicy: {
            kind: 'lossless',
            rationale: 'Every requested browser tab must be opened in arrival order.',
          },
        },
      ),
      yield* takeEveryFromElectronChannel<BrowserOpenLinkPayload | null>(
        'browser:open-link',
        openLink,
        {
          bufferPolicy: {
            kind: 'lossless',
            rationale: 'Every web link the user opened must open, in arrival order.',
          },
        },
      ),
      yield* takeEveryFromElectronChannel<BrowserCloseTabPayload | null>(
        'browser:close-tab',
        closeBrowser,
        {
          bufferPolicy: {
            kind: 'lossless',
            rationale: 'Every requested browser tab close must be applied in arrival order.',
          },
        },
      ),
      yield* takeEveryFromElectronChannel<BrowserFocusTabPayload | null>(
        'browser:focus-tab',
        focusBrowser,
        {
          bufferPolicy: {
            kind: 'lossless',
            rationale: 'Every requested browser tab focus must be applied in arrival order.',
          },
        },
      ),
      yield* takeEveryFromElectronChannel<BrowserShowTabPayload | null>(
        'browser:show-tab',
        showBrowser,
        {
          bufferPolicy: {
            kind: 'lossless',
            rationale: 'Every requested browser tab reveal must be applied in arrival order.',
          },
        },
      ),
      yield* takeEveryFromElectronChannel<BrowserListTabsRequestPayload | null>(
        'browser:list-tabs-request',
        listBrowserTabs,
        {
          bufferPolicy: {
            kind: 'lossless',
            rationale: 'Every list request must be answered; main resolves replies by requestId.',
          },
        },
      ),
      yield* takeEveryFromElectronChannel<BrowserTabNavigatedPayload | null>(
        'browser:tab-navigated',
        tabNavigated,
        {
          bufferPolicy: {
            kind: 'lossless',
            rationale:
              'Every main-driven navigation must update the persisted tab URL in arrival order.',
          },
        },
      ),
      yield* takeEveryFromElectronChannel<BrowserTabOwnerChangedPayload | null>(
        'browser:tab-owner-changed',
        tabOwnerChanged,
        {
          bufferPolicy: {
            kind: 'lossless',
            rationale: 'Every ownership change must be persisted with the tab in arrival order.',
          },
        },
      ),
      yield* takeEveryFromElectronChannel<BrowserAgentDrawingPayload | null>(
        'browser:agent-drawing',
        agentDrawingChanged,
        {
          bufferPolicy: {
            kind: 'lossless',
            rationale: 'Drawing start and end must pair up or a tab would stay at full frame rate.',
          },
        },
      ),
    ];
    yield* all(tasks.map((task) => join(task)));
  } finally {
    running = false;
    backgroundHostedWorkspaces.clear();
  }
}
