import {
  currentWorkspaceDeletion,
  terminalWorkspaceDeletion,
  type WorkspaceDeletion,
} from './workspace-deletion';
/**
 * Workspace IPC Client
 *
 * Client-side wrapper for workspace IPC communication.
 * Used by renderer process to communicate with main process.
 */

import type {
  Workspace,
  WorkspaceCreateProposalOutcome,
  WorkspaceId,
  CreateWorkspaceRequest,
  UpdateWorkspaceRequest,
  Result,
  WorkspaceDiffSummary,
  WorkspaceGitSummary,
} from '$shared/types';
import { Logger } from '$shared/logger';
import { WORKSPACE_CHANNELS } from '$shared/ipc/channels';
import { invoke as invokeIpc } from '$shared/generated/ipc-client';
import { appClient } from '$lib/client';
import type { WorkspaceCreateLaunchFailure } from '$lib/client/app-client';
import type { BaseRefreshFailure } from '$shared/types/base-refresh-failure';
import { m } from '$shared/paraglide/messages.js';

import { store } from '../../../store';
import {
  selectPrincipalActionContext,
  selectWorkspaceCreationVisible,
} from '../../principal/principal-selectors';
import { selectWorkspaceActionContext, selectWorkspaceUpdateContext } from '../workspace-selectors';

function captureMutation(workspaceId?: string, fields?: string[]) {
  const context = () =>
    workspaceId === undefined
      ? selectWorkspaceCreationVisible.select(store.state)
        ? selectPrincipalActionContext.select(store.state)
        : null
      : fields
        ? selectWorkspaceUpdateContext.select(store.state, workspaceId, fields)
        : selectWorkspaceActionContext.select(store.state, workspaceId);
  const dispatch = store.dispatch;
  const captured = context();
  return () => {
    try {
      return store.dispatch === dispatch && captured !== null && captured === context();
    } catch {
      return false;
    }
  };
}
const authorityFailure = () => ({
  ok: false as const,
  error: m.workspace_client_accessChanged_error(),
});
const logger = new Logger('WorkspaceClient');
const WORKSPACE_CLIENT_CACHE_MAX_ENTRIES = 100;

/**
 * Normalize workspace path fields to use forward slashes.
 * This ensures consistent path separators regardless of OS,
 * since the main process may return Windows-style backslashes.
 */
function normalizeWorkspacePaths(ws: Workspace): Workspace {
  return {
    ...ws,
    path: ws.path?.replaceAll('\\', '/'),
    repositoryPath: ws.repositoryPath?.replaceAll('\\', '/'),
    worktreePath: ws.worktreePath?.replaceAll('\\', '/'),
  };
}

/**
 * Client for workspace IPC communication between renderer and main process.
 * Provides caching, request deduplication, and error handling.
 *
 * @example
 * ```typescript
 * const workspace = await workspaceClient.getWorkspace('workspace-123');
 * if (workspace.ok) {
 *   console.log(workspace.data.name);
 * }
 * ```
 */
export class WorkspaceClient {
  // Request deduplication - prevent duplicate concurrent requests
  private pendingRequests = new Map<string, Promise<any>>();

  // Simple cache for GET operations
  private cache = new Map<string, { data: any; timestamp: number }>();
  private readonly CACHE_TTL = 5000; // 5 seconds cache for GET operations

  // Monotonic counter to prevent stale in-flight responses from being cached.
  // Incremented on every mutation (clearCache). Requests capture the counter at start
  // and only cache if it hasn't changed (no mutation occurred during the request).
  private mutationCounter: number = 0;

  /**
   * Generate a cache key for request deduplication and caching.
   *
   * @param channel - IPC channel name
   * @param data - Request data
   * @returns Unique cache key
   */
  private getCacheKey(channel: string, data?: any): string {
    return `${channel}:${JSON.stringify(data || {})}`;
  }

  private pruneExpiredCacheEntries(now = Date.now()): void {
    for (const [key, entry] of this.cache) {
      if (now - entry.timestamp >= this.CACHE_TTL) {
        this.cache.delete(key);
      }
    }
  }

