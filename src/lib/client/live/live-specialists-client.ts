/**
 * Live specialists domain backed by the intentd daemon (PROTOCOL §5.11).
 *
 * `specialist.list` returns the resolved user and bundled view. Optional
 * workspaceId selects routing context. Project definitions require the explicit
 * listCatalog includeProject option; ordinary list/subscriptions remain global. The defs are surfaced verbatim; splitting bundled vs
 * file-backed entries into their store slices happens in the seeder. Reads
 * fold transport failures to an empty list so the specialist picker falls
 * back to the hardcoded `SPECIALISTS` constant instead of breaking.
 *
 * The daemon watches the user/project specialist tiers and emits
 * `specialists:changed` (payload `{ workspaceId }`) when the resolved set
 * changes; `subscribe` listens for that event and refetches — mirroring
 * `live-skills-client.ts`. No FE-side filesystem watching.
 */
import type {
  AppClient,
  SpecialistDef,
  SpecialistCatalog,
  SpecialistsClient,
  SubscriptionHandler,
  Unsubscribe,
} from '../app-client';
import { createLogger } from '$lib/utils/client-logger';
import {
  backendRequest,
  backendSubscribe,
  backendUnsubscribe,
  onBackendNotification,
  onBackendReconnected,
  readBackendHello,
} from './backend-transport';

const logger = createLogger('LiveSpecialistsClient');

/**
 * Trailing debounce applied to `specialists:changed` bursts so one refetch
 * serves e.g. a multi-file save (the daemon already debounces per workspace,
 * but a user-tier change fans out one event per open workspace and
 * `specialist.list` is global — one refetch covers them all).
 */
const REFETCH_DEBOUNCE_MS = 100;

/** Rows per `specialist.list` page (the daemon's maximum). */
const SPECIALIST_PAGE_LIMIT = 500;

/** Safety stop for `nextToken` paging. */
const MAX_CATALOG_PAGES = 100;

/** One `specialist.list` page: the catalog plus its continuation token. */
type PagedSpecialistCatalog = SpecialistCatalog & { nextToken?: string | null };

function cloneCatalog(catalog: SpecialistCatalog): SpecialistCatalog {
  return {
    specialists: [...catalog.specialists],
    importDiagnostics: catalog.importDiagnostics ? [...catalog.importDiagnostics] : undefined,
  };
}

function notificationEventType(notification: { method: string; params?: unknown }): string {
  if (notification.method !== 'events.event' || !notification.params) return notification.method;
  const params = notification.params as { event?: unknown; type?: unknown };
  const event = params.event && typeof params.event === 'object' ? params.event : params;
  return typeof (event as { type?: unknown }).type === 'string'
    ? (event as { type: string }).type
    : notification.method;
}

function isTransientHelloError(error: unknown): boolean {
  return Boolean(
    error && typeof error === 'object' && (error as { code?: unknown }).code === 'UNAVAILABLE',
  );
}

export class LiveSpecialistsClient implements SpecialistsClient {
  private cachedGlobalCatalog: SpecialistCatalog | null = null;
  private inFlightGlobalCatalog: Promise<SpecialistCatalog> | null = null;
  private globalCatalogGeneration = 0;
  private lifecycleInstalled = false;

  private ensureLifecycle(): void {
    if (this.lifecycleInstalled) return;
    this.lifecycleInstalled = true;
    if (typeof onBackendNotification === 'function') {
      onBackendNotification((notification) => {
        const type = notificationEventType(notification);
        if (
          type === 'specialists:changed' ||
          type === 'skills:changed' ||
          type === 'settings:changed'
        ) {
          this.invalidateGlobalCatalog();
        }
      });
    }
    if (typeof onBackendReconnected === 'function') {
      onBackendReconnected(() => {
        this.invalidateGlobalCatalog();
      });
    }
  }

  invalidateGlobalCatalog(): void {
    this.globalCatalogGeneration += 1;
    this.cachedGlobalCatalog = null;
    this.inFlightGlobalCatalog = null;
  }

