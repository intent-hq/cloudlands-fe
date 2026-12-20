import { describe, expect, it, vi } from 'vitest';
import { getItems } from '@themislib/themis/utils/collections/collection-utils';

vi.mock('svelte', async (importOriginal) => ({
  ...(await importOriginal<typeof import('svelte')>()),
  getContext: () => undefined,
}));

import type { BrowserTab, LiveClient } from '$shared/types/browser-clients';
import { resolveDrivingClientSwitch } from '$lib/components/workspace/driving-indicator';
import type { StoreState } from '../../types';
import { removeWorkspaceEntity } from '../workspace/workspace-slice';
import {
  workspaceDeleted,
  workspaceUnmounted,
} from '../workspace-lifecycle/workspace-lifecycle-slice';
import {
  browserClientsConsumerMounted,
  browserClientsConsumerUnmounted,
  browserClientReadsReleased,
  browserClientsReducer,
  browserConnectionInvalidated,
  workspaceBrowserClientPinReceived,
  authenticatedClientsReceived,
  authenticatedClientsCleared,
  browserTabClosed,
  browserTabUpserted,
  initialState,
  liveClientsReceived,
  ownClientIdReceived,
  workspaceBrowserClientReceived,
} from './browser-clients-slice';
import {
  selectBrowserTabHost,
  selectLiveClient,
  selectLiveClients,
  selectLiveClientsLoaded,
  selectOwnClientId,
  selectWorkspaceBrowserClient,
  selectWorkspaceBrowserSelectionKnown,
  selectWorkspaceBrowserTabsRevision,
  selectWorkspaceDrivingClient,
} from './browser-clients-selectors';

/** PROTOCOL §5.17 `client.list` rows. */
const desk: LiveClient = {
  clientId: 'cli-desk',
  name: 'Intent Desktop',
  capabilities: { browserExec: true },
  hostname: 'dev-box',
  connections: 1,
  transports: ['uds'],
  connectedAt: '2026-09-07T00:00:00.000Z',
};
const laptop: LiveClient = {
  clientId: 'cli-laptop',
  name: 'Intent Desktop',
  capabilities: { browserExec: true },
  connections: 1,
  transports: ['ws'],
  connectedAt: '2026-09-07T00:00:02.000Z',
};

const tab = (tabId: string, extra: Partial<BrowserTab> = {}): BrowserTab => ({
  tabId,
  workspaceId: 'ws-1',
  hostClientId: 'cli-desk',
  url: `https://example.com/${tabId}`,
  visibility: 'visible',
  createdAt: '2026-09-07T00:00:00.000Z',
  updatedAt: '2026-09-07T00:00:00.000Z',
  ...extra,
});

const asState = (browserClients: typeof initialState): StoreState =>
  ({ browserClients }) as unknown as StoreState;

