/**
 * Central registry of all IPC channels in the application
 * This is the single source of truth for IPC channel names
 *
 * When adding new IPC channels:
 * 1. Add them here in the appropriate section
 * 2. Run 'npm run generate:ipc-channels' to update the preload allowed list
 * 3. The preload script will automatically allow the new channels
 *
 * A request channel that main owns is declared with `forwarded(channel, browserFallback)`.
 * The shared forwarded-channels seeder then hands every call to main verbatim, and
 * answers `browserFallback(payload)` where no desktop bridge exists (browser build,
 * tests). Write a custom seeder only when the browser build needs more than that.
 */
import type { ProviderAuthCallbackRelayResult } from './provider-auth-flow';
import type { SshSetupDefaults, SshSetupStartResult } from './types/machine-setup';
import type { CloudAccountSnapshot } from './types/cloud-account';
import type { MachineRailState } from './types/machine-rail';
import type { PairLinkCommitResult } from './types/pair-link';
// Type-only: types/connections imports this module at runtime.
import type {
  LOCAL_CONNECTION_ID,
  OpenConnectionParams,
  OpenConnectionResult,
  WorkspaceCardsResult,
} from './types/connections';

/** What a forwarded channel answers when there is no desktop bridge. */
export type BrowserFallback = (payload: unknown) => unknown;

const forwardedChannels = new Map<string, BrowserFallback>();

/** Channels declared with `forwarded()`, in declaration order. */
export const FORWARDED_IPC_CHANNELS: ReadonlyMap<string, BrowserFallback> = forwardedChannels;

/** Mark a main-owned request channel; see the module comment. Returns `channel`. */
function forwarded<C extends string>(channel: C, browserFallback: BrowserFallback): C {
  if (forwardedChannels.has(channel)) {
    throw new Error(`IPC channel '${channel}' is already marked forwarded`);
  }
  forwardedChannels.set(channel, browserFallback);
  return channel;
}

const LOCAL: typeof LOCAL_CONNECTION_ID = 'local';

// Main owns the rail; without it there is one machine and the lab is off.
const machineRailOff = (): MachineRailState => ({
  enabled: false,
  machineIds: [LOCAL],
  selectedId: LOCAL,
  shownId: LOCAL,
  pendingId: '',
  degradedIds: [],
});
// No desktop app holds an app library or app windows.
const intentAppsOff = () => ({
  labEnabled: false,
  supported: false,
  packages: false,
  privileged: false,
  homeDir: null,
  apps: [],
  openAppIds: [],
  error: null,
  revokeFailure: null,
});
const intentAppsUnavailable = () => ({
  ok: false,
  error: { code: 'not-supported', message: 'Intent apps need the desktop app' },
});
const ok = () => ({ ok: true });
// Intent account sign-in is main-owned and desktop-only (Labs).
const cloudAccountOff = (): CloudAccountSnapshot => ({
  labEnabled: false,
  account: { status: 'signed-out', problem: null },
});
const notOk = () => ({ ok: false });
const emptyList = () => [];
// No main process holds saved machines: every other machine reads as not added.
const unknownBackend = () => ({ status: 'unknown-backend' }) satisfies WorkspaceCardsResult;
const connectFailed = () => ({ status: 'failed', reason: 'connect-failed' });
// No main process to test a pair link or hold its credential: nothing is kept.
const pairLinkFailed = () => ({ ok: false, code: 'failed' }) satisfies PairLinkCommitResult;
// Fire-and-forget or guarded callers: no main process, nothing to do.
const none = () => undefined;
// No main process queues intent:// links for a browser window.
const noDeepLinks = () => ({ actions: [] });
const dockPointerUnsupported = () => ({ success: false, supported: false });
const dockNotShown = () => ({ shown: false });
// The browser build reports the DOM Fullscreen API state instead.
const fullScreenFromDocument = () => ({
  success: true,
  fullScreen: typeof document !== 'undefined' && !!document.fullscreenElement,
});
const autoUpdateUnavailable = () => ({
  success: false,
  error: { message: 'Auto-update is not available in this build' },
});
// The client reads this as "no notes" and the modal renders its fallback.
const releaseNotesUnavailable = () => ({
  success: false,
  error: { message: 'Release notes are not available in this build' },
});
// The note-read saga treats it as "nothing unread computed": no badges, never a throw.
const userActivityUnavailable = () => ({
  success: false,
  error: 'User-activity read tracking is not available in this build',
});
// Browser builds fall back to a Blob download when there is no native save dialog.
const saveMarkdownUnavailable = () => ({
  success: false,
  unsupported: true,
});
const openInDefaultAppUnavailable = () => ({
  success: false,
  error: {
    code: 'OPEN_IN_DEFAULT_APP_UNAVAILABLE',
    message: 'Opening files in the default app is not available in this build',
  },
});
// Browser builds fall back to window.print() when there is no desktop print window.
const printFileUnavailable = () => ({
  success: false,
  unsupported: true,
});

