/**
 * In-memory AppClient implementation for the not-yet-migrated domains.
 *
 * Every query resolves to a deterministic fixture and every `subscribe()`
 * emits the initial snapshot synchronously, then stays idle (returns a no-op
 * disposer). Domains whose rich fixtures land in later waves resolve to empty
 * collections / `null` for now. Mutations are accepted no-ops.
 *
 * The `workspaces` domain (Wave 6.0) and the `agents`, `notes`, `tasks`,
 * `comments`, `git`, and `files` domains (Wave 6.1) have been migrated to the
 * live daemon, so they are intentionally absent here; this class implements
 * `Omit<AppClient, ...migrated>` and is delegated to by `LiveAppClient` for the
 * remaining domains.
 */
import type {
  AppClient,
  DraftAttachment,
  MutationResult,
  SubscriptionHandler,
  Unsubscribe,
} from '../app-client';
import * as fx from './fixtures';

const OK: MutationResult = { success: true };

/** Domains migrated to the live daemon and therefore not implemented here. */
type MigratedDomain =
  | 'workspaces'
  | 'agents'
  | 'notes'
  | 'tasks'
  | 'comments'
  | 'git'
  | 'files'
  // `providers` was born live (`providers.catalog`, PROTOCOL §5.38) — it never
  // had a mock fixture era, so it is likewise absent here.
  | 'providers'
  // `voice` was born live too (`voice.transcribe`, PROTOCOL §5.41).
  | 'voice'
  // `clients` was born live (`client.list` + own-clientId probe, REV-2 §5.17).
  | 'clients';

/** Emit the snapshot once, then return an idle disposer. */
function emitOnce<T>(handler: SubscriptionHandler<T>, snapshot: T): Unsubscribe {
  handler(snapshot);
  return () => {};
}

/** In-memory draft store for mock client. */
const mockDrafts = new Map<
  string,
  { text: string; attachments?: DraftAttachment[]; updatedAt: string }
>();

export class MockAppClient implements Omit<AppClient, MigratedDomain> {
  readonly chat: AppClient['chat'] = {
    // Mock parity with the §7.1 seq-0 snapshot: an empty transcript is the
    // safe default since fixtures don't model turn-granular AgentMessage lists.
    subscribe: (_agentId, handler) =>
      emitOnce(handler, {
        messages: [],
        truncated: false,
        totalMessages: 0,
        isStreaming: false,
        fromSnapshot: true,
      }),
  };

  readonly terminals: AppClient['terminals'] = {
    list: async (workspaceId) => ({
      terminals: fx.mockTerminals.filter((terminal) => terminal.workspaceId === workspaceId),
      daemonBootId: 'mock-boot',
    }),
    create: async () => OK,
    write: async () => OK,
    resize: async () => OK,
    kill: async () => OK,
    getBuffer: async (terminalId) => fx.mockTerminalBuffers[terminalId] ?? '',
    output: async (terminalId) => fx.mockTerminalBuffers[terminalId] ?? '',
    subscribeEvents: () => () => {},
    subscribe: (handler) => emitOnce(handler, fx.mockTerminals),
  };

  readonly settings: AppClient['settings'] = {
    list: async () => [],
    get: async () => null,
    update: async (changes) => changes.map(({ path, value }) => ({ path, value })),
    reset: async (path) => ({ path, value: null }),
    getUserRule: async () => ({ enabled: true, content: '', updatedAt: 0 }),
    updateUserRule: async () => OK,
    getUserPreferences: async () => fx.mockUserPreferences,
    setUserPreferences: async () => OK,
    getProviderSettings: async () => fx.mockProviderSettings,
    setProviderSettings: async () => OK,
    getMcpServers: async () => fx.mockMcpServers,
    setMcpServers: async () => OK,
    getMcpServerStatuses: async () => [],
    restartMcpServer: async (serverId) => ({ serverId, state: 'running' }),
    getWorkspaceDisabledMcpServerKeys: async () => [],
    toggleWorkspaceMcpServer: async () => OK,
    getWorkspaceSettings: async () => fx.mockWorkspaceSettings,
    setWorkspaceSettings: async () => OK,
    getBackgroundAgentSettings: async () => fx.mockBackgroundAgentSettings,
    setBackgroundAgentSettings: async () => OK,
    subscribe: (handler) => emitOnce(handler, fx.mockUserPreferences),
  };

  readonly scripts: AppClient['scripts'] = {
    listPage: async (workspaceId) => ({
      view: 'summary',
      scripts: fx.mockScripts
        .filter((s) => s.workspaceId === workspaceId && !s.archivedAt)
        .map(
          ({
            command,
            cwd: _cwd,
            env: _env,
            archivedAt: _archived,
            lastRunAt: _run,
            healthUrl: _health,
            readyPattern: _ready,
            ...row
          }) => ({
            ...row,
            commandPreview: command,
            commandTruncated: false,
          }),
        ),
    }),
    get: async (workspaceId, scriptId) => {
      const row = fx.mockScripts.find(
        (s) => s.workspaceId === workspaceId && s.id === scriptId && !s.archivedAt,
      );
      if (!row) throw new Error('Unknown script');
      return row;
    },
    list: async (workspaceId) =>
      fx.mockScripts.filter((script) => script.workspaceId === workspaceId),
    create: async () => OK,
    start: async () => OK,
    stop: async () => OK,
    restart: async () => OK,
    output: async () => '',
    outputCursor: async () => null,
    status: async () => null,
    run: async () => null,
    subscribe: (handler) => emitOnce(handler, fx.mockScripts),
  };

