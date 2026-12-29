import { desktopViews } from '../shared/desktop-views';
import { initializeAssistantGlobalShortcut } from './assistant-global-shortcut';
import { setupChatMediaIPC } from '../features/hud/main/chat-media.ipc';
import { setupChatScreenshotIPC } from '../features/hud/main/chat-screenshot.ipc';
/**
 * Main Process Entry Point
 *
 * Sets up all IPC handlers for the application
 */

// The isolated package establishes private paths before any application dependency.
import './isolated-test-bootstrap.js';
import { initializeDockContextFeed } from './dock-context-ipc';
import {
  syncDockGlobalShortcuts,
  initializeDockShortcutSettings,
  dockShortcutMenuKey,
  requestDockShortcut,
  dockShortcutAvailable,
} from './dock-global-shortcuts';
import { getIsolatedTestProfile, isIsolatedTestBuild } from './isolated-test-profile.js';
import { configureIntentProtocolClient } from './intent-protocol-client';
import { disableChromiumFeatures } from './chromium-features';

// CRITICAL: Import build-time config before application initialization
// These values are baked in at build time from .env (see scripts/generate-build-config.cjs)
import { BUILD_CONFIG } from './build-config.generated.js';

// Import electron early to check app.isPackaged for reliable environment detection
// We need createRequire for CommonJS compatibility with electron
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { ipcMain, app, BrowserWindow } = require('electron');

// PERF: Enable --expose-gc to allow manual GC
// This must be done before app.isReady()
app.commandLine.appendSwitch('js-flags', '--expose-gc');

// Turn off web APIs Electron ships without their browser UI (FedCM: Google
// sign-in buttons wait forever on it). Must run before app.isReady().
disableChromiumFeatures(app.commandLine);

// EARLY: Redirect userData to the "intent-cloudlands" directory under the platform
// appData dir (e.g. ~/Library/Application Support/intent-cloudlands on macOS), on all
// platforms and in both dev and packaged builds. The app starts fresh here — no
// migration from the old app-name-derived directory. This must run before the
// dev-instance namespacing below and before setupConsoleLogCapture() so the
// SingletonLock and logs land in the new directory.
import * as path from 'path';
import {
  resolveDevIntentdDataDir,
  resolveDevUserDataDirName,
  resolveUserDataBasePath,
  shouldIsolateDevIntentdDataDir,
} from './utils/resolve-dev-instance.js';
app.setPath(
  'userData',
  getIsolatedTestProfile()?.userData ??
    resolveUserDataBasePath(
      app.getPath('appData'),
      app.commandLine.getSwitchValue('user-data-dir'),
    ),
);

// EARLY: Support multiple dev instances by using unique userData paths.
// Namespaced by absolute DEV_PORT so cloudlands-fe cannot collide with other Electron
// dev apps (e.g. the reference Intent build's "dev-instance-N" scheme) on the
// SingletonLock, yielding intent-cloudlands/cloudlands-dev[-PORT] in dev. This must
// run before setupConsoleLogCapture() so logs go to the correct userData directory.
import { installIpcHandleAuthorization } from './ipc-authorization.js';
const devUserDataSegment = resolveDevUserDataDirName();
if (devUserDataSegment) {
  const uniqueUserData = path.join(app.getPath('userData'), devUserDataSegment);
  app.setPath('userData', uniqueUserData);
}

// EARLY: When dev explicitly opts into sidecar spawning, default that daemon's data
// directory to a per-DEV_PORT dir so parallel instances stay isolated. Connect-only
// `pnpm run dev` keeps the global socket; otherwise it would target an isolated socket
// that no process creates. Inherited data dirs and explicit transports still win.
// Gated on !app.isPackaged — the same signal backend.ipc.ts uses to pick a transport, so
// isolation and socket resolution cannot disagree (NODE_ENV would: an unpackaged launch
// without it still resolves a dev UDS socket). Must run before the sidecar spawn and the
// first backend client connection, both of which read INTENTD_DATA_DIR off process.env.
if (shouldIsolateDevIntentdDataDir(process.env, !app.isPackaged)) {
  process.env.INTENTD_DATA_DIR = resolveDevIntentdDataDir(app.getPath('appData'));
  // Logged directly: this runs before setupConsoleLogCapture(), so it is stdout-only.
  // i18n-ignore (log line)
  console.log(`[main] dev intentd data dir defaulted to ${process.env.INTENTD_DATA_DIR}`);
}

// EARLY: Capture all main-process console output to {userData}/logs/console-output.log
// This must run before most initialization so we capture everything.
import { setupConsoleLogCapture } from './logging/console-log-capture.js';
setupConsoleLogCapture();

// Set the application name early. The same resolved value labels the macOS app menu.
const appName = setResolvedAppName(app);

// Track registered handlers globally
const __registeredHandlers = new Set<string>();
(global as any).__ipcRegisteredHandlers = __registeredHandlers;

// Store handler functions so they can be called from the HTTP IPC bridge
// This enables browser-mode rendering with real data from the running Electron app
const __ipcHandlerFunctions = new Map<string, (...args: any[]) => any>();
(global as any).__ipcHandlerFunctions = __ipcHandlerFunctions;

// Every ipcMain.handle registration is authorized; we log a summary at the end.
installIpcHandleAuthorization(ipcMain, (channel, handler) => {
  __registeredHandlers.add(channel);
  if (handler) __ipcHandlerFunctions.set(channel, handler);
});

// Log handler count summary after startup
setTimeout(() => {
  // Import Logger dynamically to avoid circular dependencies
  import('../shared/logger')
    .then(({ Logger }) => {
      const ipcLogger = new Logger('IPC');
      // Group handlers by prefix for a cleaner summary
      const grouped = new Map<string, number>();
      for (const channel of __registeredHandlers) {
        const prefix = channel.split(':')[0];
        grouped.set(prefix, (grouped.get(prefix) || 0) + 1);
      }
      const summary = Array.from(grouped.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([prefix, count]) => `${prefix}(${count})`)
        .join(', ');
      ipcLogger.info(`IPC Handlers: ${__registeredHandlers.size} total`, { summary });
    })
    .catch(() => {
      // Silently ignore logger import failures during startup
    });
}, 5000);

// Now import everything else
import type { BrowserWindow as BrowserWindowType } from 'electron';
import { dialog, powerMonitor, protocol, session } from 'electron';
import {
  inAppFileDialogsEnabled,
  pickFilesInApp,
  registerFileDialogHandlers,
  showSaveDialog,
} from './file-dialogs';
import * as fs from 'fs';

import { Logger } from '../shared/logger';
import { LOCAL_CONNECTION_ID } from '../shared/types/connections';
import { compareWorkspaceActivityDisplayTimeDesc } from '../shared/utils/workspace-activity-time';
import { exportHandlerDebugInfo, setupIPCInterceptor } from './ipc-handler-wrapper';
import { initializeWarningSuppression } from './utils/suppress-warnings';
import {
  runGracefulShutdown,
  type GracefulShutdownOptions,
} from './utils/graceful-shutdown-runner';
import { handleUncaughtException, handleUnhandledRejection } from './utils/process-error-handlers';
import { isWebviewPopupWindow, setupWebviewSecurity } from './webview-security';
import { setupPasskeysIPC } from '../features/passkeys/main/passkeys.ipc';
import {
  isBrowserWebsiteDarkModeEnabled,
  setBrowserWebsiteDarkModeEnabled,
  setupBrowserWebsiteDarkMode,
} from './browser-website-dark-mode';
import { setupBrowserChromeIdentity } from './browser-chrome-identity';
import { getAppWindows, isOffscreenWindow } from './offscreen-window';
import { isCreatingPrintWindow, isPrintWindow } from './print-window';
import {
  destroyAllBackgroundBrowserHosts,
  getBackgroundBrowserHostBackendIds,
  isBackgroundBrowserHostWindow,
  isCreatingBackgroundBrowserHost,
  setBackgroundBrowserHostCreator,
} from './background-browser-host';
import { attachAppCommandHistoryNavigation } from './app-command-navigation';
import { attachSwipeHistoryNavigation } from './swipe-navigation';
import { attachRendererHangMonitor } from './renderer-hang-monitor';
import { getActivationFocusClaim } from './activation-focus-claim';
import { createBootWindowsGate, handleActivate } from './app-activate';
import { markRendererWindowsAllowed } from './renderer-window-gate';
import { setupHardwareConsoleMain } from '../features/hardware-console/main/hardware-console.ipc';
import { setupConsoleOwnerTracking } from '../features/hardware-console/main/console-owner';
import { requestHardwareConsoleLightingClear } from '../features/hardware-console/main/clear-lighting-shutdown';
import { createDebugBundle } from '../features/debug-export/main/debug-bundle.service';
import {
  createStackSampleFile,
  shouldShowStackSampleMenuItem,
} from '../features/debug-export/main/stack-sample.service';

// No custom protocol needed - we'll use file:// protocol
import { ipcDebugTracker } from '../shared/main/ipc-debug-tracker';

// Early startup timing for diagnostics
const startupStartTime = Date.now();
const logStartupTiming = (phase: string) => {
  const elapsed = Date.now() - startupStartTime;
  console.log(`[Startup ${elapsed}ms] ${phase}`);
};
// i18n-ignore (developer log message)
logStartupTiming('Module initialization complete');

const mainLogger = new Logger('Main');

// Build identity banner (intent-hq/monorepo#3649): record which build produced
// this log file. `app.getVersion()` is guarded so a non-Electron import of this
// module cannot throw before logging starts. The dedicated BuildInfo category
// is pinned to INFO in logging-config.ts so the banner survives the packaged
// build's WARN default level.
const appVersion = app && typeof app.getVersion === 'function' ? app.getVersion() : 'unknown';
new Logger('BuildInfo').info(
  // i18n-ignore (developer log message)
  `Intent v${appVersion} (commit ${BUILD_CONFIG.GIT_COMMIT_HASH || 'unknown'})`,
  {
    electron: process.versions.electron,
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
  },
);

// Seed PATH from the daemon (`host.env`, PROTOCOL §5.14) so child processes
// spawned locally inherit the BE host's authoritative PATH instead of a PATH
// we'd have to reconstruct from local shell profiles. The FE pre-populates
// the OS-essential directories synchronously so the JSON-RPC client itself
// has enough PATH to launch its socket transport on macOS GUI starts; the
// daemon's enhanced PATH then overwrites it once `host.env` returns. Failure
// is fail-open (we keep the essential PATH) so startup is never blocked by
// an unreachable daemon.
if (process.platform !== 'win32') {
  const essentialPaths = [
    '/bin',
    '/usr/bin',
    '/usr/local/bin',
    '/opt/homebrew/bin',
    '/usr/sbin',
    '/sbin',
  ];
  const currentPath = process.env.PATH || '';
  const pathSet = new Set(currentPath.split(':').filter(Boolean));
  for (const p of essentialPaths) {
    pathSet.add(p);
  }
  process.env.PATH = Array.from(pathSet).join(':');
}