  async supportsProjectOnly(): Promise<boolean | undefined> {
    try {
      const hello = await readBackendHello<{
        server?: { capabilities?: { specialistProjectOnly?: unknown } };
      }>();
      if (!hello || typeof hello !== 'object') return false;
      return hello.server?.capabilities?.specialistProjectOnly === 1;
    } catch (error) {
      if (isTransientHelloError(error)) return undefined;
      return false;
    }
  }

  /**
   * Raw `specialist.list` fetch — throws on transport/daemon failure. The
   * public `list()` folds errors to an empty list (picker falls back to the
   * hardcoded `SPECIALISTS`); event-driven refetches use this directly so a
   * transient failure keeps the last known-good view instead of wiping the
   * store (#610).
   */
  async listCatalog(
    provider?: string,
    workspaceId?: string,
    options?: { includeProject?: boolean; projectOnly?: boolean },
  ): Promise<SpecialistCatalog> {
    const isUnscopedGlobal =
      !provider && !workspaceId && !options?.includeProject && !options?.projectOnly;
    if (isUnscopedGlobal) {
      this.ensureLifecycle();
      if (this.cachedGlobalCatalog) {
        return cloneCatalog(this.cachedGlobalCatalog);
      }
      if (this.inFlightGlobalCatalog) {
        return this.inFlightGlobalCatalog.then(cloneCatalog);
      }
    }
    const generation = this.globalCatalogGeneration;
    const read = this.fetchCatalog(provider, workspaceId, options);
    if (!isUnscopedGlobal) return read.then(({ catalog }) => catalog);
    const tracked = read.then(({ catalog, cacheable }) => {
      if (this.globalCatalogGeneration === generation && cacheable) {
        this.cachedGlobalCatalog = cloneCatalog(catalog);
      }
      return catalog;
    });
    this.inFlightGlobalCatalog = tracked;
    const clear = () => {
      if (this.inFlightGlobalCatalog === tracked) this.inFlightGlobalCatalog = null;
    };
    tracked.then(clear, clear);
    return tracked.then(cloneCatalog);
  }

  private async fetchCatalog(
    provider?: string,
    workspaceId?: string,
    options?: { includeProject?: boolean; projectOnly?: boolean },
  ): Promise<{ catalog: SpecialistCatalog; cacheable: boolean }> {
    // Preview context belongs to this request; global subscriptions keep
    // using the daemon's default context rather than the last picker choice.
    const scope = {
      ...(provider ? { provider } : {}),
      ...(workspaceId ? { workspaceId } : {}),
      ...(options?.projectOnly
        ? { projectOnly: true }
        : options?.includeProject
          ? { includeProject: true }
          : {}),
    };
    // Daemons with `boundedReads` page the catalog (PROTOCOL §5.11 "Catalog
    // list pages"); follow `nextToken` to assemble all of it. Older daemons
    // ignore `limit` and send no token, so the first reply is the whole catalog.
    const specialists: SpecialistDef[] = [];
    const seen = new Set<string>();
    let importDiagnostics: SpecialistCatalog['importDiagnostics'];
    let nextToken: string | undefined;
    let wellFormed = true;
    for (let page = 0; page < MAX_CATALOG_PAGES; page++) {
      const result = await backendRequest<PagedSpecialistCatalog>('specialist.list', {
        ...scope,
        limit: SPECIALIST_PAGE_LIMIT,
        ...(nextToken ? { nextToken } : {}),
      });
      if (!Array.isArray(result?.specialists)) {
        wellFormed = false;
      }
      // Offset tokens can repeat a row when the catalog changes mid-drain;
      // keep the first copy so keyed lists never see duplicate ids.
      for (const def of Array.isArray(result?.specialists) ? result.specialists : []) {
        if (seen.has(def.id)) continue;
        seen.add(def.id);
        specialists.push(def);
      }
      if (page === 0) importDiagnostics = result?.importDiagnostics;
      nextToken = typeof result?.nextToken === 'string' ? result.nextToken : undefined;
      if (!nextToken) break;
    }
    if (nextToken) logger.warn('specialist.list paging stopped at the page limit');
    const hydrated = await Promise.all(
      specialists.map((def) =>
        def.behaviorPromptOmitted ? this.hydrateOmittedPrompt(def, provider, workspaceId) : def,
      ),
    );
    const cacheable =
      wellFormed && !nextToken && !hydrated.some((def) => Boolean(def.behaviorPromptOmitted));
    return { catalog: { specialists: hydrated, importDiagnostics }, cacheable };
  }