  readonly setupScripts: AppClient['setupScripts'] = {
    get: async () => null,
    save: async () => null,
    detectProjectType: async () => null,
    generate: async () => null,
  };

  readonly skills: AppClient['skills'] = {
    list: async (workspaceId) =>
      workspaceId === String(fx.MOCK_WORKSPACE_ID) ? fx.mockSkills : [],
    listForAgent: async () => ({ skills: fx.mockSkills, stale: false, unavailable: null }),
    subscribe: (handler) => emitOnce(handler, fx.mockSkills),
  };

  readonly specialists: AppClient['specialists'] = {
    list: async () => fx.mockSpecialists,
    subscribe: (handler) => emitOnce(handler, fx.mockSpecialists),
    create: async (id, spec) => spec,
    edit: async (id, spec) => spec,
    delete: async () => ({ success: true }),
  };

  readonly models: AppClient['models'] = {
    list: async () => fx.mockModels,
    subscribe: (handler) => emitOnce(handler, fx.mockModels),
  };

  readonly stats: AppClient['stats'] = {
    // Zeroed shapes mirror the daemon's empty-period contract: never an error.
    getUsage: async () => ({
      totals: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 },
      runs: 0,
      sessions: 0,
      longestRunMs: 0,
      linesAdded: 0,
      linesDeleted: 0,
      byModel: [],
      byProvider: [],
      byHourOfDay: [],
      byMonth: [],
      availablePeriods: { months: [], years: [] },
    }),
  };

  readonly storage: AppClient['storage'] = {
    status: async () => ({
      volume: null,
      rate: {
        consumptionBytesPerSec: 0,
        windowHours: 1,
        sampleCount: 0,
        predictedTimeToFullSecs: null,
      },
      history: [],
      inventory: {
        scannedAt: null,
        scanDurationMs: null,
        scanning: false,
        totalReclaimableBytes: 0,
        activeWorkspacesBytes: 0,
        protectedDirtyCount: 0,
        protectedTrackedCount: 0,
        byCategory: [],
        items: [],
      },
      recentCleanups: [],
    }),
    scan: async () => ({ scanning: false, started: false }),
    delete: async () => ({ deleted: [], failed: [], totalBytesFreed: 0 }),
    runCleanup: async (opts) => ({
      dryRun: opts?.dryRun ?? false,
      deleted: [],
      totalBytesFreed: 0,
      remainingAvailableBytes: null,
    }),
  };

  readonly browser: AppClient['browser'] = {
    recentUrls: async (workspaceId) =>
      workspaceId === String(fx.MOCK_WORKSPACE_ID) ? fx.mockRecentUrls : [],
    subscribe: (handler) => emitOnce(handler, fx.mockRecentUrls),
    // REV-2 tab registry: no fixture era — an empty registry and accepted no-ops.
    listTabs: async () => [],
    listHostedTabs: async () => [],
    upsertTab: async (workspaceId, tab) => ({
      tabId: tab.tabId,
      workspaceId,
      hostClientId: 'mock-client',
      url: tab.url,
      // Like the daemon row, a cleared (`null` / omitted) optional is omitted.
      ...(tab.requestedUrl != null ? { requestedUrl: tab.requestedUrl } : {}),
      ...(tab.title != null ? { title: tab.title } : {}),
      ...(tab.ownerAgentId != null ? { ownerAgentId: tab.ownerAgentId } : {}),
      ...(tab.ownerAgentName != null ? { ownerAgentName: tab.ownerAgentName } : {}),
      visibility: tab.visibility ?? 'visible',
      ...(tab.emulatedSize != null ? { emulatedSize: tab.emulatedSize } : {}),
      createdAt: new Date(0).toISOString(),
      updatedAt: new Date(0).toISOString(),
    }),
    removeTab: async () => ({ ok: true }),
    syncTabs: async () => ({ drop: [] }),
    navigateTab: async (_tabId, url) => ({ action: 'navigate', success: true, result: { url } }),
    closeTab: async () => ({ ok: true }),
  };

  readonly integrations: AppClient['integrations'] = {
    captureRepositoryCheckout: async () => ({ status: 'unavailable', reason: 'disabled' }),
    captureRepositoryResource: async () => {
      throw new Error('REPOSITORY_RESOURCE_UNAVAILABLE');
    },
    githubUser: async () => fx.mockGitHubUser,
    githubPullRequest: async (owner, repo, number) => ({
      ...(number === fx.mockGitHubPullRequestQueued.number
        ? fx.mockGitHubPullRequestQueued
        : fx.mockGitHubPullRequest),
      owner,
      repo,
      number,
      url: `https://github.com/${owner}/${repo}/pull/${number}`,
    }),
    githubIssue: async (owner, repo, number) => ({
      ...fx.mockGitHubIssue,
      owner,
      repo,
      number,
      url: `https://github.com/${owner}/${repo}/issues/${number}`,
    }),
    githubBranches: async () => ({ branches: [] }),
    githubBranchesCached: async () => ({ cached: false, branches: [] }),
    githubRepoConfig: async () => ({ config: null, exists: false }),
    linearIssues: async () => fx.mockLinearIssues,
    linearIssue: async (identifier) => {
      const normalized = identifier.toUpperCase();
      const match = fx.mockLinearIssues.find(
        (issue) => issue.identifier.toUpperCase() === normalized,
      );
      if (match) return match;
      return {
        ...fx.mockLinearIssues[0],
        id: `linear-mock-${normalized.toLowerCase()}`,
        identifier: normalized,
        url: `https://linear.app/acme/issue/${normalized}`,
      };
    },
    sentryIssues: async () => fx.mockSentryIssues,
    subscribe: (handler) => emitOnce(handler, { githubUser: fx.mockGitHubUser }),
  };

  readonly system: AppClient['system'] = {
    status: async () => fx.mockSystemStatus,
    releaseNotes: async () => fx.mockReleaseNotes,
    autoUpdate: async () => null,
    subscribe: (handler) => emitOnce(handler, fx.mockSystemStatus),
  };

  readonly server: AppClient['server'] = {
    pairingInfo: async () => ({
      token: 'mock-token-1234567890abcdef',
      certFingerprint: 'SHA256:ABCD1234EFGH5678IJKL9012MNOP3456QRST7890UVWX',
      port: 5181,
      path: '/ws',
      localIps: ['127.0.0.1', '192.168.1.100'],
      hostname: 'localhost.local',
    }),
    rotateToken: async () => ({
      token: 'mock-new-token-fedcba0987654321',
    }),
  };

  readonly push: AppClient['push'] = {
    status: async () => ({
      enabled: false,
      relayUrl: '',
      daemonId: null,
      linked: false,
      linkedDevices: null,
      publishing: false,
    }),
  };

  readonly events: AppClient['events'] = {
    list: async (workspaceId) =>
      workspaceId === String(fx.MOCK_WORKSPACE_ID) ? fx.mockWorkspaceEvents : [],
    // Mirrors `event.query` (PROTOCOL §5.10): exact-match filters, wire order
    // newest→oldest, daemon default limit of 50.
    query: async (workspaceId, options = {}) => {
      if (workspaceId !== String(fx.MOCK_WORKSPACE_ID)) return [];
      const matching = fx.mockWorkspaceEvents.filter(
        (event) =>
          (!options.eventType || event.type === options.eventType) &&
          (!options.actorType || event.actor?.type === options.actorType) &&
          (!options.actorId || event.actor?.id === options.actorId),
      );
      matching.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
      return matching.slice(0, options.limit || 50);
    },
    queryPage: async (workspaceId, options = {}) => {
      if (workspaceId !== String(fx.MOCK_WORKSPACE_ID)) return { items: [], nextToken: null };
      const matching = fx.mockWorkspaceEvents
        .filter(
          (event) =>
            (!options.eventType || event.type === options.eventType) &&
            (!options.actorType || event.actor?.type === options.actorType) &&
            (!options.actorId || event.actor?.id === options.actorId),
        )
        .sort((a, b) => b.timestamp.localeCompare(a.timestamp));
      const start = Number.parseInt(options.nextToken ?? '0', 10) || 0;
      const end = start + (options.limit || 50);
      return {
        items: matching.slice(start, end),
        nextToken: end < matching.length ? String(end) : null,
      };
    },
    subscribe: (workspaceId, handler) =>
      emitOnce(handler, workspaceId === String(fx.MOCK_WORKSPACE_ID) ? fx.mockWorkspaceEvents : []),
  };

  readonly drafts: AppClient['drafts'] = {
    async get(workspaceId, agentId) {
      return mockDrafts.get(`${workspaceId}:${agentId}`) ?? null;
    },

    async set(workspaceId, agentId, text, attachments) {
      const key = `${workspaceId}:${agentId}`;
      const updatedAt = new Date().toISOString();
      const hasAttachments = !!attachments && attachments.length > 0;
      if (text || hasAttachments) {
        mockDrafts.set(key, {
          text,
          ...(hasAttachments ? { attachments } : {}),
          updatedAt,
        });
      } else {
        mockDrafts.delete(key);
      }
      return { ok: true, updatedAt };
    },

    async clear(workspaceId, agentId) {
      mockDrafts.delete(`${workspaceId}:${agentId}`);
      return { ok: true };
    },
  };
}