export const IPC_CHANNELS = {
  ASSISTANT_VOICE: {
    START: 'assistant-voice:start',
    SETTINGS: forwarded('assistant-voice:settings', () => ({
      available: false,
      accelerator: null,
    })),
    // The view of a machine that is no longer shown leaves its voice panel with
    // main. The shown view takes it on START, or later when its page has loaded.
    MOVE: forwarded('assistant-voice:move', () => ({ moved: false })),
    TAKE: forwarded('assistant-voice:take', () => null),
  },
  DEV_CONSOLE: {
    OPEN: 'dev-console:open',
    CONNECT: 'dev-console:connect',
    READ: 'dev-console:read',
    RECORD: 'dev-console:record',
    CLEAR: 'dev-console:clear',
    SELECT: 'dev-console:select',
    LINKS_STATUS: 'dev-console:links-status',
    LINKS_START: 'dev-console:links-start',
    LINKS_STOP: 'dev-console:links-stop',
    LINKS_READ: 'dev-console:links-read',
    LINKS_RECORD: 'dev-console:links-record',
  },
  // Workspace Management
  WORKSPACE: {
    LIST: 'workspace:list',
    CREATE: 'workspace:create',
    GET: 'workspace:get',
    GET_CURRENT: 'workspace:get-current',
    GET_BY_ID: 'workspace:get-by-id',
    GET_ROOT: 'workspace:get-root',
    OPEN: 'workspace:open',
    CLOSE: 'workspace:close',
    SAVE: 'workspace:save',
    UPDATE: 'workspace:update',
    DELETE: 'workspace:delete',
    ACTIVATE: 'workspace:activate',
    ARCHIVE: 'workspace:archive',
    UNARCHIVE: 'workspace:unarchive',
    CLEANUP: 'workspace:cleanup',
    RENAME: 'workspace:rename',
    EXPORT: 'workspace:export',
    IMPORT: 'workspace:import',
    GET_METADATA: 'workspace:get-metadata',
    UPDATE_METADATA: 'workspace:update-metadata',
    GET_RECENT: 'workspace:get-recent',
    CLEAR_RECENT: 'workspace:clear-recent',
    GET_STATS: 'workspace:get-stats',
    VALIDATE: 'workspace:validate',
    REPAIR: 'workspace:repair',
    BACKUP: 'workspace:backup',
    RESTORE: 'workspace:restore',
    GET_SETTINGS: 'workspace:get-settings',
    UPDATE_SETTINGS: 'workspace:update-settings',
    TRIGGER_CHECK: 'workspace:trigger-check',
    LIST_FILES: 'workspace:list-files',
    TEST_WATCHER: 'workspace:test-watcher',
    FIND_REPOSITORIES: 'workspace:find-repositories',
    UPDATE_SPEC_WATCHER_TIMESTAMP: 'workspace:update-spec-watcher-timestamp',
    UPDATE_CURRENT_CONTEXT: 'workspace:update-current-context',
    SEARCH_IN_FILES: 'workspace:search-in-files',
    GET_RECENT_REPOSITORIES: 'workspace:get-recent-repositories',
    ADD_RECENT_REPOSITORY: 'workspace:add-recent-repository',
    CLEAR_RECENT_REPOSITORIES: 'workspace:clear-recent-repositories',
    REMOVE_RECENT_REPOSITORY: 'workspace:remove-recent-repository',
    UPDATE_GIT_INFO: 'workspace:update_git_info',
    GET_SETTINGS_ALT: 'workspace:getSettings',
    UPDATE_SETTINGS_ALT: 'workspace:updateSettings',
    LOAD_RULES: 'workspace:load-rules',
    RENAME_BRANCH: 'workspace:rename-branch',
    GET_HOVER_STATUS: 'workspace:get-hover-status',
    // On-demand summaries (kept out of metadata payloads)
    GET_DIFF_SUMMARY: 'workspace:get-diff-summary',
    GET_GIT_SUMMARY: 'workspace:get-git-summary',
    GET_TASKS: 'workspace:get-tasks',
  },

  // Agent Management
  AGENT: {
    LOAD_INITIAL_CONFIG: 'agent:load-initial-config',
    AVAILABLE: 'agent:available',
    RESUME: 'agent:resume',
    CLEANUP: 'agent:cleanup',
    GET_USER_RULES: 'agent:get-user-rules',
    GET_SPECIALIZATION_RULES: 'agent:get-specialization-rules',
    TRACK_STARTED: 'agent:track-started',
    TRACK_COMPLETED: 'agent:track-completed',
    TRACK_ERROR: 'agent:track-error',
    CREATE: 'agent:create',
    CIRCUIT_BREAKER_RESET: 'agent:circuit-breaker:reset',
    SEND_MESSAGE: 'agent:send-message',
    STOP: 'agent:stop',
    SEND: 'agent:send',
    GET_SESSION: 'agent:get-session',
    LIST_SESSIONS: 'agent:list-sessions',
    DELETE_SESSION: 'agent:delete-session',
    RENAME: 'agent:rename',
    SET_PRIORITY: 'agent:set-priority',
    SUBSCRIBE_UPDATES: 'agent:subscribe-updates',
    UNSUBSCRIBE_UPDATES: 'agent:unsubscribe-updates',
    GET_SUGGESTIONS: 'agent:get-suggestions',
    APPLY_SUGGESTION: 'agent:apply-suggestion',
    GET_COMPLETIONS: 'agent:get-completions',
    VALIDATE_INPUT: 'agent:validate-input',
    FORMAT_OUTPUT: 'agent:format-output',
    GET_SHORTCUTS: 'agent:get-shortcuts',
    ADD_SHORTCUT: 'agent:add-shortcut',
    REMOVE_SHORTCUT: 'agent:remove-shortcut',
    EXECUTE_SHORTCUT: 'agent:execute-shortcut',
    GET_PLUGINS: 'agent:get-plugins',
    INSTALL_PLUGIN: 'agent:install-plugin',
    UNINSTALL_PLUGIN: 'agent:uninstall-plugin',
    ENABLE_PLUGIN: 'agent:enable-plugin',
    DISABLE_PLUGIN: 'agent:disable-plugin',
    GET_PLUGIN_SETTINGS: 'agent:get-plugin-settings',
    UPDATE_PLUGIN_SETTINGS: 'agent:update-plugin-settings',
    EXECUTE_PLUGIN_ACTION: 'agent:execute-plugin-action',
    GET_WEBHOOKS: 'agent:get-webhooks',
    ADD_WEBHOOK: 'agent:add-webhook',
    REMOVE_WEBHOOK: 'agent:remove-webhook',
    TEST_WEBHOOK: 'agent:test-webhook',
    GET_INTEGRATIONS: 'agent:get-integrations',
    CONNECT_INTEGRATION: 'agent:connect-integration',
    DISCONNECT_INTEGRATION: 'agent:disconnect-integration',
    SYNC_INTEGRATION: 'agent:sync-integration',
    GET_INTEGRATION_STATUS: 'agent:get-integration-status',
    GET_INTEGRATION_DATA: 'agent:get-integration-data',
    UPDATE_INTEGRATION_SETTINGS: 'agent:update-integration-settings',
    TEST_INTEGRATION: 'agent:test-integration',
    GET_WORKFLOWS: 'agent:get-workflows',
    CREATE_WORKFLOW: 'agent:create-workflow',
    UPDATE_WORKFLOW: 'agent:update-workflow',
    DELETE_WORKFLOW: 'agent:delete-workflow',
    EXECUTE_WORKFLOW: 'agent:execute-workflow',
    PAUSE_WORKFLOW: 'agent:pause-workflow',
    RESUME_WORKFLOW: 'agent:resume-workflow',
    CANCEL_WORKFLOW: 'agent:cancel-workflow',
    GET_WORKFLOW_STATUS: 'agent:get-workflow-status',
    GET_WORKFLOW_HISTORY: 'agent:get-workflow-history',
    EXPORT_WORKFLOW: 'agent:export-workflow',
    IMPORT_WORKFLOW: 'agent:import-workflow',
    VALIDATE_WORKFLOW: 'agent:validate-workflow',
    OPTIMIZE_WORKFLOW: 'agent:optimize-workflow',
    GET_WORKFLOW_METRICS: 'agent:get-workflow-metrics',
    GET_WORKFLOW_LOGS: 'agent:get-workflow-logs',
    CLEAR_WORKFLOW_LOGS: 'agent:clear-workflow-logs',
    SCHEDULE_WORKFLOW: 'agent:schedule-workflow',
    UNSCHEDULE_WORKFLOW: 'agent:unschedule-workflow',
    GET_SCHEDULED_WORKFLOWS: 'agent:get-scheduled-workflows',
    GET_WORKFLOW_TRIGGERS: 'agent:get-workflow-triggers',
    ADD_WORKFLOW_TRIGGER: 'agent:add-workflow-trigger',
    REMOVE_WORKFLOW_TRIGGER: 'agent:remove-workflow-trigger',
    TEST_WORKFLOW_TRIGGER: 'agent:test-workflow-trigger',
    GET_WORKFLOW_VARIABLES: 'agent:get-workflow-variables',
    SET_WORKFLOW_VARIABLES: 'agent:set-workflow-variables',
    GET_WORKFLOW_DEPENDENCIES: 'agent:get-workflow-dependencies',
    RESOLVE_WORKFLOW_DEPENDENCIES: 'agent:resolve-workflow-dependencies',
    GET_WORKFLOW_PERMISSIONS: 'agent:get-workflow-permissions',
    SET_WORKFLOW_PERMISSIONS: 'agent:set-workflow-permissions',
    SHARE_WORKFLOW: 'agent:share-workflow',
    UNSHARE_WORKFLOW: 'agent:unshare-workflow',
    CLONE_WORKFLOW: 'agent:clone-workflow',
    MERGE_WORKFLOWS: 'agent:merge-workflows',
    DIFF_WORKFLOWS: 'agent:diff-workflows',
    GET_WORKFLOW_VERSIONS: 'agent:get-workflow-versions',
    RESTORE_WORKFLOW_VERSION: 'agent:restore-workflow-version',
    TAG_WORKFLOW_VERSION: 'agent:tag-workflow-version',
    GET_WORKFLOW_TAGS: 'agent:get-workflow-tags',
    REMOVE_WORKFLOW_TAG: 'agent:remove-workflow-tag',
    // Agent model operations
    SET_MODEL: 'agent:set-model',
  },

  // Events System
  EVENTS: {
    QUERY: 'events:query',
    EMIT: 'events:emit',
    GET_LAST_EVENT: 'events:getLastEvent',
    GET_STATISTICS: 'events:getStatistics',
    GET_AGENT_SUBSCRIPTIONS: 'events:get-agent-subscriptions',
    UNSUBSCRIBE_AGENT: 'events:unsubscribe-agent',
  },

  // Auggie Integration
  AUGGIE: {
    INSTALL: 'auggie:install',
    AUTHENTICATE: 'auggie:authenticate',
    GET_CONFIG: 'auggie:get-config',
    UPDATE_CONFIG: 'auggie:update-config',
    GET_LATEST_SESSION: 'auggie:get-latest-session',
    EXTRACT_FILE_CHANGES: 'auggie:extract-file-changes',
    GET_PATH: 'auggie:get-path',
    GET_USER_INFO: 'auggie:get-user-info',
    UNINSTALL_MCP_CLAUDE_CODE: 'auggie:uninstall-mcp-claude-code',
    UNINSTALL_MCP_CODEX: 'auggie:uninstall-mcp-codex',
    UNINSTALL_MCP_OPENCODE: 'auggie:uninstall-mcp-opencode',
    UNINSTALL_MCP_PI: 'auggie:uninstall-mcp-pi',
    UNINSTALL_MCP_DROID: 'auggie:uninstall-mcp-droid',
  },
  // Provider Availability (aggregates all ACP providers)
  PROVIDERS: {
    // One model-list route for every provider: `{ providerId, providerRef?, forceRefresh?, workspaceId? }`.
    GET_MODELS: 'providers:get-models',
    GET_AVAILABILITY: 'providers:get-availability',
    PREPARE_ADAPTERS: 'providers:prepare-adapters',
    GET_PATHS: 'providers:get-paths',
    CHECK_SINGLE: 'providers:check-single',
  },
  // Intent account (cloud) sign-in (Labs), docs/protocol/cloud-accounts.md. Each
  // request answers the current CloudAccountSnapshot; CHANGED is main → every renderer.
  CLOUD_ACCOUNT: {
    GET_STATE: forwarded('cloud-account:get-state', cloudAccountOff),
    SET_LAB: forwarded('cloud-account:set-lab', cloudAccountOff),
    SIGN_IN: forwarded('cloud-account:sign-in', cloudAccountOff),
    CANCEL_SIGN_IN: forwarded('cloud-account:cancel-sign-in', cloudAccountOff),
    SIGN_OUT: forwarded('cloud-account:sign-out', cloudAccountOff),
    CHANGED: 'cloud-account:changed',
    /** Main → the shown renderer of each window: a cloud tenant left the list (access ended). */
    TENANT_REMOVED: 'cloud-account:tenant-removed',
  },
  PROVIDER_AUTH_FLOW: {
    /** Renderer → main: bind local loopback OAuth callback relay for a remote daemon. */
    START_CALLBACK_RELAY: forwarded(
      'provider-auth-flow:start-callback-relay',
      () => ({ ok: false, unsupported: true }) satisfies ProviderAuthCallbackRelayResult,
    ),
    /** Renderer → main: close any active loopback OAuth callback relay. */
    STOP_CALLBACK_RELAY: forwarded('provider-auth-flow:stop-callback-relay', ok),
  },

  // File Management
  FILE: {
    READ: 'file:read',
    READ_CHUNK: 'file:read-chunk',
    HASH: 'file:hash',
    WRITE: 'file:write',
    DELETE: 'file:delete',
    EXISTS: 'file:exists',
    LIST: 'file:list',
    COPY: 'file:copy',
    MOVE: 'file:move',
    GET_INFO: 'file:get-info',
    READ_DIR_WITH_STATS: 'file:readDirWithStats',
    GET_GITIGNORE_PATTERNS: 'file:getGitignorePatterns',
    READ_BATCH: 'file:read-batch',
    MKDIR: 'file:mkdir',
    GET_GIT_STATUS: 'file:getGitStatus',
    GET_TREE_WITH_SIZES: 'file:getTreeWithSizes',
    GET_DIRECTORY_STATUS: 'file:getDirectoryStatus',
    DOWNLOAD: 'file:download',
    DOWNLOAD_ATTACHMENT: 'file:download-attachment',
    OPEN_IN_DEFAULT_APP: forwarded('file:open-in-default-app', openInDefaultAppUnavailable),
    PRINT: forwarded('file:print', printFileUnavailable),
    SAVE_MARKDOWN: forwarded('file:save-markdown', saveMarkdownUnavailable),
  },

  // Notes Primitives (ws-block rendering)
  PRIMITIVES: {
    CODEBASE_SEARCH: 'codebase:search',
    TERMINAL_RUN: 'terminal:runCommand',
    TERMINAL_KILL: 'terminal:killProcess',
    TERMINAL_SUBSCRIBE: 'terminal:subscribeOutput',
    AGENT_RUN: 'agent:runAction',
  },

  // System
  SYSTEM: {
    GET_INFO: 'system:get-info',
    GET_RESOURCES: 'system:get-resources',
    OPEN_EXTERNAL: 'system:open-external',
    SHOW_ITEM_IN_FOLDER: 'system:show-item-in-folder',
    WRITE_CLIPBOARD: 'system:write-clipboard',
    BEEP: 'system:beep',
    HOME_DIRECTORY: 'system:home-directory',
    EXECUTE_COMMAND: 'system:execute-command',
    EXECUTE_COMMAND_STREAMING: 'system:execute-command-streaming',
    CHECK_GIT: 'system:check-git',
    CHECK_NODE: 'system:check-node',
    CHECK_GH: 'system:check-gh',
    CHECK_RTK: 'system:check-rtk',
    LIST_FONTS: 'system:list-fonts',
  },

  // App
  APP: {
    SET_BADGE: 'app:set-badge',
    // Main localizes its menu, native dialogs and notifications; the browser has none.
    SET_LANGUAGE_PREFERENCE: forwarded('app:set-language-preference', none),
    VERSION: 'app:version',
    GET_VERSION: forwarded('app:get-version', none),
    // { version, commit } of this build, for copied error reports; the browser
    // build has no main process, so reports fall back to the bundled version.
    GET_BUILD_INFO: forwarded('app:get-build-info', () => undefined),
    NAME: 'app:name',
    PATH: 'app:path',
    ROOT: 'app:root',
    UI_NAVIGATE: 'app:ui:navigate',
    UI_HIGHLIGHT: 'app:ui:highlight',
    // Main → renderer: app history navigation ('back' | 'forward'), forwarded
    // from Windows `app-command` (browser-backward/browser-forward) mouse X buttons.
    HISTORY_NAVIGATE: 'app:history-navigate',
  },

  // Quit confirmation (renderer-rendered "agents still working" prompt).
  // Payload contracts live in src/shared/ipc/quit-confirmation.ts.
  QUIT_CONFIRMATION: {
    /** Main → renderer: show the quit-confirmation modal for a request. */
    SHOW: 'quit-confirmation:show',
    /** Renderer → main (invoke): modal mounted — acknowledges receipt of SHOW. */
    ACK: forwarded('quit-confirmation:ack', none),
    /** Renderer → main (invoke): the user's proceed/cancel decision. */
    RESPONSE: forwarded('quit-confirmation:response', none),
    /** Main → renderer: close the modal for a settled/superseded request. */
    DISMISS: 'quit-confirmation:dismiss',
  },

  // Invite consent (renderer-rendered GitHub identity prompt of an invite join).
  // Payload contracts live in src/shared/ipc/invite-consent.ts.
  COLLABORATION_AUTH: {
    POLICY: 'collaboration-auth:policy',
    OPEN: 'collaboration-auth:open',
    SHOW: 'collaboration-auth:show',
    ACTION: 'collaboration-auth:action',
    DISMISS: 'collaboration-auth:dismiss',
  },

  INVITE_CONSENT: {
    /** Main → renderer: show the invite-consent modal for a request. */
    SHOW: 'invite-consent:show',
    /** Renderer → main (invoke): modal mounted — acknowledges receipt of SHOW. */
    ACK: forwarded('invite-consent:ack', none),
    /** Renderer → main (invoke): the user's `open` / `cancel` decision. */
    RESPONSE: forwarded('invite-consent:response', none),
    /** Main → renderer: close the modal with the request's outcome. */
    DISMISS: 'invite-consent:dismiss',
  },

  // Invite progress (renderer-rendered "Connecting…" / "Opening…" dialog of an
  // invite join). Payload contracts live in src/shared/ipc/invite-progress.ts.
  INVITE_PROGRESS: {
    /** Main → renderer: show the invite-progress modal for a request. */
    SHOW: 'invite-progress:show',
    /** Main → renderer: update the phase / labels of the request's modal. */
    UPDATE: 'invite-progress:update',
    /** Renderer → main (invoke): modal mounted — acknowledges receipt of SHOW. */
    ACK: forwarded('invite-progress:ack', none),
    /** Renderer → main (invoke): the user pressed Cancel. */
    RESPONSE: forwarded('invite-progress:response', none),
    /** Main → renderer: close the modal for a finished/superseded request. */
    DISMISS: 'invite-progress:dismiss',
  },

  // Invite notice (renderer-rendered failure / plaintext-credential notice of
  // an invite join). Payload contracts live in src/shared/ipc/invite-notice.ts.
  INVITE_NOTICE: {
    /** Main → renderer: show the invite-notice modal for a request. */
    SHOW: 'invite-notice:show',
    /** Renderer → main (invoke): modal mounted — acknowledges receipt of SHOW. */
    ACK: forwarded('invite-notice:ack', none),
    /** Renderer → main (invoke): the user acknowledged the notice (OK / Escape / backdrop). */
    RESPONSE: forwarded('invite-notice:response', none),
    /** Main → renderer: close the modal for a superseded request. */
    DISMISS: 'invite-notice:dismiss',
  },

  // Browser panel passkeys (Linux). Payload contracts live in src/shared/ipc/passkeys.ts.
  PASSKEYS: {
    /** Browser-panel frame preload → main (invoke): navigator.credentials.create. */
    PAGE_CREATE: 'passkeys:page-create',
    /** Browser-panel frame preload → main (invoke): navigator.credentials.get. */
    PAGE_GET: 'passkeys:page-get',
    /** Browser-panel frame preload → main (invoke): the page aborted its request. */
    PAGE_CANCEL: 'passkeys:page-cancel',
    /** Browser-panel frame preload → main (invoke): platform authenticator availability. */
    PAGE_CAPABILITIES: 'passkeys:page-capabilities',
    /** Main → host renderer: show or update the passkey dialog. */
    DIALOG_SHOW: 'passkeys:dialog-show',
    /** Main → host renderer: close the passkey dialog. */
    DIALOG_CLOSE: 'passkeys:dialog-close',
    /** Host renderer → main (invoke): the user answered the passkey dialog. */
    DIALOG_RESPOND: 'passkeys:dialog-respond',
    /** App renderer → main (invoke): list device passkeys (Settings → Passkeys). */
    DEVICE_LIST: 'passkeys:device-list',
    /** App renderer → main (invoke): delete one device passkey. */
    DEVICE_DELETE: 'passkeys:device-delete',
  },

  // Window Management
  WINDOW: {
    RELOAD: 'window:reload',
    TOGGLE_DEVTOOLS: 'window:toggle-devtools',
    MINIMIZE: 'window:minimize',
    MAXIMIZE: 'window:maximize',
    CLOSE: forwarded('window:close', none),
    CREATE: 'window:create',
    OPEN_NEW: 'window:open-new',
    SET_THEME: forwarded('window:set-theme', none),
    // Renderer → main invoke: mirror the "Translucent window" preference onto
    // the native macOS window blur ({ enabled: boolean })
    SET_TRANSLUCENCY: forwarded('window:set-translucency', none),
    // Renderer → main invoke: mirror the "Auto-hide menu bar" preference onto
    // Linux and Windows windows ({ enabled: boolean })
    SET_MENU_BAR_AUTO_HIDE: forwarded('window:set-menu-bar-auto-hide', none),
    GET_ZOOM_FACTOR: 'window:get-zoom-factor',
    SET_TITLE: forwarded('window:set-title', none),
    SET_IN_WORKSPACE: forwarded('window:set-in-workspace', none),
    SET_OPEN_WORKSPACE_TABS: forwarded('window:set-open-workspace-tabs', none),
    SET_BROWSER_FOCUSED: forwarded('window:set-browser-focused', none),
    SET_FULL_SCREEN: 'window:set-full-screen',
    GET_FULL_SCREEN: forwarded('window:get-full-screen', fullScreenFromDocument),
    SET_DOCK_POINTER_REGION: forwarded('window:set-dock-pointer-region', dockPointerUnsupported),
    FOCUS_DOCK: 'window:focus-dock',
    GET_DOCK_PLACEMENT: 'window:get-dock-placement',
    UPDATE_DOCK_PLACEMENT: 'window:update-dock-placement',
    // Dock right-click: main pops a native menu (move, hide) over the dock window.
    SHOW_DOCK_MENU: 'window:show-dock-menu',
    SHOW_APPLICATION_MENU: forwarded('window:show-application-menu', none),
    // Dock header double-click: main brings Intent forward as it was, like a click
    // on the app icon (focus the last window, or restore the saved session) → { activated }.
    ACTIVATE_APP: 'window:activate-app',
    SWITCH_DOCK_BACKEND: forwarded('window:switch-dock-backend', none),
    DOCK_BACKEND_SWITCH_FAILED: 'window:dock-backend-switch-failed',
    DOCK_PLACEMENT_CHANGED: 'window:dock-placement-changed',
    // Main's cursor poll: { inside, x, y, revision } when the pointer enters or leaves
    // the dock's interactive regions; backs up hover delivery to the non-key window.
    DOCK_POINTER_PRESENCE_CHANGED: 'window:dock-pointer-presence-changed',
    // Main → the dock document: its window was shown (no payload). A native session refused
    // while the dock was hidden probes again on this, never on a timer.
    DOCK_SHOWN: 'window:dock-shown',
    // One-shot from the dock document: hydrated, presence subscribed and first regions
    // published. Main shows the hidden dock (never focused) only after this.
    DOCK_RENDERER_READY: forwarded('window:dock-renderer-ready', dockNotShown),
    // Experimental dock Labs setting, owned by main: get → { enabled },
    // set({ enabled }) → { enabled }, and a { enabled } push to every window.
    GET_DOCK_LAB: 'window:get-dock-lab',
    SET_DOCK_LAB: 'window:set-dock-lab',
    DOCK_LAB_CHANGED: 'window:dock-lab-changed',
    // Renderer → main invoke: focus the next open app window (wraps; skips
    // destroyed, hidden, and HUD pop-out windows; minimized windows are
    // restored) → { cycled: boolean, windowCount: number }
    CYCLE_FOCUS: forwarded('window:cycle-focus', none),
  },

  DOCK_CONTEXT: {
    GET: 'dock-context:get',
    CHANGED: 'dock-context:changed',
  },

  DOCK_SHORTCUTS: {
    GET: 'dock-shortcuts:get',
    SET: 'dock-shortcuts:set',
    CAPTURE: 'dock-shortcuts:capture',
    CHANGED: 'dock-shortcuts:changed',
  },

  CHAT_MEDIA: {
    BEGIN: 'chat-media:begin',
    CONTROL: 'chat-media:control',
    CLOSE: 'chat-media:close',
  },

  CHAT_SCREENSHOT: {
    CONTROL: 'chat-screenshot:control',
  },

  DOCK_EVIDENCE: {
    BEGIN: 'dock-evidence:begin',
    CAPTURE: 'dock-evidence:capture',
    CANCEL: 'dock-evidence:cancel',
    CONTROL: 'dock-evidence:control',
    EVENT: 'dock-evidence:event',
  },

  DOCK_ANNOTATION: {
    READY: 'dock-annotation:ready',
    POINTER: 'dock-annotation:pointer',
    GESTURE: 'dock-annotation:gesture',
    GET_STILL: 'dock-annotation:get-still',
    STATE: 'dock-annotation:state',
    TOOLBAR: 'dock-annotation:toolbar',
    SIGNAL: 'dock-annotation:signal',
  },

  /** Capture editor window (recordings and screenshots), see shared/dock-capture-editor. */
  DOCK_CAPTURE_EDITOR: {
    OPEN: 'dock-capture-editor:open',
    GET: 'dock-capture-editor:get',
    CLOSE: 'dock-capture-editor:close',
    DELETE: 'dock-capture-editor:delete',
    DELETE_REQUESTED: 'dock-capture-editor:delete-requested',
    DELETE_RESULT: 'dock-capture-editor:delete-result',
    /** editor → main: the answer to main's CONFIRM_DISCARD request (by its id). */
    DISCARD: 'dock-capture-editor:discard',
    KEEP: 'dock-capture-editor:keep',
    /** main → editor send: the session changed (re-read it with GET). */
    CHANGED: 'dock-capture-editor:changed',
    /** main → editor send: closing or switching would lose edits; ask first. */
    CONFIRM_DISCARD: 'dock-capture-editor:confirm-discard',
    /** editor → main: save this edit (DockMediaSaveRequest); resolves with the outcome. */
    SAVE: 'dock-capture-editor:save',
    /** main → the opening dock send: persist this save ({ requestId, request: DockMediaSaveRequest }). */
    SAVE_REQUESTED: 'dock-capture-editor:save-requested',
    /** editor → main: capture the screenshot again (same mode); resolves with a candidate. */
    RETAKE: 'dock-capture-editor:retake',
    /** main → the opening dock send: capture and place a candidate ({ requestId, pair, expected }). */
    RETAKE_REQUESTED: 'dock-capture-editor:retake-requested',
    /** dock → main: keep the dock out of sight from a capture until its editor ends ({ token }). */
    HOLD_BEGIN: 'dock-capture-editor:hold-begin',
    /** dock → main: the capture did not hand off to an editor; release that hold ({ token }). */
    HOLD_END: 'dock-capture-editor:hold-end',
    /** dock → main: the screenshot is taken and goes to the editor: show its loading shell ({ token }). */
    HOLD_SHOW: 'dock-capture-editor:hold-show',
    /** main → the opening dock send: its editor attached (DockCaptureEditorAttached). */
    ATTACHED: 'dock-capture-editor:attached',
    /** dock → main: the owner validated (or refused) the return for that attach ({ openId, accept }). */
    ATTACH_RETURN: 'dock-capture-editor:attach-return',
    /** dock → main: the placed candidate's canonical source, or failure (DockCaptureEditorRetakeResult). */
    RETAKE_RESULT: 'dock-capture-editor:retake-result',
    /** dock → main: a newer transcript of the open session's source (DockCaptureEditorTranscriptUpdateSchema). */
    TRANSCRIPT_UPDATE: 'dock-capture-editor:transcript-update',
    /** editor → main: start or stop dictating into one mark's note. */
    NOTE_DICTATION: 'dock-capture-editor:note-dictation',
    /** main → the opening dock send: start/stop that note dictation (DockCaptureEditorNoteDictationRequested). */
    NOTE_DICTATION_REQUESTED: 'dock-capture-editor:note-dictation-requested',
    /** dock → main: the note dictation's text so far, or its end (DockCaptureEditorNoteDictationText). */
    NOTE_DICTATION_TEXT: 'dock-capture-editor:note-dictation-text',
    /** main → editor send: the note dictation's text (DockCaptureEditorNoteDictationUpdate). */
    NOTE_DICTATION_UPDATE: 'dock-capture-editor:note-dictation-update',
    /** dock → main: the open source's decoded waveform peaks (DockCaptureEditorWaveformUpdate). */
    WAVEFORM_UPDATE: 'dock-capture-editor:waveform-update',
    /** dock → main: the outcome of that save (DockCaptureEditorSaveResult). */
    SAVE_RESULT: 'dock-capture-editor:save-result',
  },

  DOCK_MEDIA: {
    CLIPBOARD_WRITE: 'dock-media:clipboard-write',
    CLIPBOARD_READ: 'dock-media:clipboard-read',
    MENU: 'dock-media:menu',
  },

  // Power (Electron powerMonitor → renderer)
  POWER: {
    // Renderer → main invoke: current battery state → { onBattery: boolean }
    GET_BATTERY_STATE: 'power:get-battery-state',
    // Main → renderer: { onBattery: boolean } on every on-battery / on-ac
    // transition, and once to each new window after it finishes loading.
    BATTERY_CHANGED: 'power:battery-changed',
  },

  // Terminal
  TERMINAL: {
    CREATE_WITH_COMMAND: 'terminal:createWithCommand',
    PROFESSIONAL_CREATE: 'terminal:professional:create',
    PROFESSIONAL_LIST: 'terminal:professional:list',
    PROFESSIONAL_WRITE: 'terminal:professional:write',
    PROFESSIONAL_RESIZE: 'terminal:professional:resize',
    PROFESSIONAL_INFO: 'terminal:professional:info',
    PROFESSIONAL_REFRESH: 'terminal:professional:refresh',
    PROFESSIONAL_DISPOSE: 'terminal:professional:dispose',
    PROFESSIONAL_GET_BUFFER: 'terminal:professional:get-buffer',
  },

  // Git
  GIT: {
    STATUS: 'git:status',
    STATUS_CHANGED: 'git:status-changed',
    AUTH_REQUIRED: 'git:auth-required',
    KEYCHAIN_ACCESS_WARNING: 'git:keychain-access-warning',
    KEYCHAIN_CONSENT_RESPOND: 'git:keychain-consent-respond',
    CHECK_KEYCHAIN_RISK: 'git:check-keychain-risk',
    DIFF: 'git:diff',
    NUMSTAT: 'git:numstat',
    COMMIT: 'git:commit',
    COMMIT_DETAILS: 'git:commit-details',
    PUSH: 'git:push',
    PULL: 'git:pull',
    BRANCH: 'git:branch',
    CHECKOUT: 'git:checkout',
    LOG: 'git:log',
    HISTORY: 'git:history',
    GET_BRANCHES: 'git:getBranches',
    STAGE: 'git:stage',
    UNSTAGE: 'git:unstage',
    STAGE_HUNK: 'git:stage-hunk',
    UNSTAGE_HUNK: 'git:unstage-hunk',
    DISCARD: 'git:discard',
    REMOVE_LOCK: 'git:removeLock',
    SHOW_FILE: 'git:show-file',
    FILE_HISTORY: 'git:file-history',
    RENAME_BRANCH: 'git:rename-branch',
    PULL_BRANCH: 'git:pullBranch',
    GET_BRANCH_STATUS: 'git:getBranchStatus',
    GET_REMOTES: 'git:getRemotes',
    FETCH: 'git:fetch',
  },

  // Config
  CONFIG: {
    GET: 'config:get',
    SET: 'config:set',
    DELETE: 'config:delete',
    GET_ALL: 'config:get-all',
    RESET: 'config:reset',
  },

  // Settings (electron-store)
  SETTINGS: {
    GET: 'settings:get',
    SET: 'settings:set',
    GET_ALL: 'settings:getAll',
    UPDATE: 'settings:update',
  },

  // Feature Codes
  FEATURE_CODES: {
    ACTIVATE: 'feature-codes:activate',
    GET_ACTIVE: 'feature-codes:get-active',
    DEACTIVATE: 'feature-codes:deactivate',
    RESTART_APP: 'feature-codes:restart-app',
  },

  // User MCP Settings — HTTP/SSE server auth checks.
  USER_MCP: {
    AUTHENTICATE: 'user-mcp:authenticate', // Run interactive OAuth for a saved hosted server
    CHECK_AUTH: 'user-mcp:check-auth', // Check if URL requires auth and if we have credentials
    TEST_CONNECTION: 'user-mcp:test-connection', // Test connection to HTTP/SSE server, returns status
  },

  // Notifications
  NOTIFICATION: {
    TEST: 'notification:test',
    REQUEST_PERMISSION: 'notification:requestPermission',
    SHOW: 'notification:show',
  },

  // Dialog
  DIALOG: {
    MESSAGE: 'dialog:message',
    OPEN: 'dialog:open',
  },

  // In-app file dialogs (INTENT_IN_APP_PICKER, Intent OS). Main pushes REQUEST
  // to the shown renderer (also in EVENT_CHANNELS); the renderer lists the
  // frontend host's folders with LIST_DIRECTORY / CREATE_DIRECTORY while that
  // request is open and answers with RESPOND. PICK_FILES backs renderer file
  // inputs: main runs the in-app open dialog and returns the picked files.
  IN_APP_FILE_DIALOG: {
    REQUEST: 'in-app-file-dialog:request',
    RESPOND: 'in-app-file-dialog:respond',
    LIST_DIRECTORY: 'in-app-file-dialog:list-directory',
    CREATE_DIRECTORY: 'in-app-file-dialog:create-directory',
    PICK_FILES: 'in-app-file-dialog:pick-files',
    /** An app renderer that can show the picker announces itself (renderer->main). */
    HOST_READY: 'in-app-file-dialog:host-ready',
  },

  // Voice (local OS transcription — macOS Speech.framework helper)
  VOICE: {
    /** Whether the local OS transcription engine is available on this host */
    LOCAL_AVAILABLE: 'voice:local-available',
    /** Transcribe recorded audio with the bundled macOS speech helper */
    TRANSCRIBE_LOCAL: 'voice:transcribe-local',
    /** Request macOS speech-recognition authorization (enable-time TCC prompt) */
    REQUEST_LOCAL_AUTHORIZATION: 'voice:request-local-authorization',
  },

  // Shell
  SHELL: {
    OPEN: 'shell:open',
    OPEN_PATH: 'shell:openPath',
    OPEN_EXTERNAL: 'shell:openExternal',
    TRASH_ITEM: 'shell:trashItem',
    SHOW_ITEM_IN_FOLDER: 'shell:showItemInFolder',
  },

  // Editor (browser text selection only)
  EDITOR: {
    GET_SELECTION: 'editor:get-selection',
  },

  // External Editors (IDEs, terminals, etc.)
  EXTERNAL_EDITORS: {
    /** Detect installed editors from the registry */
    DETECT_INSTALLED: 'external-editors:detect-installed',
    /** Open a path in a specific editor by ID */
    OPEN: 'external-editors:open',
    /** Open a path with a user-selected app (shows file picker) */
    OPEN_WITH_OTHER: 'external-editors:open-with-other',
  },

  // First Visit State
  FIRST_VISIT: {
    LOAD: 'first-visit-state:load',
    SAVE: 'first-visit-state:save',
    DELETE: 'first-visit-state:delete',
    EXISTS: 'first-visit-state:exists',
  },

  // Panel Layout (layout history persistence)
  PANEL_LAYOUT: {
    LOAD: 'panel-layout:load',
    SAVE: 'panel-layout:save',
  },

  // Browser Debugger (CDP access to embedded browser tabs)
  BROWSER: {
    /** Register a browser tab's webContentsId for CDP access */
    REGISTER_TAB: forwarded('browser:register-tab', none),
    /** Unregister a browser tab when it's closed */
    UNREGISTER_TAB: 'browser:unregister-tab',
    /** Report a visible webview element's bounds for viewport scale-to-fit */
    REPORT_TAB_BOUNDS: forwarded('browser:report-tab-bounds', none),
    /** Set a browser tab's persisted viewport mode */
    SET_TAB_VIEWPORT: forwarded('browser:set-tab-viewport', none),
    /** Open DevTools for a browser tab and select a panel */
    OPEN_DEVTOOLS_PANEL: forwarded('browser:open-devtools-panel', none),
    /** Execute code with access to browser CDP API */
    EXEC: 'browser:exec',
    /** Resolve a URL through the loopback rewrite → probe → tunnel pipeline */
    RESOLVE_URL: forwarded('browser:resolve-url', none),
    /** Focus a browser tab (bring to front) - main->renderer event */
    FOCUS_TAB: 'browser:focus-tab',
    /** Reveal a hidden agent-owned tab into a panel (monorepo#3045) - main->renderer event */
    SHOW_TAB: 'browser:show-tab',
    /** Request browser tab list from renderer (main->renderer event) */
    LIST_TABS_REQUEST: 'browser:list-tabs-request',
    /**
     * Ask a window to host a workspace in the background (no tab, never
     * displayed) so agent browser ops work while no window has it open
     * (main->renderer event)
     */
    HOST_WORKSPACE: 'browser:host-workspace',
    /**
     * An agent capture is (active: true) / is no longer (active: false)
     * keeping this window drawing while hidden, so presence ignores the
     * visibility it causes (main->renderer event)
     */
    CAPTURE_DRAWING: 'browser:capture-drawing',
    /**
     * An agent is (active: true) / is no longer (active: false) acting on an
     * agent-owned tab, so its offscreen webview's box is drawn at a near-zero
     * (still invisible) opacity and draws at full frame rate (main->renderer event)
     */
    AGENT_DRAWING: 'browser:agent-drawing',
    /** Report the workspaces this window hosts in the background (renderer->main) */
    BACKGROUND_HOSTED_WORKSPACES: forwarded('browser:background-hosted-workspaces', none),
    /** Response with browser tab list (renderer->main) */
    LIST_TABS_RESPONSE: forwarded('browser:list-tabs-response', none),
    /** Open a browser tab in a panel - main->renderer event */
    OPEN_TAB: 'browser:open-tab',
    /**
     * Open a web link in a browser panel of the workspace the window shows,
     * instead of the system browser (INTENT_NO_SYSTEM_BROWSER) - main->renderer event
     */
    OPEN_LINK: 'browser:open-link',
    /** A tab's registration timed out: log this window's view of it (intent-hq/intent#7855) - main->renderer event */
    DIAGNOSE_TAB: 'browser:diagnose-tab',
    /** Close a browser tab in a panel - main->renderer event */
    CLOSE_TAB: 'browser:close-tab',
    /** Main navigated an existing tab (agent navigate/reuse) - main->renderer event */
    TAB_NAVIGATED: 'browser:tab-navigated',
    /** A tab's owner agent changed (claim/agent open) - main->renderer event */
    TAB_OWNER_CHANGED: 'browser:tab-owner-changed',
    /** Clear main's registrations for a deleted agent's owned tabs (renderer->main) */
    CLEAR_AGENT_TABS: forwarded('browser:clear-agent-tabs', none),
  },

  // Main-owned browser views (BrowserViewService, Labs: off by default)
  BROWSER_VIEW: {
    /** Read the Labs setting (renderer->main) */
    GET_LAB: forwarded('browser-view:get-lab', none),
    /** Change the Labs setting (renderer->main) */
    SET_LAB: forwarded('browser-view:set-lab', none),
    /** Create (or reuse) a tab's main-owned page in the sender's window (renderer->main) */
    CREATE: forwarded('browser-view:create', none),
    /** Close a tab's page: the tab closed (renderer->main) */
    DESTROY: forwarded('browser-view:destroy', none),
    /** A tab's live page state, or null when main has no page for it (renderer->main) */
    STATE: forwarded('browser-view:state', none),
    /** Close every page of a workspace: archived or deleted (renderer->main) */
    DESTROY_WORKSPACE: forwarded('browser-view:destroy-workspace', none),
    /** The tab's box in CSS pixels and whether it is on screen (renderer->main) */
    SET_PLACEMENT: forwarded('browser-view:set-placement', none),
    /** Take a tab's page off screen; the page stays alive (renderer->main) */
    DETACH: forwarded('browser-view:detach', none),
    /** A command from the tab's controls (renderer->main) */
    COMMAND: forwarded('browser-view:command', none),
    /** A page event for the renderer that shows the tab (main->renderer event) */
    EVENT: 'browser-view:event',
  },

  // Tab windows: a panel tab in a window of its own
  TAB_WINDOW: {
    /** Move a tab of the sender's window to a new tab window (renderer->main) */
    OPEN: forwarded('tab-window:open', none),
    /** The sender's tab window record, or null (renderer->main) */
    GET: forwarded('tab-window:get', none),
    /** The tab window's tab changed: title, URL, favicon (renderer->main) */
    UPDATE: forwarded('tab-window:update', none),
    /** Move the sender's tab back to the window it came from (renderer->main) */
    MOVE_BACK: forwarded('tab-window:move-back', none),
    /** Close the sender's tab for real, then its window (renderer->main) */
    CLOSE_TAB: forwarded('tab-window:close-tab', none),
    /** Whether a tab window is open or restoring (renderer->main) */
    IS_OPEN: forwarded('tab-window:is-open', none),
    /** Bring a tab window to the front (renderer->main) */
    FOCUS: forwarded('tab-window:focus', none),
    /** Show a tab that came back from its window (main->renderer event) */
    RETURN_TAB: 'tab-window:return-tab',
    /** A tab in a tab window changed (main->renderer event) */
    TAB_UPDATED: 'tab-window:tab-updated',
    /** A tab in a tab window was closed there (main->renderer event) */
    CLOSED_TAB: 'tab-window:closed-tab',
  },

  // File Tracking
  FILE_TRACKING: {
    // Event emitted by agent file operations to trigger immediate UI update
    AGENT_FILE_CHANGED: 'file-tracking:agent-file-changed',
  },

  // Streaming
  STREAMING: {
    START: 'streaming:start',
    STOP: 'streaming:stop',
    PAUSE: 'streaming:pause',
    RESUME: 'streaming:resume',
    GET_STATS: 'streaming:get-stats',
  },

  // Agent Config
  AGENT_CONFIG: {
    GET: 'agent-config:get',
    UPDATE: 'agent-config:update',
    RESET: 'agent-config:reset',
  },

  // Log (Event Tracking and Log File Operations)
  LOG: {
    TRACK_FILE_CHANGE: 'log:track-file-change',
    TRACK_AGENT_EVENT: 'log:track-agent-event',
    TRACK_MCP_CALL: 'log:track-mcp-call',
    PATHS: 'log:paths',
    READ: 'log:read',
    CLEAR: 'log:clear',
    SUMMARY: 'log:summary',
    EXPORT_DEBUG_BUNDLE: 'log:export-debug-bundle',
    PERSIST_RENDERER_LOGS: forwarded('log:persist-renderer-logs', none),
  },

  // User Rules
  USER_RULES: {
    GET: 'user-rules:get',
    SET: 'user-rules:set',
    DELETE: 'user-rules:delete',
    GET_ALL: 'user-rules:get-all',
    GET_FORMATTED: 'user-rules:get-formatted',
    SET_ENABLED: 'user-rules:set-enabled',
    EXPORT: 'user-rules:export',
    IMPORT: 'user-rules:import',
    GET_COMBINED_PROMPT: 'user-rules:get-combined-prompt',
    UPDATE: 'user-rules:update',
    // Per-type operations
    GET_BY_TYPE: 'user-rules:get-by-type',
    GET_FORMATTED_BY_TYPE: 'user-rules:get-formatted-by-type',
    UPDATE_BY_TYPE: 'user-rules:update-by-type',
    SET_ENABLED_BY_TYPE: 'user-rules:set-enabled-by-type',
    DELETE_BY_TYPE: 'user-rules:delete-by-type',
    EXPORT_BY_TYPE: 'user-rules:export-by-type',
  },

  // VS Code Integration
  VSCODE: {
    OPEN: 'vscode:open',
    OPEN_FILE: 'vscode:openFile',
    OPEN_DIFF: 'vscode:open-diff',
    OPEN_GIT_DIFF: 'vscode:open-git-diff',
  },

  // JetBrains Integration
  JETBRAINS: {
    OPEN: 'jetbrains:open',
  },

  // Xcode Integration
  XCODE: {
    OPEN: 'xcode:open',
  },

  // Deep Links
  DEEP_LINK: {
    HANDLE: 'deep-link:handle',
    /** Take and clear the deep-link actions main queued for the caller's window. */
    CONSUME_PENDING: forwarded('deep-link:consume-pending', noDeepLinks),
  },

  // Legacy/Compatibility
  LEGACY: {
    GET_HOME_DIRECTORY: 'get_home_directory',
  },

  // Rules
  RULES: {
    LIST: 'rules:list',
    LOAD_WORKSPACE: 'rules:load-workspace',
    GET_CONTEXT: 'rules:get-context',
  },

  // Config Rules
  CONFIG_RULES: {
    GET_ALL: 'config:getAll',
  },

  // User Activity (note read tracking)
  USER_ACTIVITY: {
    MARK_NOTE_READ: forwarded('user-activity:mark-note-read', userActivityUnavailable),
    GET_NOTE_READ_STATUS: 'user-activity:get-note-read-status',
    GET_UNREAD_NOTE_IDS: forwarded('user-activity:get-unread-note-ids', userActivityUnavailable),
  },

  // Git Tracking
  GIT_TRACKING: {
    GET_STATE: 'git-tracking:get-state',
    GET_SYNC_STATUS: 'git-tracking:get-sync-status',
    SYNC: 'git-tracking:sync',
    GET_FILE_DIFF: 'git-tracking:get-file-diff',
    IS_GITHUB_AUTHENTICATED: 'git-tracking:is-github-authenticated',
    GET_GITHUB_BRANCHES: 'git-tracking:get-github-branches',
    GET_PULL_REQUESTS: 'git-tracking:get-pull-requests',
    SEARCH_PULL_REQUESTS: 'git-tracking:search-pull-requests',
    GET_PULL_REQUEST: 'git-tracking:get-pull-request',
    CREATE_PULL_REQUEST: 'git-tracking:create-pull-request',
    GET_GITHUB_ISSUES: 'git-tracking:get-github-issues',
    SEARCH_GITHUB_ISSUES: 'git-tracking:search-github-issues',
    LIST_RELATED_REPOS: 'git-tracking:list-related-repos',
    GET_REMOTE_URL: 'git-tracking:get-remote-url',
    GET_CHECK_RUNS: 'git-tracking:get-check-runs',
    GET_PR_REVIEWS: 'git-tracking:get-pr-reviews',
  },

  // GitHub Auth (via daemon API OAuth)
  GITHUB_AUTH: {
    IS_AUTHENTICATED: 'github-auth:is-authenticated',
    GET_USER: 'github-auth:get-user',
    START_AUTH: 'github-auth:start',
    POLL_FOR_TOKEN: 'github-auth:poll',
    CANCEL_AUTH: 'github-auth:cancel',
    LOGOUT: 'github-auth:logout',
    GET_AUTH_STATE: 'github-auth:get-auth-state',
    GET_STATUS: 'github-auth:get-status',
    LIST_REPOS: 'github-auth:list-repos',
    SEARCH_REPOS: 'github-auth:search-repos',
    SEARCH_USERS: 'github-auth:search-users',
  },

  // Provider-generic forge auth (daemon `sourceControl.*`, GitHub + GitLab)
  FORGE_AUTH: {
    GET_STATUS: 'forge-auth:get-status',
    CONNECT: 'forge-auth:connect',
    CANCEL_AUTH: 'forge-auth:cancel',
    REVOKE: 'forge-auth:revoke',
    GET_USER: 'forge-auth:get-user',
  },

  // Linear Auth (via daemon API OAuth)
  LINEAR_AUTH: {
    IS_AUTHENTICATED: 'linear-auth:is-authenticated',
    START_AUTH: 'linear-auth:start-auth',
    CANCEL_AUTH: 'linear-auth:cancel-auth',
    LOGOUT: 'linear-auth:logout',
    GET_AUTH_STATE: 'linear-auth:get-auth-state',
    GET_STATUS: 'linear-auth:get-status',
    FETCH_MY_ISSUES: 'linear-auth:fetch-my-issues',
    SEARCH_ISSUES: 'linear-auth:search-issues',
  },

  // Sentry Auth
  SENTRY_AUTH: {
    IS_AUTHENTICATED: 'sentry-auth:is-authenticated',
    SAVE_CONFIG: 'sentry-auth:save-config',
    GET_AUTH_STATE: 'sentry-auth:get-auth-state',
    LOGOUT: 'sentry-auth:logout',
    FETCH_PROJECTS: 'sentry-auth:fetch-projects',
    FETCH_ISSUES: 'sentry-auth:fetch-issues',
    SEARCH_ISSUES: 'sentry-auth:search-issues',
    GET_ISSUE: 'sentry-auth:get-issue',
  },

  // Observability Extended
  OBSERVABILITY_EXT: {},

  // Agent Testing
  AGENT_TESTING: {
    RUN: 'agent-testing:run',
    GET_REPORT: 'agent-testing:get-report',
    GET_AGENT_REPORTS: 'agent-testing:get-agent-reports',
    CLEANUP: 'agent-testing:cleanup',
  },

  // Debug (development only)
  DEBUG: {
    TRIGGER_BACKEND_RESUME: 'debug:trigger-backend-resume',
    LIST_AGENTS: 'debug:list-agents',
  },

  // Setup Scripts
  SETUP_SCRIPTS: {
    GENERATE: 'setup-scripts:generate',
    READ_REPO_CONFIG: 'setup-scripts:read-repo-config',
    DETECT_TYPE: 'setup-scripts:detect-type',
    GENERATE_WITH_AGENT: 'setup-scripts:generate-with-agent',
    STOP_AGENT: 'setup-scripts:stop-agent',
    STREAM_CHUNK: 'setup-scripts:stream-chunk',
    STREAM_COMPLETE: 'setup-scripts:stream-complete',
    STREAM_ERROR: 'setup-scripts:stream-error',
  },

  // Git Extended
  GIT_EXT: {
    IS_REPOSITORY: 'git:isRepository',
    GET_AUTO_COMMIT_STATUS: 'git:get-auto-commit-status',
    GET_BACKGROUND_OPS_STATUS: 'git:background-ops-status',
  },

  // Accept Changes — the workflow itself (status/prepare/execute/merge-pr/
  // add-remote) is served by the intentd daemon over `backend:request`
  // (PROTOCOL.md §5.18); only the local filesystem probe stays on IPC.
  ACCEPT_CHANGES: {
    CHECK_PATH_HAS_CHANGES: 'accept-changes:check-path-has-changes',
  },

  // Chat Export
  CHAT_EXPORT: {
    CHAT_TO_HTML: 'export:chat-to-html',
  },

  // File Extended
  FILE_EXT: {},

  // Comments Extended
  COMMENTS_EXT: {},

  // Workspace Extended
  WORKSPACE_EXT: {},

  // Agent Launch
  AGENT_LAUNCH: {},

  // Agent Context
  AGENT_CONTEXT: {
    GET: 'agent-context:get',
  },

  RECOVERY: {
    NEEDS_RECOVERY: 'recovery:needs-recovery',
    MARK_STREAMING: 'recovery:mark-streaming',
    MARK_COMPLETE: 'recovery:mark-complete',
    CLEAR_STREAMING: 'recovery:clear-streaming',
    CHECK_NEEDS_RECOVERY: 'recovery:check-needs-recovery',
    GET_STATUS: 'recovery:get-status',
    CREATE_CHECKPOINT: 'recovery:create-checkpoint',
    RESTORE_CHECKPOINT: 'recovery:restore-checkpoint',
    RECOVER_SESSION: 'recovery:recover-session',
    GET_STATS: 'recovery:get-stats',
  },

  // The entire agent:backend:* namespace was retired with the daemon IPC
  // migration — send/queue flows go through the BackendTransport seam
  // (agent.* daemon RPCs) and the main-process handlers were deleted.

  // Storage
  STORAGE: {
    SAVE: 'storage:save',
    DELETE: 'storage:delete',
  },

  // Auto-Update
  AUTO_UPDATE: {
    CHECK_MANUAL: forwarded('auto-update:check-manual', autoUpdateUnavailable),
    DOWNLOAD: forwarded('auto-update:download', autoUpdateUnavailable),
    INSTALL: forwarded('auto-update:install', autoUpdateUnavailable),
    DISMISS_DOWNLOADED_TOAST: forwarded(
      'auto-update:dismiss-downloaded-toast',
      autoUpdateUnavailable,
    ),
    GET_STATE: forwarded('auto-update:get-state', autoUpdateUnavailable),
    SET_CHANNEL: forwarded('auto-update:set-channel', autoUpdateUnavailable),
    SET_SHARE_STATISTICS: forwarded('auto-update:set-share-statistics', autoUpdateUnavailable),
    // Event channels (main → renderer)
    STATUS_CHANGED: 'auto-update:status-changed',
    PROGRESS: 'auto-update:progress',
    ERROR: 'auto-update:error',
    UP_TO_DATE: 'auto-update:up-to-date',
    SHOW_TOAST: 'auto-update:show-toast',
  },

  // Release Notes
  RELEASE_NOTES: {
    GET: forwarded('release-notes:get', releaseNotesUnavailable),
    GET_PENDING: forwarded('release-notes:get-pending', releaseNotesUnavailable),
    DISMISS: forwarded('release-notes:dismiss', releaseNotesUnavailable),
    // Event channels (main → renderer)
    SHOW: 'release-notes:show',
    CLOSE: 'release-notes:close',
  },

  // Picture-in-Picture Windows
  PIP: {
    OPEN: 'pip:open',
    CLOSE: 'pip:close',
    CLOSE_ALL_FOR_WORKSPACE: 'pip:close-all-for-workspace',
  },

  // WebSocket API
  WEBSOCKET_API: {
    GET_STATUS: 'websocket-api:get-status',
    SET_ENABLED: 'websocket-api:set-enabled',
    REGENERATE_TOKEN: 'websocket-api:regenerate-token',
    SET_DISCOVERY: 'websocket-api:set-discovery',
  },

  // Workspace Token Usage (aggregated agent token consumption)
  TOKEN_USAGE: {
    GET: 'token-usage:get',
    CHANGED: 'token-usage:changed',
  },

  // Live backend transport (JSON-RPC 2.0 bridge to the intentd daemon).
  // The JSON-RPC client lives in the main process; the renderer reaches it
  // through these request/subscription channels and receives daemon
  // notifications on the BACKEND.NOTIFICATION event channel.
  BACKEND: {
    DESKTOP_PERMISSIONS: 'backend:desktop-permissions',
    DESKTOP_OS_PERMISSIONS: 'backend:desktop-os-permissions',
    REQUEST: 'backend:request',
    PR_MONITOR: {
      READY: 'backend:pr-monitor:ready',
      CAPTURE: 'backend:pr-monitor:capture',
      REQUEST: 'backend:pr-monitor:request',
      RELEASE: 'backend:pr-monitor:release',
      RETIRED: 'backend:pr-monitor:retired',
      NOTIFICATION: 'backend:pr-monitor:notification',
    },
    NATIVE_REVIEW: {
      PREPARE: 'backend:native-review:prepare',
      EXECUTE: 'backend:native-review:execute',
      RECONCILE: 'backend:native-review:reconcile',
      RELEASE: 'backend:native-review:release',
      RETIRED: 'backend:native-review:retired',
    },
    REPOSITORY_SELECTION: {
      CAPTURE: 'backend:repository-selection:capture',
      CONFIRM: 'backend:repository-selection:confirm',
      RECONCILE: 'backend:repository-selection:reconcile',
      RELEASE: 'backend:repository-selection:release',
      RETIRED: 'backend:repository-selection:retired',
    },
    REPOSITORY_CHECKOUT: {
      CAPTURE: 'backend:repository-checkout:capture',
      REQUEST: 'backend:repository-checkout:request',
      RELEASE: 'backend:repository-checkout:release',
      RETIRED: 'backend:repository-checkout:retired',
    },
    REPOSITORY_RESOURCE: {
      CAPTURE: 'backend:repository-resource:capture',
      DETAIL: 'backend:repository-resource:detail',
      RELEASE: 'backend:repository-resource:release',
      RETIRED: 'backend:repository-resource:retired',
    },
    REPOSITORY: {
      CAPTURE: 'backend:repository:capture',
      RETIRED: 'backend:repository:retired',
      REQUEST: 'backend:repository:request',
      RELEASE: 'backend:repository:release',
    },
    SUBSCRIBE: 'backend:subscribe',
    UNSUBSCRIBE: 'backend:unsubscribe',
    GET_STATUS: 'backend:get-status',
    NODE_CAPABILITIES: 'backend:node-capabilities',
    READ_PRINCIPAL: 'backend:read-principal',
    NOTIFICATION: 'backend:notification',
    NOTIFICATION_BATCH: 'backend:notification-batch',
    STATUS: 'backend:status',
    SPAWN_SIDECAR: 'backend:spawn-sidecar',
    // Open-only recovery from a remote window's stopped overlay: spawn the
    // app-managed local sidecar (if needed) AND open/focus the local backend's
    // windows in ONE main-process action. No window is ever retargeted — the
    // initiating window keeps its own backend — and both steps stay in main so
    // recovery completes even if the initiating renderer goes away mid-flight.
    OPEN_LOCAL_AND_SPAWN: 'backend:open-local-and-spawn',
    GET_SIDECAR_RUN_LOG: 'backend:get-sidecar-run-log',
    // Kill-and-restart recovery for an orphaned sidecar (#2444): the adopted
    // daemon's executable lives inside our own bundle (leftover from a
    // crashed/force-quit session). The handler re-verifies the classification,
    // confirms with the user when agents are responding, stops the orphan
    // (SIGTERM→SIGKILL) and spawns the bundled sidecar.
    RESTART_ORPHANED_SIDECAR: 'backend:restart-orphaned-sidecar',
  },

  // Multi-backend connect: the "Connect to another intentd" registry.
  // Request/response channels for the connections list + TOFU pairing +
  // open. Handlers land in T3; the renderer-facing contract types live in
  // `shared/types/connections.ts`. CHANGED / CERT_MISMATCH are main→renderer
  // push events (also listed in EVENT_CHANNELS for the preload allow-list).
  CONNECTIONS: {
    LIST: 'connections:list',
    CAPTURE_FINGERPRINT: 'connections:capture-fingerprint',
    ADD: 'connections:add',
    UPDATE: forwarded('connections:update', connectFailed),
    TEST: forwarded('connections:test', connectFailed),
    ROTATE_SECRET: forwarded('connections:rotate-secret', connectFailed),
    GET_TUNNEL: 'connections:get-tunnel',
    SET_TUNNEL: 'connections:set-tunnel',
    OPEN: forwarded(
      'connections:open',
      (payload) =>
        ({
          status: 'opened',
          id: (payload as OpenConnectionParams).id,
        }) satisfies OpenConnectionResult,
    ),
    // Assistant workspace cards that name another machine: read the
    // workspaces, and open one (adding the machine to the window's rail).
    BENCH_MARK_READ: forwarded('connections:bench-mark-read', () => false),
    BENCH_RENAME: forwarded('connections:bench-rename', () => false),
    BENCH_SET_LABEL: forwarded('connections:bench-set-label', () => false),
    BENCH_WORKSPACES: forwarded('connections:bench-workspaces', () => []),
    MACHINE_USAGE: forwarded('connections:machine-usage', () => null),
    WORKSPACE_CARDS: forwarded('connections:workspace-cards', unknownBackend),
    OPEN_WORKSPACE: forwarded('connections:open-workspace', unknownBackend),
    FORGET: 'connections:forget',
    // Add from an intent://pair link: test + detect (the token stays in main),
    // then save or drop the pending credential.
    PAIR_LINK_INSPECT: forwarded('connections:pair-link-inspect', pairLinkFailed),
    PAIR_LINK_COMMIT: forwarded('connections:pair-link-commit', pairLinkFailed),
    PAIR_LINK_DISCARD: forwarded('connections:pair-link-discard', ok),
    // Ask one connected remote backend's daemon to self-update (routes
    // `system.requestUpdate` to that backend's pooled client). Structured
    // result — never throws for daemon-side failures (unsupported/old daemon,
    // unsupervised) so the renderer can toast a specific message.
    UPDATE_BACKEND: 'connections:update-backend',
    CHANGED: 'connections:changed',
    CERT_MISMATCH: 'connections:cert-mismatch',
    // Non-fatal per-host cert warnings observed by the multi-host connection
    // race (#1746) — informative push, never blocks the connection.
    CERT_WARNINGS: 'connections:cert-warnings',
    PROTOCOL_MISMATCH: 'connections:protocol-mismatch',
    AUTH_REJECTED: 'connections:auth-rejected',
    // iCloud-keychain backend sync (T4): read the opt-in pref + availability
    // status, and set the pref (enabling requests an immediate reconcile).
    // SYNC_STATUS_CHANGED is a main→renderer push (also in EVENT_CHANNELS).
    SYNC_GET_STATE: 'connections:sync-get-state',
    SYNC_SET_ENABLED: 'connections:sync-set-enabled',
    SYNC_STATUS_CHANGED: 'connections:sync-status-changed',
    // Self-publish: upsert THIS machine's own backend into the connections
    // store (keychain sync then pushes it to the user's other devices), and
    // read whether a self entry exists / auto-publish is suppressed. Main
    // queries `server.pairingInfo` itself over the local client, so the
    // bearer token never crosses to the renderer.
    PUBLISH_SELF: 'connections:publish-self',
    SELF_PUBLISHED_STATE: 'connections:self-published-state',
    // Refresh the published self entry after a local change to its published
    // fields (token rotation, WSS port change). Strict no-op while
    // unpublished or while the "do not auto-publish" marker is set.
    REFRESH_SELF: 'connections:refresh-self',
    // Unpublish the self entry: remove this machine's published record (with
    // tombstone, so keychain sync propagates the deletion) WITHOUT setting
    // the "do not auto-publish" marker — unlike forgetting the self entry.
    UNPUBLISH_SELF: 'connections:unpublish-self',
  },

  // Guest sessions (multiplayer): daemons this app joined through an
  // `intent://invite` link, kept apart from the paired-backend registry above.
  // Token-free list + a main→renderer push when the list changes (also in
  // EVENT_CHANNELS). Redemption itself is a main-process deep-link flow.
  // LEAVE: best-effort `principal.revokeSelf` on the host (5 s), then the
  // local delete + window teardown regardless.
  GUEST_SESSIONS: {
    LIST: 'guest-sessions:list',
    LEAVE: 'guest-sessions:leave',
    LEAVE_WORKSPACE: 'guest-sessions:leave-workspace',
    CHANGED: 'guest-sessions:changed',
  },

  // Machine rail: one window stays connected to several machines and a
  // left rail switches which machine's renderer the window shows. Main owns
  // the per-window list and selection; CHANGED is a main→renderer push (also
  // in EVENT_CHANNELS). Types: `shared/types/machine-rail.ts`.
  // Recent agents: the app-wide list of opened agent conversations behind the
  // recent-agent switcher, plus browser and terminal tabs. Main owns and persists it; CHANGED is a main→renderer
  // push of the whole list (also in EVENT_CHANNELS). Types: `shared/recent-agents.ts`.
  RECENT_AGENTS: {
    LIST: forwarded('recent-agents:list', emptyList),
    RECORD: forwarded('recent-agents:record', emptyList),
    FORGET_WORKSPACE: forwarded('recent-agents:forget-workspace', emptyList),
    // Renderer → main: drop a browser or terminal tab its workspace no longer holds.
    FORGET_TAB: forwarded('recent-agents:forget-tab', emptyList),
    CHANGED: 'recent-agents:changed',
    // Main → renderer: the switcher chord, or the release of its modifier, pressed
    // in a page of the browser panel, whose keys never reach the app's document
    // (also in EVENT_CHANNELS).
    PAGE_KEY: 'recent-agents:page-key',
    // Renderer → main: the switcher's effective binding, so main forwards that
    // chord (not only the default) from browser-panel pages.
    SET_PAGE_CHORD: forwarded('recent-agents:set-page-chord', emptyList),
  },
  // Intent apps (Labs, `docs/protocol/methods/apps.md`): main owns the app library
  // of this computer's daemon, the Labs switch and the app windows. CHANGED is a
  // main→renderer push of the whole state (also in EVENT_CHANNELS). Types:
  // `shared/intent-apps/intent-apps-types.ts`. Without a desktop app the library is off.
  INTENT_APPS: {
    GET_STATE: forwarded('intent-apps:get-state', intentAppsOff),
    SET_LAB: forwarded('intent-apps:set-lab', intentAppsOff),
    REFRESH: forwarded('intent-apps:refresh', intentAppsOff),
    PICK_PACKAGE: forwarded('intent-apps:pick-package', () => null),
    INSTALL: forwarded('intent-apps:install', intentAppsUnavailable),
    DISCARD_PACKAGE: forwarded('intent-apps:discard-package', ok),
    APPROVE: forwarded('intent-apps:approve', intentAppsUnavailable),
    REVOKE: forwarded('intent-apps:revoke', intentAppsUnavailable),
    UNINSTALL: forwarded('intent-apps:uninstall', intentAppsUnavailable),
    OPEN: forwarded('intent-apps:open', intentAppsUnavailable),
    // The Apps launcher's Stop: close the app's window on the sender's machine.
    CLOSE: forwarded('intent-apps:close', intentAppsUnavailable),
    ICON: forwarded('intent-apps:icon', () => null),
    // M3: the native folder picker for a `$USER_PICK` entry of the install review.
    PICK_FOLDER: forwarded('intent-apps:pick-folder', intentAppsUnavailable),
    // M3: `app.audit.list` of one app.
    AUDIT_LIST: forwarded('intent-apps:audit-list', intentAppsUnavailable),
    // The Apps launcher asked for from outside (`--open-app-launcher`): the shown
    // renderer of the target window takes the request (true once) on OPEN_LAUNCHER
    // (main→renderer) and on mount.
    TAKE_LAUNCHER_REQUEST: forwarded('intent-apps:take-launcher-request', () => false),
    CHANGED: 'intent-apps:changed',
    OPEN_LAUNCHER: 'intent-apps:open-launcher',
  },
  // An app window's own channels (`src/preload/intent-app.ts` names them literally).
  // Main answers them only for the app window's webContents and its
  // `intent-app://<appId>/` main frame; EVENT is main→app window.
  INTENT_APP: {
    INVOKE: 'intent-app:invoke',
    EVENT: 'intent-app:event',
    // The host-owned chrome of a level 3 app window (`src/preload/intent-app-chrome.ts`):
    // permission pill, Revoke & Close, exec prompts and secret inputs. Main answers
    // CHROME_INVOKE only for that window's chrome contents; CHROME_STATE is main→chrome.
    CHROME_INVOKE: 'intent-app-chrome:invoke',
    CHROME_STATE: 'intent-app-chrome:state',
  },
  MACHINE_RAIL: {
    TRUSTED_SHELL: forwarded('machine-rail:trusted-shell', () => ({ digest: '', css: '' })),
    INSTALLED_VIEWS: forwarded('machine-rail:installed-views', () => ({ views: [] })),
    GET_STATE: forwarded('machine-rail:get-state', machineRailOff),
    SET_CUSTOM_VIEWS: forwarded('machine-rail:set-custom-views', machineRailOff),
    SET_DESKTOP_VIEW: forwarded('machine-rail:set-desktop-view', machineRailOff),
    SELECT: forwarded('machine-rail:select', machineRailOff),
    ADD: forwarded('machine-rail:add', machineRailOff),
    REMOVE: forwarded('machine-rail:remove', machineRailOff),
    REORDER: forwarded('machine-rail:reorder', machineRailOff),
    SET_ENABLED: forwarded('machine-rail:set-enabled', machineRailOff),
    CHANGED: 'machine-rail:changed',
    // A renderer whose machine is not shown hands a toast to main, which
    // pushes TOAST to the renderer the window shows (also in EVENT_CHANNELS).
    FORWARD_TOAST: forwarded('machine-rail:forward-toast', () => ({ forwarded: false })),
    TOAST: 'machine-rail:toast',
    // A renderer reports that it has painted after becoming the selected one,
    // so main can take the previous machine away without a gap.
    SHOWN: forwarded('machine-rail:shown', ok),
    // A machine's renderer reports that its startup is done (backend reached or
    // given up on), so main can show it in place of the startup splash.
    READY: forwarded('machine-rail:ready', ok),
    // A renderer reports whether its machine's daemon is degraded, so every
    // rail can mark it.
    HEALTH: forwarded('machine-rail:health', ok),
    // A machine's renderer reports the shell backdrop for its machine; main
    // hands the shown machine's to the frame page, which reads it with
    // GET_BACKDROP and gets BACKDROP_CHANGED pushes (also in EVENT_CHANNELS).
    BACKDROP: forwarded('machine-rail:backdrop', ok),
    GET_BACKDROP: forwarded('machine-rail:get-backdrop', () => null),
    BACKDROP_CHANGED: 'machine-rail:backdrop-changed',
    // Frame page standalone rail: main projects the token-free snapshot to the
    // frame page and routes popups/tooltips to the shown machine view.
    GET_FRAME_RAIL: forwarded('machine-rail:get-frame-rail', () => null),
    FRAME_RAIL_CHANGED: 'machine-rail:frame-rail-changed',
    OPEN_APPLICATION_MENU: forwarded('machine-rail:open-application-menu', ok),
    OPEN_ADD_MENU: forwarded('machine-rail:open-add-menu', ok),
    OPEN_ITEM_MENU: forwarded('machine-rail:open-item-menu', ok),
    SET_TOOLTIP: forwarded('machine-rail:set-tooltip', ok),
    CLOSE_POPUPS: forwarded('machine-rail:close-popups', ok),
    FOCUS_SHOWN: forwarded('machine-rail:focus-shown', ok),
    POPUP_COMMAND: 'machine-rail:popup-command',
    // Frame-hosted Bench left sidebar: main merges the shown machine's live rows
    // with cached remote machine rows and pushes FrameBenchSnapshot to the frame page.
    GET_FRAME_BENCH: forwarded('machine-rail:get-frame-bench', () => null),
    FRAME_BENCH_CHANGED: 'machine-rail:frame-bench-changed',
    BENCH_REPORT: forwarded('machine-rail:bench-report', ok),
    BENCH_ACTION: forwarded('machine-rail:bench-action', ok),
    BENCH_COMMAND: 'machine-rail:bench-command',
    // Any machine view asks main to send text to the local machine's Assistant.
    // Main shows the local view, pushes LOCAL_ASSISTANT_MESSAGE to it and
    // answers the request with the LOCAL_ASSISTANT_RESULT that view returns.
    SEND_LOCAL_ASSISTANT: forwarded('machine-rail:send-local-assistant', () => ({ ok: false })),
    LOCAL_ASSISTANT_MESSAGE: 'machine-rail:local-assistant-message',
    LOCAL_ASSISTANT_RESULT: forwarded('machine-rail:local-assistant-result', ok),
  },

  // Workspace presence (multiplayer w5). The daemon connection is pooled per
  // backend in main and `presence.update` replaces the CONNECTION's whole
  // focus set, so each window reports its own focus / typing here and main
  // merges every window of that backend into one `presence.update`. The
  // reply carries the connection's opaque `typingSource`.
  PRESENCE: {
    REPORT: 'presence:report',
  },

  // Workspace transfer relay (main-process, wizard steps 3–4). The renderer
  // starts/finalizes/cancels the relay; archive bytes never cross IPC —
  // progress counters arrive on the `transfer:progress` push channel
  // (EVENT_CHANNELS).
  TRANSFER: {
    START: 'transfer:start',
    FINALIZE: 'transfer:finalize',
    CANCEL: 'transfer:cancel',
    PROGRESS: 'transfer:progress',
    // Import-from-file (File menu): main reads a transfer zip from disk and
    // streams it into the CURRENT backend. Bytes never cross renderer IPC —
    // counters arrive on the `transfer:import-progress` push channel.
    IMPORT_START: 'transfer:import-start',
    IMPORT_CANCEL: 'transfer:import-cancel',
    IMPORT_PROGRESS: 'transfer:import-progress',
  },

  // Daemon-to-daemon remote machines (PROTOCOL nodes.md "Expose flow"): main
  // relays executor.mint → remoteMachines.add so the executor token never
  // reaches the renderer.
  REMOTE_MACHINES: {
    EXPOSE: 'remote-machines:expose',
    UNEXPOSE: 'remote-machines:unexpose',
    MACHINE_FINGERPRINT: 'remote-machines:machine-fingerprint',
    /** Hold an `intent://node` link in main; returns a pending id, never the secret. */
    INVITE_INSPECT: 'remote-machines:invite-inspect',
    /** Claim a held node invite on the window's backend. */
    INVITE_CLAIM: 'remote-machines:invite-claim',
    INVITE_DISCARD: 'remote-machines:invite-discard',
    /** Preview copy-only transfer of runners, cloud entries, order, and saved hosts to a target host. */
    TRANSFER_PREVIEW: 'remote-machines:transfer-preview',
    /** Execute copy-only transfer of runners, cloud entries, order, and saved hosts to a target host. */
    TRANSFER_RUN: 'remote-machines:transfer-run',
  },

  // Set up a new machine over SSH (Labs). The start payload carries the SSH
  // password or key passphrase: its handler validates by hand and never logs.
  MACHINE_SETUP: {
    /** Renderer → main: `SshSetupDefaults` (is an SSH agent running?). */
    SSH_DEFAULTS: forwarded(
      'machine-setup:ssh-defaults',
      () => ({ agent: false }) satisfies SshSetupDefaults,
    ),
    /** Renderer → main: start one SSH setup run → `SshSetupStartResult`. */
    SSH_START: forwarded(
      'machine-setup:ssh-start',
      () => ({ ok: false, code: 'busy' }) satisfies SshSetupStartResult,
    ),
    /** Renderer → main: answer the unknown-host-key question. */
    SSH_TRUST: forwarded('machine-setup:ssh-trust', notOk),
    /** Renderer → main: close the SSH connection; nothing is saved. */
    SSH_CANCEL: forwarded('machine-setup:ssh-cancel', notOk),
    /** Main → renderer (the starting window only): `SshSetupEvent`. */
    SSH_EVENT: 'machine-setup:ssh-event',
  },

  // Hardware console (Codex Micro / Creator Micro 2)
  HARDWARE_CONSOLE: {
    // Main → renderer: ask the renderer to send the lighting off-frame
    // during graceful shutdown.
    CLEAR_LIGHTING: 'hardware-console:clear-lighting',
    // Renderer → main one-way ack once lighting is cleared (or there was
    // nothing to do).
    CLEAR_LIGHTING_DONE: 'hardware-console:clear-lighting-done',
    // Renderer → main invoke: does the calling window own the console
    // (i.e. is it the last-focused non-HUD window)? → { isOwner: boolean }
    GET_OWNER_STATUS: 'hardware-console:get-owner-status',
    // Main → renderer push on every ownership change, per-webContents
    // { isOwner: boolean } payload (also in EVENT_CHANNELS).
    OWNER_CHANGED: 'hardware-console:owner-changed',
  },
} as const;

