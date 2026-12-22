<script lang="ts">
  /* eslint-disable max-lines */
  /**
   * EmbeddedBrowser - Main content component using Electron's webview tag
   *
   * Provides a full-featured embedded browser with:
   * - Navigation controls (back, forward, refresh)
   * - URL bar with current URL display
   * - Loading indicator
   * - Error handling
   */
  import { onMount, tick, untrack } from 'svelte';
  import { createLogger } from '$lib/utils/client-logger';
  import { isTextEntryTarget } from '$lib/utils/text-entry';
  import { Button } from '$lib/components/ui/button';
  import { notify } from '$lib/components/patterns/notify';
  import BrowserLoadErrorOverlay from './BrowserLoadErrorOverlay.svelte';
  import { formatBrowserLoadError, type BrowserScriptRecovery } from './browser-script-recovery';
  import type { BrowserTabViewport } from '$shared/ipc/workspace-command-payloads';
  import { BROWSER_PANEL_PARTITION, BROWSER_PROTOCOLS } from '../../../shared/constants';
  import { writeTextToClipboard } from '$lib/utils/clipboard';

  import {
    addRecentUrl,
    browserElementCaptured,
    clearBrowserTabZoomRequest,
    updateUrlMetadata,
  } from '$store/renderer/slices/browser/browser-slice';
  import type { BrowserElement } from '$store/renderer/slices/browser/browser-types';
  import { selectPendingBrowserZoom } from '$store/renderer/slices/browser/browser-selectors';
  import { selectMostRecentAgentTab } from '$store/renderer/slices/panel-layout/panel-layout-selectors';
  import { rebaseRequestedUrlForNavigation } from '$store/renderer/slices/panel-layout/browser-tab-rehydration';
  import {
    acquireBrowserTabMount,
    releaseBrowserTabMount,
  } from '$store/renderer/slices/tab-state/tab-state-slice';
  import {
    createEmbeddedBrowserNavigationSyncState,
    navigateEmbeddedBrowserWebview,
    reconcileEmbeddedBrowserLoadCompletion,
    reconcileEmbeddedBrowserUrlProp,
    recordEmbeddedBrowserNavigation,
  } from './embedded-browser-navigation-sync';
  import { reportTabBounds } from './tab-bounds-action';
  import {
    isValidBrowserUrl,
    normalizeBrowserAddressInput,
  } from './embedded-browser-url-validation';
  import Fa from 'svelte-fa';
  import { faArrowLeft, faArrowRight, faRefresh, faLock } from '@fortawesome/free-solid-svg-icons';
  import Input from '../ui/input/input.svelte';
  import { IntentMarkLoader } from '$lib/components/ui/indicators';
  import { store as appStore } from '$store/renderer/store';
  import { m } from '$shared/paraglide/messages.js';
  import { describeUrlForLog } from '$shared/utils/sanitize-credentials';
  import { matchesShortcut } from '$lib/utils/shortcut-bindings';
  import {
    getBrowserHistoryDirection,
    keyboardInterceptorScript,
    parseForwardedPanelShortcut,
  } from './browser-keyboard-interceptor';
  import { effectiveShortcutReadable } from '$lib/utils/effective-shortcuts';
  import { invoke } from '$lib/electron-bridge';
  import { resolveBrowserLinkUrl } from '$lib/utils/browser-url-resolution';
  import { isExplicitLoopbackAliasUrl } from '$shared/utils/link-helpers';
  import BrowserOverflowMenu from './BrowserOverflowMenu.svelte';
  import { isIntentOsRenderer } from '$lib/utils/intent-os-renderer';
  import { registerPageFullScreen } from './page-full-screen';
  import { browserPageFocused, registerBrowserPageCapture } from './browser-page-capture';
  import BrowserViewportMenu from './BrowserViewportMenu.svelte';
  import BrowserDeviceFrame from './BrowserDeviceFrame.svelte';
  import BrowserViewSlot from './BrowserViewSlot.svelte';
  import { browserPagesMode } from './main-owned-browser-page';
  import BrowserAnnotation from './BrowserAnnotation.svelte';
  import PencilSimpleIcon from 'phosphor-svelte/lib/PencilSimpleIcon';
  import BrowserElementPickerButton from './BrowserElementPickerButton.svelte';
  import BrowserStatusControl from './BrowserStatusControl.svelte';
  import { toWebviewCaptureRect } from './element-picker-coordinates';
  import { parseElementPickerMessage } from './element-picker-payload';
  import { elementPickerScript } from './element-picker-script';
  import type { EmbeddedBrowserWebview } from './embedded-browser-webview';
  import { observeToolbarCollapse, type ToolbarCollapseState } from './toolbar-collapse';

  const logger = createLogger('EmbeddedBrowser');
  const copyBrowserUrlShortcut$ = effectiveShortcutReadable('panel.copy-browser-url');

  // Use shared protocol constants — single source of truth in src/shared/constants.ts
  const ALLOWED_PROTOCOLS = BROWSER_PROTOCOLS.NAVIGATION_ALLOWED;

  interface Props {
    url: string;
    /** Pre-rewrite loopback URL for tunneled tabs, re-resolved on retry. */
    requestedUrl?: string;
    workspaceId: string;
    /** Unique tab ID for CDP registration */
    tabId?: string;
    /**
     * Fired when the webview commits a navigation. `requestedUrl` is the
     * pre-rewrite alias the user typed when `url` is its resolved tunnel
     * target, so the tab can be restored by re-resolving it; absent otherwise.
     */
    onNavigate?: (url: string, requestedUrl?: string) => void;
    onTitleChange?: (title: string) => void;
    onFaviconChange?: (faviconUrl: string) => void;
    onFocus?: () => void;
    /** If true, focus the URL bar on mount */
    focusUrlBarOnMount?: boolean;
    /** Whether this browser panel is the focused panel (for handling global shortcuts like Cmd+R) */
    isFocused?: boolean;
    /** Whether this tab is visible; inactive cached tabs remain mounted but muted. */
    isActive?: boolean;
    /** Agent owning this tab (monorepo#2857); absent for unowned (user) tabs. */
    ownerAgentId?: string;
    /** Persisted viewport mode for this tab; legacy tabs default to fit. */
    viewport?: BrowserTabViewport;
    onViewportChange?: (viewport: BrowserTabViewport) => void;
    /** Intent OS: show the page alone in a full-screen window (replaces Open in external browser). */
    onFullScreen?: () => void;
    /** Optional workspace script backing this tab, offered on load failures. */
    scriptRecovery?: BrowserScriptRecovery;
    /** Incremented when a restarted backing script becomes ready so the page retries. */
    reloadToken?: number;
    /** Updated target URL when a restarted backing script moved to a new port/origin. */
    reloadTargetUrl?: string;
  }

  let {
    url,
    requestedUrl,
    workspaceId: _workspaceId,
    tabId,
    onNavigate,
    onTitleChange,
    onFaviconChange,
    onFocus,
    focusUrlBarOnMount = false,
    isFocused = false,
    isActive = true,
    ownerAgentId,
    viewport = { mode: 'fit' },
    onViewportChange,
    onFullScreen,
    scriptRecovery,
    reloadToken = 0,
    reloadTargetUrl,
  }: Props = $props();
  // Intent OS has no external browser: its Open in external browser would only reopen the page here.
  const intentOs = isIntentOsRenderer();

  // Reactive readable for per-tab pending zoom requests dispatched by the
  // menu zoom sagas. The selector form (called at component init) returns a
  // Svelte readable that updates only when the selected slice value changes,
  // so the $effect below is not woken by unrelated dispatches.
  // svelte-ignore state_referenced_locally - selector readables must be created at component init; tabId/workspaceId are stable per panel
  const pendingZoom$ = tabId ? selectPendingBrowserZoom(_workspaceId, tabId) : null;

  // Log the URL prop on mount and changes
  $effect(() => {
    logger.info('EmbeddedBrowser URL prop', {
      url,
      isValid: isValidBrowserUrl(url),
      appOrigin: typeof window !== 'undefined' ? window.location.origin : 'N/A',
      workspaceId: _workspaceId,
    });
  });

  // Apply pending zoom requests targeting this tab. Redux is the single
  // source of truth: a queue of pending actions is drained in order and
  // then cleared. The effect re-runs when the selected value, webviewRef,
  // or webviewReady change, so requests that land before the webview is
  // attached are applied as soon as it is ready.
  $effect(() => {
    if (!pendingZoom$ || !tabId) return;
    const pending = $pendingZoom$;
    if (!pending || pending.length === 0) return;
    if (!webviewRef || !webviewReady) return;
    try {
      for (const action of pending) {
        const currentZoom = webviewRef.getZoomLevel?.() ?? 0;
        if (action === 'in') {
          webviewRef.setZoomLevel?.(currentZoom + 0.5);
        } else if (action === 'out') {
          webviewRef.setZoomLevel?.(currentZoom - 0.5);
        } else if (action === 'reset') {
          webviewRef.setZoomLevel?.(0);
        }
      }
    } catch {
      // WebView not yet attached to DOM
    }
    appStore.dispatch(clearBrowserTabZoomRequest(_workspaceId, tabId));
  });

  // Labs: main owns the page as a native view and this tab shows a
  // BrowserViewSlot instead of a <webview>. The mode is fixed for the run;
  // until main answers at app start it reads as unknown and tabs use
  // <webview>. A tab without a tabId keeps <webview>.
  const pagesMode$ = browserPagesMode;
  const mainOwned = $derived($pagesMode$ === 'main' && !!tabId);

  // Without tab windows (the Labs setting is off), the page fills the screen
  // itself; Escape gives it back.
  function enterPageFullScreen() {
    void webviewRef
      ?.executeJavaScript('document.documentElement.requestFullscreen()', true)
      .catch((error: unknown) => logger.warn('Page full screen failed', { error }));
  }
  const fullScreenAction = $derived(
    !intentOs ? undefined : (onFullScreen ?? (mainOwned ? undefined : enterPageFullScreen)),
  );
  $effect(() => {
    if (!tabId || !intentOs || onFullScreen || mainOwned) return;
    return registerPageFullScreen(tabId, enterPageFullScreen);
  });

  // Reference to the URL input for focusing while the identity is in edit mode.
  // The Input component exports focus, blur, select methods
  let urlInputRef: { focus: () => void; blur: () => void; select: () => void } | null =
    $state(null);
  let browserRootRef: HTMLDivElement | null = $state(null);

  // Electron webview types are unavailable in the renderer build.
  let webviewRef: EmbeddedBrowserWebview | null = $state(null);

  // Lease the actual DOM mount, not the workspace or selected tab. Retained
  // guests stay authoritative while inactive; tabs evicted by the panel cache
  // relinquish ownership so the offscreen host can serve them instead.
  $effect(() => {
    if (!webviewRef || !tabId) return;
    const mountedTabId = tabId;
    const leaseId = crypto.randomUUID();
    untrack(() => appStore.dispatch(acquireBrowserTabMount(mountedTabId, leaseId)));
    return () => {
      untrack(() => appStore.dispatch(releaseBrowserTabMount(mountedTabId, leaseId)));
    };
  });

  // displayUrl tracks the loaded URL and can differ from prop `url` after navigation.
  // Initialize from url prop so it's correct on first render (intentionally captures initial value)
  // svelte-ignore state_referenced_locally - intentional: we want initial value, effect syncs later changes
  let displayUrl = $state(url || '');
  let urlDraft = $state('');
  let isEditingUrl = $state(false);
  let pageTitle = $state('');
  let faviconUrl = $state('');
  let faviconLoadFailed = $state(false);
  let canGoBack = $state(false);
  let canGoForward = $state(false);
  let isLoading = $state(false);
  // svelte-ignore state_referenced_locally - intentional initial capture; navigation events keep this current
  let isSecure = $state(url?.startsWith('https://') ?? false);
  let errorMessage = $state('');
  const loadErrorDescriptionId = $props.id();
  let refreshButtonRef: HTMLButtonElement | null = $state(null);
  let webviewReady = $state(false);
  let consoleErrorCount = $state(0);
  let isPickingElement = $state(false);
  let toolbarCollapse = $state<ToolbarCollapseState>('full');

  function handleToolbarCollapse(state: ToolbarCollapseState): void {
    toolbarCollapse = state;
  }

  // Flag to hide webview during URL switch to force recreation
  let isRecreatingWebview = $state(false);

  // Bumped by every explicit navigation (address bar, toolbar, unmount) and by
  // every committed main-frame guest navigation (link clicks, SPA history) so an
  // async address-bar alias resolution that finishes after a newer navigation is
  // dropped instead of loading its stale target over the newer page.
  let navigationGeneration = 0;
  // Resolver error attached to the current navigation: did-fail-load keeps it
  // instead of replacing it with a generic connection error, and the next
  // navigation clears it.
  let navigationResolverError = '';
  // Pre-rewrite alias behind the current navigation and the tunnel URL it
  // resolved to; did-navigate reconciles the alias with the URL that actually
  // committed (an HTTP redirect may land elsewhere) and hands it to the parent
  // so the tab persists the alias (re-resolvable after a restart) rather than
  // the ephemeral forward.
  let navigationRequestedUrl = '';
  let navigationResolvedUrl = '';

  function beginNavigation(): number {
    navigationResolverError = '';
    navigationRequestedUrl = '';
    navigationResolvedUrl = '';
    return ++navigationGeneration;
  }

  // Set when the guest webContents was destroyed under a mounted <webview>
  // (e.g. the page called window.close()). The dead element is unmounted and
  // an error status is shown until the user explicitly navigates or reloads;
  // nothing reloads automatically so a self-closing page cannot loop.
  let isGuestDestroyed = $state(false);

  // Track the current URL that the webview should load.
  // Initialize from url prop if valid, otherwise use about:blank. The browser
  // loads exactly the URL it is given — programmatic entry points (script
  // URLs, terminal links) resolve loopback URLs BEFORE opening a tab, and
  // user-typed address-bar URLs load literally (intent-hq/monorepo#2404),
  // except an explicit daemon.localhost / client.localhost alias, which
  // handleFormSubmit resolves first (intent-hq/intent#5710).
  // svelte-ignore state_referenced_locally - intentional: we want initial value, effect syncs later changes
  let currentWebviewUrl = $state<string>(isValidBrowserUrl(url) ? url : 'about:blank');

  // Cached browser tabs stay mounted to preserve page state. Keep inactive
  // guests silent while Chromium applies its normal background throttling.
  $effect(() => {
    if (!webviewRef) return;
    try {
      webviewRef.setAudioMuted?.(!isActive);
    } catch {
      // WebView may have been detached between the reactive update and call.
    }
  });

  // Offer the shown page to the chat composer's screenshot menu. Only a page
  // on screen paints, so hidden tabs and error states are not offered.
  function composerCapturablePage(): EmbeddedBrowserWebview | null {
    const page = webviewRef;
    return tabId && webviewReady && page?.capturePage && isActive && !errorMessage ? page : null;
  }
  $effect(() => {
    const page = composerCapturablePage();
    if (!page || !tabId) return;
    return registerBrowserPageCapture({
      tabId,
      workspaceId: _workspaceId,
      capture: async () => {
        if (!page.capturePage) throw new Error('The page cannot be captured');
        return (await page.capturePage()).toDataURL();
      },
    });
  });
  $effect(() => {
    if (composerCapturablePage() && isFocused && tabId) browserPageFocused(tabId);
  });

  // Track the previous URL prop value to detect when it changes externally.
  // This is intentionally non-reactive: navigation event handlers update it as
  // bookkeeping before notifying the parent, and those writes must not wake the
  // prop-change effect or they can cause a redundant webview load/reload.
  // svelte-ignore state_referenced_locally - intentional initial capture (see comment above)
  const navigationSync = createEmbeddedBrowserNavigationSyncState(url);

  function getHostname(value: string): string {
    if (!value || value === 'about:blank') return '';
    try {
      return new URL(value).hostname;
    } catch {
      return '';
    }
  }

  const pageHostname = $derived(getHostname(displayUrl));
  const identityTitle = $derived(
    pageTitle ||
      pageHostname ||
      (displayUrl && displayUrl !== 'about:blank'
        ? displayUrl
        : m.browser_embedded_url_placeholder()),
  );

  function hasExternalTextFocus(): boolean {
    const active = document.activeElement;
    if (!active || !isTextEntryTarget(active)) return false;
    return !browserRootRef || !browserRootRef.contains(active);
  }

  async function focusUrlInput(options?: { onlyIfNoExternalTextFocus?: boolean }) {
    if (options?.onlyIfNoExternalTextFocus && hasExternalTextFocus()) return;
    urlDraft = displayUrl;
    isEditingUrl = true;
    await tick();
    requestAnimationFrame(() => {
      if (options?.onlyIfNoExternalTextFocus && hasExternalTextFocus()) {
        exitUrlEditMode();
        return;
      }
      urlInputRef?.focus();
      urlInputRef?.select();
    });
  }

  function exitUrlEditMode() {
    isEditingUrl = false;
    urlDraft = '';
  }

  function handleUrlInputKeydown(event: KeyboardEvent) {
    if (
      (event.metaKey || event.ctrlKey) &&
      !event.shiftKey &&
      !event.altKey &&
      event.key.toLowerCase() === 'l'
    ) {
      event.preventDefault();
      urlInputRef?.select();
      return;
    }
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    exitUrlEditMode();
  }

  // Check if we have a valid URL to display in the webview
  // Use currentWebviewUrl since that's what we actually load (can differ from url prop after user navigation)
  let isUrlValid = $derived(isValidBrowserUrl(currentWebviewUrl));

  // Track URL prop changes - when the url prop changes externally, navigate to it
  // This is for when the parent component changes the url prop (e.g., clicking a different URL in sidebar)
  // IMPORTANT: Only triggers when the PROP changes, not when user navigates internally
  $effect(() => {
    const decision = reconcileEmbeddedBrowserUrlProp(navigationSync, url, {
      // `|| !webviewRef` keeps prop-driven navigations alive when no webview
      // is mounted (about:blank / invalid current URL): loadUrl's no-webview
      // branch recreates the webview with the new URL.
      webviewReady: webviewReady || !webviewRef,
      isValidBrowserUrl,
    });

    if (decision.shouldLoad && decision.targetUrl) {
      // A main-owned page outlives this component and keeps its own URL. A
      // layout restore briefly gives registry-held tabs a blank URL, then the
      // saved one: neither may navigate or reload the live page.
      if (
        untrack(() => mainOwned) &&
        (decision.targetUrl === 'about:blank' ||
          decision.targetUrl === untrack(() => safeWebviewUrl()))
      ) {
        return;
      }
      displayUrl = decision.targetUrl;
      loadUrl(decision.targetUrl);
    }
  });

  // Store listener references for cleanup
  let webviewListeners: Array<{ event: string; handler: (e: any) => void }> = [];

  // The guest webContentsId last registered for CDP. dom-ready fires on
  // every top-level navigation AND when a reparented <webview> recreates
  // its guest (a panel drag does this, monorepo#3170); gating on the id
  // keeps registration once-per-guest — same-guest navigations skip, a new
  // guest re-registers (registerTab re-applies viewport emulation).
  let lastRegisteredWebContentsId: number | undefined;

  function injectKeyboardInterceptor() {
    // A main-owned page's app shortcuts come from main's before-input-event.
    if (!webviewRef || mainOwned) return;
    webviewRef
      .executeJavaScript(keyboardInterceptorScript)
      .then(() => {
        // Script injected successfully
      })
      .catch((err: Error) => {
        // Ignore errors during navigation - the page might be in the middle of loading
        logger.debug('Failed to inject keyboard interceptor', { error: err.message });
      });
  }

  // Set up webview listeners whenever webviewRef changes (including after {#key} recreates it)
  $effect(() => {
    const currentWebview = webviewRef;
    if (currentWebview) {
      // Ensure critical attributes are set on the webview DOM element.
      // Svelte may not reliably set attributes on custom elements like <webview>,
      // so we set them programmatically as a safety net.
      // - partition: isolates cookies/storage from the main app session
      // - allowpopups: enables popup windows (required for OAuth flows)
      // These MUST be set before the first navigation (Electron requirement for partition).
      if (!mainOwned && !currentWebview.getAttribute('partition')) {
        currentWebview.setAttribute('partition', BROWSER_PANEL_PARTITION);
        logger.debug('Set partition attribute on webview', { partition: BROWSER_PANEL_PARTITION });
      }
      if (!mainOwned && !currentWebview.hasAttribute('allowpopups')) {
        currentWebview.setAttribute('allowpopups', '');
        logger.debug('Set allowpopups attribute on webview');
      }

      setupWebviewListeners();
      // Wait for webview to be ready
      const handleDomReady = () => {
        webviewReady = true;
        logger.debug('Webview ready', { url: currentWebviewUrl });

        // Inject keyboard interceptor on initial load
        injectKeyboardInterceptor();

        // Register this webview for CDP access (browser:exec). Runs on
        // every dom-ready so a recreated guest re-registers, but skips
        // same-guest navigations to avoid stacking redundant registerTab
        // calls and destroyed-hooks in the main process.
        // Main registers a main-owned page itself when it creates it.
        if (tabId && !mainOwned) {
          try {
            const webContentsId = currentWebview.getWebContentsId();
            if (webContentsId !== lastRegisteredWebContentsId) {
              lastRegisteredWebContentsId = webContentsId;
              logger.info('Registering browser tab for CDP', { tabId, webContentsId });
              window.electronAPI
                ?.invoke('browser:register-tab', {
                  tabId,
                  webContentsId,
                  workspaceId: _workspaceId,
                })
                .catch((err) => {
                  logger.error('Failed to register browser tab for CDP', {
                    tabId,
                    webContentsId,
                    error: err,
                  });
                  // Allow a later dom-ready from this guest to retry the
                  // registration instead of leaving the tab unregistered
                  // until the guest is recreated.
                  if (lastRegisteredWebContentsId === webContentsId) {
                    lastRegisteredWebContentsId = undefined;
                  }
                });
            }
          } catch {
            // WebView may have been destroyed between dom-ready and callback execution
            logger.debug('Failed to get webContentsId for CDP registration', { tabId });
          }
        }
      };
      // NOT { once: true }: reparenting the <webview> (panel drag) makes
      // Electron destroy and re-create the guest webContents, and the new
      // guest fires dom-ready again — registration must follow the live
      // guest or the tab loses CDP access and viewport emulation
      // (monorepo#3170).
      currentWebview.addEventListener('dom-ready', handleDomReady);
      webviewListeners.push({ event: 'dom-ready', handler: handleDomReady });

      // Re-inject keyboard interceptor after every navigation (page changes clear the injected script)
      const handleDidFinishLoad = () => {
        injectKeyboardInterceptor();
      };
      currentWebview.addEventListener('did-finish-load', handleDidFinishLoad);
      webviewListeners.push({ event: 'did-finish-load', handler: handleDidFinishLoad });

      return () => {
        cleanupWebviewListeners(currentWebview);
      };
    }
  });

  // Track the latest isFocused value for use in event handlers
  // (closures capture the initial value, so we need a mutable reference)
  // Using a plain object so the closure can read the current value
  const focusRef = { current: false };
  $effect(() => {
    focusRef.current = isFocused;
    logger.debug('isFocused changed', { isFocused, url });
  });

  onMount(() => {
    if (focusUrlBarOnMount) void focusUrlInput({ onlyIfNoExternalTextFocus: true });

    // Keyboard shortcuts - use capture phase to intercept before panel shortcuts
    const handleKeydown = (e: KeyboardEvent) => {
      if (annotation) return;
      // Don't intercept shortcuts when typing in an input field
      const isInInput = isTextEntryTarget(e.target);

      const isMod = e.metaKey || e.ctrlKey;
      const isMac = /Mac|iPhone|iPad|iPod/.test(navigator.userAgent);

      // Escape cancels element picking when focus is in the app chrome.
      if (isPickingElement && e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cancelElementPicker();
        return;
      }

      // Cmd+L / Ctrl+L - edit the current address when this panel is focused.
      if (
        focusRef.current &&
        !isInInput &&
        isMod &&
        !e.shiftKey &&
        !e.altKey &&
        e.key.toLowerCase() === 'l'
      ) {
        e.preventDefault();
        e.stopPropagation();
        void focusUrlInput();
        return;
      }

      // Cmd+Shift+C / Ctrl+Shift+C - Copy current browser URL when this panel is focused.
      if (focusRef.current && !isInInput && matchesShortcut(e, $copyBrowserUrlShortcut$, isMac)) {
        e.preventDefault();
        e.stopPropagation();
        void copyCurrentUrl();
        return;
      }

      // Plain Alt+Arrow back/forward works regardless of focus. Mod+Alt+Arrow is column focus
      // and must never navigate a browser panel.
      const browserHistoryDirection = getBrowserHistoryDirection(e);
      if (browserHistoryDirection === 'back' && !isInInput) {
        if (webviewReady && webviewRef) {
          e.preventDefault();
          goBack();
        }
      } else if (browserHistoryDirection === 'forward' && !isInInput) {
        if (webviewReady && webviewRef) {
          e.preventDefault();
          goForward();
        }
      }

      // Cmd+R / Ctrl+R / F5 - Refresh browser when this panel is focused
      // Otherwise let default behavior (app reload) happen
      if (e.key === 'F5' || (isMod && e.key === 'r')) {
        if (focusRef.current) {
          e.preventDefault();
          e.stopPropagation();
          refresh();
        }
      }
    };

    // Use capture phase to intercept shortcuts before other handlers
    window.addEventListener('keydown', handleKeydown, true);

    return () => {
      window.removeEventListener('keydown', handleKeydown, true);
      // Invalidate any in-flight address-bar alias resolution
      beginNavigation();
      // Clean up webview listeners
      cleanupWebviewListeners();
      // NOTE: We intentionally do NOT unregister the tab from CDP here.
      // The component may unmount when its panel cache entry expires, but the
      // backend filters destroyed webContents from tab discovery.
      // The backend's listTabs() filters out destroyed webContents,
      // so stale entries are automatically cleaned up.
    };
  });

  function cleanupWebviewListeners(target: typeof webviewRef = webviewRef) {
    if (target) {
      for (const { event, handler } of webviewListeners) {
        try {
          target.removeEventListener?.(event, handler);
        } catch {
          // Ignore errors during cleanup - webview may already be destroyed
        }
      }
    }
    webviewListeners = [];
  }

  function addWebviewListener(event: string, handler: (e: any) => void) {
    if (!webviewRef) return;
    webviewRef.addEventListener(event, handler);
    webviewListeners.push({ event, handler });
  }

  // Synchronous probe of the guest the element holds RIGHT NOW.
  // getWebContentsId() only reads the cached guestInstanceId and throws
  // while it is unset (WebViewImpl.reset() ran on disconnect): 'none'.
  // getURL() additionally round-trips through invokeSync and throws when
  // the main process no longer knows that guest: 'dead'. A result, even an
  // empty string, means a 'live' guest.
  function probeGuest(target: EmbeddedBrowserWebview): 'none' | 'live' | 'dead' {
    try {
      target.getWebContentsId();
    } catch {
      return 'none';
    }
    try {
      target.getURL?.();
      return 'live';
    } catch {
      return 'dead';
    }
  }

  function setupWebviewListeners() {
    if (!webviewRef) return;

    // Loading events
    addWebviewListener('did-start-loading', () => {
      isLoading = true;
      isPickingElement = false;
    });

    addWebviewListener('did-stop-loading', () => {
      isLoading = false;
      webviewReady = true;
      syncCompletedWebviewNavigation(displayUrl);
      updateNavigationState();
    });

    // The guest webContents is gone (window.close(), guest crash cleanup).
    // Every later webview method call would throw, so drop the element and
    // surface a recoverable error state instead of a dead blank frame.
    //
    // Reparenting (panel drag) also destroys the guest, and that `destroyed`
    // DOES reach this element (Electron 44, lib/renderer/web-view/*):
    // disconnectedCallback deregisters the IPC channel, detaches the guest
    // and reset() clears guestInstanceId; connectedCallback re-registers the
    // SAME viewInstanceId channel and creates a new guest. The old guest's
    // `destroyed` is forwarded by lib/browser/guest-view-manager
    // sendToEmbedder to that channel in a later IPC task, i.e. after the
    // element is connected again — with no ordering guarantee relative to
    // the new guest's attach or dom-ready. The event carries no guest id,
    // so instead of comparing ids we probe the guest the element holds NOW:
    // none yet (replacement still being created) or a live one (attached or
    // already ready) means this `destroyed` is stale. A self-closed guest
    // never runs reset(), so its element keeps the dead id — the only case
    // that is a page close.
    addWebviewListener('destroyed', () => {
      const target = webviewRef;
      const guest = target ? probeGuest(target) : 'none';
      if (!target?.isConnected || guest !== 'dead') {
        logger.debug('Ignoring destroyed event for a replaced guest', { tabId, guest });
        return;
      }
      // Origin + path only: OAuth close pages carry codes/tokens in the URL.
      logger.warn('Webview guest was destroyed', {
        tabId,
        url: describeUrlForLog(currentWebviewUrl),
      });
      cleanupWebviewListeners();
      webviewReady = false;
      isLoading = false;
      isPickingElement = false;
      canGoBack = false;
      canGoForward = false;
      lastRegisteredWebContentsId = undefined;
      errorMessage = m.browser_embedded_pageClosed_error();
      isGuestDestroyed = true;
    });

    // Navigation events - the webview reports the URL it actually loaded,
    // which is exactly what the address bar shows.
    addWebviewListener('did-navigate', (e: any) => {
      consoleErrorCount = 0;
      currentWebviewUrl = e.url;
      displayUrl = e.url;
      pageTitle = '';
      faviconUrl = '';
      faviconLoadFailed = false;
      isSecure = e.url?.startsWith('https://');
      errorMessage = '';
      // The alias survives only a commit on the resolved origin (path/query/hash
      // rebased onto the committed ones); a redirect off that origin drops it.
      const requestedUrl = rebaseRequestedUrlForNavigation(
        navigationResolvedUrl || undefined,
        e.url,
        navigationRequestedUrl || undefined,
      );
      // A committed main-frame navigation supersedes any pending alias resolution.
      beginNavigation();
      // Update previousUrlProp to prevent the prop-change effect from re-triggering a load
      // when the parent updates its state in response to onNavigate
      recordEmbeddedBrowserNavigation(navigationSync, e.url);
      if (requestedUrl) {
        onNavigate?.(e.url, requestedUrl);
      } else {
        onNavigate?.(e.url);
      }
      updateNavigationState();
    });

    addWebviewListener('did-navigate-in-page', (e: { url: string; isMainFrame: boolean }) => {
      // Iframe history changes must not replace the tab URL or webview src (intent#4767).
      if (!e.isMainFrame) return;
      errorMessage = '';
      currentWebviewUrl = e.url;
      displayUrl = e.url;
      isSecure = e.url?.startsWith('https://');
      beginNavigation();
      // Update previousUrlProp to prevent the prop-change effect from re-triggering a load
      recordEmbeddedBrowserNavigation(navigationSync, e.url);
      // Also call onNavigate for in-page navigation (e.g., clicking links that don't reload)
      onNavigate?.(e.url);
      updateNavigationState();
    });

    // Title and favicon
    addWebviewListener('page-title-updated', (e: any) => {
      pageTitle = e.title ?? '';
      appStore.dispatch(updateUrlMetadata(_workspaceId, displayUrl, e.title, undefined));
      onTitleChange?.(e.title);
    });

    addWebviewListener('page-favicon-updated', (e: any) => {
      if (e.favicons?.length > 0) {
        faviconUrl = e.favicons[0];
        faviconLoadFailed = false;
        appStore.dispatch(updateUrlMetadata(_workspaceId, displayUrl, undefined, e.favicons[0]));
        onFaviconChange?.(e.favicons[0]);
      }
    });

    // Error handling
    addWebviewListener('did-fail-load', (e: any) => {
      if (e.isMainFrame === false) return;
      if (e.errorCode !== -3) {
        // Ignore aborted loads (error code -3)
        // Provide friendlier error messages for common scenarios
        const failedUrl = e.validatedURL || currentWebviewUrl;
        const isLocalhost = failedUrl?.includes('localhost') || failedUrl?.includes('127.0.0.1');

        if (navigationResolverError) {
          // The alias resolver already explained why this navigation cannot
          // work; keep that message over the webview's generic failure.
          errorMessage = navigationResolverError;
          logger.warn('Webview failed to load after a resolver error', {
            url: failedUrl,
            errorCode: e.errorCode,
            errorDescription: e.errorDescription,
          });
        } else {
          errorMessage = formatBrowserLoadError(
            e.errorCode,
            e.errorDescription,
            requestedUrl || failedUrl,
          );
          if (e.errorCode === -102 && isLocalhost) {
            logger.warn('Localhost connection refused', {
              url: failedUrl,
              errorCode: e.errorCode,
            });
          } else {
            logger.error('Webview failed to load', {
              errorCode: e.errorCode,
              errorDescription: e.errorDescription,
            });
          }
        }
      }
      isLoading = false;
    });

    // Focus event - notify parent when an active webview gains focus
    // (skip inactive cached tabs and guarded programmatic CDP input).
    addWebviewListener('focus', () => {
      if (!isActive) return;
      if (
        (window as unknown as { __intentSuppressWebviewFocusCount?: number })
          .__intentSuppressWebviewFocusCount
      ) {
        return;
      }
      onFocus?.();
    });

    // Listen for console messages from the webview to intercept keyboard shortcuts
    // The keyboard interceptor script injected on dom-ready logs special messages
    // when keyboard shortcuts are pressed inside the webview
    addWebviewListener('console-message', (e: any) => {
      if (e.level === 3) consoleErrorCount += 1;
      const message = e.message;
      if (message === '__INTENT_CLOSE_TAB__') {
        // Cmd+W was pressed - dispatch synthetic event for the panel system to handle
        const syntheticEvent = new KeyboardEvent('keydown', {
          key: 'w',
          code: 'KeyW',
          metaKey: true,
          ctrlKey: false,
          bubbles: true,
          cancelable: true,
        });
        window.dispatchEvent(syntheticEvent);
      } else if (message === '__INTENT_REFRESH__') {
        // Cmd+R/F5 was pressed inside webview - refresh the browser
        refresh();
      } else if (message === '__INTENT_FOCUS_URL__') {
        void focusUrlInput();
      } else if (message.startsWith('__INTENT_PANEL_BRACKET__:')) {
        const forwarded = parseForwardedPanelShortcut(message);
        if (!forwarded) return;
        window.dispatchEvent(
          new KeyboardEvent('keydown', { ...forwarded, bubbles: true, cancelable: true }),
        );
      } else if (message === '__INTENT_COPY_URL__') {
        // Cmd+Shift+C / Ctrl+Shift+C was pressed - copy current browser URL
        void copyCurrentUrl();
      } else if (message === '__INTENT_DEVTOOLS__') {
        // Cmd+Option+I / Ctrl+Shift+I was pressed - toggle devtools
        toggleDevTools();
      } else {
        const pickerMessage = parseElementPickerMessage(message);
        if (pickerMessage && !isPickingElement) {
          logger.debug('Ignored element picker message while picker was inactive');
          return;
        }
        if (pickerMessage?.type === 'cancelled') isPickingElement = false;
        if (pickerMessage?.type === 'malformed') {
          isPickingElement = false;
          logger.warn('Ignored malformed element picker payload', { issues: pickerMessage.issues });
        }
        if (pickerMessage?.type === 'picked') {
          isPickingElement = false;
          void capturePickedElement(pickerMessage.element);
        }
      }
    });
  }

  function updateNavigationState() {
    if (webviewRef && webviewReady) {
      try {
        canGoBack = webviewRef.canGoBack?.() ?? false;
        canGoForward = webviewRef.canGoForward?.() ?? false;
      } catch {
        canGoBack = false;
        canGoForward = false;
      }
    }
  }

  function safeWebviewUrl(): string | undefined {
    try {
      return webviewRef?.getURL?.();
    } catch {
      // Guest already destroyed
      return undefined;
    }
  }

  function syncCompletedWebviewNavigation(requestedUrl: string) {
    const completedUrl = reconcileEmbeddedBrowserLoadCompletion(
      navigationSync,
      requestedUrl,
      safeWebviewUrl(),
    );
    if (!completedUrl) return;
    displayUrl = completedUrl;
    isSecure = completedUrl.startsWith('https://');
    onNavigate?.(completedUrl);
  }

  async function loadUrl(targetUrl: string) {
    if (!targetUrl) return;
    beginNavigation();

    if (!isValidBrowserUrl(targetUrl)) {
      // Provide specific error messages for different failure cases
      try {
        const parsed = new URL(targetUrl);
        if (!ALLOWED_PROTOCOLS.includes(parsed.protocol)) {
          errorMessage = m.browser_embedded_protocolNotAllowed_error({
            protocol: parsed.protocol,
            protocols: ALLOWED_PROTOCOLS.join(', '),
          });
          logger.warn('Blocked disallowed protocol in webview', {
            url: targetUrl,
            protocol: parsed.protocol,
          });
        } else {
          errorMessage = m.browser_embedded_selfLoad_error();
          logger.warn('Prevented loading app URL in webview', { url: targetUrl });
        }
      } catch {
        errorMessage = m.browser_embedded_invalidUrlFormat_error();
        logger.warn('Invalid URL format', { url: targetUrl });
      }
      return;
    }

    try {
      new URL(targetUrl); // Validate URL format
      errorMessage = '';
      logger.info('loadUrl: validated URL', {
        url: targetUrl,
        webviewRef: !!webviewRef,
        webviewReady,
      });

      // An attached webview must navigate through loadURL so Electron emits
      // did-navigate and the owning panel can persist the new URL. dom-ready
      // can fire before our listener is installed, so webviewReady is not a
      // reliable gate for choosing this path.
      if (webviewRef) {
        // Navigate within the existing webview to preserve navigation history
        logger.info('loadUrl: calling webviewRef.loadURL', { targetUrl });
        const currentWebview = webviewRef;
        void navigateEmbeddedBrowserWebview(currentWebview, targetUrl)
          .then(() => {
            syncCompletedWebviewNavigation(targetUrl);
            updateNavigationState();
          })
          .catch((error) => {
            logger.warn('Webview navigation failed', { targetUrl, error });
          });
      } else {
        // Initial load or webview not ready - recreate the webview
        // This is needed for the first URL or when recovering from errors
        logger.info('loadUrl: recreating webview', { targetUrl });
        isRecreatingWebview = true;
        await tick(); // Wait for webview to be removed from DOM
        currentWebviewUrl = targetUrl;
        isGuestDestroyed = false;
        isRecreatingWebview = false;
        webviewReady = false;
      }
    } catch (error) {
      errorMessage = m.browser_embedded_invalidUrl_error();
      logger.error('Invalid URL', { url: targetUrl, error });
    }
  }

  function goBack() {
    if (!webviewReady || !webviewRef) return;
    try {
      if (webviewRef.canGoBack?.()) {
        beginNavigation();
        webviewRef.goBack();
      }
    } catch {
      // WebView not yet attached to DOM
    }
  }

  function goForward() {
    if (!webviewReady || !webviewRef) return;
    try {
      if (webviewRef.canGoForward?.()) {
        beginNavigation();
        webviewRef.goForward();
      }
    } catch {
      // WebView not yet attached to DOM
    }
  }

  function refresh(options?: { preserveFocus?: boolean }) {
    // A destroyed guest has no element to reload; mount a fresh one instead.
    if (isGuestDestroyed) {
      const targetUrl = currentWebviewUrl !== 'about:blank' ? currentWebviewUrl : displayUrl;
      if (targetUrl) void loadUrl(targetUrl);
      return;
    }
    // Only reload if webview is ready (dom-ready has fired)
    // Otherwise we get: "The WebView must be attached to the DOM and the dom-ready event emitted before this method can be called"
    if (!webviewReady || !webviewRef) return;
    try {
      beginNavigation();
      webviewRef.reload?.();
      if (!errorMessage && !options?.preserveFocus) webviewRef.focus?.();
    } catch {
      // WebView not yet attached to DOM
    }
  }

  let lastReloadToken = untrack(() => reloadToken);
  $effect(() => {
    if (reloadToken === lastReloadToken) return;
    lastReloadToken = reloadToken;
    const targetUrl = untrack(() => reloadTargetUrl);
    if (untrack(() => errorMessage)) retryLoadError(targetUrl, { preserveFocus: true });
  });

  function retryLoadError(overrideTargetUrl?: string, options?: { preserveFocus?: boolean }) {
    if (!options?.preserveFocus) refreshButtonRef?.focus();
    const targetRequested = overrideTargetUrl ?? requestedUrl;
    if (targetRequested && isValidBrowserUrl(targetRequested)) {
      void loadResolvedAliasUrl(targetRequested, {
        persistTarget: Boolean(overrideTargetUrl && overrideTargetUrl !== requestedUrl),
      });
      return;
    }
    if (webviewReady || isGuestDestroyed) {
      refresh(options);
      return;
    }
    const targetUrl = safeWebviewUrl() || displayUrl || currentWebviewUrl;
    if (isValidBrowserUrl(targetUrl)) void loadUrl(targetUrl);
    else if (!options?.preserveFocus) void focusUrlInput();
  }

  function currentLoadedUrl(): string {
    const loadedUrl = safeWebviewUrl();
    if (loadedUrl && loadedUrl !== 'about:blank') return loadedUrl;
    return currentWebviewUrl !== 'about:blank' ? currentWebviewUrl : '';
  }

  async function copyCurrentUrl() {
    const urlToCopy = currentLoadedUrl();
    if (!urlToCopy) {
      notify.error(m.browser_embedded_noUrlToCopy_error());
      return;
    }
    try {
      await writeTextToClipboard(urlToCopy);
      notify.success(m.browser_embedded_urlCopied_label());
    } catch (error) {
      logger.error('Failed to copy browser URL', error, { url: urlToCopy });
      notify.error(m.browser_embedded_copyFailed_error());
    }
  }

  async function openInExternalBrowser() {
    const targetUrl = currentLoadedUrl();
    if (!targetUrl) {
      notify.error(m.browser_embedded_noUrlToOpen_error());
      return;
    }
    try {
      await invoke('shell:openExternal', { url: targetUrl });
    } catch (error) {
      logger.error('Failed to open browser URL externally', error, { url: targetUrl });
      notify.error(m.browser_embedded_openExternalFailed_error());
    }
  }

  function parseCapturedImage(dataUrl: string): { data: string; mimeType: string } {
    const prefix = 'data:';
    const marker = ';base64,';
    const markerIndex = dataUrl.indexOf(marker, prefix.length);
    const mimeType = dataUrl.slice(prefix.length, markerIndex);
    const data = dataUrl.slice(markerIndex + marker.length);
    if (!dataUrl.startsWith(prefix) || markerIndex < 0 || !mimeType.startsWith('image/') || !data) {
      throw new Error('Captured image did not produce a valid base64 data URL');
    }
    return { data, mimeType };
  }

  function captureContext(page: EmbeddedBrowserWebview, pageUrl = currentLoadedUrl()) {
    return {
      pageUrl,
      title: pageTitle || getHostname(pageUrl) || pageUrl,
      viewport:
        viewport.mode === 'fit'
          ? { width: page.clientWidth, height: page.clientHeight }
          : { width: viewport.width, height: viewport.height },
    };
  }

  function dispatchBrowserCapture(
    image: { data: string; mimeType: string },
    element?: BrowserElement,
    context?: ReturnType<typeof captureContext>,
  ) {
    if (!tabId || !webviewRef) return false;
    const targetAgentId =
      selectMostRecentAgentTab.select(appStore.state, _workspaceId)?.agentId ?? ownerAgentId;
    if (!targetAgentId) {
      notify.error(m.browser_embedded_noTargetAgent_error());
      return false;
    }
    appStore.dispatch(
      browserElementCaptured(_workspaceId, {
        tabId,
        ownerAgentId,
        targetAgentId,
        ...(context ?? captureContext(webviewRef, element?.pageUrl || currentLoadedUrl())),
        image,
        ...(element ? { element } : {}),
      }),
    );
    return true;
  }

  let annotation = $state(false);
  $effect(() => {
    if (
      !webviewRef ||
      mainOwned ||
      errorMessage ||
      isGuestDestroyed ||
      isRecreatingWebview ||
      !isUrlValid
    )
      annotation = false;
  });
  let annotationBar = $state<HTMLDivElement>();
  async function captureAnnotation() {
    const page = composerCapturablePage();
    if (!page?.capturePage) throw new Error('Browser page unavailable');
    const context = captureContext(page);
    const image = new Image();
    image.src = (await page.capturePage()).toDataURL();
    await image.decode();
    if (composerCapturablePage() !== page || currentLoadedUrl() !== context.pageUrl)
      throw new Error('Browser page changed during capture');
    return {
      image,
      send: (result: { data: string; mimeType: string }) => {
        if (annotation && dispatchBrowserCapture(result, undefined, context)) annotation = false;
      },
    };
  }

  async function captureScreenshot() {
    if (!webviewRef?.capturePage || !webviewReady || !tabId) return;
    try {
      const image = await webviewRef.capturePage();
      dispatchBrowserCapture(parseCapturedImage(image.toDataURL()));
    } catch (error) {
      logger.error('Failed to capture browser screenshot', error);
      notify.error(m.browser_embedded_screenshotFailed_error());
    }
  }

  async function capturePickedElement(element: BrowserElement) {
    if (!webviewRef?.capturePage || !webviewReady || !tabId) return;
    const clientSize = { width: webviewRef.clientWidth, height: webviewRef.clientHeight };
    const effectiveEmulatedSize =
      viewport.mode === 'fit' ? clientSize : { width: viewport.width, height: viewport.height };
    const captureRect = toWebviewCaptureRect(element.rect, clientSize, effectiveEmulatedSize);
    if (captureRect.width <= 0 || captureRect.height <= 0) {
      logger.warn('Ignored offscreen element picker rectangle', { rect: element.rect });
      return;
    }
    try {
      const image = await webviewRef.capturePage(captureRect);
      dispatchBrowserCapture(parseCapturedImage(image.toDataURL()), element);
    } catch (error) {
      logger.error('Failed to capture selected browser element', error);
      notify.error(m.browser_embedded_screenshotFailed_error());
    }
  }

  async function toggleElementPicker() {
    if (isPickingElement) {
      cancelElementPicker();
      return;
    }
    if (!webviewRef || !webviewReady || !tabId) return;
    try {
      await webviewRef.executeJavaScript(elementPickerScript);
      isPickingElement = true;
      webviewRef.focus?.();
    } catch (error) {
      logger.debug('Failed to inject element picker', { error });
      isPickingElement = false;
    }
  }

  function cancelElementPicker() {
    isPickingElement = false;
    void webviewRef
      ?.executeJavaScript(
        "typeof window.__intentElementPickerCleanup === 'function' && window.__intentElementPickerCleanup()",
      )
      .catch((error: unknown) => logger.debug('Failed to clean up element picker', { error }));
  }

  async function openDevToolsPanel(panel: 'console' | 'sources' | 'elements') {
    if (!webviewRef || !webviewReady) return;
    if (!tabId) {
      webviewRef.openDevTools?.();
      return;
    }
    try {
      await window.electronAPI?.invoke('browser:open-devtools-panel', { tabId, panel });
    } catch (error) {
      logger.warn('Failed to select DevTools panel; opening plain DevTools', { panel, error });
      webviewRef.openDevTools?.();
    }
  }

  function reloadWithoutCache() {
    if (!webviewRef || !webviewReady) return;
    try {
      beginNavigation();
      webviewRef.reloadIgnoringCache?.();
      webviewRef.focus?.();
    } catch {
      // WebView not yet attached to DOM
    }
  }

  function toggleDevTools() {
    if (!webviewRef || !webviewReady) return;
    if (webviewRef.toggleDevTools) {
      webviewRef.toggleDevTools();
      return;
    }
    try {
      if (webviewRef.isDevToolsOpened?.()) {
        webviewRef.closeDevTools?.();
      } else {
        webviewRef.openDevTools?.();
      }
    } catch {
      // WebView not yet attached to DOM
    }
  }

  function handleFormSubmit(e: Event) {
    e.preventDefault();
    logger.info('Form submitted', {
      urlDraft,
      currentWebviewUrl,
      previousUrlProp: navigationSync.previousUrlProp,
      webviewReady,
      webviewRef: !!webviewRef,
    });

    if (urlDraft) {
      // loadUrl() will reject disallowed protocols with a clear error message.
      const urlToLoad = normalizeBrowserAddressInput(urlDraft);
      if (urlToLoad === null) {
        errorMessage = m.browser_embedded_invalidUrlFormat_error();
        logger.warn('Invalid URL format', { url: urlDraft });
        exitUrlEditMode();
        return;
      }
      logger.info('Loading URL from form', { urlToLoad });
      if (isExplicitLoopbackAliasUrl(urlToLoad)) {
        void loadResolvedAliasUrl(urlToLoad);
      } else {
        loadUrl(urlToLoad);
      }
      appStore.dispatch(
        addRecentUrl(_workspaceId, urlToLoad, undefined, undefined, new Date().toISOString()),
      );
      // Blur the input to indicate the action was taken
      exitUrlEditMode();
    }
  }

  /**
   * An explicit `daemon.localhost` / `client.localhost` alias typed into the
   * address bar is unambiguous, so it resolves (rewrite → probe → tunnel)
   * like `browser.exec` navigate does (intent-hq/intent#5710). Bare loopback
   * URLs never take this path (intent-hq/monorepo#2404). On a resolver error
   * the rewritten URL still loads so the webview's own error page shows,
   * and the resolver message survives the resulting did-fail-load. A result
   * that arrives after a newer navigation (or unmount) is dropped. The typed
   * alias rides along as the committed navigation's requested URL (reconciled
   * with the committed URL in did-navigate) so the tab persists it instead of
   * the ephemeral tunnel forward.
   */
  async function loadResolvedAliasUrl(
    targetRequestedUrl: string,
    options: { persistTarget?: boolean } = {},
  ) {
    const generation = beginNavigation();
    const resolved = await resolveBrowserLinkUrl(
      targetRequestedUrl,
      invoke,
      _workspaceId || undefined,
    );
    if (generation !== navigationGeneration) {
      logger.info('Dropping superseded address-bar alias resolution', {
        requestedUrl: targetRequestedUrl,
        url: resolved.url,
      });
      return;
    }
    logger.info('Resolved address-bar loopback alias', {
      requestedUrl: targetRequestedUrl,
      url: resolved.url,
      rewritten: resolved.rewritten,
      tunneled: resolved.tunneled,
      reason: resolved.reason,
      error: resolved.error,
    });
    if (options.persistTarget && isValidBrowserUrl(resolved.url)) {
      displayUrl = resolved.url;
      isSecure = resolved.url.startsWith('https://');
      recordEmbeddedBrowserNavigation(navigationSync, resolved.url);
      if (resolved.rewritten) {
        onNavigate?.(resolved.url, targetRequestedUrl);
      } else {
        onNavigate?.(resolved.url);
      }
    }
    await loadUrl(resolved.url);
    if (resolved.rewritten) {
      navigationRequestedUrl = targetRequestedUrl;
      navigationResolvedUrl = resolved.url;
    }
    if (resolved.error && resolved.rewritten) {
      navigationResolverError = resolved.notShared
        ? m.browser_linkOpen_notShared_error()
        : resolved.forbidden
          ? m.browser_linkOpen_ownerOnlyForward_error()
          : m.browser_embedded_resolveFailed_error();
      errorMessage = navigationResolverError;
    }
  }