  /**
   * A specialist whose prompt alone exceeds a page arrives with
   * `behaviorPromptOmitted` and no body. Read the full definition with
   * `specialist.get`; when that fails, or returns a different tier or another
   * cut body, keep the marker so the store refuses to save over the real prompt.
   */
  private async hydrateOmittedPrompt(
    def: SpecialistDef,
    provider?: string,
    workspaceId?: string,
  ): Promise<SpecialistDef> {
    try {
      const result = await backendRequest<{ specialist?: SpecialistDef }>('specialist.get', {
        id: def.id,
        ...(provider ? { provider } : {}),
        ...(workspaceId ? { workspaceId } : {}),
      });
      const full = result?.specialist;
      if (
        full &&
        full.id === def.id &&
        full.source === def.source &&
        !full.behaviorPromptOmitted &&
        typeof full.behaviorPrompt === 'string'
      ) {
        return {
          ...def,
          ...full,
          behaviorPromptOmitted: undefined,
          behaviorPromptBytes: undefined,
        };
      }
    } catch (error) {
      logger.warn(`specialist.get for omitted prompt of ${def.id} failed`, error);
    }
    return def;
  }

  async list(provider?: string, workspaceId?: string): Promise<SpecialistDef[]> {
    try {
      return (await this.listCatalog(provider, workspaceId)).specialists;
    } catch {
      return [];
    }
  }

  subscribe(handler: SubscriptionHandler<SpecialistDef[]>): Unsubscribe {
    return this.subscribeCatalogSnapshot(
      (catalog) => handler(catalog.specialists),
      () => handler([]),
    );
  }

  subscribeCatalog(handler: SubscriptionHandler<SpecialistCatalog>): Unsubscribe {
    return this.subscribeCatalogSnapshot(handler);
  }

