/**
 * Svelte action wiring an offscreen keep-alive <webview> (monorepo#2789
 * slice 2): mutes the guest, registers it for CDP on dom-ready, and keeps
 * the persisted tab URL in sync with agent-driven navigation so a later
 * remount in the visible panel restores the page the agent is on.
 *
 * Lives outside the component per the no-component-async-data-fetch
 * boundary — IPC and store dispatch stay in this module.
 */
import { createLogger } from '$lib/utils/client-logger';
import { describeUrlForLog } from '$shared/utils/sanitize-credentials';
import { updateTabBrowserUrl } from '$store/renderer/slices/panel-layout/panel-layout-slice';
import {
  consumeBrowserTabRecovery,
  consumeBrowserTabNavigation,
} from '$store/renderer/slices/tab-state/tab-state-slice';
import type { BrowserTabNavigation } from '$store/renderer/slices/tab-state/tab-state-types';
import { store as appStore } from '$store/renderer/store';

const logger = createLogger('OffscreenWebview');
/** Packaged-build breadcrumbs for agent background hosting (intent-hq/intent#7855). */
const hostingLogger = createLogger('BrowserHosting');

export type OffscreenWebviewEntry = {
  tabId: string;
  workspaceId: string;
  url: string;
  /**
   * Live persisted browserUrl for the tab. The mount `url` is frozen so our
   * own did-navigate sync never reloads the guest, but an external update
   * (e.g. an agent openTab replacing a hidden tab, monorepo#2857) must still
   * navigate the live guest — the action loadURLs when this diverges from
   * the guest's actual URL.
   */
  desiredUrl?: string;
  /** Main navigation observations and explicit renderer replacement commands. */
  navigation?: BrowserTabNavigation;
  recoveryKey?: string;
  recoveryRequestId?: string;
  recoverGuest?: (tabId: string, requestId: string) => void;
};

type OffscreenWebviewElement = HTMLElement & {
  getWebContentsId: () => number;
  setAudioMuted?: (muted: boolean) => void;
  getURL?: () => string;
  loadURL?: (url: string) => Promise<void>;
};