</script>

{#snippet browserPage()}
  {#if mainOwned && tabId}
    <BrowserViewSlot
      bind:webview={webviewRef}
      {tabId}
      workspaceId={_workspaceId}
      url={untrack(() => currentWebviewUrl)}
      pinned={!!ownerAgentId}
      visible={isActive && !errorMessage}
    />
  {:else}
    {@render browserWebview()}
  {/if}
{/snippet}

{#snippet browserWebview()}
  <!--
    Workaround for Electron bug #43314: Hide webview during URL switch.
    When isRecreatingWebview is true, the webview is removed from DOM.
    When it becomes false, a fresh webview is created with the new URL.
    Read src only when mounting: reflecting did-navigate/in-page back into
    Electron's src attribute issues a second navigation and reloads SPA pages.
    Electron maintains its own live src attribute for guest recreation on reparenting.
    Explicit navigation uses loadURL; a newly mounted guest reads the latest URL.
  -->
  <webview
    bind:this={webviewRef}
    class="w-full h-full border-none"
    inert={!!errorMessage || annotation}
    src={untrack(() => currentWebviewUrl)}
    partition={BROWSER_PANEL_PARTITION}
    allowpopups
    use:reportTabBounds={tabId}
  ></webview>
{/snippet}

<div bind:this={browserRootRef} class="relative flex flex-col h-full bg-background">
  <div bind:this={annotationBar} class="absolute inset-x-0 top-0 z-20"></div>
  <!-- Browser Toolbar -->
  <div
    class="browser-toolbar flex h-12 shrink-0 items-center gap-1 border-b border-border bg-muted/30 px-2"
    data-browser-toolbar
    inert={!!annotation}
    use:observeToolbarCollapse={handleToolbarCollapse}
  >
    <!-- Navigation controls -->
    <div class="flex gap-0.5">
      <div class="browser-toolbar-history flex gap-0.5">
        <Button
          variant="ghost-light"
          size="icon-xs"
          onclick={goBack}
          disabled={!canGoBack}
          tooltip={m.browser_embedded_goBack_tooltip()}
          tooltipShortcut="alt+←"
          tooltipSide="bottom"
          aria-label={m.browser_embedded_goBack_ariaLabel()}
        >
          <Fa icon={faArrowLeft} size="xs" />
        </Button>
        <Button
          variant="ghost-light"
          size="icon-xs"
          onclick={goForward}
          disabled={!canGoForward}
          tooltip={m.browser_embedded_goForward_tooltip()}
          tooltipShortcut="alt+→"
          tooltipSide="bottom"
          aria-label={m.browser_embedded_goForward_ariaLabel()}
        >
          <Fa icon={faArrowRight} size="xs" />
        </Button>
      </div>
      <Button
        variant="ghost-light"
        size="icon-xs"
        onclick={() => refresh()}
        bind:ref={refreshButtonRef}
        disabled={isLoading}
        tooltip={m.browser_embedded_refresh_tooltip()}
        tooltipShortcut="mod+r"
        tooltipSide="bottom"
        aria-label={m.browser_embedded_refresh_ariaLabel()}
      >
        {#if isLoading}
          <IntentMarkLoader size={12} />
        {:else}
          <Fa icon={faRefresh} size="xs" />
        {/if}
      </Button>
      {#if errorMessage && !isGuestDestroyed}
        <BrowserStatusControl
          label={m.browser_status_error_label()}
          description={errorMessage}
          tone="error"
          actionLabel={m.chat_shared_retry_label()}
          onAction={retryLoadError}
          actionFocusTarget={refreshButtonRef}
          descriptionId={loadErrorDescriptionId}
        />
      {/if}
    </div>

    <!-- Page identity / editable address -->
    <div class="flex min-w-0 flex-1 items-center gap-2">
      {#if faviconUrl}
        {#if faviconLoadFailed}
          <span
            class="size-5 shrink-0 rounded-full bg-muted"
            aria-hidden="true"
            data-browser-page-favicon-fallback
          ></span>
        {:else}
          {#key faviconUrl}
            <img
              src={faviconUrl}
              alt=""
              class="size-5 shrink-0 rounded-sm"
              onerror={() => (faviconLoadFailed = true)}
              data-browser-page-favicon
            />
          {/key}
        {/if}
      {/if}

      <div
        class="relative flex h-8 min-w-0 flex-1 items-center rounded-md bg-background"
        data-browser-address-surface
      >
        {#if isEditingUrl}
          <form
            onsubmit={handleFormSubmit}
            class="relative z-10 flex h-full min-w-0 flex-1 items-center px-2"
          >
            <Input
              bind:this={urlInputRef}
              type="text"
              bind:value={urlDraft}
              onkeydown={handleUrlInputKeydown}
              onblur={exitUrlEditMode}
              noFocusStyle
              class="inline-edit-input h-full flex-1 rounded-none border-0 bg-transparent px-0 hover:border-transparent"
              placeholder={m.browser_embedded_url_placeholder()}
              aria-label={m.browser_embedded_addressInput_ariaLabel()}
            />
            <Button type="submit" variant="ghost" size="xs" class="sr-only">
              {m.browser_embedded_go_label()}
            </Button>
          </form>
        {:else}
          <Button
            type="button"
            variant="plain"
            size="sm"
            class="relative z-10 flex h-full min-w-0 flex-1 cursor-text items-center gap-1.5 rounded-md px-2 text-left outline-none hover:bg-hover active:bg-active focus-visible:ring-1 focus-visible:ring-focus-ring"
            onclick={() => void focusUrlInput()}
            aria-label={m.browser_embedded_editAddress_ariaLabel()}
          >
            {#if isSecure}
              <Fa icon={faLock} class="shrink-0 text-muted-foreground" size="sm" />
            {/if}
            <span class="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
              {identityTitle}
            </span>
            {#if pageTitle && pageHostname && pageHostname !== pageTitle}
              <span class="browser-toolbar-hostname truncate text-xs text-muted-foreground">
                {pageHostname}
              </span>
            {/if}
          </Button>
        {/if}
        <span
          aria-hidden="true"
          class="pointer-events-none absolute z-0 rounded-(--radius-small) border transition-[inset,border-color,background-color] duration-(--motion-standard) ease-(--ease-standard) motion-reduce:transition-none {isEditingUrl
            ? '-inset-x-2 -inset-y-1.5 border-ring/60 bg-background'
            : '-inset-x-1 -inset-y-0.5 border-transparent bg-transparent'}"
        ></span>
      </div>
    </div>

    {#if !mainOwned}
      <Button
        variant="ghost-light"
        size="icon-xs"
        data-browser-annotate
        aria-label={m.browser_embedded_annotate_label()}
        tooltip={m.browser_embedded_annotate_label()}
        disabled={!composerCapturablePage() || isPickingElement}
        onclick={() => (annotation = true)}><PencilSimpleIcon size={16} /></Button
      >
    {/if}

    <!-- Element picker -->
    <div class="browser-toolbar-picker h-7 w-7 shrink-0" data-browser-select-element-slot>
      <BrowserElementPickerButton
        active={isPickingElement}
        disabled={!webviewReady || !tabId}
        onToggle={() => void toggleElementPicker()}
      />
    </div>

    <!-- Viewport mode -->
    <div class="browser-toolbar-viewport flex shrink-0 items-center" data-browser-viewport-slot>
      <BrowserViewportMenu
        {viewport}
        onViewportChange={(nextViewport) => onViewportChange?.(nextViewport)}
      />
    </div>

    <div class="flex h-7 w-7 shrink-0 items-center" data-browser-overflow-slot>
      <BrowserOverflowMenu
        errorCount={consoleErrorCount}
        disabled={!webviewReady}
        collapsed={toolbarCollapse === 'controls-collapsed'}
        {canGoBack}
        {canGoForward}
        canSelectElement={webviewReady && !!tabId}
        selectingElement={isPickingElement}
        {viewport}
        onGoBack={goBack}
        onGoForward={goForward}
        onToggleElementPicker={() => void toggleElementPicker()}
        onViewportChange={(nextViewport) => onViewportChange?.(nextViewport)}
        onOpenExternal={intentOs ? undefined : openInExternalBrowser}
        onFullScreen={fullScreenAction}
        onCopyUrl={copyCurrentUrl}
        onScreenshot={captureScreenshot}
        onOpenConsole={() => openDevToolsPanel('console')}
        onOpenSource={() => openDevToolsPanel('sources')}
        onOpenInspector={() => openDevToolsPanel('elements')}
        onReloadWithoutCache={reloadWithoutCache}
      />
    </div>
  </div>

  <!-- Browser content -->
  <div class="min-h-0 flex-1 relative overflow-hidden">
    {#if isUrlValid && !isRecreatingWebview && !isGuestDestroyed}
      <BrowserDeviceFrame
        {viewport}
        chromeOutside={mainOwned}
        onViewportChange={(nextViewport) => onViewportChange?.(nextViewport)}
      >
        {@render browserPage()}
        {#if annotation && annotationBar && webviewRef && !mainOwned}
          <BrowserAnnotation
            bar={annotationBar}
            width={webviewRef.clientWidth}
            height={webviewRef.clientHeight}
            capture={captureAnnotation}
            onCancel={() => (annotation = false)}
          />
        {/if}
      </BrowserDeviceFrame>
    {:else if url && !isRecreatingWebview && !isGuestDestroyed}
      <!-- URL is invalid or blocked - show error with details -->
      <div class="flex items-center justify-center h-full text-subtle">
        <div class="text-center">
          <div class="text-4xl mb-3 opacity-50">⚠️</div>
          <p class="text-lg font-medium mb-1">{m.browser_embedded_cannotLoadUrl_label()}</p>
          <p class="text-sm">
            {#if url.startsWith('javascript:') || url.startsWith('data:')}
              {m.browser_embedded_protocolBlocked_description()}
            {:else}
              {m.browser_embedded_selfLoadBlocked_description()}
            {/if}
          </p>
          <p class="text-xs mt-2 max-w-md break-all text-muted-foreground">{url}</p>
        </div>
      </div>
    {:else if !isGuestDestroyed}
      <div class="flex items-center justify-center h-full text-subtle">
        <div class="text-center">
          <div class="text-4xl mb-3 opacity-50">🌐</div>
          <p class="text-lg font-medium mb-1">{m.browser_embedded_noUrl_label()}</p>
          <p class="text-sm">{m.browser_embedded_noUrl_description()}</p>
        </div>
      </div>
    {/if}
    {#if errorMessage}
      <BrowserLoadErrorOverlay
        {errorMessage}
        descriptionId={loadErrorDescriptionId}
        {isGuestDestroyed}
        onRetry={() => retryLoadError()}
        {scriptRecovery}
      />
    {/if}
  </div>
</div>

<style>
  :global(input.inline-edit-input::selection) {
    background: hsl(var(--ring) / 0.3);
  }

  .browser-toolbar {
    container-type: inline-size;
    container-name: browser-toolbar;
  }

  .browser-toolbar-hostname {
    max-width: 40%;
  }

  @container (max-width: 399px) {
    .browser-toolbar-history,
    .browser-toolbar-picker,
    .browser-toolbar-viewport {
      display: none;
    }
  }
</style>