async function seedPathFromHostEnv(): Promise<void> {
  const abortController = new AbortController();
  const hostEnvPromise = (async () => {
    try {
      const { initializeHostEnv } = await import('../shared/main/find-binary');
      const result = await initializeHostEnv({
        retryForMs: 2000,
        retryDelayMs: 100,
        signal: abortController.signal,
      });
      if (result) {
        if (result.enhancedPath) {
          process.env.PATH = result.enhancedPath;
        } else if (result.path) {
          process.env.PATH = result.path;
        }
        // i18n-ignore (developer log message)
        mainLogger.info('Seeded PATH from host.env', {
          pathEntries: result.pathEntries.length,
          shell: result.shell,
        });
      }
    } catch (error) {
      mainLogger.warn('host.env seed failed; keeping pre-populated PATH', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  })();

  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  const hostEnvTimeout = new Promise<void>((resolve) => {
    timeoutHandle = setTimeout(() => {
      abortController.abort();
      mainLogger.warn('host.env took too long, continuing without waiting');
      resolve();
    }, 2000);
  });

  await Promise.race([hostEnvPromise, hostEnvTimeout]);
  if (timeoutHandle) clearTimeout(timeoutHandle);
  logStartupTiming('host.env seed complete');
}

// Initialize warning suppression early
initializeWarningSuppression();
// i18n-ignore (developer log message)
logStartupTiming('Warning suppression initialized');

// Register custom protocols before app.whenReady()
// workspace-asset:// is needed for serving images in notes
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
  {
    scheme: 'workspace-asset',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
  {
    scheme: 'workspace-file',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
  // Intent apps (Labs): each app's own partition serves only its files
  // (src/features/intent-apps/main/app-scheme.ts).
  {
    scheme: 'intent-app',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      codeCache: true,
    },
  },
]);

// Complete the IPC interceptor setup (for unhandled rejection tracking)
setupIPCInterceptor();

// Import new IPC setup functions
import { registerAcceptChangesHandlers } from '../features/accept-changes/main/accept-changes.ipc';
import { registerAgentContextHandlers } from '../features/agent/agent-context.ipc';
import { featureCodesService } from '../features/feature-codes/main/feature-codes.service';
import { setupProviderAvailabilityIPC } from '../features/providers/main/provider-availability.service';
import { setupProviderModelsIPC } from '../features/providers/main/provider-models.ipc';
import { setupAuggieIPC } from '../features/auggie/main/auggie.ipc';
import { setupConfigIPC, getConfigManager } from '../features/config/main/config.ipc';

import { setupEventsIPC } from '../features/events/main/events.ipc';
import { setupDockEvidenceIPC } from '../features/hud/main/dock-evidence.ipc';
import { setupDockCaptureEditorIPC } from '../features/hud/main/dock-capture-editor-window';
import {
  isDockCaptureEditorFocusOwnDoing,
  isDockCaptureEditorWindow,
} from './dock-capture-editor-identity';
import { isDockAnnotationWindow } from './dock-annotation-identity';
import { isDesktopOverlayWindow } from '../shared/main/desktop-overlay-window';
import {
  closeDockWindow,
  createDockWindow,
  focusDockWindow,
  getDockWindow,
  isDockFocusOwnDoing,
  isDockWindow,
  setDockHideHandler,
} from './dock-window';
import { createDockMenuController } from './dock-menu-controller';
import { dockWindowMenuItems } from './dock-window-menu';
import { registerDockActivateAppHandler } from './dock-placement-ipc';
import {
  getLocalPref,
  setLocalPref,
  deleteRetiredLocalPrefs,
  getDockEnabledLocalPref,
  setDockEnabledLocalPref,
} from './local-prefs';
import {
  changeDockLabEnabled,
  isDockLabAvailable,
  isDockLabEnabled,
  loadDockLabEnabled,
  registerDockLabHandlers,
  startDockLab,
} from './dock-lab';
import { registerDockMediaClipboardIPC } from '../features/hud/main/dock-media-clipboard';
import {
  loadMachineRailEnabled,
  initializeInstalledViews,
  handleBenchWorkspaceEvent,
  registerMachineRailHandlers,
  windowViewOptions,
} from './machine-rail';
import { mainEvents } from './main-events';
import { registerExternalEditorsHandlers } from '../features/external-editors/main/external-editors.ipc';
import { setupFileIPC } from '../features/file/main/file.ipc';
import { setupPanelLayoutHistoryIPC } from '../features/layout/main/panel-layout-history.ipc';
import { setupLogIPC } from '../features/log/main/log.ipc';
import { setupNotificationIPC } from '../features/notifications/main/notification.ipc';
import { getNotificationService } from '../features/notifications/main/notification.service';
import { setupRulesIPC } from '../features/rules/main/rules.ipc';
import { setupAutoUpdateIPC } from '../features/auto-update/main/auto-update.ipc';
import { setupReleaseNotesIPC } from '../features/release-notes/main/release-notes.ipc';
import {
  setupRecentAgentPageKeys,
  setupRecentAgentsIPC,
} from '../features/recent-agents/main/recent-agents.ipc';
import { requestOpenApp, setupIntentAppsIPC } from '../features/intent-apps/main/intent-apps.ipc';
import {
  requestOpenAppLauncher,
  setupAppLauncherIPC,
} from '../features/intent-apps/main/app-launcher-request';
import { isIntentAppWindow } from './intent-app-windows';
import {
  findOpenAppRequest,
  hasOpenAppLauncherRequest,
  isOpenAppLink,
  parseOpenAppLink,
} from '../shared/intent-apps/open-app-request';
import {
  secondInstanceArgv,
  secondInstanceData,
  stopHelperProcessesBeforeExit,
} from './second-instance';
import { isInstallingUpdate } from '../features/auto-update/main/auto-update.service';
import {
  registerBackendHandlers,
  connectBackendClient,
  disconnectBackendClient,
  isBackendClientConnected,
  listMachineRailCandidateIds,
  listSavedMachineIds,
  listSelfMachineIds,
  onAnyBackendNotification,
  onAnyBackendStatus,
  readMachineRailDirectory,
  fetchBenchWorkspacesForMachine,
  retryBackendConnection,
  triggerMachineRailBackendUpdate,
  disposeAllBackendClients,
  isSameHostBackendActive,
  getBackendClientForId,
  setPresenceUserIdle,
} from '../features/backend/main/backend.ipc';
import { watchUserIdle } from '../features/backend/main/user-idle';
import { createDaemonLinks } from '../features/dev-console/main/daemon-links';
import { registerWorkspaceTransferHandlers } from '../features/backend/main/workspace-transfer.ipc';
import { registerWorkspaceImportHandlers } from '../features/backend/main/workspace-import.ipc';
import { registerRemoteMachinesHandlers } from '../features/backend/main/remote-machines.ipc';
import { registerPairLinkHandlers } from '../features/backend/main/pair-link.ipc';
import { registerSshSetupHandlers } from '../features/machine-setup/main/ssh-setup.ipc';
import { getConnectionMode, getDaemonVersionInfo } from '../features/backend/main/connection-mode';
import { list as listGuestSessions } from '../features/backend/main/guest-sessions-store';
import {
  getActiveId,
  list as listConnections,
} from '../features/backend/main/desktop-connections-store';
import { resolveBootWindowBackendId } from './boot-window-backend';
import {
  probeDaemonVersion,
  resolveSocketPath,
  startIntentdSidecar,
  stopIntentdSidecar,
} from '../features/backend/main/intentd-sidecar';
import { readPinnedVersion } from '../features/backend/main/intentd-version-pin';
import { formatIntentdAboutVersion } from '../features/backend/main/intentd-about-version';
import { startMemoryMonitor, stopMemoryMonitor } from './memory-monitor';
import { setupUserRulesIPC as setupWorkspaceRulesIPC } from '../features/rules/main/user-rules.ipc';

import { registerSetupScriptsHandlers } from '../features/setup-scripts/main/setup-scripts.ipc';
import {
  setupSystemIPC,
  isFocusedWindowInWorkspace,
  getFocusedWindowWorkspaceId,
  getAllOpenWorkspaceIds,
  installIntentCli,
  autoRepairCliSymlink,
} from '../features/system/main/system.ipc';
import { setupPowerStateIPC } from '../features/system/main/power-state';
import { cleanupTerminals, setupTerminalIPC } from '../features/terminal/main/terminal.ipc';
import { setupUserActivityIPC } from '../features/user-activity/main/user-activity.ipc';
import { setupFirstVisitStateIPC } from '../features/workspace/main/first-visit-state.ipc';
import { setupWorkspaceIPC } from '../features/workspace/main/workspace.ipc';
import { setupWorkspaceSummaryIPC } from '../features/workspace/main/workspace-summary.ipc';
import { startupMetrics } from '../utils/startup-metrics';
import type { CdpMcpBridge } from './cdp-mcp-bridge';
import { setMainLanguagePreference, getMainLanguagePreference } from './main-locale';
import { isCdpMcpBridgeEnabled } from './utils/cdp-debug';
import { confirmQuitWithRunningAgents } from './quit-confirmation';
import { m } from '../shared/paraglide/messages.js';
import { sendWorkspaceCommand as sendWorkspaceMenuCommand } from './menu-workspace-command';
import { openNewWindowFromMenu } from './menu-new-window';
import { toggleWindowDevTools } from './menu-devtools-toggle';
import { handleMenuZoom } from './menu-zoom';
import { createSettingsMenuItem } from './menu-settings';

import { registerMissingAgentHandlers } from '../features/agent/main/agent-missing.ipc';
import { registerVoiceLocalHandlers } from '../features/voice/main/voice-local.ipc';
import { cleanupStaleTempFiles } from '../shared/main/temp-files';
import { initAppSettingsService } from '../features/workspace/main/app-settings.service';
import { workspaceService } from '../features/workspace/main/workspace.service';

import { registerCollaborationAuthHandlers } from '../features/collaboration-auth/main/collaboration-auth.ipc';
import { registerProviderAuthCallbackHandlers } from '../features/providers/main/provider-auth-callback.ipc';
import { registerCloudAccountHandlers } from '../features/cloud-accounts/main/cloud-account.ipc';
import { registerDeepLinkHandlers } from '../features/deeplink/main/deeplink.ipc';
import { registerTabWindowHandlers } from './tab-windows.ipc';
import { DeepLinkHandler } from '../features/deeplink/deep-link-handler';
import {
  handleInviteDeepLink,
  routeInviteLinkFromOs,
} from '../features/deeplink/main/invite-deep-link';
import { handlePairDeepLink, routePairLinkFromOs } from '../features/deeplink/main/pair-deep-link';
import { scrubToken } from '../features/deeplink/utils/scrub-token';
import { findIntentUrl } from '../features/deeplink/utils/find-intent-url';
import { findOpenUrlArg } from '../features/browser/main/sign-in-window';
import { openWebUrlFromOs } from './open-external';
import { isInviteUri } from '../shared/utils/invite-uri';
import { isMainOnlyLinkUri } from '../shared/utils/node-invite-uri';
import { registerChatExportHandlers } from '../features/export/main/export.ipc';
import { registerDebugExportHandlers } from '../features/debug-export/main/debug-export.ipc';
import { protocolAdapter } from '../features/protocol/main/protocol-adapter';
import { registerWorkspacePRHandlers } from '../features/workspace/main/workspace-pr.ipc';
import { ipcCleanupManager } from './ipc-cleanup-manager';
import { setResolvedAppName } from './utils/resolve-app-title.js';
import {
  setupDevConsoleIPC,
  disposeDevConsole,
} from '../features/dev-console/main/dev-console-window';
import { isHudWindow, isTrackedHudWindow } from './hud-window.js';
import { getRendererTargets, getShownRendererWebContents } from './window-backend.js';
import { shownMachine, trackFrameFocus } from './frames.js';
import { buildWindowMenuEntries } from './window-menu-entries.js';
import { customViewsEnabled, setCustomViewsEnabled } from './machine-rail-state';
import { startupView, type StartupView } from './desktop-startup';
import { buildNativeEditMenu, buildNativeViewMenu } from './native-menu-model.js';
import { setupMetaClipboardShortcuts } from './meta-clipboard-shortcuts.js';
import { buildAboutDialogOptions, formatThirdPartyCredits } from './about-dialog.js';
import { getMainWindow } from './state';
import {
  captureWindowSessionsSnapshot,
  createBackgroundBrowserHostWindow,
  createWindow,
  createWindowForDeepLink,
  discardSavedWindowFrames,
  markWindowSessionTeardown,
  restoreAllBackendWindowSessions,
  saveAllWindowSessions,
  setSavedMachineIds,
  setSelfMachineIds,
  setOnLastWindowClosedForBackend,
  stampWindowWithBackend,
} from './window.js';
import {
  setupAppProtocolHandler,
  setupWorkspaceAssetProtocolHandler,
  setupWorkspaceFileProtocolHandler,
  setupWorkspaceMediaBackendHinting,
} from './protocol-handlers.js';

const logger = new Logger('Main');

let cdpMcpServer: CdpMcpBridge | null = null;
let isShuttingDown = false;
let restartForViewChange = false;

// Deep link handler for intent:// protocol URLs
const deepLinkHandler = new DeepLinkHandler();
/** Set once the startup pass has drained the parked deep link (see the pending pass). */
let deepLinkStartupPassDone = false;

// Global error handlers to prevent silent crashes
process.on('uncaughtException', (error) => {
  handleUncaughtException(logger, error);
});

process.on('unhandledRejection', (reason, promise) => {
  handleUnhandledRejection(logger, reason, promise);
});

// Graceful SIGINT/SIGTERM handlers are installed at the start of the
// app.whenReady() boot flow below (see the comment there).

// Hard deadline for the gracefulShutdown() cleanup chain
// (intent-hq/monorepo#1300). 10s sits comfortably above the sidecar's own
// 5s SIGTERM→SIGKILL escalation inside stopIntentdSidecar().
const GRACEFUL_SHUTDOWN_HARD_EXIT_MS = 10_000;

async function gracefulShutdown(options: GracefulShutdownOptions = {}) {
  // Single-flight and bounded: runGracefulShutdown() claims the shutdown via
  // beginTeardown() before any await (repeat calls are no-ops) and runs the
  // optional window-session save plus performGracefulShutdown() inside the
  // hard-exit watchdog, so a stalled step can never keep the process alive
  // and SIGTERM/SIGINT always terminate it.
  await runGracefulShutdown(
    {
      beginTeardown: () => {
        if (isShuttingDown) return false;
        isShuttingDown = true;
        // Quit-time window closes (performGracefulShutdown's
        // mainWindow.close()) are not deliberate closes: without this mark,
        // closing one frame while others survive would drop it from the
        // frames that before-quit just saved. Every quit path (before-quit,
        // window-all-closed, SIGTERM/SIGINT) funnels through here before any
        // window is closed.
        markWindowSessionTeardown();
        return true;
      },
      persistWindowSessions: saveOpenWindowSessions,
      onPersistError: (error) => {
        logger.warn('Failed to save window frames during shutdown:', error);
      },
      cleanup: performGracefulShutdown,
      onHardExit: () => {
        logger.warn(
          // i18n-ignore (developer log message)
          `Graceful shutdown did not complete within the ${GRACEFUL_SHUTDOWN_HARD_EXIT_MS}ms hard-exit timeout — forcing exit`,
        );
        app.exit(1);
      },
      hardExitMs: GRACEFUL_SHUTDOWN_HARD_EXIT_MS,
    },
    options,
  );
}

async function performGracefulShutdown() {
  try {
    // Stop memory sampling first: it is pure instrumentation, and clearing its
    // interval here means no timer survives any of the quit paths (before-quit,
    // SIGTERM, SIGINT) that funnel through this function.
    stopMemoryMonitor();

    // Ask renderers to clear hardware-console lighting FIRST, while the
    // windows (which own the WebHID connection) are still alive. Bounded
    // (750ms overall ack timeout) and fail-soft — never throws, never delays
    // shutdown beyond the timeout, and stays well within the hard-exit
    // watchdog above.
    await requestHardwareConsoleLightingClear(
      getRendererTargets(BrowserWindow.getAllWindows()),
      ipcMain,
    );

    // Cleanup terminals gracefully - this properly cleans up PTY processes
    // to prevent Napi::Error crashes during shutdown
    disposeDevConsole();
    await cleanupTerminals();

    // Allow native conpty threads to complete their exit callbacks
    // before tearing down the Node environment. The conpty.cc background thread
    // calls tsfn.BlockingCall() then tsfn.Release() after the PTY process exits;
    // if the environment is torn down too quickly, the assertion at conpty.cc:110
    // fires. This delay gives those threads time to finish.
    await new Promise((resolve) => setTimeout(resolve, 300));

    // Dispose every pooled backend JSON-RPC client (closes the UDS/WSS sockets).
    try {
      disposeAllBackendClients();
      logger.info('Backend JSON-RPC clients disposed');
    } catch (error) {
      logger.error(
        // i18n-ignore (developer log message)
        'Error disposing backend clients:',
        error instanceof Error ? error : new Error(String(error)),
      );
    }

    // Stop the intentd sidecar daemon (if we spawned it). SIGTERM with a grace
    // period, then SIGKILL. This runs AFTER disposeAllBackendClients() so the FE
    // closes the socket before we kill the daemon. In external mode the daemon
    // is not ours to stop — skip the stop path entirely so no code path ever
    // signals an external daemon.
    if (getConnectionMode() === 'external') {
      logger.info('External daemon — not stopping');
    } else {
      try {
        await stopIntentdSidecar();
        logger.info('Sidecar daemon stopped');
      } catch (error) {
        logger.error(
          // i18n-ignore (developer log message)
          'Error stopping sidecar daemon:',
          error instanceof Error ? error : new Error(String(error)),
        );
      }
    }

    // Agent lifecycle is owned by the intentd daemon (PROTOCOL.md §5.5);
    // the legacy main-process unified backend shutdown was retired with it.

    // Stop CDP MCP Server
    if (cdpMcpServer) {
      try {
        await cdpMcpServer.stop();
        logger.info('CDP MCP Server stopped');
      } catch (error) {
        logger.error(
          // i18n-ignore (developer log message)
          'Error stopping CDP MCP Server:',
          error instanceof Error ? error : new Error(String(error)),
        );
      }
    }

    // Cleanup IPC handlers
    ipcCleanupManager.cleanupAll();

    // Cleanup auto-updater (stop periodic update checks)
    try {
      const { cleanupAutoUpdater } = await import('../features/auto-update/main/auto-update.ipc');
      cleanupAutoUpdater();
    } catch {
      // Auto-updater may not be initialized
    }

    const mainWindow = getMainWindow();

    // Destroy any hidden background browser host windows before exit.
    destroyAllBackgroundBrowserHosts();

    // Close all windows
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.close();
    }

    // Force exit the app after cleanup
    // Using app.exit() instead of app.quit() to avoid triggering before-quit again
    app.exit(0);
  } catch (error) {
    logger.error('Error during graceful shutdown', error as Error);
    process.exit(1);
  }
}