  private subscribeCatalogSnapshot(
    handler: SubscriptionHandler<SpecialistCatalog>,
    onInitialFailure?: () => void,
  ): Unsubscribe {
    // Subscribe to `specialists:changed` — emitted when the daemon detects a
    // create/modify/delete under a specialist tier it watches. The payload
    // carries `{ workspaceId }`, but `specialist.list` is global, so events
    // are debounced into a single refetch and the workspaceId is not needed.
    let disposed = false;
    let subscriptionId: string | undefined;
    let debounceTimer: ReturnType<typeof setTimeout> | undefined;

    // Initial snapshot: emit the current resolved view.
    void this.listCatalog()
      .then((catalog) => {
        if (!disposed) handler(catalog);
      })
      .catch(() => {
        if (!disposed) onInitialFailure?.();
      });

    // Event/reconnect refetch: non-folding — on failure, log and skip the
    // emit so the store keeps its last known-good view (#610), matching
    // the specialists saga's authoritative refetch.
    const refetch = () => {
      this.listCatalog()
        .then((specialists) => {
          if (!disposed) handler(specialists);
        })
        .catch((error) => {
          logger.error('Failed to refetch specialist list; keeping last known-good view', error);
        });
    };

    // Register daemon subscription. Guard the late-resolving case: if the
    // subscriber disposed while registration was in flight, release the id
    // instead of leaking the daemon-side subscription.
    const doSubscribe = () =>
      backendSubscribe<{ subscriptionId?: string }>({
        eventTypes: ['specialists:changed', 'skills:changed'],
      })
        .then((result) => {
          subscriptionId = result?.subscriptionId;
          if (disposed && subscriptionId) void backendUnsubscribe(subscriptionId);
        })
        .catch(() => {
          // Without a daemon subscription we stay with the one-shot snapshot.
        });

    doSubscribe();

    // Listen for specialists:changed events and refetch the resolved view,
    // coalescing bursts into one `specialist.list` call.
    const removeNotificationListener = onBackendNotification((n) => {
      if ((n.method === 'specialists:changed' || n.method === 'skills:changed') && !disposed) {
        this.invalidateGlobalCatalog();
        if (debounceTimer !== undefined) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
          debounceTimer = undefined;
          refetch();
        }, REFETCH_DEBOUNCE_MS);
      }
    });

    // On reconnect the daemon dropped its subscription registry (RESUB-1);
    // the notification handler is still wired, so re-issue the subscribe and
    // refetch the resolved view once to converge on anything missed during
    // the outage (#609). Mirrors `live-git-client.ts`.
    const offReconnect = onBackendReconnected(() => {
      if (disposed) return;
      this.invalidateGlobalCatalog();
      subscriptionId = undefined;
      void doSubscribe();
      // Cancel any pending debounced refetch so the reconnect refetch is the
      // single one — otherwise a pre-outage burst's timer would fire later
      // and issue a redundant second `specialist.list`.
      if (debounceTimer !== undefined) {
        clearTimeout(debounceTimer);
        debounceTimer = undefined;
      }
      refetch();
    });

    return () => {
      disposed = true;
      this.invalidateGlobalCatalog();
      if (debounceTimer !== undefined) {
        clearTimeout(debounceTimer);
        debounceTimer = undefined;
      }
      removeNotificationListener();
      offReconnect();
      if (subscriptionId) void backendUnsubscribe(subscriptionId);
    };
  }

  async create(
    id: string,
    spec: SpecialistDef,
    scope?: 'project' | 'user',
    workspacePath?: string,
    workspaceId?: string,
  ): Promise<SpecialistDef> {
    const params: {
      id: string;
      spec: SpecialistDef;
      scope?: string;
      workspacePath?: string;
      workspaceId?: string;
    } = {
      id,
      spec,
    };
    if (scope) params.scope = scope;
    if (workspacePath) params.workspacePath = workspacePath;
    if (scope === 'project' && workspaceId) params.workspaceId = workspaceId;

    const result = await backendRequest<{ specialist: SpecialistDef }>('specialist.create', params);
    if (scope !== 'project') this.invalidateGlobalCatalog();
    return result.specialist;
  }

  async edit(
    id: string,
    spec: SpecialistDef,
    scope: 'project' | 'user',
    workspacePath?: string,
    workspaceId?: string,
  ): Promise<SpecialistDef> {
    const params: {
      id: string;
      spec: SpecialistDef;
      scope: string;
      workspacePath?: string;
      workspaceId?: string;
    } = {
      id,
      spec,
      scope,
    };
    if (workspacePath) params.workspacePath = workspacePath;
    if (scope === 'project' && workspaceId) params.workspaceId = workspaceId;

    const result = await backendRequest<{ specialist: SpecialistDef }>('specialist.edit', params);
    if (scope !== 'project') this.invalidateGlobalCatalog();
    return result.specialist;
  }

  async delete(
    id: string,
    scope: 'project' | 'user',
    workspacePath?: string,
    workspaceId?: string,
  ): Promise<{ success: true }> {
    const params: { id: string; scope: string; workspacePath?: string; workspaceId?: string } = {
      id,
      scope,
    };
    if (workspacePath) params.workspacePath = workspacePath;
    if (scope === 'project' && workspaceId) params.workspaceId = workspaceId;

    const result = await backendRequest<{ success: true }>('specialist.delete', params);
    if (scope !== 'project') this.invalidateGlobalCatalog();
    return result;
  }
}

// Tied to AppClient["specialists"] so the seam composition catches drift in CI.
const _interfaceCheck: AppClient['specialists'] | undefined = undefined as
  LiveSpecialistsClient | undefined;
void _interfaceCheck;