describe('browserClientsReducer', () => {
  it('records the own clientId and the client.list snapshot', () => {
    let state = browserClientsReducer(initialState, ownClientIdReceived('cli-desk'));
    state = browserClientsReducer(state, liveClientsReceived([desk, laptop]));

    expect(selectOwnClientId.select(asState(state))).toBe('cli-desk');
    expect(selectLiveClientsLoaded.select(asState(state))).toBe(true);
    expect(selectLiveClients.select(asState(state))).toEqual([desk, laptop]);
    expect(selectLiveClient.select(asState(state), 'cli-laptop')).toEqual(laptop);
  });

  it('replaces the live client list on every read so disconnected clients drop out', () => {
    let state = browserClientsReducer(initialState, liveClientsReceived([desk, laptop]));
    state = browserClientsReducer(state, liveClientsReceived([desk]));

    expect(selectLiveClients.select(asState(state))).toEqual([desk]);
    expect(selectLiveClient.select(asState(state), 'cli-laptop')).toBeUndefined();
  });

  describe('selectBrowserTabHost (a mirror tab host, REV-2 Model 3)', () => {
    it('reports a listed host connected under its hello hostname, falling back to its name', () => {
      const state = browserClientsReducer(initialState, liveClientsReceived([desk, laptop]));
      expect(selectBrowserTabHost.select(asState(state), 'cli-desk')).toEqual({
        name: 'dev-box',
        connected: true,
      });
      expect(selectBrowserTabHost.select(asState(state), 'cli-laptop')).toEqual({
        name: 'Intent Desktop',
        connected: true,
      });
    });

    it('reports an unlisted host offline once client.list has been read, named by its id', () => {
      const state = browserClientsReducer(initialState, liveClientsReceived([desk]));
      expect(selectBrowserTabHost.select(asState(state), 'cli-laptop')).toEqual({
        name: 'cli-laptop',
        connected: false,
      });
    });

    it('flips a host offline and back as client.list presence changes', () => {
      let state = browserClientsReducer(initialState, liveClientsReceived([desk, laptop]));
      expect(selectBrowserTabHost.select(asState(state), 'cli-laptop').connected).toBe(true);
      state = browserClientsReducer(state, liveClientsReceived([desk]));
      expect(selectBrowserTabHost.select(asState(state), 'cli-laptop').connected).toBe(false);
      state = browserClientsReducer(state, liveClientsReceived([desk, laptop]));
      expect(selectBrowserTabHost.select(asState(state), 'cli-laptop').connected).toBe(true);
    });

    it('does not report a host offline before the first client.list read', () => {
      expect(selectBrowserTabHost.select(asState(initialState), 'cli-laptop').connected).toBe(true);
    });
  });

  it('stores the per-workspace browser client verbatim, null until the first read', () => {
    expect(selectWorkspaceBrowserClient.select(asState(initialState), 'ws-1')).toBeNull();

    const pinned = {
      clientId: 'cli-desk',
      source: 'workspace' as const,
      resolved: { clientId: 'cli-desk' },
    };
    let state = browserClientsReducer(initialState, workspaceBrowserClientReceived('ws-1', pinned));
    expect(selectWorkspaceBrowserClient.select(asState(state), 'ws-1')).toEqual(pinned);
    expect(selectWorkspaceBrowserClient.select(asState(state), 'ws-2')).toBeNull();

    const cleared = { source: 'default' as const, resolved: null };
    state = browserClientsReducer(state, workspaceBrowserClientReceived('ws-1', cleared));
    expect(selectWorkspaceBrowserClient.select(asState(state), 'ws-1')).toEqual(cleared);
  });

  it('applies saved pin events without inventing resolution or disturbing other workspace state', () => {
    let state = browserClientsReducer(initialState, liveClientsReceived([desk], 'ws-1'));
    state = browserClientsReducer(state, browserTabClosed('ws-1', 'tab-closed'));
    state = browserClientsReducer(
      state,
      workspaceBrowserClientReceived('ws-2', {
        source: 'workspace',
        clientId: 'cli-laptop',
        resolved: null,
      }),
    );
    const other = state.byWorkspaceId['ws-2'];
    state = browserClientsReducer(state, workspaceBrowserClientPinReceived('ws-1', 'cli-desk'));
    expect(selectWorkspaceDrivingClient.select(asState(state), 'ws-1').pinnedClientId).toBe(
      'cli-desk',
    );
    expect(selectWorkspaceBrowserSelectionKnown.select(asState(state), 'ws-1')).toBe(true);
    expect(selectWorkspaceBrowserClient.select(asState(state), 'ws-1')).toBeNull();
    expect(selectWorkspaceBrowserTabsRevision.select(asState(state), 'ws-1')).toBe(1);
    expect(selectLiveClientsLoaded.select(asState(state), 'ws-1')).toBe(true);
    expect(state.byWorkspaceId['ws-2']).toBe(other);
    state = browserClientsReducer(state, workspaceBrowserClientPinReceived('ws-1', null));
    expect(selectWorkspaceDrivingClient.select(asState(state), 'ws-1').pinnedClientId).toBeNull();
    expect(selectWorkspaceBrowserSelectionKnown.select(asState(state), 'ws-1')).toBe(true);
    state = browserClientsReducer(state, browserConnectionInvalidated());
    expect(selectWorkspaceBrowserSelectionKnown.select(asState(state), 'ws-1')).toBe(false);
    expect(selectWorkspaceBrowserTabsRevision.select(asState(state), 'ws-1')).toBe(1);
  });

  it('derives the primary-client menu input from the live list and the workspace pin', () => {
    expect(selectWorkspaceDrivingClient.select(asState(initialState), 'ws-1')).toEqual({
      eligibleClients: [],
      ownClientId: '',
      driving: null,
      pinnedClientId: null,
    });

    const viewer: LiveClient = {
      clientId: 'cli-ios',
      name: 'Intent iOS',
      capabilities: {},
      connections: 1,
      transports: ['ws'],
      connectedAt: '2026-09-07T00:00:03.000Z',
    };
    let state = browserClientsReducer(initialState, ownClientIdReceived('cli-desk'));
    state = browserClientsReducer(state, liveClientsReceived([desk, laptop, viewer], 'ws-1'));
    state = browserClientsReducer(
      state,
      workspaceBrowserClientReceived('ws-1', {
        source: 'default',
        resolved: { clientId: 'cli-laptop', name: 'Intent Desktop' },
      }),
    );
    // Only browserExec clients are eligible; the host triple wins as the name.
    expect(selectWorkspaceDrivingClient.select(asState(state), 'ws-1')).toEqual({
      eligibleClients: [
        { clientId: 'cli-desk', name: 'dev-box', connected: true },
        { clientId: 'cli-laptop', name: 'Intent Desktop', connected: true },
      ],
      ownClientId: 'cli-desk',
      pinnedClientId: null,
      driving: { clientId: 'cli-laptop', name: 'Intent Desktop', connected: true },
    });

    // Pinned but offline: the pin is surfaced as a disconnected driver.
    state = browserClientsReducer(
      state,
      workspaceBrowserClientReceived('ws-1', {
        source: 'workspace',
        clientId: 'cli-travel',
        resolved: null,
      }),
    );
    expect(selectWorkspaceDrivingClient.select(asState(state), 'ws-1').driving).toEqual({
      clientId: 'cli-travel',
      connected: false,
    });

    // Unpinned with nothing eligible resolves to no driver.
    state = browserClientsReducer(
      state,
      workspaceBrowserClientReceived('ws-1', { source: 'default', resolved: null }),
    );
    expect(selectWorkspaceDrivingClient.select(asState(state), 'ws-1').driving).toBeNull();
  });

  it('drops an unpinned route once a pin event lands ahead of its re-read', () => {
    let state = browserClientsReducer(initialState, ownClientIdReceived('cli-desk'));
    state = browserClientsReducer(state, liveClientsReceived([desk], 'ws-1'));
    state = browserClientsReducer(
      state,
      workspaceBrowserClientReceived('ws-1', {
        source: 'default',
        resolved: null,
        target: { clientId: 'legacy-host', via: 'tabs' },
      }),
    );
    state = browserClientsReducer(state, workspaceBrowserClientPinReceived('ws-1', 'cli-desk'));
    const clients = selectWorkspaceDrivingClient.select(asState(state), 'ws-1');
    expect(clients.pinnedClientId).toBe('cli-desk');
    expect(clients.driving).toBeNull();
    expect(clients.routedVia).toBeUndefined();
  });

  it('reports an unpinned route to a disconnected tab host as an offline primary', () => {
    let state = browserClientsReducer(initialState, ownClientIdReceived('cli-desk'));
    state = browserClientsReducer(state, liveClientsReceived([desk, laptop], 'ws-1'));
    state = browserClientsReducer(
      state,
      workspaceBrowserClientReceived('ws-1', {
        source: 'default',
        resolved: null,
        target: { clientId: 'legacy-host', via: 'tabs' },
      }),
    );
    const clients = selectWorkspaceDrivingClient.select(asState(state), 'ws-1');
    expect(clients.driving).toEqual({ clientId: 'legacy-host', connected: false });
    expect(clients.pinnedClientId).toBeNull();
    expect(clients.routedVia).toBe('tabs');
    expect(resolveDrivingClientSwitch(clients)).toMatchObject({
      mode: 'offline',
      canSwitchHere: true,
    });

    // A live routed client keeps the resolved summary.
    state = browserClientsReducer(
      state,
      workspaceBrowserClientReceived('ws-1', {
        source: 'default',
        resolved: { clientId: 'cli-laptop', name: 'Intent Desktop' },
        target: { clientId: 'cli-laptop', via: 'desktop' },
      }),
    );
    expect(
      resolveDrivingClientSwitch(selectWorkspaceDrivingClient.select(asState(state), 'ws-1')),
    ).toMatchObject({ mode: 'elsewhere' });
  });

  it('names the primary client or offline recovery regardless of client count', () => {
    let state = browserClientsReducer(initialState, ownClientIdReceived('cli-desk'));
    state = browserClientsReducer(state, liveClientsReceived([desk, laptop], 'ws-1'));
    state = browserClientsReducer(
      state,
      workspaceBrowserClientReceived('ws-1', {
        source: 'default',
        resolved: { clientId: 'cli-laptop', name: 'Intent Desktop' },
      }),
    );
    const twoClients = selectWorkspaceDrivingClient.select(asState(state), 'ws-1');
    expect(resolveDrivingClientSwitch(twoClients)).toMatchObject({
      mode: 'elsewhere',
      hostName: 'Intent Desktop',
      canSwitchHere: true,
    });

    state = browserClientsReducer(state, liveClientsReceived([desk], 'ws-1'));
    state = browserClientsReducer(
      state,
      workspaceBrowserClientReceived('ws-1', {
        source: 'default',
        resolved: { clientId: 'cli-desk', name: 'Intent Desktop' },
      }),
    );
    const oneClient = selectWorkspaceDrivingClient.select(asState(state), 'ws-1');
    expect(resolveDrivingClientSwitch(oneClient)).toMatchObject({ mode: 'here' });

    state = browserClientsReducer(
      state,
      workspaceBrowserClientReceived('ws-1', {
        source: 'workspace',
        clientId: 'cli-travel',
        resolved: null,
      }),
    );
    const offlinePin = selectWorkspaceDrivingClient.select(asState(state), 'ws-1');
    expect(resolveDrivingClientSwitch(offlinePin)).toEqual({
      mode: 'offline',
      hostName: 'cli-travel',
      canSwitchHere: true,
    });
  });

  it('prefers friendly host identity on offline pins, offline targets, and unlisted resolved clients', () => {
    let state = browserClientsReducer(initialState, ownClientIdReceived('cli-desk'));
    state = browserClientsReducer(state, liveClientsReceived([desk], 'ws-1'));

    // Offline pin carrying persisted host triple: prettyHostname wins over hostname and name.
    state = browserClientsReducer(
      state,
      workspaceBrowserClientReceived('ws-1', {
        source: 'workspace',
        clientId: 'aaccc21a-ec23-43b2-8aeb-68d812f9faa9',
        name: 'Intent Desktop',
        hostname: 'studio.local',
        prettyHostname: "Clement's Mac Studio",
        deviceKind: 'desktop',
        resolved: null,
      }),
    );
    const offlinePinned = selectWorkspaceDrivingClient.select(asState(state), 'ws-1');
    expect(offlinePinned.driving).toEqual({
      clientId: 'aaccc21a-ec23-43b2-8aeb-68d812f9faa9',
      name: "Clement's Mac Studio",
      connected: false,
    });
    expect(resolveDrivingClientSwitch(offlinePinned)).toEqual({
      mode: 'offline',
      hostName: "Clement's Mac Studio",
      canSwitchHere: true,
    });

    // Offline routed target carrying hostname fallback when prettyHostname is blank.
    state = browserClientsReducer(
      state,
      workspaceBrowserClientReceived('ws-1', {
        source: 'default',
        resolved: null,
        target: {
          clientId: 'aaccc21a-ec23-43b2-8aeb-68d812f9faa9',
          via: 'tabs',
          name: 'Intent Desktop',
          hostname: 'studio.local',
          prettyHostname: '   ',
        },
      }),
    );
    const offlineTarget = selectWorkspaceDrivingClient.select(asState(state), 'ws-1');
    expect(offlineTarget.driving).toEqual({
      clientId: 'aaccc21a-ec23-43b2-8aeb-68d812f9faa9',
      name: 'studio.local',
      connected: false,
    });

    // Online resolved client missing from liveClients uses resolved.prettyHostname.
    state = browserClientsReducer(
      state,
      workspaceBrowserClientReceived('ws-1', {
        source: 'default',
        resolved: {
          clientId: 'cli-remote',
          name: 'Intent Desktop',
          hostname: 'remote.local',
          prettyHostname: 'Remote Studio',
        },
      }),
    );
    expect(selectWorkspaceDrivingClient.select(asState(state), 'ws-1').driving).toEqual({
      clientId: 'cli-remote',
      name: 'Remote Studio',
      connected: true,
    });

    // Connected client lacking browserExec (resolved: null) still takes live host name.
    const viewerWithHost: LiveClient = {
      clientId: 'cli-viewer',
      name: 'Intent Desktop',
      hostname: 'viewer.local',
      prettyHostname: 'Viewer Mac',
      capabilities: { browserExec: false },
      connections: 1,
      transports: ['wss'],
      connectedAt: '2026-09-07T00:00:05.000Z',
    };
    state = browserClientsReducer(state, liveClientsReceived([desk, viewerWithHost], 'ws-1'));
    state = browserClientsReducer(
      state,
      workspaceBrowserClientReceived('ws-1', {
        source: 'workspace',
        clientId: 'cli-viewer',
        resolved: null,
      }),
    );
    expect(selectWorkspaceDrivingClient.select(asState(state), 'ws-1').driving).toEqual({
      clientId: 'cli-viewer',
      name: 'Viewer Mac',
      connected: false,
    });

    // Live row with generic product name merges per-tier with backfilled resolved host triple.
    state = browserClientsReducer(state, liveClientsReceived([desk, laptop], 'ws-1'));
    state = browserClientsReducer(
      state,
      workspaceBrowserClientReceived('ws-1', {
        source: 'default',
        resolved: {
          clientId: 'cli-laptop',
          name: 'Intent Desktop',
          hostname: 'laptop.local',
          prettyHostname: 'Travel MacBook',
        },
      }),
    );
    expect(selectWorkspaceDrivingClient.select(asState(state), 'ws-1').driving).toEqual({
      clientId: 'cli-laptop',
      name: 'Travel MacBook',
      connected: true,
    });
  });

  it('advances the per-workspace tabsRevision on every browser:tab-* event', () => {
    expect(selectWorkspaceBrowserTabsRevision.select(asState(initialState), 'ws-1')).toBe(0);

    // Opened / updated rows and closed ids (even for a tab never seen here)
    // each advance the revision the registry saga compares its reads against.
    let state = browserClientsReducer(initialState, browserTabUpserted('ws-1', tab('tab-a')));
    expect(selectWorkspaceBrowserTabsRevision.select(asState(state), 'ws-1')).toBe(1);
    state = browserClientsReducer(state, browserTabUpserted('ws-1', tab('tab-a')));
    expect(selectWorkspaceBrowserTabsRevision.select(asState(state), 'ws-1')).toBe(2);
    state = browserClientsReducer(state, browserTabClosed('ws-1', 'tab-a'));
    state = browserClientsReducer(state, browserTabClosed('ws-1', 'tab-never-seen'));
    expect(selectWorkspaceBrowserTabsRevision.select(asState(state), 'ws-1')).toBe(4);

    // Other workspaces are untouched.
    expect(selectWorkspaceBrowserTabsRevision.select(asState(state), 'ws-2')).toBe(0);
    expect(state.byWorkspaceId['ws-1']?.browserClient).toBeNull();
  });

  it.each([
    ['workspaceUnmounted', workspaceUnmounted('ws-1')],
    ['workspaceDeleted', workspaceDeleted('ws-1', [])],
    ['removeWorkspaceEntity', removeWorkspaceEntity('ws-1')],
  ])('clears only the affected workspace on %s', (_name, lifecycleAction) => {
    let state = browserClientsReducer(initialState, browserTabUpserted('ws-1', tab('tab-a')));
    state = browserClientsReducer(
      state,
      workspaceBrowserClientReceived('ws-1', {
        clientId: 'cli-desk',
        source: 'workspace',
        resolved: { clientId: 'cli-desk' },
      }),
    );
    state = browserClientsReducer(
      state,
      browserTabUpserted('ws-2', tab('tab-z', { workspaceId: 'ws-2' })),
    );
    state = browserClientsReducer(state, lifecycleAction);

    expect(state.byWorkspaceId['ws-1']).toBeUndefined();
    expect(selectWorkspaceBrowserClient.select(asState(state), 'ws-1')).toBeNull();
    expect(selectWorkspaceBrowserTabsRevision.select(asState(state), 'ws-1')).toBe(0);
    expect(selectWorkspaceBrowserTabsRevision.select(asState(state), 'ws-2')).toBe(1);
  });
});