  private setCacheEntry(key: string, data: any): void {
    this.pruneExpiredCacheEntries();
    this.cache.delete(key);
    this.cache.set(key, { data, timestamp: Date.now() });

    while (this.cache.size > WORKSPACE_CLIENT_CACHE_MAX_ENTRIES) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey === undefined) break;
      this.cache.delete(oldestKey);
    }
  }

  private shouldCacheResponse(channel: string): boolean {
    // workspace:list freshness is owned by WorkspaceService. Keeping a second
    // resolved cache here would outlive main-process reconnect invalidation.
    return (
      channel !== WORKSPACE_CHANNELS.LIST && (channel.includes(':get') || channel.includes(':list'))
    );
  }

  /**
   * Invoke an IPC call with caching and deduplication.
   *
   * @param channel - IPC channel to invoke
   * @param data - Data to send with the request
   * @returns Result containing response data or error
   */
  private async invoke<T>(channel: string, data?: any): Promise<Result<T, string>> {
    try {
      const requestMutationCounter = this.mutationCounter;
      // Check for pending request (deduplication)
      const cacheKey =
        this.getCacheKey(channel, data) +
        (channel === WORKSPACE_CHANNELS.LIST
          ? JSON.stringify([
              store.state.connections.windowBackendId,
              selectPrincipalActionContext.select(store.state),
            ])
          : '');
      this.pruneExpiredCacheEntries();
      const pending = this.pendingRequests.get(cacheKey);
      if (pending) {
        logger.debug(`[WorkspaceClient] Reusing pending request for ${channel}`);
        return pending;
      }

      // Check cache for GET operations
      if (this.shouldCacheResponse(channel)) {
        const cached = this.cache.get(cacheKey);
        if (cached && Date.now() - cached.timestamp < this.CACHE_TTL) {
          logger.debug(`[WorkspaceClient] Using cached response for ${channel}`);
          return { ok: true, data: cached.data };
        }
        if (cached) {
          this.cache.delete(cacheKey);
        }
      }

      // Create the request promise
      const requestPromise = (async () => {
        if (typeof window !== 'undefined' && window.electronAPI) {
          // Ensure data is serializable before IPC call
          // This catches "An object could not be cloned" errors early with better diagnostics
          let serializedData = data;
          if (data !== undefined) {
            try {
              // Use JSON round-trip to ensure data is plain and serializable
              serializedData = JSON.parse(JSON.stringify(data));
            } catch (serializeError) {
              logger.error(`[WorkspaceClient] Data serialization failed for ${channel}:`, {
                error: serializeError,
                dataKeys: data ? Object.keys(data) : [],
              });
              // Try to identify which field is causing the issue
              if (data && typeof data === 'object') {
                for (const [key, value] of Object.entries(data)) {
                  try {
                    JSON.stringify(value);
                  } catch {
                    logger.error(`[WorkspaceClient] Non-serializable field: ${key}`, {
                      type: typeof value,
                      constructor: value?.constructor?.name,
                    });
                  }
                }
              }
              throw new Error(
                // i18n-ignore (internal diagnostic error)
                `Data serialization failed: ${serializeError instanceof Error ? serializeError.message : 'Unknown error'}`,
              );
            }
          }

          const response = await invokeIpc(channel, serializedData);
          // Handle both Result and CommandResponse formats
          const result = this.normalizeResponse<T>(response);

          // Cache successful GET operations only if no mutation occurred during this request
          if (result.ok && this.shouldCacheResponse(channel)) {
            if (requestMutationCounter === this.mutationCounter) {
              this.setCacheEntry(cacheKey, result.data);
            }
          }

          return result;
        }
        return { ok: false, error: 'IPC not available' } as Result<T, string>;
      })();

      // Store pending request
      this.pendingRequests.set(cacheKey, requestPromise);

      try {
        const result = await requestPromise;
        return result;
      } finally {
        // Clean up pending request
        this.pendingRequests.delete(cacheKey);
      }
    } catch (error) {
      logger.error(`[WorkspaceClient] IPC error for ${channel}:`, error);
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'IPC call failed',
      };
    }
  }

  /**
   * Clear cached data for a specific workspace or all workspaces.
   *
   * @param workspaceId - Optional workspace ID to clear cache for
   * @example
   * ```typescript
   * // Clear cache for specific workspace
   * workspaceClient.clearCache('workspace-123');
   *
   * // Clear all cache
   * workspaceClient.clearCache();
   * ```
   */
  clearCache(workspaceId?: string) {
    this.mutationCounter++;
    if (workspaceId) {
      // Clear cache entries related to this workspace
      for (const [key] of this.cache) {
        if (key.includes(workspaceId)) {
          this.cache.delete(key);
        }
      }
      // Also clear pending requests for this workspace so in-flight stale
      // requests aren't reused by subsequent callers
      for (const [key] of this.pendingRequests) {
        if (key.includes(workspaceId)) {
          this.pendingRequests.delete(key);
        }
      }
    } else {
      // Clear all cache and pending requests
      this.cache.clear();
      this.pendingRequests.clear();
    }
  }

  private normalizeResponse<T>(response: any): Result<T, string> {
    // Guard against undefined/null responses
    if (response === undefined || response === null) {
      return { ok: false, error: 'No response received' }; // i18n-ignore (wire-error normalization)
    }
    // Handle Result format (ok/error)
    if ('ok' in response) {
      if (response.ok) {
        return { ok: true, data: response.data };
      } else {
        return { ok: false, error: response.error || 'Unknown error' }; // i18n-ignore (wire-error normalization)
      }
    }
    // Handle CommandResponse format (success/error)
    if ('success' in response) {
      if (response.success) {
        return { ok: true, data: response.data };
      } else {
        return { ok: false, error: response.error || 'Unknown error' }; // i18n-ignore (wire-error normalization)
      }
    }
    // Fallback
    return { ok: false, error: 'Invalid response format' }; // i18n-ignore (wire-error normalization)
  }

  /**
   * List all workspaces. Rows are always the daemon's metadata-only
   * `workspace.list` shape (PROTOCOL §5.1); there are no list options.
   */
  async list(): Promise<Result<Workspace[], string> & { complete?: boolean }> {
    // For backward compatibility, handle both old and new response formats
    const result = await this.invoke<any>(WORKSPACE_CHANNELS.LIST);

    if (result.ok) {
      // Check if it's the new paginated format
      if (result.data && 'workspaces' in result.data) {
        return { ok: true, data: result.data.workspaces.map(normalizeWorkspacePaths) };
      }
      // Old format - array of workspaces
      // The array form is the unfiltered listAllWorkspaces IPC contract,
      // including archived rows. Paginated compatibility responses above do
      // not establish completeness, even when their last page has arrived.
      return {
        ok: true,
        data: (result.data as Workspace[]).map(normalizeWorkspacePaths),
        complete: true,
      };
    }

    return result as Result<Workspace[], string>;
  }

  async create(request: CreateWorkspaceRequest): Promise<
    | {
        ok: true;
        data: {
          workspace: Workspace;
          initialAgent?: { id: string };
          importedSession?: import('$shared/types').WorkspaceCreateImportedSession;
          proposalOrigin?: WorkspaceCreateProposalOutcome;
        };
      }
    | {
        ok: false;
        error: string;
        /**
         * Machine-readable failure code from the transport error's
         * `data.code`. Only daemon-authored codes (e.g.
         * `"base-ref-unresolvable"`, monorepo#761) are a stable contract;
         * the FE bridge fills in mapped codes (`"INVALID_PARAMS"`, ...) when
         * the daemon sent none — consumers must exact-match daemon codes only.
         */
        errorCode?: string;
        /** A `launch-failed` create: the workspace exists, its remote agent didn't start. */
        launchFailure?: WorkspaceCreateLaunchFailure;
        /** A `base-refresh-failed` create (PROTOCOL §9.2): the base fetch failed. */
        baseRefreshFailure?: BaseRefreshFailure;
        /** The daemon's `error.data.reason` (e.g. `no-agent-machine`). */
        errorReason?: string;
      }
  > {
    // Daemon-backed mutation (`workspace.create`, PROTOCOL §5.1) through the
    // AppClient seam; the legacy `workspace:create` main-process IPC path is
    // gone. The daemon owns the full orchestration inside one idempotent op
    // (clone-if-githubUrl → worktree → spec seed → initial agent → prompt).
    // The daemon assigns the initial agent's id and returns it as
    // `initialAgent` — surfaced here so callers adopt it instead of
    // pre-minting an id on the request.
    const ia = request.initialAgent;
    logger.info(
      `[WorkspaceClient] create called: title=${request.title}, hasInitialAgent=${!!ia}, specialist=${ia?.specialist}, model=${ia?.model}, keys=${ia ? Object.keys(ia).join(',') : 'none'}`,
    );
    const isCurrent = captureMutation();
    if (!isCurrent()) return authorityFailure();
    const result = await appClient.workspaces.create(request);
    if (!isCurrent()) return authorityFailure();
    logger.info('[WorkspaceClient] create result', {
      success: result.success,
      scope: request.scope,
      initialAgentId: result.success ? result.initialAgent?.id : undefined,
      error: result.success ? undefined : result.error,
    });
    if (result.success && result.workspace) {
      // Clear list cache so the newly created workspace is visible on the next
      // read (the daemon also emits `workspace:created`, but callers awaiting
      // this promise should not observe stale list snapshots).
      this.clearCache();
      return {
        ok: true,
        data: {
          workspace: normalizeWorkspacePaths(result.workspace),
          initialAgent: result.initialAgent,
          ...(result.importedSession ? { importedSession: result.importedSession } : {}),
          ...(result.proposalOrigin ? { proposalOrigin: result.proposalOrigin } : {}),
        },
      };
    }
    const createError = result.error || m.workspace_client_createFailed_error();
    const launchFailure = result.launchFailure
      ? {
          ...result.launchFailure,
          ...(result.launchFailure.workspace
            ? { workspace: normalizeWorkspacePaths(result.launchFailure.workspace) }
            : {}),
        }
      : undefined;
    return result.errorCode
      ? {
          ok: false,
          error: createError,
          errorCode: result.errorCode,
          ...(launchFailure ? { launchFailure } : {}),
          ...(result.baseRefreshFailure ? { baseRefreshFailure: result.baseRefreshFailure } : {}),
          ...(result.errorReason ? { errorReason: result.errorReason } : {}),
        }
      : { ok: false, error: createError };
  }

  async open(id: WorkspaceId): Promise<Result<Workspace, string>> {
    const result = await this.invoke<Workspace>(WORKSPACE_CHANNELS.OPEN, { id });
    if (result.ok) {
      return { ok: true, data: normalizeWorkspacePaths(result.data) };
    }
    return result;
  }

  async update(request: UpdateWorkspaceRequest): Promise<Result<Workspace, string>> {
    // Daemon-backed mutation (`workspace.update`, PROTOCOL §5.1) through the
    // AppClient seam; the legacy `workspace:update` IPC path is gone. The
    // daemon returns the authoritative updated Workspace.
    const isCurrent = captureMutation(request.id, Object.keys(request));
    if (!isCurrent()) return authorityFailure();
    const result = await appClient.workspaces.update(request);
    if (!isCurrent()) return authorityFailure();
    if (result.success && result.workspace) {
      // Clear cache for this workspace after update
      this.clearCache(request.id);
      // Also clear list cache since this operation changes which/how workspaces are returned
      this.clearCache();
      return { ok: true, data: normalizeWorkspacePaths(result.workspace) };
    }
    return { ok: false, error: result.error || m.workspace_client_updateFailed_error() };
  }

  async delete(
    id: WorkspaceId,
    options?: { undoDelayMs?: number },
    operation?: WorkspaceDeletion,
  ): Promise<
    | Result<{ scheduled?: boolean; deleteAt?: string } | void, string>
    | { ok: false; error: string; obsolete: true }
  > {
    // Daemon-backed mutation (`workspace.delete`, PROTOCOL §5.1) through the
    // AppClient seam; the legacy `workspace:delete` IPC path is gone. With
    // `undoDelayMs > 0` the daemon registers the delete grace window and
    // returns `{ scheduled, deleteAt }` — surfaced on the Result data.
    const isCurrent = operation
      ? () => currentWorkspaceDeletion(operation, id)
      : captureMutation(id);
    if (!isCurrent()) return { ...authorityFailure(), obsolete: true };
    const result = await appClient.workspaces.delete(id, options);
    // A terminal event may precede this reply. Preserve its actual result only
    // for the original token/admission; it grants no further mutation authority.
    if (!isCurrent() && !(operation && terminalWorkspaceDeletion(operation, id)))
      return { ...authorityFailure(), obsolete: true };
    // Clear cache for this workspace after deletion
    if (result.success) {
      this.clearCache(id);
      // Also clear list cache since this operation changes which/how workspaces are returned
      this.clearCache();
      return result.scheduled && result.deleteAt
        ? { ok: true, data: { scheduled: true, deleteAt: result.deleteAt } }
        : { ok: true, data: undefined };
    }
    return { ok: false, error: result.error || m.workspace_client_deleteFailed_error() };
  }

  async cancelDelete(
    id: WorkspaceId,
    operation?: WorkspaceDeletion,
  ): Promise<
    Result<{ cancelled: boolean }, string> | { ok: false; error: string; obsolete: true }
  > {
    // `workspace.cancelDelete` (PROTOCOL §5.1, delete grace window).
    // `cancelled: false` is a race-safe non-error — the deletion already
    // committed, or was never scheduled.
    const isCurrent = operation
      ? () => currentWorkspaceDeletion(operation, id)
      : captureMutation(id);
    if (!isCurrent()) return { ...authorityFailure(), obsolete: true };
    const result = await appClient.workspaces.cancelDelete(id);
    if (!isCurrent()) return { ...authorityFailure(), obsolete: true };
    if (result.success) {
      this.clearCache(id);
      // Also clear list cache since cancelling changes which workspaces are returned
      this.clearCache();
      return { ok: true, data: { cancelled: result.cancelled === true } };
    }
    return { ok: false, error: result.error || m.workspace_client_cancelDeleteFailed_error() };
  }

  async archive(id: WorkspaceId): Promise<Result<void, string>> {
    // Daemon-backed mutation (`workspace.archive`, PROTOCOL §5.1) through the
    // AppClient seam; the legacy `workspace:archive` IPC path is gone.
    const isCurrent = captureMutation(id);
    if (!isCurrent()) return authorityFailure();
    const result = await appClient.workspaces.archive(id);
    if (!isCurrent()) return authorityFailure();
    // Clear cache for this workspace and list cache after archiving
    if (result.success) {
      this.clearCache(id);
      // Also clear list cache since archiving changes which workspaces are returned
      this.clearCache();
      return { ok: true, data: undefined };
    }
    return { ok: false, error: result.error || m.workspace_client_archiveFailed_error() };
  }

  async unarchive(id: WorkspaceId): Promise<Result<void, string>> {
    // Daemon-backed mutation (`workspace.unarchive`, PROTOCOL §5.1) — the
    // archive-undo path routes through the same seam as archive.
    const isCurrent = captureMutation(id);
    if (!isCurrent()) return authorityFailure();
    const result = await appClient.workspaces.unarchive(id);
    if (!isCurrent()) return authorityFailure();
    // Clear cache for this workspace and list cache after unarchiving
    if (result.success) {
      this.clearCache(id);
      // Also clear list cache since unarchiving changes which workspaces are returned
      this.clearCache();
      return { ok: true, data: undefined };
    }
    return { ok: false, error: result.error || m.workspace_client_unarchiveFailed_error() };
  }

  /**
   * Retire a workspace (`workspace.retire`, PROTOCOL §5.1 Retired workspaces):
   * the daemon deletes the folder and keeps every row. On success `data` is
   * the refreshed retired row when the daemon returned one; on failure
   * `errorCode` carries the daemon discriminator (e.g. `retire-unsupported`)
   * and `errorData` the whole `error.data` (`retire-refused` fields).
   */
  async retire(
    id: WorkspaceId,
  ): Promise<
    | { ok: true; data?: Workspace }
    | { ok: false; error: string; errorCode?: string; errorData?: Record<string, unknown> }
  > {
    const isCurrent = captureMutation(id);
    if (!isCurrent()) return authorityFailure();
    const result = await appClient.workspaces.retire(id);
    if (!isCurrent()) return authorityFailure();
    if (result.success) {
      this.clearCache(id);
      this.clearCache();
      return { ok: true, data: result.workspace };
    }
    return {
      ok: false,
      error: result.error || m.workspace_ops_purgeFailed_error(),
      ...(result.errorCode ? { errorCode: result.errorCode } : {}),
      ...(result.errorData ? { errorData: result.errorData } : {}),
    };
  }

  /**
   * Invoke an IPC call bypassing the client cache and deduplication.
   * Used for on-demand summary endpoints whose freshness is event-driven
   * (e.g., refreshed by 'workspace:tasks-changed') rather than TTL-based.
   */
  private async invokeFresh<T>(channel: string, data?: any): Promise<Result<T, string>> {
    try {
      if (typeof window !== 'undefined' && window.electronAPI) {
        const response = await invokeIpc(channel, data);
        return this.normalizeResponse<T>(response);
      }
      return { ok: false, error: 'IPC not available' };
    } catch (error) {
      logger.error(`[WorkspaceClient] IPC error for ${channel}:`, error);
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'IPC call failed',
      };
    }
  }

  /** Fetch the on-demand diff summary for a workspace (null when unavailable). */
  async getDiffSummary(
    workspaceId: WorkspaceId,
  ): Promise<Result<WorkspaceDiffSummary | null, string>> {
    return this.invokeFresh<WorkspaceDiffSummary | null>(WORKSPACE_CHANNELS.GET_DIFF_SUMMARY, {
      workspaceId,
    });
  }

  /** Fetch the on-demand git summary for a workspace (null when unavailable). */
  async getGitSummary(
    workspaceId: WorkspaceId,
  ): Promise<Result<WorkspaceGitSummary | null, string>> {
    return this.invokeFresh<WorkspaceGitSummary | null>(WORKSPACE_CHANNELS.GET_GIT_SUMMARY, {
      workspaceId,
    });
  }
}

export const workspaceClient = new WorkspaceClient();