export function offscreenWebview(node: HTMLElement, entry: OffscreenWebviewEntry) {
  const webview = node as OffscreenWebviewElement;
  let current = entry;
  let domReady = false;
  // DOM events can precede Svelte's propagation of our dispatched browserUrl.
  // Track the guest's committed target independently of the last received prop
  // so dom-ready (or an unrelated action update) cannot replay the stale URL.
  let desiredUrl = entry.desiredUrl;
  let initiatedDesiredUrl: string | undefined;
  let handledNavigation: BrowserTabNavigation | undefined;
  // A recovery boots on a neutral document. Do not reopen the self-closing
  // page or persist about:blank while main waits to send the requested URL.
  let awaitingNavigation = Boolean(entry.recoveryKey);

  const recoverIfRequested = () => {
    const requestId = current.recoveryRequestId;
    if (!requestId) return;
    try {
      // An unset id means the guest is still attaching, not dead.
      webview.getWebContentsId();
      try {
        webview.getURL?.();
      } catch {
        current.recoverGuest?.(current.tabId, requestId);
      }
    } catch {
      // A fresh mount already satisfies the request once it reaches dom-ready.
    }
    appStore.dispatch(consumeBrowserTabRecovery(current.tabId, requestId));
  };

  // The guest webContentsId last registered for CDP. dom-ready fires on
  // every top-level navigation AND when a reparented <webview> recreates
  // its guest (monorepo#3170); gating on the id keeps registration
  // once-per-guest — same-guest navigations skip, a new guest re-registers
  // (registerTab re-applies viewport emulation).
  let lastRegisteredWebContentsId: number | undefined;

  const syncDesiredUrl = () => {
    const desired = desiredUrl;
    const navigation = current.navigation;
    if (navigation && navigation !== handledNavigation && navigation.url === desired) {
      handledNavigation = navigation;
      // An explicit replacement can retry the same saved URL after a failed
      // main navigation. A notification only acknowledges an existing load.
      initiatedDesiredUrl = navigation.kind === 'observed' ? desired : undefined;
      appStore.dispatch(consumeBrowserTabNavigation(current.tabId, navigation));
    }
    if (!domReady || !desired || awaitingNavigation) return;
    // getURL can still report the old document after main started navigating.
    // Do not replay a started load through unrelated prop updates or failure.
    // An explicit replacement, a different URL or a new guest can retry.
    if (desired === initiatedDesiredUrl) return;
    try {
      // Equal URLs mean the change came from our own did-navigate sync (or
      // the guest is already there) — never reload in that case.
      if (webview.getURL?.() === desired) return;
      const pending = webview.loadURL?.(desired);
      initiatedDesiredUrl = desired;
      pending?.catch((err) => {
        logger.warn('Failed to navigate offscreen tab to updated browserUrl', {
          tabId: current.tabId,
          error: err,
        });
      });
    } catch {
      // WebView may have been detached; the next update retries.
    }
  };

  const registerGuest = () => {
    try {
      webview.setAudioMuted?.(true);
    } catch {
      // WebView may not be ready for muting yet or may have been detached.
    }
    try {
      const webContentsId = webview.getWebContentsId();
      // Main registers a main-owned page itself when it creates it (Labs).
      if (node.dataset.mainOwnedPage !== undefined) {
        lastRegisteredWebContentsId = webContentsId;
      } else if (webContentsId !== lastRegisteredWebContentsId) {
        if (lastRegisteredWebContentsId !== undefined) initiatedDesiredUrl = undefined;
        lastRegisteredWebContentsId = webContentsId;
        logger.info('Registering offscreen browser tab for CDP', {
          tabId: entry.tabId,
          workspaceId: entry.workspaceId,
          webContentsId,
        });
        hostingLogger.info('offscreen guest ready', {
          tabId: entry.tabId,
          workspaceId: entry.workspaceId,
          webContentsId,
        });
        window.electronAPI
          ?.invoke('browser:register-tab', {
            tabId: entry.tabId,
            webContentsId,
            workspaceId: entry.workspaceId,
          })
          .catch((err) => {
            logger.error('Failed to register offscreen browser tab for CDP', {
              tabId: entry.tabId,
              error: err,
            });
            // Allow a later attach/dom-ready from this guest to retry the
            // registration instead of leaving the tab unregistered until
            // the guest is recreated.
            if (lastRegisteredWebContentsId === webContentsId) {
              lastRegisteredWebContentsId = undefined;
            }
          });
      }
    } catch {
      logger.debug('Failed to get webContentsId for offscreen CDP registration', {
        tabId: entry.tabId,
      });
    }
  };

  const handleDidAttach = () => {
    registerGuest();
  };

  const handleDomReady = () => {
    domReady = true;
    registerGuest();
    // A desiredUrl update may have arrived before the guest was ready.
    syncDesiredUrl();
  };

  const handleDidFailLoad = (event: Event) => {
    const failure = event as Event & {
      isMainFrame?: boolean;
      errorCode?: number;
      errorDescription?: string;
      validatedURL?: string;
    };
    if (failure.isMainFrame === false) return;
    hostingLogger.info('offscreen guest load failed', {
      tabId: current.tabId,
      workspaceId: current.workspaceId,
      errorCode: failure.errorCode,
      errorDescription: failure.errorDescription,
      url: describeUrlForLog(failure.validatedURL ?? current.url),
    });
    registerGuest();
  };

  const handleDidNavigate = (event: Event) => {
    const url = (event as Event & { url?: string }).url;
    if (awaitingNavigation && url === 'about:blank') return;
    if (url) {
      awaitingNavigation = false;
      desiredUrl = url;
      appStore.dispatch(updateTabBrowserUrl(current.workspaceId, current.tabId, url));
    }
  };

  const handleDidNavigateInPage = (event: Event) => {
    // Unlike did-navigate, in-page events include iframes (intent#4767).
    if (!(event as Event & { isMainFrame: boolean }).isMainFrame) return;
    handleDidNavigate(event);
  };

  // The guest webContents is gone (e.g. the page called window.close()).
  // The main-process registry drops its own mapping on the webContents
  // `destroyed` hook (gated on webContentsId so a handed-off tab survives);
  // here we release the renderer-side handle so a recreated guest's
  // dom-ready registers again instead of being skipped by the id gate.
  // Reparenting also fires `destroyed` for the old guest, possibly after
  // the replacement is attached or ready; the event carries no guest id,
  // so probe the guest the element holds NOW (webview methods throw
  // synchronously when the cached guest id is unset or dead) and leave a
  // live replacement alone — resetting domReady on it would stall
  // syncDesiredUrl until its next navigation.
  // The URL is reduced to origin + path: OAuth close pages carry codes and
  // tokens in the query/fragment.
  const handleDestroyed = () => {
    try {
      webview.getURL?.();
      return;
    } catch {
      // The current guest is really gone.
    }
    logger.warn('Offscreen webview guest was destroyed', {
      tabId: current.tabId,
      url: describeUrlForLog(current.url),
    });
    domReady = false;
    initiatedDesiredUrl = undefined;
    lastRegisteredWebContentsId = undefined;
  };

  hostingLogger.info('offscreen guest created', {
    tabId: entry.tabId,
    workspaceId: entry.workspaceId,
    url: describeUrlForLog(entry.url),
  });
  // NOT { once: true }: reparenting the <webview> makes Electron destroy
  // and re-create the guest webContents, and the new guest fires dom-ready
  // again — registration (gated on webContentsId above) and muting must
  // follow the live guest (monorepo#3170). Same-guest navigations re-run
  // the handler harmlessly: the id gate skips registerTab and muting is
  // idempotent on the webContents.
  webview.addEventListener('did-attach', handleDidAttach);
  webview.addEventListener('dom-ready', handleDomReady);
  webview.addEventListener('did-fail-load', handleDidFailLoad);
  webview.addEventListener('did-navigate', handleDidNavigate);
  // Hash/history navigation does not fire did-navigate; the visible
  // EmbeddedBrowser syncs it too, so mirror it here.
  webview.addEventListener('did-navigate-in-page', handleDidNavigateInPage);
  webview.addEventListener('destroyed', handleDestroyed);
  recoverIfRequested();

  return {
    update(next: OffscreenWebviewEntry) {
      if (next.desiredUrl !== current.desiredUrl) {
        desiredUrl = next.desiredUrl;
        initiatedDesiredUrl = undefined;
      }
      current = next;
      recoverIfRequested();
      syncDesiredUrl();
    },
    destroy() {
      webview.removeEventListener('did-attach', handleDidAttach);
      webview.removeEventListener('dom-ready', handleDomReady);
      webview.removeEventListener('did-fail-load', handleDidFailLoad);
      webview.removeEventListener('did-navigate', handleDidNavigate);
      webview.removeEventListener('did-navigate-in-page', handleDidNavigateInPage);
      webview.removeEventListener('destroyed', handleDestroyed);
    },
  };
}