// Enable CDP debugging port (dev-only)
// This allows external tools to connect to the Chrome DevTools Protocol
if (process.env.NODE_ENV === 'development' && process.env.ENABLE_CDP_DEBUG) {
  const cdpPort = process.env.CDP_PORT || '9223';
  app.commandLine.appendSwitch('remote-debugging-port', cdpPort);
  logger.info(`CDP debugging enabled on port ${cdpPort}`);
}

/**
 * Persist every open frame to window-frames.json. Persisted activeId chooses
 * which frames restore first at boot; it is not the identity of every frame.
 */
async function saveOpenWindowSessions(): Promise<void> {
  await saveAllWindowSessions();
}

// Released once the boot flow below has created its windows (or skipped
// creating them: second instance, boot failure). `app.on('activate')` waits on
// it so an early activate never duplicates the boot windows (see
// ./app-activate.ts). IPC readiness is a separate, central gate: every window
// creator in ./window.ts awaits ./renderer-window-gate.ts, which the boot flow
// releases right after the critical IPC block.
const bootWindowsGate = createBootWindowsGate();

const bootFlow = app.whenReady().then(async () => {
  // Graceful shutdown handlers. Registered here, not at module load: on
  // POSIX, Electron installs its own SIGINT/SIGTERM handler during startup
  // that turns the signal into app.quit(), overriding a Node handler
  // registered earlier. The signal then never reaches gracefulShutdown() —
  // quit runs through before-quit's running-agent prompt and the hard-exit
  // watchdog never arms, so `kill <pid>` with an agent responding waits on a
  // dialog forever. Registering after ready restores the prompt-free path.
  // libuv installs the OS handler only when the first listener for a signal
  // starts, so no other module-load SIGINT/SIGTERM listener may exist.
  // Signal quits skip before-quit, so gracefulShutdown() persists window
  // sessions itself — inside its hard-exit watchdog, so a stalled write
  // cannot keep the process alive.
  const onShutdownSignal = async (signal: 'SIGTERM' | 'SIGINT') => {
    logger.info(`${signal} received, shutting down gracefully...`);
    await gracefulShutdown({ persistWindowSessions: true });
  };
  process.on('SIGTERM', () => void onShutdownSignal('SIGTERM'));
  process.on('SIGINT', () => void onShutdownSignal('SIGINT'));

  startupMetrics.start('total');
  logger.info('Setting up critical IPC handlers for fast startup');

  // SECURITY: Setup webview security handlers early, before any windows are created
  setupWebviewSecurity();
  // Browser-panel passkeys (Linux): the frame preload must exist before any webview loads.
  setupPasskeysIPC();
  await setupBrowserWebsiteDarkMode();
  setupBrowserChromeIdentity();
  setupMetaClipboardShortcuts();
  setupRecentAgentPageKeys();

  // WebHID handlers for the hardware console (silent grant for supported
  // Work Louder devices) — must be registered before any windows exist.
  setupHardwareConsoleMain(session.defaultSession);

  // Console-owner tracking (single hardware-input owner, #1928) — must attach
  // its browser-window-created/focus listeners before any windows exist so the
  // first boot window becomes the initial owner.
  setupConsoleOwnerTracking();

  // Keep window-frames.json up to date so it's always available on quit/crash.
  // This debounced saver fires on window move/resize, on a machine view's
  // navigation and on a frame's machine changes, so the file reflects the
  // latest state even when before-quit can't capture windows (e.g., on
  // Windows/Linux when closing the last window triggers app.quit()).
  let sessionSaveTimeout: NodeJS.Timeout | null = null;
  const debouncedSaveWindowSessions = () => {
    if (sessionSaveTimeout) clearTimeout(sessionSaveTimeout);
    sessionSaveTimeout = setTimeout(() => void saveOpenWindowSessions(), 1000);
  };

  // Dispose a non-local backend's pooled client when its last window is
  // explicitly closed (window.ts already excludes local). Guard against the
  // quit flow: before-quit closes every window, and per-backend disposal
  // there would race gracefulShutdown()'s own client teardown.
  setOnLastWindowClosedForBackend((backendId) => {
    if (isShuttingDown) return;
    disconnectBackendClient(backendId);
  });

  mainEvents.on('frame-layout-changed', debouncedSaveWindowSessions);
  app.on('browser-window-created', (_event: Electron.Event, window: BrowserWindowType) => {
    if (
      isOffscreenWindow(window) ||
      isBackgroundBrowserHostWindow(window) ||
      isCreatingBackgroundBrowserHost() ||
      isPrintWindow(window) ||
      isCreatingPrintWindow()
    ) {
      return;
    }
    stampWindowWithBackend(window);
    window.on('resize', debouncedSaveWindowSessions);
    window.on('move', debouncedSaveWindowSessions);
    window.webContents.on('did-navigate', debouncedSaveWindowSessions);
    window.webContents.on('did-navigate-in-page', debouncedSaveWindowSessions);
    // Capture a synchronous snapshot right before the window is destroyed so
    // the in-memory cache inside saveAllWindowSessions() holds the final
    // layout. Needed for the non-macOS window-all-closed path, where the
    // handler runs after BrowserWindow.getAllWindows() has already emptied and
    // an async saveAllWindowSessions() call would otherwise serialize nothing.
    window.on('close', captureWindowSessionsSnapshot);
    // Windows: forward mouse X-button app-commands to the renderer as
    // app:history-navigate IPC events (see src/main/app-command-navigation.ts).
    attachAppCommandHistoryNavigation(window);
    // macOS: forward swipe gestures (incl. Logi Options+ synthesized swipes
    // for mouse side buttons) the same way (see src/main/swipe-navigation.ts).
    attachSwipeHistoryNavigation(window);
    // Log renderer hangs with window context + a JS stack and offer
    // Reload / Wait (see src/main/renderer-hang-monitor.ts).
    attachRendererHangMonitor(window);
    // Hidden background browser host windows keep Electron's window count
    // above zero after the last visible app window closes: on non-macOS tear
    // them down so window-all-closed quits normally; on macOS keep them alive
    // for agents while still discarding saved frames like window-all-closed.
    window.on('closed', () => {
      if (isBackgroundBrowserHostWindow(window) || isShuttingDown || isInstallingUpdate) return;
      if (getAppWindows().length > 0 || getBackgroundBrowserHostBackendIds().length === 0) return;
      if (process.platform === 'darwin') {
        discardSavedWindowFrames();
      } else {
        destroyAllBackgroundBrowserHosts();
      }
    });
  });

  // Set application menu with correct app name on macOS
  const { Menu } = require('electron');
  const isDevMode = process.env.NODE_ENV === 'development';
  const isMacOS = process.platform === 'darwin';

  // Resolve the main-process locale from the OS now that app.getLocale() is
  // available (the renderer syncs any explicit preference later over
  // app:set-language-preference).
  setMainLanguagePreference(getMainLanguagePreference());

  // Build version string with commit hash
  const commitHash = BUILD_CONFIG.GIT_COMMIT_HASH;
  const versionWithCommit = commitHash ? `${app.getVersion()} (${commitHash})` : app.getVersion();

  // Bundled sidecar intentd version: the pin is readable synchronously; the
  // build commit is filled in by refreshAboutPanelIntentdVersion once the
  // daemon is up (after startIntentdSidecar below).
  const pinnedIntentdVersion = readPinnedVersion({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
  });

  // Store about panel info for use in dialogs
  const aboutPanelInfo = {
    applicationName: appName,
    applicationVersion: versionWithCommit,
    copyright: '\u00A9 2026 Intent Contributors',
    intentdVersion: formatIntentdAboutVersion({ pinnedVersion: pinnedIntentdVersion }) ?? '',
  };

  const applyAboutPanelOptions = (): void => {
    if (!isMacOS) return;
    app.setAboutPanelOptions({
      applicationName: aboutPanelInfo.applicationName,
      applicationVersion: aboutPanelInfo.applicationVersion,
      ...(aboutPanelInfo.intentdVersion ? { version: aboutPanelInfo.intentdVersion } : {}),
      copyright: aboutPanelInfo.copyright,
      credits: formatThirdPartyCredits(),
    });
  };

  // Help → About dialog (all platforms; macOS additionally has the native
  // about panel in the app menu).
  const showAboutDialog = (): void => {
    const options = buildAboutDialogOptions(aboutPanelInfo);
    const mainWindow = getMainWindow();
    // The dialog result is not needed; fire-and-forget.
    if (mainWindow && !mainWindow.isDestroyed()) {
      void dialog.showMessageBox(mainWindow, options);
    } else {
      void dialog.showMessageBox(options);
    }
  };

  // Set initial about panel options (macOS only)
  applyAboutPanelOptions();

  // Best-effort refresh of the bundled sidecar's build commit: reuse the
  // adoption handshake's cached info when it already carries a commit,
  // otherwise probe the local daemon's system.status once. Failure is silent —
  // the About box just keeps showing the pin (or omits the line entirely when
  // the pin is unreadable too), the same honest-degrade as the removed
  // provider CLI line.
  const refreshAboutPanelIntentdVersion = async (): Promise<void> => {
    try {
      const cached = getDaemonVersionInfo();
      let probedVersion = cached?.daemonVersion ?? null;
      let buildCommit = cached?.daemonBuildCommit ?? null;
      if (!buildCommit) {
        const probe = await probeDaemonVersion(resolveSocketPath(process.env));
        probedVersion = probe.version ?? probedVersion;
        buildCommit = probe.buildCommit ?? buildCommit;
      }
      const line = formatIntentdAboutVersion({
        pinnedVersion: pinnedIntentdVersion,
        probedVersion,
        buildCommit,
      });
      if (line && line !== aboutPanelInfo.intentdVersion) {
        aboutPanelInfo.intentdVersion = line;
        applyAboutPanelOptions();
      }
    } catch (err) {
      logger.debug('Could not get intentd build commit for about panel', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  // Function to build the File menu with recent workspaces
  const buildFileMenu = async (): Promise<Electron.MenuItemConstructorOptions> => {
    // Check if focused window is in a workspace (for enabling/disabling tab menu items)
    const inWorkspace = isFocusedWindowInWorkspace();
    const recentWorkspacesSubmenu: Electron.MenuItemConstructorOptions[] = [];

    // Load recent workspaces (list rows are metadata-only; the menu needs titles)
    try {
      const result = await protocolAdapter.listAllWorkspaces();
      if (result.ok && result.data) {
        // Sort by shared display activity semantics and take top 5
        type WorkspaceItem = {
          status?: string;
          createdAt: string;
          lastActivity?: string;
          updatedAt: string;
          title?: string;
          name?: string;
          id: string;
        };
        const recentWorkspaces = (result.data as WorkspaceItem[])
          .filter((w: WorkspaceItem) => w.status !== 'deleted' && w.status !== 'archived')
          .sort(compareWorkspaceActivityDisplayTimeDesc)
          .slice(0, 5);

        for (const workspace of recentWorkspaces) {
          const displayName = workspace.title || workspace.name || workspace.id;
          recentWorkspacesSubmenu.push({
            label: displayName,
            click: () => {
              const mainWindow = getMainWindow();
              if (mainWindow && !mainWindow.isDestroyed()) {
                getShownRendererWebContents(mainWindow).send(
                  'navigate',
                  `/workspace/${workspace.id}`,
                );
              }
            },
          });
        }
      }
    } catch (error) {
      logger.warn('[Menu] Failed to load recent workspaces for menu:', error);
    }

    // Add "No Recent Spaces" if empty
    if (recentWorkspacesSubmenu.length === 0) {
      recentWorkspacesSubmenu.push({
        label: m.menu_no_recent_spaces(),
        enabled: false,
      });
    }

    const fileMenuItems: Electron.MenuItemConstructorOptions[] = [
      {
        label: m.menu_new_window(),
        accelerator: 'CmdOrCtrl+Shift+N',
        click: () => {
          // New Window inherits the focused window's backend (falls back to
          // the main window's backend, then local) instead of the local default.
          openNewWindowFromMenu();
        },
      },
      {
        label: m.menu_new_workspace(),
        accelerator: 'CmdOrCtrl+N',
        click: () => {
          const focusedWindow = BrowserWindow.getFocusedWindow();
          if (focusedWindow && !focusedWindow.isDestroyed()) {
            getShownRendererWebContents(focusedWindow).send('navigate', '/workspace/new');
          }
        },
      },
      { type: 'separator' },
      {
        label: m.menu_new_agent(),
        accelerator: 'CmdOrCtrl+Alt+A',
        enabled: inWorkspace,
        // Let the renderer own the configurable shortcut and terminal focus handling.
        registerAccelerator: false,
        click: () => {
          sendWorkspaceCommand('menu:new-agent');
        },
      },
      {
        label: m.menu_new_note(),
        accelerator: 'CmdOrCtrl+Alt+N',
        enabled: inWorkspace,
        registerAccelerator: false,
        click: () => {
          sendWorkspaceCommand('menu:new-note');
        },
      },
      {
        label: m.menu_new_terminal(),
        accelerator: 'CmdOrCtrl+Alt+T',
        enabled: inWorkspace,
        registerAccelerator: false,
        click: () => {
          sendWorkspaceCommand('menu:new-terminal');
        },
      },
      {
        label: m.menu_new_browser(),
        accelerator: 'CmdOrCtrl+Alt+B',
        enabled: inWorkspace,
        registerAccelerator: false,
        click: () => {
          sendWorkspaceCommand('menu:new-browser');
        },
      },
      { type: 'separator' },
      {
        label: m.menu_open_recent(),
        submenu: recentWorkspacesSubmenu,
      },
      { type: 'separator' },
      {
        label: m.menu_import_workspace(),
        click: () => {
          const focusedWindow = BrowserWindow.getFocusedWindow() ?? getMainWindow();
          if (focusedWindow && !focusedWindow.isDestroyed()) {
            getShownRendererWebContents(focusedWindow).send('menu:import-workspace');
          }
        },
      },
      { type: 'separator' },
    ];

    // Add Settings on Windows (before Close Window)
    if (!isMacOS) {
      fileMenuItems.push(createSettingsMenuItem(m.menu_settings()));
      fileMenuItems.push({ type: 'separator' });
    }

    fileMenuItems.push(
      {
        label: m.menu_close_tab(),
        accelerator: 'CmdOrCtrl+W',
        enabled: inWorkspace,
        // Don't register accelerator - let renderer handle Cmd+W first for tabs
        registerAccelerator: false,
        click: () => {
          sendWorkspaceCommand('menu:close-tab');
        },
      },
      {
        label: m.menu_close_window(),
        click: () => {
          const focusedWindow = BrowserWindow.getFocusedWindow();
          if (focusedWindow && !focusedWindow.isDestroyed()) {
            focusedWindow.close();
          }
        },
      },
      { type: 'separator' },
      {
        label: m.menu_reopen_closed_tab(),
        accelerator: 'CmdOrCtrl+Shift+T',
        enabled: inWorkspace,
        // Let the renderer compare workspace-tab, panel-tab, and column history.
        registerAccelerator: false,
        click: () => {
          const focusedWindow = BrowserWindow.getFocusedWindow();
          if (focusedWindow && !focusedWindow.isDestroyed()) {
            sendWorkspaceCommand('menu:reopen-closed-tab');
          }
        },
      },
    );

    // Add Exit on Windows (at the end of File menu)
    if (!isMacOS) {
      fileMenuItems.push({ type: 'separator' });
      fileMenuItems.push({
        label: m.menu_exit(),
        role: 'quit',
      });
    }

    return {
      label: m.menu_file(),
      submenu: fileMenuItems,
    };
  };

  // Menu commands act on the renderer the user is looking at: the window's
  // own, or the machine view it shows (machine rail).
  const shownRenderer = (window: BrowserWindowType | null) =>
    window && {
      isDestroyed: () => window.isDestroyed(),
      webContents: getShownRendererWebContents(window),
    };

  const sendWorkspaceCommand = (channel: string): void => {
    sendWorkspaceMenuCommand(
      shownRenderer(BrowserWindow.getFocusedWindow()),
      channel,
      getFocusedWindowWorkspaceId(),
    );
  };

  const dockMenuController = createDockMenuController({
    createWindow: createDockWindow,
    getWindow: getDockWindow,
    closeWindow: () => closeDockWindow(),
    focusWindow: () => focusDockWindow(),
    readEnabledPreference: getDockEnabledLocalPref,
    writeEnabledPreference: (enabled) =>
      isShuttingDown ? Promise.resolve() : setDockEnabledLocalPref(enabled),
    onStateChange: () => {
      syncDockGlobalShortcuts(isDockLabEnabled() && getDockWindow() !== null);
      mainEvents.emit('dock-window-state-changed');
    },
  });
  // The dock's own Hide turns Notch dock off: hiding the dock and the Settings switch
  // are one setting. The dock closes at once, even if the save fails.
  setDockHideHandler(() => {
    void changeDockLabEnabled(false).catch((error: unknown) => {
      logger.warn('Failed to remember dock hide', { error });
    });
  });

  // Function to rebuild and set the application menu. Callers fire-and-forget
  // (`void rebuildMenu()`): the only await, in buildFileMenu, catches internally.
  setCustomViewsEnabled((await getLocalPref('labsCustomViews')) === true);
  try {
    await initializeInstalledViews(path.join(app.getPath('userData'), 'installed-views'));
  } catch (error) {
    logger.warn('Could not restore installed views. Continuing with Default.', error);
  }
  let startup = startupView(
    (await getLocalPref('desktopStartupView')) ?? (await getLocalPref('benchStartupView')),
  );
  const rebuildMenu = async () => {
    // Check if focused window is in a workspace (for enabling/disabling tab menu items)
    const inWorkspace = isFocusedWindowInWorkspace();
    const fileMenu = await buildFileMenu();

    // Build the Window menu items
    const windowMenuItems: Electron.MenuItemConstructorOptions[] = [
      { role: 'minimize', label: m.menu_minimize(), accelerator: 'CmdOrCtrl+M' },
      { role: 'zoom', label: m.menu_window_fill() },
      { type: 'separator' },
      ...(customViewsEnabled()
        ? [
            {
              label: m.desktop_startup_menu(),
              submenu: (
                [
                  ['restore', m.desktop_startup_restore()],
                  ...desktopViews.map((view): [StartupView, string] => [view.id, view.label()]),
                  ...desktopViews
                    .filter((view) => view.id === 'bench')
                    .map((): [StartupView, string] => ['both', m.bench_startup_both()]),
                ] satisfies [StartupView, string][]
              ).map(([mode, label]) => ({
                type: 'radio' as const,
                label,
                checked: startup === mode,
                click: () => {
                  startup = mode;
                  void setLocalPref('desktopStartupView', mode);
                },
              })),
            },
            { type: 'separator' as const },
          ]
        : []),
      // Show Intent Dock is the Notch dock setting (present wherever the dock is
      // available); the dock commands exist only while it is on.
      ...(isDockLabAvailable()
        ? dockWindowMenuItems({
            labEnabled: isDockLabEnabled(),
            dockShown: dockMenuController.isEnabled(),
            labels: {
              show: m.menu_show_intent_dock(),
              focus: m.menu_focus_intent_dock(),
              record: m.dock_shortcut_record_menu(),
              capture: m.browser_overflow_screenshot_label(),
              dictate: m.dock_shortcut_dictate_label(),
              unavailable: m.dock_shortcut_unavailable(),
            },
            hint: (action) => {
              const key = dockShortcutMenuKey(action);
              return key ? { available: dockShortcutAvailable(action), key } : null;
            },
            setNotchDock: changeDockLabEnabled,
            requestShortcut: (action) => void requestDockShortcut(action),
            warn: (error) => logger.warn('Failed to change the dock', { error }),
            refresh: () => void rebuildMenu(),
          })
        : []),
      {
        label: m.menu_select_previous_tab(),
        accelerator: 'CmdOrCtrl+[',
        enabled: inWorkspace,
        // Let the renderer preserve editor and terminal ownership.
        registerAccelerator: false,
        click: () => {
          const focusedWindow = BrowserWindow.getFocusedWindow();
          if (focusedWindow && !focusedWindow.isDestroyed()) {
            sendWorkspaceCommand('menu:select-previous-tab');
          }
        },
      },
      {
        label: m.menu_select_next_tab(),
        accelerator: 'CmdOrCtrl+]',
        enabled: inWorkspace,
        // Let the renderer preserve editor and terminal ownership.
        registerAccelerator: false,
        click: () => {
          const focusedWindow = BrowserWindow.getFocusedWindow();
          if (focusedWindow && !focusedWindow.isDestroyed()) {
            sendWorkspaceCommand('menu:select-next-tab');
          }
        },
      },
      { type: 'separator' },
    ];

    // Add 'Bring All to Front' only on macOS (role: 'front' is macOS-only)
    if (isMacOS) {
      windowMenuItems.push({ role: 'front', label: m.menu_bring_all_to_front() });
    }

    // Add the app's open windows to the Window menu, labeled by kind + backend.
    // External webview popups (OAuth/auth flows) are not app windows — skip them.
    const liveWindows = (BrowserWindow.getAllWindows() as BrowserWindowType[]).filter(
      (w) =>
        !w.isDestroyed() &&
        !isOffscreenWindow(w) &&
        !isBackgroundBrowserHostWindow(w) &&
        !isPrintWindow(w) &&
        !isWebviewPopupWindow(w) &&
        !isDockWindow(w) &&
        !isDockAnnotationWindow(w) &&
        !isDockCaptureEditorWindow(w) &&
        !isDesktopOverlayWindow(w) &&
        !isIntentAppWindow(w),
    );
    if (liveWindows.length > 0) {
      let connections: Awaited<ReturnType<typeof listConnections>> = [];
      try {
        connections = await listConnections();
      } catch {
        // Fall back to backend ids as labels
      }
      let guests: Awaited<ReturnType<typeof listGuestSessions>> = [];
      try {
        guests = await listGuestSessions();
      } catch {
        // Guest storage failure must not hide paired windows from the menu.
      }
      const entries = buildWindowMenuEntries(
        liveWindows.map((w) => ({
          windowId: w.id,
          isHud: isHudWindow(w) || isTrackedHudWindow(w),
          backendId: shownMachine(w),
          isFocused: w.isFocused(),
        })),
        connections,
        {
          mainWindowLabel: appName,
          hudLabel: m.menu_window_hud_label(),
          localBackendLabel: m.menu_window_localBackend_label(),
        },
        guests,
      );

      windowMenuItems.push({ type: 'separator' });
      for (const entry of entries) {
        windowMenuItems.push({
          label: entry.label,
          type: 'radio',
          checked: entry.checked,
          click: () => {
            const win = BrowserWindow.fromId(entry.windowId);
            if (win && !win.isDestroyed()) {
              if (win.isMinimized()) {
                win.restore();
              }
              win.focus();
            }
          },
        });
      }
    }

    // Build the Help menu items
    const helpMenuItems: Electron.MenuItemConstructorOptions[] = [];

    // About (all platforms) — carries the third-party license credits
    helpMenuItems.push({
      label: m.menu_about_app({ appName }),
      click: showAboutDialog,
    });

    // Check for Updates / Install CLI live in the app menu on macOS
    if (!isMacOS) {
      helpMenuItems.push({
        label: m.menu_check_for_updates(),
        click: async () => {
          logger.info('[Menu] Check for Updates clicked', { isDevMode });

          const { broadcastToRenderers } =
            await import('../features/auto-update/main/auto-update-broadcast');
          // Signal renderers to show toast immediately for responsive feedback
          broadcastToRenderers('auto-update:show-toast');

          if (isDevMode) {
            // In dev mode, auto-updater is not initialized
            // Send "up to date" notification directly
            logger.info('[Menu] Broadcasting auto-update:up-to-date to renderers');
            broadcastToRenderers('auto-update:up-to-date', {
              version: app.getVersion(),
              isDev: true,
            });
          } else {
            // In production, use the auto-update service
            try {
              const { autoUpdateService } =
                await import('../features/auto-update/main/auto-update.service');
              await autoUpdateService.checkForUpdatesManual();
            } catch (error) {
              logger.error('Failed to check for updates:', error as Error);
            }
          }
        },
      });
      helpMenuItems.push({
        label: m.menu_install_cli(),
        click: async () => {
          const mainWindow = getMainWindow();
          try {
            const result = await installIntentCli();
            if (result?.success) {
              if (mainWindow && !mainWindow.isDestroyed()) {
                await dialog.showMessageBox(mainWindow, {
                  type: 'info',
                  title: m.dialog_cli_install_title(),
                  message: result.message || m.dialog_cli_install_success(),
                });
              } else {
                await dialog.showMessageBox({
                  type: 'info',
                  title: m.dialog_cli_install_title(),
                  message: result.message || m.dialog_cli_install_success(),
                });
              }
            } else {
              dialog.showErrorBox(
                m.dialog_cli_install_failed_title(),
                result?.message || m.dialog_cli_install_failed_message(),
              );
            }
          } catch (error) {
            dialog.showErrorBox(
              m.dialog_cli_install_error_title(),
              error instanceof Error ? error.message : m.dialog_cli_install_error_fallback(),
            );
          }
        },
      });
    }
    helpMenuItems.push({ type: 'separator' });

    // Add Show Release Notes (cross-platform, works in dev too — the renderer
    // fetches on demand and falls back to "not available" when there are none)
    helpMenuItems.push({
      label: m.menu_show_release_notes(),
      click: async () => {
        const targetWindow = BrowserWindow.getFocusedWindow() ?? getMainWindow();
        const { sendShowReleaseNotes } =
          await import('../features/release-notes/main/release-notes.ipc');
        sendShowReleaseNotes(targetWindow, { notes: null });
      },
    });

    // Add Export Debug Logs (cross-platform)
    helpMenuItems.push({
      label: m.menu_export_debug_logs(),
      click: async () => {
        try {
          // Create the debug bundle
          const workspaceId = getFocusedWindowWorkspaceId();
          const bundlePath = await createDebugBundle(workspaceId);

          // Generate suggested filename with date
          const now = new Date();
          const dateStr = now.toISOString().split('T')[0]; // YYYY-MM-DD
          const timeStr = now.toTimeString().slice(0, 5).replace(':', ''); // HHmm
          const suggestedFilename = `intent-debug-${dateStr}-${timeStr}.zip`;

          // Show save dialog
          const { filePath, canceled } = await showSaveDialog(undefined, {
            defaultPath: suggestedFilename,
            filters: [{ name: m.dialog_zip_files_filter(), extensions: ['zip'] }],
          });

          if (canceled || !filePath) {
            // Clean up temp bundle
            try {
              await fs.promises.unlink(bundlePath);
            } catch {
              // Ignore cleanup errors
            }
            return;
          }

          // Move bundle to final location
          await fs.promises.copyFile(bundlePath, filePath);
          await fs.promises.unlink(bundlePath);

          logger.info('Debug bundle exported successfully', { filePath });
        } catch (error) {
          logger.error('Failed to export debug logs', error as Error);
        }
      },
    });

    // Add Sample intentd Process (daemon-side capture via debug.sampleStacks,
    // PROTOCOL §5.43). Hidden on a Windows FE whose daemon is same-host (UDS,
    // no saved remote) — it can never support sampling (#1889); the menu is
    // rebuilt on 'backend-connection-changed' so the gate tracks changes. Any
    // other unsupported daemon surfaces its own error through the dialog below.
    if (shouldShowStackSampleMenuItem(process.platform, isSameHostBackendActive())) {
      helpMenuItems.push({
        label: m.menu_sample_intentd_process(),
        click: async () => {
          let samplePath: string | undefined;
          try {
            // Capture the sample into a temp file (blocks for the sampling window)
            ({ filePath: samplePath } = await createStackSampleFile());

            // Generate suggested filename with date
            const now = new Date();
            const dateStr = now.toISOString().split('T')[0]; // YYYY-MM-DD
            const timeStr = now.toTimeString().slice(0, 5).replace(':', ''); // HHmm
            const suggestedFilename = `intentd-sample-${dateStr}-${timeStr}.txt`;

            // Show save dialog
            const { filePath, canceled } = await showSaveDialog(undefined, {
              defaultPath: suggestedFilename,
              filters: [{ name: m.dialog_text_files_filter(), extensions: ['txt'] }],
            });

            if (canceled || !filePath) {
              // Clean up temp sample
              try {
                await fs.promises.unlink(samplePath);
              } catch {
                // Ignore cleanup errors
              }
              return;
            }

            // Move sample to final location
            await fs.promises.copyFile(samplePath, filePath);
            try {
              await fs.promises.unlink(samplePath);
            } catch {
              // Ignore cleanup errors — the sample was already saved
            }

            logger.info('intentd stack sample exported successfully', { filePath });
          } catch (error) {
            logger.error('Failed to sample intentd process', error as Error);
            if (samplePath) {
              try {
                await fs.promises.unlink(samplePath);
              } catch {
                // Ignore cleanup errors
              }
            }
            dialog.showErrorBox(
              m.dialog_sample_intentd_failed_title(),
              error instanceof Error ? error.message : m.dialog_sample_intentd_failed_message(),
            );
          }
        },
      });
    }

    // Build the template based on platform
    const template: Electron.MenuItemConstructorOptions[] = [];

    // Add app menu only on macOS
    if (isMacOS) {
      template.push({
        label: appName,
        submenu: [
          { role: 'about', label: m.menu_about_app({ appName }) },
          {
            label: m.menu_check_for_updates(),
            click: async () => {
              logger.info('[Menu] Check for Updates clicked', { isDevMode });

              const { broadcastToRenderers } =
                await import('../features/auto-update/main/auto-update-broadcast');
              // Signal renderers to show toast immediately for responsive feedback
              broadcastToRenderers('auto-update:show-toast');

              if (isDevMode) {
                // In dev mode, auto-updater is not initialized
                // Send "up to date" notification directly
                logger.info('[Menu] Broadcasting auto-update:up-to-date to renderers');
                broadcastToRenderers('auto-update:up-to-date', {
                  version: app.getVersion(),
                  isDev: true,
                });
              } else {
                // In production, use the auto-update service
                try {
                  const { autoUpdateService } =
                    await import('../features/auto-update/main/auto-update.service');
                  await autoUpdateService.checkForUpdatesManual();
                } catch (error) {
                  logger.error('Failed to check for updates:', error as Error);
                }
              }
            },
          },
          { type: 'separator' },
          createSettingsMenuItem(m.menu_settings()),
          {
            label: m.menu_install_cli(),
            click: async () => {
              const mainWindow = getMainWindow();
              try {
                const result = await installIntentCli();
                if (result?.success) {
                  if (mainWindow && !mainWindow.isDestroyed()) {
                    await dialog.showMessageBox(mainWindow, {
                      type: 'info',
                      title: m.dialog_cli_install_title(),
                      message: result.message || m.dialog_cli_install_success(),
                    });
                  } else {
                    await dialog.showMessageBox({
                      type: 'info',
                      title: m.dialog_cli_install_title(),
                      message: result.message || m.dialog_cli_install_success(),
                    });
                  }
                } else {
                  dialog.showErrorBox(
                    m.dialog_cli_install_failed_title(),
                    result?.message || m.dialog_cli_install_failed_message(),
                  );
                }
              } catch (error) {
                dialog.showErrorBox(
                  m.dialog_cli_install_error_title(),
                  error instanceof Error ? error.message : m.dialog_cli_install_error_fallback(),
                );
              }
            },
          },
          { type: 'separator' },
          { role: 'services', label: m.menu_services() },
          { type: 'separator' },
          { role: 'hide', label: m.menu_hide_app({ appName }) },
          { role: 'hideOthers', label: m.menu_hide_others() },
          { role: 'unhide', label: m.menu_show_all() },
          { type: 'separator' },
          { role: 'quit', label: m.menu_quit_app({ appName }) },
        ],
      });
    }

    // Add standard menus (File, Edit, View, Window, Help)
    // Electron never localizes built-in role labels, so every role item gets
    // an explicit label from the message catalog. The Edit menu mirrors the
    // default `editMenu` role expansion for this Electron version
    // (per-platform structure included) with the roles kept for behavior.
    template.push(
      fileMenu,
      buildNativeEditMenu(isMacOS),
      buildNativeViewMenu(isMacOS, {
        views: windowViewOptions(BrowserWindow.getFocusedWindow()),
        websiteDarkMode: {
          enabled: isBrowserWebsiteDarkModeEnabled(),
          setEnabled: setBrowserWebsiteDarkModeEnabled,
        },
        reload: () => {
          const focusedWindow = BrowserWindow.getFocusedWindow();
          if (focusedWindow && !focusedWindow.isDestroyed()) {
            getShownRendererWebContents(focusedWindow).reload();
          }
        },
        toggleDevTools: () => toggleWindowDevTools(shownRenderer(BrowserWindow.getFocusedWindow())),
        zoom: (channel) => handleMenuZoom(channel, sendWorkspaceCommand),
      }),
      {
        label: m.menu_window(),
        submenu: windowMenuItems,
      },
      {
        label: m.menu_help(),
        submenu: helpMenuItems,
      },
    );

    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  };

  // Build initial menu (workspaces may not be loaded yet, will update later)
  void rebuildMenu();

  // Rebuild menu when a window gains focus to refresh recent workspaces
  let menuRebuildTimeout: NodeJS.Timeout | null = null;
  app.on('browser-window-focus', () => {
    // Debounce menu rebuilds to avoid excessive updates
    if (menuRebuildTimeout) {
      clearTimeout(menuRebuildTimeout);
    }
    menuRebuildTimeout = setTimeout(() => {
      void rebuildMenu();
      menuRebuildTimeout = null;
    }, 1000);
  });

  // Rebuild menu when the main-process locale changes (renderer synced a new
  // language preference over app:set-language-preference); the macOS about
  // panel's localized credits are re-applied for the same reason.
  mainEvents.on('main-locale-changed', () => {
    applyAboutPanelOptions();
    void rebuildMenu();
  });

  // Rebuild menu when the active backend changes (backend switch or boot
  // restore of a remote) — the Help ▸ Sample intentd Process item is gated on
  // win32 + local sidecar (#1889)
  mainEvents.on('dock-window-state-changed', () => {
    void rebuildMenu();
  });

  mainEvents.on('backend-connection-changed', () => {
    void rebuildMenu();
  });

  // A frame switched the machine it shows: its Window menu entry is labeled by it.
  mainEvents.on('machine-rail-shown-changed', () => {
    void rebuildMenu();
  });

  // Rebuild menu when connection records change (add/forget/rename/hostname
  // capture) so window entries pick up fresh backend labels
  mainEvents.on('connections-changed', () => {
    void rebuildMenu();
  });
  mainEvents.on('guest-sessions-changed', () => {
    void rebuildMenu();
  });

  // Rebuild menu when workspace state changes (enables/disables tab menu items)
  mainEvents.on('window-workspace-state-changed', () => {
    const openWorkspaceIds = getAllOpenWorkspaceIds();
    try {
      workspaceService.trimCachesToOpenWorkspaces(openWorkspaceIds);
    } catch (error) {
      logger.warn('Failed to trim inactive workspace caches', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    void rebuildMenu();
  });

  // Set up custom protocol handler for production builds
  if (!process.env.NODE_ENV || process.env.NODE_ENV === 'production') {
    setupAppProtocolHandler();
  }

  // workspace-asset:// is needed in both dev and production (note images)
  setupWorkspaceAssetProtocolHandler();

  // workspace-file:// is needed in both dev and production (workspace file images)
  setupWorkspaceFileProtocolHandler();

  // Stamp the requesting window's backend onto workspace media requests so a
  // workspace id shared across backends is served by the right daemon.
  setupWorkspaceMediaBackendHinting();

  // Patch ipcMain to automatically track all handlers for cleanup
  // In production, ipcMain.handle may be non-writable (as set above). The cleanup manager
  // now skips when non-writable/non-configurable, so this call is safe/no-op there.
  ipcCleanupManager.patchIPCMain();

  // Log IPC debug info on startup (development only)
  if (process.env.NODE_ENV === 'development') {
    // Export handler info after a delay to ensure all handlers are registered
    setTimeout(() => {
      exportHandlerDebugInfo().catch((error: unknown) =>
        logger.error('Failed to export IPC handler debug info:', error as Error),
      );

      // Get debug info and force save
      const debugInfo = ipcDebugTracker.getDebugInfo();
      if (debugInfo.missingHandlers.length > 0) {
        logger.warn(`Missing IPC handlers detected: ${debugInfo.missingHandlers.join(', ')}`);
      }

      // Force save debug data
      ipcDebugTracker.forceSave();
    }, 5000);
  }

  // Setup ONLY critical IPC handlers needed for initial render
  // This significantly improves startup time
  startupMetrics.start('criticalIPC');

  // Start the intentd sidecar daemon (if spawn policy allows). This MUST be the
  // first daemon-related step of the critical phase: the settings/config
  // services below issue JSON-RPC requests, and on a cold launch a request
  // against a not-yet-spawned daemon fails and arms the client's reconnect
  // backoff, stalling every later request behind it. Starting the sidecar
  // first also keeps it ahead of registerBackendHandlers() so the daemon is
  // ready before the first JSON-RPC client connection attempt. Adoption logic
  // (probe socket first) ensures we don't spawn when an external daemon is
  // already running.
  await startIntentdSidecar(process.env, app.isPackaged, process.resourcesPath, process.cwd());

  // Per-process memory sampling → console-output.log, so a debug bundle can
  // name the process that grew. Started after the daemon so the very first
  // sample already sees the sidecar and its agent children.
  startMemoryMonitor();

  // Initialize app settings service for branch prefix and other settings
  await initAppSettingsService();

  setupWorkspaceIPC();
  setupWorkspaceSummaryIPC();
  setupFileIPC();
  setupSystemIPC();
  setupDockEvidenceIPC();
  setupChatMediaIPC();
  setupChatScreenshotIPC();
  setupDockCaptureEditorIPC();
  // Copy/cut/paste of dock composer screenshots and recordings (dock window only).
  registerDockMediaClipboardIPC(getDockWindow);
  setupDevConsoleIPC(
    createDaemonLinks((backendId) => {
      try {
        return getBackendClientForId(backendId);
      } catch {
        return undefined;
      }
    }),
  );
  setupPowerStateIPC();
  watchUserIdle(powerMonitor, setPresenceUserIdle);
  await setupConfigIPC();
  registerFileDialogHandlers(); // In-app file chooser (INTENT_IN_APP_PICKER)
  if (inAppFileDialogsEnabled()) {
    // Website uploads in browser tabs use the in-app picker too.
    void import('../features/browser/main/embedded-browser-cdp-service').then(
      ({ embeddedBrowserCdp }) => embeddedBrowserCdp.setInAppFileChooser(pickFilesInApp),
    );
  }
  registerExternalEditorsHandlers(); // Needed for the native "Open with…" chooser
  registerWorkspacePRHandlers(); // Needed for PR operations
  registerMissingAgentHandlers(); // Needed for agent context operations
  registerDeepLinkHandlers(); // Needed for deep link and file operations
  registerTabWindowHandlers(); // Before any frame restores: saved tab windows register here

  // These handlers are called immediately on startup, so register them synchronously
  setupProviderModelsIPC(); // Needed for providers:get-models
  setupAuggieIPC(); // Needed for auggie:* session, user and MCP handlers
  // Feature codes gate experimental providers in provider availability. The
  // service init is async, so it is not awaited on the startup critical path.
  // (The feature-codes:* channels are answered by the renderer bridge seeder.)
  featureCodesService
    .init()
    .catch((error: unknown) => logger.error('Failed to initialize feature codes:', error as Error));
  setupProviderAvailabilityIPC(); // Needed for providers:get-availability
  setupEventsIPC(); // Needed for events:query
  registerSetupScriptsHandlers(); // Needed for onboarding setup scripts
  registerAcceptChangesHandlers(); // Needed for the Changes sidebar on workspace open

  setupTerminalIPC(); // Needed for CLI blocks in notes (includes get-buffer handler)
  registerChatExportHandlers(); // Needed for chat export functionality
  registerDebugExportHandlers(); // Needed for debug log export functionality

  // Pass the shared ConfigManager to workspace rules service
  const configManager = getConfigManager();
  await setupWorkspaceRulesIPC(configManager || undefined); // Needed for initial agent system prompt
  setupAutoUpdateIPC(); // Needed for auto-update IPC on startup
  setupReleaseNotesIPC(); // Needed for the Help ▸ Show Release Notes fetch
  setupRecentAgentsIPC(); // Needed for the recent-agent switcher in every window
  setupIntentAppsIPC(); // Intent apps (Labs): app library, app windows, open entry
  void setupAppLauncherIPC(); // The Apps launcher asked for by `--open-app-launcher`

  // The daemon owns PATH discovery. Seed only after starting/adopting it (at
  // the top of this phase), and retry briefly while a newly spawned sidecar
  // creates its socket.
  await seedPathFromHostEnv();

  // Fill in the bundled sidecar's build commit on the About box now that the
  // daemon is up (fire-and-forget; see refreshAboutPanelIntentdVersion above).
  void refreshAboutPanelIntentdVersion();

  registerCollaborationAuthHandlers();
  registerProviderAuthCallbackHandlers();
  registerCloudAccountHandlers(); // Intent account sign-in (hidden feature code)
  registerBackendHandlers(); // Needed for live JSON-RPC transport (workspaces domain)
  registerWorkspaceTransferHandlers(); // Workspace transfer relay (wizard steps 3–4)
  registerWorkspaceImportHandlers(); // Import Workspace from File (File menu)
  registerRemoteMachinesHandlers(); // Make a machine available to the current backend
  registerPairLinkHandlers(); // Add a machine or node from a pasted intent:// link
  registerSshSetupHandlers(); // Set up a new machine over SSH (Labs)

  // Every critical handler a renderer invokes on boot now exists: let the
  // window creators in ./window.ts proceed (they all await this gate).
  // The dock lab is main-owned and on by default; the dock restores only while it is on.
  await initializeDockShortcutSettings();
  initializeDockContextFeed();
  await loadDockLabEnabled();
  registerDockLabHandlers({
    show: () => dockMenuController.setEnabled(true),
    hide: () => dockMenuController.dismiss(),
    onChange: () => {
      syncDockGlobalShortcuts(isDockLabEnabled() && getDockWindow() !== null);
      void rebuildMenu();
    },
    restore: () => dockMenuController.restore(),
    isDock: (sender) => getDockWindow()?.webContents === sender,
  });
  // The machine rail is main-owned and on by default.
  await loadMachineRailEnabled();
  // Notification clicks and new machines go to the frame focused last.
  trackFrameFocus();
  registerMachineRailHandlers({
    refreshViewMenu: () => void rebuildMenu(),
    restartForViewChange: () => {
      if (isShuttingDown || isInstallingUpdate) return;
      restartForViewChange = true;
      app.quit();
    },
    listMachineIds: listMachineRailCandidateIds,
    connect: connectBackendClient,
    isConnected: isBackendClientConnected,
    onConnected: (listener) =>
      onAnyBackendStatus((backendId, status) => {
        if (status === 'connected') listener(backendId);
      }),
    retry: retryBackendConnection,
    disconnect: (backendId) => {
      if (!isShuttingDown) disconnectBackendClient(backendId);
    },
    readDirectory: readMachineRailDirectory,
    fetchBenchWorkspaces: fetchBenchWorkspacesForMachine,
    updateBackend: triggerMachineRailBackendUpdate,
  });
  onAnyBackendNotification(handleBenchWorkspaceEvent);
  await initializeAssistantGlobalShortcut();
  markRendererWindowsAllowed();
  await startDockLab();
  syncDockGlobalShortcuts(isDockLabEnabled() && getDockWindow() !== null);
  void rebuildMenu();

  startupMetrics.end('criticalIPC');

  logger.info('Critical IPC handlers registered, creating window');

  // Setup remaining IPC handlers asynchronously after window is shown
  // Using setImmediate to not block the main thread
  setImmediate(async () => {
    startupMetrics.start('secondaryIPC');
    logger.info('Setting up secondary IPC handlers in background');

    void deleteRetiredLocalPrefs();
    setupFirstVisitStateIPC();
    setupPanelLayoutHistoryIPC();
    setupUserActivityIPC();
    registerVoiceLocalHandlers(); // Local OS transcription (macOS speech helper)

    // MINIMAL REFACTOR: Commenting out duplicate IPC handler
    registerAgentContextHandlers();

    // setupTerminalIPC(); // Already called in critical IPC setup
    setupLogIPC();
    // setupEventsIPC(); // Already called in critical IPC setup
    // registerAcceptChangesHandlers(); // Already called in critical IPC setup
    setupRulesIPC();
    // Token usage is daemon-owned (workspace.getTokenUsage, PROTOCOL §5.23);
    // the renderer reads it directly over the JSON-RPC bridge.
    // setupWorkspaceRulesIPC(); // Already called in critical IPC setup
    // registerSetupScriptsHandlers(); // Already called in critical IPC setup

    // Setup notification IPC handlers
    setupNotificationIPC();

    // Start the app-wide notification service — one global agent:idle
    // subscription covering all workspaces (PROTOCOL.md §6.1: omitting
    // workspaceId subscribes to events from every workspace).
    try {
      getNotificationService().start();
    } catch (error) {
      logger.warn('Failed to start notification service', {
        error: error instanceof Error ? error.message : String(error),
      });
    }

    // setupAutoUpdateIPC(); // Already called in critical IPC setup
    // Initialize auto-updater in production. Runs BEFORE any awaited step in
    // this task so the GET_STATE boot gate is always settled — a rejection in
    // a later awaited import must not leave boot-time GET_STATE waiters
    // hanging. (auto-update.ipc is statically imported above, so this dynamic
    // import is a cache hit.)
    const { initializeAutoUpdater, markAutoUpdaterNotInitialized } =
      await import('../features/auto-update/main/auto-update.ipc');
    if (process.env.NODE_ENV !== 'development' && process.env.TESTING !== 'true') {
      // Initialize regardless of whether a window exists yet
      // (intent-hq/monorepo#1848): this setImmediate task can run before
      // window creation — the outer flow awaits getActiveId() first, which
      // yields the event loop — and gating on the window used to skip
      // initialization for the whole session, leaving manual checks to die in
      // the watchdog timeout. Renderer notifications broadcast to whatever
      // windows are live at send time.
      initializeAutoUpdater();
    } else {
      // Dev mode: the updater never initializes — unblock boot-time
      // GET_STATE waiters so they answer the default state.
      markAutoUpdaterNotInitialized();
    }

    // Setup browser debugger IPC handlers for CDP access to embedded browser tabs
    const { registerBrowserHandlers } = await import('../features/browser/main/browser.ipc');
    setBackgroundBrowserHostCreator(createBackgroundBrowserHostWindow);
    registerBrowserHandlers();

    // Show this version's release notes on the first launch after an update.
    // Packaged builds only — a dev build's version is never a published tag.
    // Run regardless of whether a window exists yet (intent-hq/monorepo#3054,
    // same race as #1848 above): this setImmediate task can run before window
    // creation, and gating on the window skipped the check — and the pref
    // advance — for the whole session. Open windows are enumerated at send
    // time inside the check; with no window the notes park as pending for
    // the renderers' get-pending path.
    if (app.isPackaged) {
      const { initializeReleaseNotesOnStartup } =
        await import('../features/release-notes/main/release-notes.ipc');
      void initializeReleaseNotesOnStartup();
    }

    // Setup development-only IPC handlers
    if (process.env.NODE_ENV === 'development') {
      // Debug tools for testing backend-initiated flows
      const { setupDebugIPC } = await import('../features/debug/main/debug.ipc');
      setupDebugIPC();
    }

    // Event-triggered handlers (message delivery, auto-commit) are now sagas
    // forked from workspaceEventsSaga — no manual registration needed.

    // Legacy workspace-location migration removed — the daemon owns workspace
    // directories (PROTOCOL.md §5.1); the FE no longer moves data on disk.

    // Clean up stale temp files from ~/.intent/tmp (from crashed/killed agents)
    try {
      const result = await cleanupStaleTempFiles();
      if (result.removed > 0) {
        logger.info('Cleaned up stale temp files on startup', result);
      }
    } catch (error) {
      logger.debug('Error cleaning up stale temp files', { error });
    }

    // Auto-repair CLI symlink on startup (production only, silent)
    try {
      await autoRepairCliSymlink();
    } catch (error) {
      logger.debug('Error auto-repairing CLI symlink on startup', { error });
    }

    // RTK detection and prompt injection moved daemon-side (intentd PR #190).
    // The FE-local rtk-detector.ts module and its hydration are no longer used.

    startupMetrics.end('secondaryIPC');
    logger.info('All secondary IPC handlers registered successfully');
  });

  // Create window(s) immediately after critical handlers
  // This shows the window much faster to the user
  // Guard against second instance creating a window
  if (!isSecondInstance) {
    startupMetrics.start('createWindow');

    // Intent apps: `--open-app <id>` or `intent://app/<id>` opens the app once
    // the host is ready; an app link is never a renderer deep link.
    const openAppArg = findOpenAppRequest(process.argv);
    if (openAppArg) requestOpenApp(openAppArg.appId);
    if (hasOpenAppLauncherRequest(process.argv)) requestOpenAppLauncher();

    // Check for intent:// deep link in process.argv (cold start)
    const rawIntentUrlArg = findIntentUrl(process.argv);
    const intentUrlArg =
      rawIntentUrlArg !== undefined && isOpenAppLink(rawIntentUrlArg) ? undefined : rawIntentUrlArg;
    const isPairLinkArg =
      intentUrlArg !== undefined && (isMainOnlyLinkUri(intentUrlArg) || isInviteUri(intentUrlArg));

    // A pair or invite link is handled fully in the main process: park it now
    // and let the pending-URL pass after window creation route it to its
    // handler. It is never embedded in the renderer load URL — createWindow
    // skips it.
    if (intentUrlArg !== undefined && isPairLinkArg) {
      await deepLinkHandler.handleDeepLink(intentUrlArg, null);
    }

    // Try to restore the saved frames (unless we have a deep link to
    // process, which keeps its single-window bypass — pair links are exempt:
    // they embed nothing in a window, so a pair cold start restores frames
    // normally and then connects/foregrounds the linked backend on top).
    // Each frame reopens with the machines whose pooled client can be built
    // (fail-soft — an unreachable machine still gets its view behind the
    // stopped overlay). Frames showing the last-used machine (persisted
    // activeId, legacy field) restore first and provide the main window.
    let bootBackendId = await getActiveId();
    // Saved frames drop machines that are no longer saved (fail-soft: a
    // failed listing keeps every machine).
    try {
      const [savedIds, selfIds] = await Promise.all([
        listSavedMachineIds(),
        listSelfMachineIds().catch(() => [] as string[]),
      ]);
      setSelfMachineIds(selfIds);
      setSavedMachineIds(savedIds);
      if (selfIds.includes(bootBackendId)) {
        bootBackendId = LOCAL_CONNECTION_ID;
      }
    } catch (error) {
      logger.warn('Could not list saved machines; keeping every machine of the saved frames', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    const restored =
      intentUrlArg && !isPairLinkArg
        ? false
        : await restoreAllBackendWindowSessions(
            bootBackendId,
            connectBackendClient,
            customViewsEnabled() ? startup : 'restore',
          );
    if (!restored) {
      // Nothing saved (or a deep link): one frame on the persisted active
      // machine, or the local one for an `open` link (the `intent` CLI's
      // folder, or a workspace id) or when the active client cannot be built.
      const coldStartWantsLocal =
        intentUrlArg !== undefined &&
        !isPairLinkArg &&
        deepLinkHandler.parseDeepLink(intentUrlArg)?.type === 'open';
      const windowBackendId = await resolveBootWindowBackendId({
        activeId: bootBackendId,
        wantsLocal: coldStartWantsLocal,
        connect: connectBackendClient,
        onFallback: (backendId, error) => {
          logger.warn('Boot backend has no connectable client; opening a local window', {
            backendId,
            error: error instanceof Error ? error.message : String(error),
          });
        },
      });
      await createWindow(
        windowBackendId,
        intentUrlArg || !customViewsEnabled() ? 'restore' : startup,
      );
    }

    startupMetrics.end('createWindow');
  }
  bootWindowsGate.release();

  try {
    const result = configureIntentProtocolClient(app, isIsolatedTestBuild());
    if (result === 'failed') {
      logger.warn('Could not configure the intent:// protocol handler');
    } else {
      logger.info('Configured intent:// protocol handler', { result });
    }
  } catch (error) {
    logger.warn('Failed to configure intent:// protocol handler:', error);
  }

  // Route any deep link URL that arrived before the window was ready (macOS
  // delivers a cold-start link via open-url, not argv) through the same
  // routing as a warm link, so an `open` link still reaches a local window.
  const mainWindow = getMainWindow();
  if (mainWindow && !mainWindow.isDestroyed()) {
    const pendingUrl = deepLinkHandler.takePendingUrl();
    if (pendingUrl) await createWindowForDeepLink(pendingUrl, deepLinkHandler);
  }
  // From here on a link that finds no window must open one rather than park:
  // nothing drains the pending slot after this pass.
  deepLinkStartupPassDone = true;

  // Log initial startup metrics
  try {
    startupMetrics.end('total');
    startupMetrics.logSummary();
  } catch (error) {
    logger.error('Failed to log startup metrics:', error);
  }

  // Post-window setup (HTTP MCP server removed; renderer is mock-driven)
  (async () => {
    // Setup handlers that require the window to exist
    // PERFORMANCE OPTIMIZATION: Run in parallel since they're independent
    try {
      startupMetrics.start('postWindowIPC');
    } catch (error) {
      logger.warn('Failed to start postWindowIPC metric:', error);
    }

    const mainWindow = getMainWindow();
    if (!mainWindow) {
      logger.error('Main window unavailable during post-window setup; skipping');
      return;
    }

    try {
      startupMetrics.end('postWindowIPC');
    } catch (error) {
      logger.warn('Failed to end postWindowIPC metric:', error);
    }

    // The legacy self-connecting bridge is opt-in because connecting Electron to
    // its own CDP endpoint can trigger a native SIGTRAP. External CDP remains enabled.
    if (isCdpMcpBridgeEnabled(process.env)) {
      startupMetrics.start('cdpMcpServer');
      try {
        const { CdpMcpBridge } = await import('./cdp-mcp-bridge');
        cdpMcpServer = new CdpMcpBridge();
        await cdpMcpServer.start();
        logger.info('CDP MCP Server started for debugging');
      } catch (error) {
        logger.warn(
          'CDP MCP Server failed to start, continuing without it',
          error instanceof Error ? error : new Error(String(error)),
        );
        // Don't fail app startup if CDP server fails
      }
      startupMetrics.end('cdpMcpServer');
    }

    // Final metrics summary after all async operations
    setTimeout(() => startupMetrics.logSummary(), 2000);
  })().catch((error: unknown) => logger.error('Post-window setup failed:', error as Error));
});

// Boot threw before reaching the window-creation block: log it, then never
// leave an awaiting activate handler or window creator hung. This release is
// deliberately fail-open: a boot error before `registerBackendHandlers()` still
// lets a renderer open so the app stays reachable, at the cost that the renderer
// may then hit missing IPC handlers. A fail-closed gate would leave a live
// process with zero windows and no user-visible signal. `finally` keeps the
// rejection observable by the process-level unhandled-rejection handler, as
// before.
void bootFlow.catch((error: unknown) => {
  logger.error(
    'Boot flow rejected before window creation; releasing renderer-window gate fail-open',
    error instanceof Error ? error : new Error(String(error)),
  );
});
void bootFlow.finally(() => {
  bootWindowsGate.release();
  markRendererWindowsAllowed();
});

// This window-all-closed handler was duplicated and has been removed.
// The proper handler is defined below at line 448.

// The running-agent confirmation prompt lives in quit-confirmation.ts so the
// auto-update service can run it BEFORE quitAndInstall() without importing
// this module (index.ts imports auto-update.service.ts — importing back would
// be circular). Shared between `before-quit` (Cmd+Q path) and
// `window-all-closed` (non-macOS last-window-close path) so both paths honor
// the prompt.

app.on('before-quit', async (event: Electron.Event) => {
  logger.info('App before-quit event triggered');
  const restart = restartForViewChange;
  restartForViewChange = false;

  // Only prevent default and run gracefulShutdown if we're not already shutting down
  if (!isShuttingDown) {
    event.preventDefault();

    // Save the frames now that quit is prevented.
    // Must be called AFTER event.preventDefault() because saveOpenWindowSessions
    // is async and preventDefault must be called synchronously within the event
    // handler.
    await saveOpenWindowSessions();

    // Skip the prompt when quitting to install an update: installUpdate()
    // already ran the confirmation while the windows were still open, so
    // re-prompting here would double-prompt the confirmed install path.
    if (!isInstallingUpdate) {
      const proceed = await confirmQuitWithRunningAgents();
      if (!proceed) {
        return;
      }
    }

    if (restart && !isInstallingUpdate && !isShuttingDown) app.relaunch();
    await gracefulShutdown();
  }
});

app.on('window-all-closed', async () => {
  // On macOS the app stays alive after all windows are closed.
  // Clear the saved frames so that clicking the dock icon opens a single
  // fresh window instead of restoring every window the user just closed.
  // Guard with !isShuttingDown so that an intentional quit (Cmd+Q) — which
  // already saved the frames in before-quit — doesn't lose them.
  if (process.platform === 'darwin' && !isShuttingDown && !isInstallingUpdate) {
    // Also wipes the in-memory last-known frames, so a pending debounced
    // saver cannot resurrect the layout just discarded.
    discardSavedWindowFrames();
    logger.info('Cleared saved frames (all windows manually closed on macOS)');
  }

  // On non-macOS this handler runs the full backend teardown (persist, kill
  // providers, stop MCP servers) before calling app.quit(). By the time
  // app.quit() emits `before-quit`, providers are already dead and the prompt
  // there sees zero active streams. So we must run the running-agent prompt
  // HERE, before any teardown, on the non-macOS last-window-close path.
  // If the user cancels, re-open a fresh window so the app is still reachable
  // (on Windows/Linux there are no windows left) and return early without
  // tearing anything down or calling app.quit().
  if (process.platform !== 'darwin' && !isShuttingDown && !isInstallingUpdate) {
    const proceed = await confirmQuitWithRunningAgents();
    if (!proceed) {
      logger.info('window-all-closed quit cancelled; re-opening a window');
      try {
        await createWindow();
      } catch (err) {
        logger.error(
          // i18n-ignore (developer log message)
          'Failed to re-open window after cancelled quit',
          err instanceof Error ? err : new Error(String(err)),
        );
      }
      return;
    }
    // Persist the frames before handing off to gracefulShutdown().
    // gracefulShutdown() calls app.exit(0), which skips `before-quit` entirely,
    // so the saveOpenWindowSessions() call inside the before-quit handler never
    // fires on this non-macOS last-window-close path. Without this explicit
    // save, window positions/state for the just-closed windows would be lost
    // on next launch. The debounced background saver (1s) is best-effort and
    // may not have captured the final state; always flush synchronously here.
    try {
      await saveOpenWindowSessions();
    } catch (err) {
      logger.error(
        // i18n-ignore (developer log message)
        'Failed to save window frames on window-all-closed',
        err instanceof Error ? err : new Error(String(err)),
      );
    }
    // Delegate the confirmed-quit teardown to gracefulShutdown(), which is the
    // same path before-quit (Cmd+Q) uses. gracefulShutdown() sets
    // isShuttingDown=true internally (so any subsequent before-quit is a
    // no-op), runs the full cleanup ordering — including the items only it
    // performs (cleanupTerminals + settling delay,
    // cleanupAutoUpdater) — and
    // then calls app.exit(0). Delegating here (instead of running a bespoke
    // partial teardown and calling app.quit()) prevents before-quit re-entry
    // that otherwise showed a second running-agent prompt and ran a duplicate
    // teardown, while still performing the gracefulShutdown-only cleanup the
    // older app.quit()→before-quit hop was relied upon to do.
    await gracefulShutdown();
    return;
  }

  // Terminal cleanup is NOT done here — app.quit() (line 2692) triggers
  // before-quit → gracefulShutdown() which already calls cleanupTerminals()
  // with a proper settling delay. Calling it here too caused a double-cleanup
  // race that could crash conpty's native thread.

  // Cleanup IPC debug tracker
  ipcDebugTracker.dispose();

  // Cleanup all IPC handlers
  ipcCleanupManager.cleanupAll();

  // Agent lifecycle is owned by the intentd daemon; no main-process agent
  // backend remains to shut down here.

  // Stop CDP MCP Server
  if (cdpMcpServer) {
    try {
      await cdpMcpServer.stop();
      logger.info('CDP MCP Server stopped');
    } catch (error) {
      logger.error(
        // i18n-ignore (developer log message)
        'Error stopping CDP MCP Server:',
        error instanceof Error ? error : new Error(String(error)),
      );
    }
  }

  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// Handle intent:// protocol URLs on macOS
// This is called when the user opens an intent:// URL (e.g., from a link or command line)
app.on('open-url', async (event: Electron.Event, url: string) => {
  event.preventDefault();
  logger.info('Received open-url event:', { url: scrubToken(url) });

  // Intent apps: `intent://app/<id>` opens (or focuses) the app window.
  if (isOpenAppLink(url)) {
    const appId = parseOpenAppLink(url);
    if (appId) requestOpenApp(appId);
    return;
  }

  // Pair links bypass the renderer/window pipeline entirely: handled in the
  // main process whenever the app is ready — the flow needs no existing
  // window (the confirm dialog can show parentless and openBackendWindow
  // creates its own window), which covers macOS staying alive with zero
  // windows open. Before ready, parked as pending for the startup pass.
  if (isMainOnlyLinkUri(url)) {
    await routePairLinkFromOs(url, (pending) => deepLinkHandler.handleDeepLink(pending, null));
    return;
  }
  // Invite links follow the same main-process-only route as pair links.
  if (isInviteUri(url)) {
    await routeInviteLinkFromOs(url, (pending) => deepLinkHandler.handleDeepLink(pending, null));
    return;
  }

  // With a live main window, route the deep link now (settings/create go to
  // that window; other types open a new one — the creator itself awaits the
  // renderer-window gate). Without one, park the URL for the startup pass so
  // it can be embedded in the boot window's load URL.
  // After startup (e.g. macOS with every window closed but the app still in
  // the dock) route it anyway: the router opens a window when none exists.
  const mainWindow = getMainWindow();
  if (deepLinkStartupPassDone || (mainWindow && !mainWindow.isDestroyed())) {
    await createWindowForDeepLink(url, deepLinkHandler);
  } else {
    logger.info('No main window yet, storing URL for later processing');
    await deepLinkHandler.handleDeepLink(url, null);
  }
});

// Handle intent:// protocol URLs on Windows/Linux (second instance)
// This is called when the user tries to open the app again with an intent:// URL
let isSecondInstance = false;

// Send this launch's own argv: the forwarded `commandLine` has Chromium's
// switches inserted before the first positional argument (see ./second-instance.ts).
const gotTheLock = app.requestSingleInstanceLock(secondInstanceData(process.argv));
if (!gotTheLock) {
  // Another instance already holds the SingletonLock in this userData directory.
  // Log which path is contended before quitting so this isn't a silent no-op — a
  // common failure mode when a foreign Electron dev app shares the same userData dir.
  const contendedUserData = app.getPath('userData');
  // i18n-ignore (developer log message)
  const message = `Another instance is already running; SingletonLock in userData=${contendedUserData} is held. Exiting.`;
  console.error(`[Main] ${message}`);
  try {
    logger.error(message, { userData: contendedUserData });
  } catch {
    // logger may not have a transport wired up this early on some platforms
  }
  isSecondInstance = true;
  // An AppImage unmounts when this process exits: stop the helpers first so none
  // faults on the vanished image, then exit without running the quit flow.
  if (process.platform === 'linux' && process.env.APPIMAGE) stopHelperProcessesBeforeExit();
  app.exit(0);
} else {
  app.on('second-instance', async (_e: unknown, argv: string[], _cwd: string, data: unknown) => {
    const commandLine = secondInstanceArgv(argv, data);
    logger.info('Received second-instance event:', { commandLine: commandLine.map(scrubToken) });

    // Intent apps: `intent --open-app <id>` or `intent://app/<id>` (the Intent OS
    // top bar and apps helper) open or focus the app window only.
    const openApp = findOpenAppRequest(commandLine);
    if (openApp) {
      requestOpenApp(openApp.appId);
      return;
    }
    if (commandLine.some(isOpenAppLink)) return;
    // The Intent OS top bar's Apps button: the launcher in the most recent window.
    // With no workspace window left (only app windows), restore or create one
    // first (`true`: an explicit request, never ignored); its renderer takes the
    // waiting request when it mounts.
    if (hasOpenAppLauncherRequest(commandLine)) {
      await activateIntent(true);
      requestOpenAppLauncher();
      return;
    }

    // A web page sent from the OS (Intent OS routes xdg-open here).
    const webUrl = findOpenUrlArg(commandLine);
    if (webUrl) {
      await openWebUrlFromOs(webUrl);
      return;
    }

    // Look for intent:// URL in command line arguments
    const deepLinkUrl = findIntentUrl(commandLine);

    if (deepLinkUrl) {
      logger.info('Found deep link URL in second instance:', { url: scrubToken(deepLinkUrl) });
      if (isMainOnlyLinkUri(deepLinkUrl)) {
        // Pair links go straight to the main-process handler — the first
        // instance is already running, so no parking or window is needed.
        await handlePairDeepLink(deepLinkUrl);
      } else if (isInviteUri(deepLinkUrl)) {
        await handleInviteDeepLink(deepLinkUrl);
      } else {
        // Route once startup has finished or a main window exists; the router
        // opens a window when none is left (any new window it creates awaits
        // the renderer-window gate). Before that, park it for the startup pass.
        const mainWindow = getMainWindow();
        if (deepLinkStartupPassDone || (mainWindow && !mainWindow.isDestroyed())) {
          await createWindowForDeepLink(deepLinkUrl, deepLinkHandler);
        } else {
          await deepLinkHandler.handleDeepLink(deepLinkUrl, null);
        }
      }
    } else {
      // No deep link, just focus the existing window
      const mainWindow = getMainWindow();
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) {
          mainWindow.restore();
        }
        mainWindow.focus();
      }
    }
  });
}

/**
 * Bring Intent forward as it was: focus the last window, or restore the saved
 * session when none is open. Waits for the boot flow's window creation first, so
 * a first-launch activate becomes a focus of the boot window rather than a
 * duplicate; the IPC-readiness wait lives inside the creators (see
 * ./app-activate.ts). An OS activation is ignored during a capture, and while the
 * dock has focus by its own doing (pointer on it, or Intent just focused it), since
 * that can activate the process; a launcher or Dock-icon reopen still shows Intent.
 * The dock's own request (`fromDock`, a header double-click) always does.
 */
function activateIntent(fromDock: boolean) {
  return handleActivate<BrowserWindowType>({
    whenBootWindowsReady: () => bootWindowsGate.ready,
    shouldIgnoreActivation: () => {
      if (fromDock) return false;
      const focused = BrowserWindow.getFocusedWindow();
      if (!focused) return false;
      // A capture in progress: never reveal a workspace behind it.
      if (isDockAnnotationWindow(focused)) return true;
      // The capture editor Intent just opened is not a request to bring a workspace
      // window over it; a reopen while it has focus still is.
      if (isDockCaptureEditorWindow(focused) && isDockCaptureEditorFocusOwnDoing()) return true;
      // The dock: only its own focusing (pointer on it, or Intent just focused it) is
      // not a request for the main app; a launcher or Dock-icon reopen is.
      return isDockWindow(focused) && isDockFocusOwnDoing();
    },
    getAllWindows: () =>
      getAppWindows().filter(
        (window: BrowserWindowType) =>
          !isDockWindow(window) &&
          !isDockAnnotationWindow(window) &&
          !isDockCaptureEditorWindow(window) &&
          !isDesktopOverlayWindow(window) &&
          !isIntentAppWindow(window),
      ),
    getMainWindow,
    getClaimedWindow: () => getActivationFocusClaim<BrowserWindowType>(),
    focusWindow: (targetWindow) => {
      if (targetWindow.isMinimized()) targetWindow.restore();
      targetWindow.show();
      targetWindow.focus();
    },
    getActiveId,
    restoreSessions: (backendId) =>
      restoreAllBackendWindowSessions(backendId, connectBackendClient),
    createWindow,
  });
}

app.on('activate', async () => {
  if (isSecondInstance) return;
  await activateIntent(false);
});
registerDockActivateAppHandler(() => activateIntent(true));
