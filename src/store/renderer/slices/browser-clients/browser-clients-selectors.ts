/**
 * Browser Clients Selectors (renderer)
 */

import { getItem, getItems } from '@themislib/themis/utils/collections/collection-utils';
import {
  browserClientRouteTarget,
  type ClientIdentityFields,
  type LiveClient,
  type WorkspaceBrowserClient,
} from '$shared/types/browser-clients';
import type { BrowserTabHost } from '$lib/components/browser/browser-tab-host';
import {
  browserClientDisplayName,
  type BrowserClientSummary,
  type ResolvedBrowserClients,
} from '$lib/components/workspace/driving-indicator';
import { store } from '../../store';
import {
  createLiveClientCollection,
  emptyWorkspaceBrowserClientsState,
  initialState,
  type WorkspaceBrowserClientsState,
} from './browser-clients-types';

const EMPTY_LIVE_CLIENTS = createLiveClientCollection();
const drivingClientCache = new WeakMap<
  WorkspaceBrowserClientsState,
  { ownClientId: string; result: ResolvedBrowserClients }
>();

/** This connection's own `clientId` (null until the hello probe lands). */
export const selectOwnClientId = store.createSelector(
  (state): string | null => state?.browserClients?.ownClientId ?? null,
);

export const selectOwnClientIdConfirmed = store.createSelector(
  (state): boolean => state?.browserClients?.ownClientIdConfirmed === true,
);

/** Every connected logical client (`client.list` order). */
export const selectLiveClients = store.createSelector((state): LiveClient[] =>
  getItems(state.browserClients.liveClients),
);

export const selectLiveClientsLoaded = store.createSelector(
  (state, workspaceId?: string): boolean =>
    workspaceId
      ? (state?.browserClients?.byWorkspaceId[workspaceId]?.liveClientsLoaded ?? false)
      : (state?.browserClients?.liveClientsLoaded ?? false),
);

/** One connected client by id, or undefined when it is not (or no longer) listed. */
export const selectLiveClient = store.createSelector(
  (state, clientId: string): LiveClient | undefined =>
    getItem(state.browserClients.liveClients, clientId),
);

/** The workspace's effective browser client (null until the first read). */
export const selectWorkspaceBrowserClient = store.createSelector(
  (state, wsId: string): WorkspaceBrowserClient | null =>
    (state?.browserClients?.byWorkspaceId[wsId] ?? emptyWorkspaceBrowserClientsState).browserClient,
);

/** An event can confirm selection even while its resolution read is unavailable. */
export const selectWorkspaceBrowserSelectionKnown = store.createSelector(
  (state, wsId: string): boolean => {
    const workspace = state?.browserClients?.byWorkspaceId[wsId];
    return workspace?.pinnedClientId !== undefined || workspace?.browserClient != null;
  },
);

function clientDisplayName(client: ClientIdentityFields): string | undefined {
  for (const candidate of [client.prettyHostname, client.hostname, client.name]) {
    const trimmed = candidate?.trim();
    if (trimmed) return trimmed;
  }
  return undefined;
}

/**
 * Display name for the primary-client menu: the hello host triple when the
 * client sent one, else its hello `name`; the view model falls back to a
 * shortened id when both are absent.
 */
function liveClientSummary(client: LiveClient): BrowserClientSummary {
  const name = clientDisplayName(client);
  return { clientId: client.clientId, ...(name !== undefined ? { name } : {}), connected: true };
}

/**
 * Inputs for the workspace primary-client menu (REV-2): the connected
 * clients advertising `capabilities.browserExec`, this connection's own id,
 * and the daemon-resolved driving client. `driving` mirrors the daemon's
 * answer — the `resolved` client when one resolves, the pin marked offline
 * when it is set but unreachable (`source: "workspace"`, `resolved: null`),
 * the routed `target` marked offline when an unpinned workspace's desktop
 * session or claimed-tab host is gone (`target`, `resolved: null`), and
 * `null` when unpinned with nothing eligible or before the first read.
 */