// Event channels that are sent from main to renderer
export const EVENT_CHANNELS = [
  IPC_CHANNELS.IN_APP_FILE_DIALOG.REQUEST,
  IPC_CHANNELS.DOCK_CONTEXT.CHANGED,
  IPC_CHANNELS.DOCK_SHORTCUTS.CHANGED,
  IPC_CHANNELS.DOCK_EVIDENCE.EVENT,
  IPC_CHANNELS.DOCK_ANNOTATION.STATE,
  IPC_CHANNELS.DOCK_ANNOTATION.SIGNAL,
  IPC_CHANNELS.DOCK_CAPTURE_EDITOR.CHANGED,
  IPC_CHANNELS.DOCK_CAPTURE_EDITOR.CONFIRM_DISCARD,
  IPC_CHANNELS.DOCK_CAPTURE_EDITOR.SAVE_REQUESTED,
  IPC_CHANNELS.DOCK_CAPTURE_EDITOR.DELETE_REQUESTED,
  IPC_CHANNELS.DOCK_CAPTURE_EDITOR.RETAKE_REQUESTED,
  IPC_CHANNELS.DOCK_CAPTURE_EDITOR.NOTE_DICTATION_REQUESTED,
  IPC_CHANNELS.DOCK_CAPTURE_EDITOR.NOTE_DICTATION_UPDATE,
  IPC_CHANNELS.DOCK_CAPTURE_EDITOR.ATTACHED,
  IPC_CHANNELS.BACKEND.REPOSITORY_CHECKOUT.RETIRED,
  IPC_CHANNELS.BACKEND.REPOSITORY.RETIRED,
  IPC_CHANNELS.BACKEND.REPOSITORY_SELECTION.RETIRED,
  IPC_CHANNELS.BACKEND.NATIVE_REVIEW.RETIRED,
  'event:workspace:created',
  'event:workspace:updated',
  'event:workspace:deleted',
  'event:file:changed',
  'event:agent:started',
  'event:agent:stopped',
  'event:agent:message',
  'event:terminal:execute',
  'event:agent:scroll-to-turn',
  'exchange:update',
  'exchange:autonomous',
  'window:focus-dock',
  'window:dock-placement-changed',
  'window:dock-pointer-presence-changed',
  'window:dock-shown',
  'window:dock-lab-changed',
  'machine-rail:changed',
  'recent-agents:changed',
  'intent-apps:changed',
  'cloud-account:changed',
  'cloud-account:tenant-removed',
  'intent-apps:open-launcher',
  'recent-agents:page-key',
  'machine-rail:toast',
  'machine-rail:backdrop-changed',
  'machine-rail:frame-rail-changed',
  'machine-rail:frame-bench-changed',
  'machine-rail:popup-command',
  'machine-rail:bench-command',
  'machine-rail:local-assistant-message',
  'window:dock-backend-switch-failed',
  'workspace:created',
  'workspace:updated',
  'workspace:deleted',
  'workspace:archived',
  'workspace:changes',
  'workspace:file-changes',
  'workspace:metadata-changed',
  'workspace:tasks-changed',
  'workspace:background-enrichment-complete',
  'file:changed',
  'file:created',
  'file:deleted',
  'file:renamed',
  'file:content-changed',
  'note:created',
  'note:updated',
  'note:deleted',
  'note:content-changed',
  'note-suggestion',
  'task:status-changed',
  'task:ready-tasks-changed',
  'directory:created',
  'directory:deleted',
  'directory:renamed',
  'agent:started',
  'agent:stopped',
  'agent:created',
  'agent:deleted',
  'agent:restored', // Compensating event when durable delete fails after agent:deleted broadcast
  'agent:renamed',
  'agent:status', // Agent status changed (idle, responding, etc.)
  'agent:idle', // Agent entered idle state
  'agent:status-changed', // Agent status changed event
  'agent:loaded', // Agent loaded from persistence
  'agent:message',
  'agent:chunk',
  'agent:session:recovered',
  'agent:session-updated', // Agent session status changed
  'agent:session-completed', // Agent session completed
  'agent:subscribed', // Agent subscribed to workspace events
  'agent:unsubscribed', // Agent unsubscribed from workspace events
  'agent:woken-by-subscription', // Agent woken from idle by subscription event
  'agent:subscriptions-changed', // Agent subscription registry changed (hint for renderer refetch)
  'agent:subscriptions-restored', // Persisted subscriptions restored on startup
  'agent:event-delivery-failed', // Event delivery to agent failed after retries
  'agent:event-delivery-timeout', // Event delivery to agent timed out
  'agent:queue:updated',
  'agent:queue:processing',
  'agent:queue:processing-cancelled',
  'agent:circuit-breaker:status', // Circuit breaker state changed (open/half-open/closed) for a workspace
  'agent:message:error',
  // NOTE: 'agent:message:chunk' removed - legacy channel, all streaming uses session-specific channels
  'agent:message:received',
  'agent:user-message:sent',
  'agent:message:content-blocks',
  // Retired: 'agent:prepare-handler' / 'agent:handler-ready' / 'health:check'
  // (main-process stream-handler wake handshake and backend health fan-out
  // were removed with ConsolidatedBackendService).
  'deep-link',
  'workspace-changes',
  'terminal:created',
  'terminal:data',
  'terminal:exit',
  'terminal:professional:data',
  'terminal:professional:exit',
  'terminal:professional:error',
  'terminal:professional:command:start',
  'terminal:professional:command:finished',
  'terminal:professional:command:executed',
  'terminal:professional:cwd:changed',
  'terminal:disposed', // Terminal disposed event (from workspace cleanup)
  'events:new',
  'app:ready',
  'app:ui:navigate',
  'app:ui:highlight',
  'app:history-navigate', // Windows app-command X buttons / macOS swipe gestures → renderer history back/forward
  'window:ready',
  'window:focus',
  'window:blur',
  'window:fullscreen',
  'window:zoom-changed',
  'power:battery-changed', // Battery ↔ AC transitions (powerMonitor) → renderer
  'navigate-to-settings', // Navigation to settings from menu
  'git:status-changed',
  'file-tracking:changes-updated',
  'file-tracking:agent-file-changed',
  'setup-scripts:stream-chunk',
  'setup-scripts:stream-complete',
  'setup-scripts:stream-error',
  'background-agent:spawned', // Background agent spawned notification for toast
  'git:auth-required', // Git authentication required notification
  'git:keychain-access-warning', // Keychain access warning before network operations
  // Auto-commit domain events (main → renderer)
  'git:auto-commit-started',
  'git:auto-commit-succeeded',
  'git:auto-commit-hook-failure',
  // Background git operations events (main → renderer)
  'git:op-started',
  'git:op-progress',
  'git:op-completed',
  'git:op-failed',
  'github:auth-required', // GitHub OAuth authentication required notification
  'agent:auth-required', // Agent/auggie authentication required notification (for remote environments)
  'agent:remote-error', // Agent remote environment error notification
  'agent:plan-required', // Agent plan upgrade required notification (enterprise users without Intent access)
  'notification:show', // Notification shown event for sound playback in renderer
  'notification:navigate', // Notification click navigates to workspace (chief payloads open the sidebar Assistant panel)
  'app:workspace-operation-requested', // App-level MCP workspace operation request (main → renderer saga)
  // Auto-update events
  'auto-update:status-changed',
  'auto-update:progress',
  'auto-update:error',
  'auto-update:show-toast',
  'auto-update:up-to-date',
  // Release-notes modal push (startup after an update, or Help menu) and the
  // cross-window close broadcast after any window dismisses it
  'release-notes:show',
  'release-notes:close',
  // Picture-in-Picture events
  'pip:opened',
  'pip:closed',
  // Navigation events from main process (e.g., menu items)
  'navigate',
  // Reload request from main process menu (Cmd+R) - allows browser panels to handle refresh
  'app:reload-request',
  // Menu events for tab management
  'menu:new-agent',
  'menu:new-note',
  'menu:new-terminal',
  'menu:new-browser',
  'menu:close-tab',
  'menu:reopen-closed-tab',
  'menu:select-previous-tab',
  'menu:select-next-tab',
  // Zoom events - sent from main process when browser panel is focused
  // so the renderer can route zoom to the active webview
  'menu:zoom-in',
  'menu:zoom-out',
  'menu:reset-zoom',
  // Browser tab focus request from main process (CDP agent wants to focus a tab)
  'browser:focus-tab',
  // Reveal a hidden agent-owned browser tab into a panel (monorepo#3045)
  'browser:show-tab',
  // Browser tab list request from main process (CDP agent wants to list all browser tabs)
  'browser:list-tabs-request',
  // Background-host a workspace no window has open (agent browser ops on it)
  'browser:host-workspace',
  // An agent capture keeps this window drawing while hidden (presence gate)
  'browser:capture-drawing',
  // An agent is acting on an offscreen tab: give it a box that draws at full rate
  'browser:agent-drawing',
  // Browser tab open request from main process (agent wants to open a browser tab)
  'browser:open-tab',
  // Web link open request from main process (no system browser: Intent OS)
  'browser:open-link',
  // A tab's registration timed out; the renderer logs its view of the tab (intent-hq/intent#7855)
  'browser:diagnose-tab',
  // Browser tab close request from main process (agent wants to close a browser tab)
  'browser:close-tab',
  // Main navigated an existing browser tab (agent navigate/reuse) so the
  // renderer can persist the new URL + requested URL (monorepo#2789)
  'browser:tab-navigated',
  // A tab's owner agent changed (claim/agent open) so the renderer can
  // persist ownership with the tab (monorepo#2857)
  'browser:tab-owner-changed',
  // WebSocket API events (main → renderer)
  'websocket-api:discovery-auto-disabled',
  // Workspace token usage changed (main → renderer)
  'token-usage:changed',
  // Live backend transport (main → renderer): daemon JSON-RPC notifications
  // and connection-status changes pushed from the main-process client.
  'dev-console:changed',
  // Daemon-link capture changed (start, stop or new records) for one console session.
  'dev-console:links-changed',
  'backend:notification',
  'backend:notification-batch',
  'backend:status',
  // Hardware console shutdown handshake (main → renderer)
  'hardware-console:clear-lighting',
  // Hardware console ownership push (main → renderer, per-window { isOwner })
  'hardware-console:owner-changed',
  // Multi-backend connect (main → renderer): connections list/active changed,
  // a pinned-cert mismatch that must block with a failure modal, non-fatal
  // per-host cert warnings from the connection race (#1746), and a
  // protocol-version mismatch that warns non-blockingly (connect still proceeds).
  'connections:changed',
  'connections:cert-mismatch',
  'connections:cert-warnings',
  'connections:protocol-mismatch',
  // A 401/403 WebSocket-upgrade rejection (bad token / WS API disabled)
  // surfaced as a distinct auth failure instead of a generic transport error.
  'connections:auth-rejected',
  // Keychain-sync availability changed after a reconcile (T4 settings UI).
  'connections:sync-status-changed',
  // Guest sessions list changed (invite redeemed, forgotten, or keychain pull).
  'guest-sessions:changed',
  // Workspace transfer relay progress (main → renderer): byte/chunk counters
  // for the wizard's step-3 progress UI. Never carries archive bytes.
  'transfer:progress',
  // Import-from-file progress (main → renderer): byte/chunk counters for the
  // import wizard. Never carries archive bytes.
  'transfer:import-progress',
  // File menu → renderer: open the import-workspace wizard.
  'menu:import-workspace',
  // SSH machine setup progress (main → renderer): steps, redacted log lines,
  // the host-key question and the outcome. Never a secret or the link.
  'machine-setup:ssh-event',
  // Tab windows (main → the window a tab came from): it came back, changed, or closed there.
  IPC_CHANNELS.TAB_WINDOW.RETURN_TAB,
  IPC_CHANNELS.TAB_WINDOW.TAB_UPDATED,
  IPC_CHANNELS.TAB_WINDOW.CLOSED_TAB,
] as const;