describe('authenticated Devices view lifetime', () => {
  it('replaces server rows and clears only the matching view context', () => {
    const admitted = browserClientsReducer(
      initialState,
      authenticatedClientsReceived('host-b-person-b', [desk]),
    );
    expect(selectLiveClients.select({ browserClients: admitted } as StoreState)).toEqual([desk]);
    expect(browserClientsReducer(admitted, authenticatedClientsCleared('old-host'))).toBe(admitted);
    const cleared = browserClientsReducer(admitted, authenticatedClientsCleared('host-b-person-b'));
    expect(selectLiveClients.select({ browserClients: cleared } as StoreState)).toEqual([]);
    expect(cleared.authenticatedContext).toBeNull();
    expect(cleared.liveClientsLoaded).toBe(false);
  });
  it('retains principal/client tuples while leaving raw browser-routing IDs unchanged', () => {
    const a = { ...desk, principalId: 'person-a', hostRole: 'owner' as const, connections: 2 };
    const b = { ...desk, principalId: 'person-b', hostRole: 'member' as const, name: 'B phone' };
    let state = browserClientsReducer(
      initialState,
      authenticatedClientsReceived('context', [a, b]),
    );
    const rows = () => getItems(state.authenticatedClients!);
    expect(rows()).toMatchObject([a, b]);
    expect(rows().map((row) => row.clientId)).toEqual(['cli-desk', 'cli-desk']);
    expect(selectLiveClient.select({ browserClients: state } as StoreState, 'cli-desk')).toEqual(b);
    state = browserClientsReducer(
      state,
      authenticatedClientsReceived('context', [a, { ...b, name: 'B tablet' }]),
    );
    expect(rows()).toMatchObject([a, { ...b, name: 'B tablet' }]);
    state = browserClientsReducer(state, authenticatedClientsReceived('context', [b]));
    expect(rows()).toMatchObject([b]);
    state = browserClientsReducer(
      state,
      authenticatedClientsReceived('context', [a, { ...a, connections: 3 }]),
    );
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({
      principalId: 'person-a',
      clientId: 'cli-desk',
      connections: 3,
    });
    state = browserClientsReducer(state, authenticatedClientsCleared('context'));
    expect(rows()).toEqual([]);
  });
  it('does not alias tuples whose fields contain delimiters', () => {
    const state = browserClientsReducer(
      initialState,
      authenticatedClientsReceived('context', [
        { ...desk, principalId: 'a:b', clientId: 'c' },
        { ...desk, principalId: 'a', clientId: 'b:c' },
      ]),
    );
    expect(getItems(state.authenticatedClients!)).toHaveLength(2);
  });
});