export const selectWorkspaceDrivingClient = store.createSelector(
  (state, wsId: string): ResolvedBrowserClients => {
    const slice = state?.browserClients ?? initialState;
    const workspace = slice.byWorkspaceId[wsId];
    const cacheKey = workspace ?? emptyWorkspaceBrowserClientsState;
    const ownClientId = slice.ownClientId ?? '';
    const cached = drivingClientCache.get(cacheKey);
    if (cached && cached.ownClientId === ownClientId) return cached.result;

    const clients = workspace?.liveClients ?? EMPTY_LIVE_CLIENTS;
    const eligibleClients = getItems(clients)
      .filter((client) => client.capabilities.browserExec === true)
      .map(liveClientSummary);
    const browserClient = cacheKey.browserClient;
    const pinnedClientId =
      workspace?.pinnedClientId !== undefined
        ? workspace.pinnedClientId
        : browserClient?.source === 'workspace'
          ? browserClient.clientId
          : null;
    // A pin event can land before its follow-up read; an unpinned route is then stale.
    const target = pinnedClientId === null ? browserClientRouteTarget(browserClient) : undefined;
    let driving: BrowserClientSummary | null = null;
    if (browserClient?.resolved) {
      const live = getItem(clients, browserClient.resolved.clientId);
      if (live) {
        driving = liveClientSummary(live);
      } else {
        const name = clientDisplayName(browserClient.resolved);
        driving = {
          clientId: browserClient.resolved.clientId,
          ...(name !== undefined ? { name } : {}),
          connected: true,
        };
      }
    } else if (browserClient?.source === 'workspace') {
      const live = getItem(clients, browserClient.clientId);
      const name = (live ? clientDisplayName(live) : undefined) ?? clientDisplayName(browserClient);
      driving = {
        clientId: browserClient.clientId,
        ...(name !== undefined ? { name } : {}),
        connected: false,
      };
    } else if (target) {
      // Unpinned but routed (desktop session / claimed tabs) to a client that is gone.
      const live = getItem(clients, target.clientId);
      const name = (live ? clientDisplayName(live) : undefined) ?? clientDisplayName(target);
      driving = {
        clientId: target.clientId,
        ...(name !== undefined ? { name } : {}),
        connected: false,
      };
    }
    const result: ResolvedBrowserClients = {
      eligibleClients,
      ownClientId,
      routedVia: browserClient?.source === 'default' ? target?.via : undefined,
      driving,
      pinnedClientId,
    };
    drivingClientCache.set(cacheKey, { ownClientId, result });
    return result;
  },
);

/** This app is listed for the workspace but cannot host agent browser tabs. */
export const selectOwnClientLacksBrowserExec = store.createSelector(
  (state, wsId: string): boolean => {
    const slice = state?.browserClients ?? initialState;
    if (!slice.ownClientId || !slice.ownClientIdConfirmed) return false;
    const clients = slice.byWorkspaceId[wsId]?.liveClients ?? EMPTY_LIVE_CLIENTS;
    const own = getItem(clients, slice.ownClientId);
    return own !== undefined && own.capabilities.browserExec !== true;
  },
);

/**
 * The host of a browser tab mirrored here (REV-2 Model 3): its display name
 * and whether it is connected. Presence comes from `client.list`; until that
 * first read lands it is unknown, and the host is reported connected so the
 * mirror does not open in the offline state only to flip back a moment later.
 * An offline host has no live hello, so its name falls back to the id.
 */
export const selectBrowserTabHost = store.createSelector(
  (state, hostClientId: string, workspaceId?: string): BrowserTabHost => {
    const slice = state?.browserClients ?? initialState;
    const clients = workspaceId
      ? (slice.byWorkspaceId[workspaceId]?.liveClients ?? EMPTY_LIVE_CLIENTS)
      : slice.liveClients;
    const loaded = workspaceId
      ? slice.byWorkspaceId[workspaceId]?.liveClientsLoaded
      : slice.liveClientsLoaded;
    const live = getItem(clients, hostClientId);
    if (live) return { name: browserClientDisplayName(liveClientSummary(live)), connected: true };
    return {
      name: browserClientDisplayName({ clientId: hostClientId, connected: false }),
      connected: !loaded,
    };
  },
);

/**
 * `browser:tab-*` event counter the panel-layout registry saga reads around
 * its `browser.listTabs` reads to detect a listing that may predate an event.
 */
export const selectWorkspaceBrowserTabsRevision = store.createSelector(
  (state, wsId: string): number =>
    (state?.browserClients?.byWorkspaceId[wsId] ?? emptyWorkspaceBrowserClientsState).tabsRevision,
);

/** Demand is independent of warm workspace sessions and open tabs. */
export const selectBrowserClientConsumerWorkspaceIds = store.createSelector((state): string[] =>
  Object.entries(state.browserClients?.byWorkspaceId ?? {})
    .filter(([, entry]) => Object.keys(entry.consumers ?? {}).length > 0)
    .map(([id]) => id),
);