// Dynamic channel patterns that use runtime IDs
export const DYNAMIC_CHANNEL_PATTERNS = [
  'agent:stream:',
  'auggie:stream:',
  'terminal:output:',
  'terminal:close:',
  'terminal:error:',
  'terminal:exit:',
  'terminal:professional:exit:',
  'note:content-changed:',
  'note:deleted:',
  'directory:created:',
  'file:deleted:',
  'workspace:file-changes:',
  'workspace:metadata-changed:',
  'agent:session:',
  'events:',
] as const;

export type ElectronEventName = (typeof EVENT_CHANNELS)[number];
export type DynamicElectronEventName = `${(typeof DYNAMIC_CHANNEL_PATTERNS)[number]}${string}`;

// Helper function to get all static channels
function getAllChannels(): string[] {
  const channels: string[] = [];

  function extractChannels(obj: any) {
    for (const key in obj) {
      const value = obj[key];
      if (typeof value === 'string') {
        channels.push(value);
      } else if (typeof value === 'object' && value !== null) {
        extractChannels(value);
      }
    }
  }

  extractChannels(IPC_CHANNELS);
  return channels;
}

// Get all allowed channels (static + event channels)
export function getAllowedChannels(): string[] {
  return [...getAllChannels(), ...EVENT_CHANNELS];
}

// Check if a channel is dynamic
export function isDynamicChannel(channel: string): boolean {
  return DYNAMIC_CHANNEL_PATTERNS.some((pattern) => channel.startsWith(pattern));
}