// Exact persisted targets remain offline; a matching suffix is not continuity.
describe('identity drift selectors', () => {
  it.each(['desktop', 'alice:desktop'])(
    'does not alias stale pin or tab host %s to a nested ID',
    (stale) => {
      const nested = { ...desk, clientId: `bob:${stale}` };
      let state = browserClientsReducer(initialState, liveClientsReceived([nested]));
      state = browserClientsReducer(state, liveClientsReceived([nested], 'ws-1'));
      state = browserClientsReducer(state, ownClientIdReceived(nested.clientId));
      state = browserClientsReducer(
        state,
        workspaceBrowserClientReceived('ws-1', {
          source: 'workspace',
          clientId: stale,
          resolved: null,
        }),
      );
      expect(selectWorkspaceDrivingClient.select(asState(state), 'ws-1').driving).toEqual({
        clientId: stale,
        connected: false,
      });
      expect(selectBrowserTabHost.select(asState(state), stale).connected).toBe(false);
      expect(selectLiveClient.select(asState(state), stale)).toBeUndefined();
      expect(selectBrowserTabHost.select(asState(state), nested.clientId).connected).toBe(true);
    },
  );
});

it('tracks browser consumers independently and invalidates released routing without losing identity', () => {
  let state = browserClientsReducer(initialState, ownClientIdReceived('desktop'));
  state = browserClientsReducer(state, browserClientsConsumerMounted('ws', 'panel'));
  state = browserClientsReducer(state, browserClientsConsumerMounted('ws', 'offscreen'));
  state = browserClientsReducer(state, liveClientsReceived([desk], 'ws'));
  state = browserClientsReducer(
    state,
    workspaceBrowserClientReceived('ws', { source: 'default', resolved: desk }),
  );
  state = browserClientsReducer(state, browserClientsConsumerUnmounted('ws', 'panel'));
  expect(state.byWorkspaceId.ws.consumers).toEqual({ offscreen: true });
  expect(browserClientsReducer(state, browserClientsConsumerUnmounted('ws', 'unknown'))).toBe(
    state,
  );
  state = browserClientsReducer(state, browserClientsConsumerUnmounted('ws', 'offscreen'));
  state = browserClientsReducer(state, browserClientReadsReleased('ws'));
  expect(state.byWorkspaceId.ws.liveClientsLoaded).toBe(false);
  expect(state.byWorkspaceId.ws.browserClient).toBeNull();
  expect(state.ownClientId).toBe('desktop');
  state = browserClientsReducer(state, workspaceUnmounted('ws'));
  expect(browserClientsReducer(state, browserClientsConsumerUnmounted('ws', 'panel'))).toBe(state);
  expect(browserClientsReducer(state, browserClientReadsReleased('ws'))).toBe(state);
});
