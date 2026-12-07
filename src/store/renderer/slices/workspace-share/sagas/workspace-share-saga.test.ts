import {
  selectPrincipalActionContext,
  selectPrincipalConnectionContext,
} from '../../principal/principal-selectors';
import type { HostExecutionContext } from '$shared/types/host-execution';
import { HOST_EXECUTION_FIXTURE } from '../../../../../test/fixtures/host-execution-state';
import {
  withHostPrincipal,
  withLegacyPrincipal,
} from '../../../../../test/fixtures/principal-state';
/**
 * Saga → wire contract for the owner-side Share dialog. FAKE transport only:
 * `backendRequest` is mocked, so each test asserts the exact JSON-RPC method
 * + params (PROTOCOL §5.1 membership) and feeds a contract-shaped reply back.
 *
 * The regressions from the fe#2440 review ride here too: the invite secret
 * never reaches an action, the store, or a console sink (marker-based: the
 * mocked daemon returns `SECRET_MARKER` inside every invite url — on the
 * create reply AND on each open `invite.list` row — and every sink is scanned
 * for it; the links are only ever readable from `invite-link-vault` by invite
 * id); a daemon error message never reaches a sink either (only bounded codes
 * are logged); owner-only RPCs are never issued from a collaborator
 * connection; a `-32003` withholds the dialog; a delayed create reply cannot
 * cross dialog sessions.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runSaga, stdChannel } from 'redux-saga';

vi.unmock('$lib/electron-bridge');

const mocks = vi.hoisted(() => ({ request: vi.fn(), reconnected: new Set<() => void>() }));
vi.mock('$lib/client/live/backend-transport', async () =>
  (await import('../../../../../test/mocks/backend-transport-fake')).createBackendTransportFake({
    backendRequest: mocks.request,
    onBackendReconnected: (handler: () => void) => {
      mocks.reconnected.add(handler);
      return () => mocks.reconnected.delete(handler);
    },
    onBackendNotification: () => () => {},
  }),
);

import { createCollection, getItems } from '@themislib/themis/utils/collections/collection-utils';
import { clearInviteLinks, readInviteLink } from '$features/workspace-sharing/invite-link-vault';
import type {
  HostPrincipal,
  WorkspaceInviteRow,
  WorkspaceMember,
} from '$features/workspace-sharing/types';
import type { Workspace, WorkspaceRole } from '$shared/types';
import type { StoreState } from '../../../types';
import { store } from '../../../store';
import { initialState as connectionsInitialState } from '../../connections/connections-slice';
import {
  guestSessionsListReceived,
  guestSessionsReducer,
  initialState as guestSessionsInitialState,
} from '../../guest-sessions/guest-sessions-slice';
import {
  sharePeopleInvitesRequested,
  sharePrerequisitesRequested,
  shareEnableRequested,
  shareIntegrationAuthRequested,
  closeShareDialog,
  getRosterState,
  initialState,
  openShareDialog,
  shareDataLoaded,
  shareDataRequested,
  shareInviteCreated,
  shareInviteCreateRequested,
  shareInviteRevokeRequested,
  shareMemberAddRequested,
  shareMemberRemoveRequested,
  shareMemberRoleRequested,
  shareMembershipChanged,
  sharePrincipalsLoaded,
  shareRosterLoaded,
  shareRosterMemberRemoveRequested,
  shareRosterRequested,
  workspaceShareReducer,
  type WorkspaceShareState,
} from '../workspace-share-slice';
import {
  selectWorkspacePeopleInvites,
  selectShareInvitablePrincipals,
} from '../workspace-share-selectors';
import { __resetSettingsReadCacheForTests } from '$lib/client/live/live-settings-client';
import { initializeIdentity } from '../../identity/identity-slice';
import { workspaceShareSaga } from './workspace-share-saga';
import { checkGitHubAuthStatus } from '../../github-auth/github-auth-slice';
import { checkGitLabAuthStatus } from '../../gitlab-auth/gitlab-auth-slice';

/** Rides inside every mocked invite url (the capability); must never reach a sink. */
const SECRET_MARKER = 'tok-SECRET-MARKER-9f3a';
const INVITE_URL = `intent://invite?v=1&h=example.test&p=5181&f=fp&t=${SECRET_MARKER}-inv-2`;
const LISTED_URL = `intent://invite?v=1&h=example.test&p=5181&f=fp&t=${SECRET_MARKER}-inv-1`;
/** Rides only a mocked daemon error message; must never reach a sink. */
const LEAK_MARKER = 'daemon-message-LEAK-MARKER-9f3a';

const owner: WorkspaceMember = {
  principalId: 'p-alice',
  login: 'alice',
  displayName: 'Alice',
  avatarUrl: null,
  role: 'owner',
  addedAt: '2026-09-01T00:00:00Z',
};

/** One `principal.list` row: a guest authed on this host, not yet a member. */
const guest: HostPrincipal = {
  principalId: 'p-erin',
  login: 'erin',
  displayName: 'Erin',
  avatarUrl: null,
  githubUserId: 5,
};

/** The same guest as `workspace.members.list` rows it once added. */
const guestAsMember: WorkspaceMember = {
  principalId: 'p-erin',
  login: 'erin',
  displayName: 'Erin',
  avatarUrl: null,
  role: 'collaborator',
  addedAt: '2026-09-20T00:00:00Z',
};

/** One open row as the daemon lists it — `url` included. */
const invite: WorkspaceInviteRow = {
  id: 'inv-1',
  workspaceId: 'ws-1',
  createdByPrincipalId: 'p-alice',
  pinLogin: 'carol',
  pinGithubUserId: 3,
  url: LISTED_URL,
  createdAt: '2026-09-14T00:00:00Z',
  expiresAt: '2026-09-21T00:00:00Z',
};

const settle = async () => {
  for (let i = 0; i < 24; i++) await Promise.resolve();
};

/**
 * Minimal root state: the share slice, the workspace entity carrying `myRole`,
 * and a settled owner window (guest list received, no host joined) so the
 * owner gate follows `myRole` alone.
 */
function rootState(share: WorkspaceShareState, roles: Record<string, WorkspaceRole | undefined>) {
  const workspaces = Object.entries(roles).map(
    ([id, myRole]) => ({ id, title: id, myRole }) as unknown as Workspace,
  );
  return withLegacyPrincipal({
    workspaceShare: share,
    tabState: { openTabs: {} },
    githubAuth: { isAuthenticated: false },
    gitlabAuth: { host: 'forge.example', statusReady: false, isConfigured: false },
    workspace: { workspaces: createCollection('id', workspaces) },
    connections: connectionsInitialState,
    guestSessions: guestSessionsReducer(
      guestSessionsInitialState,
      guestSessionsListReceived({ sessions: [], openIds: [], connectedIds: [] }),
    ),
  } as unknown as StoreState);
}

function harness(
  seed: WorkspaceShareState = initialState,
  roles: Record<string, WorkspaceRole | undefined> = { 'ws-1': 'owner', 'ws-2': 'owner' },
  project: (state: StoreState) => StoreState = (state) => state,
) {
  const channel = stdChannel();
  let state = seed;
  const subscribers = new Set<() => void>();
  const getState = () => project(rootState(state, roles));
  const dispatched: unknown[] = [];
  /** What the opt-in Redux action logger (`logReduxActions`) would print per dispatch. */
  const logged: { action: unknown; prevState: unknown; nextState: unknown }[] = [];
  const dispatch = vi.fn((action) => {
    dispatched.push(action);
    const prevState = state;
    state = workspaceShareReducer(state, action);
    logged.push({ action, prevState, nextState: state });
    for (const subscriber of subscribers) subscriber();
    channel.put(action);
  });
  const task = runSaga(
    {
      channel,
      dispatch,
      getState,
      context: {
        reportRuntimeError: ({ error }: { error: unknown }) => {
          throw error;
        },
        reduxStore: {
          getState,
          subscribe: (subscriber: () => void) => {
            subscribers.add(subscriber);
            return () => subscribers.delete(subscriber);
          },
        },
      },
    },
    workspaceShareSaga,
  );
  return {
    channel,
    dispatch,
    dispatched,
    logged,
    task,
    state: () => state,
    root: getState,
    /** What the dialog host renders in the existing-guest dropdown. */
    invitable: () =>
      selectShareInvitablePrincipals.select(rootState(state, roles) as unknown as StoreState),
  };
}

function opened(workspaceId = 'ws-1'): WorkspaceShareState {
  return workspaceShareReducer(
    initialState,
    openShareDialog({ workspaceId, workspaceTitle: 'My Space' }),
  );
}

/** The dialog open on `ws-1` with its first read landed: `members` + the host guest. */
function loaded(members: WorkspaceMember[] = [owner]): WorkspaceShareState {
  const state = opened();
  const target = { workspaceId: 'ws-1', session: state.session };
  return [
    shareDataLoaded({
      target,
      generation: state.mutationGeneration,
      members,
      invites: [],
      guestCount: null,
      guestLimit: null,
    }),
    sharePrincipalsLoaded({ target, principals: [guest] }),
  ].reduce(workspaceShareReducer, state);
}

function forbidden(): Error {
  return Object.assign(new Error('forbidden: capability denied'), { rpcCode: -32003 });
}

/** Reply per method so a read after a mutation gets list-shaped payloads. */
function replyByMethod(overrides: Record<string, unknown> = {}) {
  mocks.request.mockImplementation(async (method: string, params?: { path?: string }) => {
    if (method in overrides) {
      const reply = overrides[method];
      if (reply instanceof Error) throw reply;
      if (typeof reply === 'function') return reply(params);
      return reply;
    }
    if (method === 'settings.get') return settingReply(params!.path!, true);
    if (method === 'workspace.members.list') return { members: [owner] };
    if (method === 'workspace.invite.list') return { invites: [invite] };
    if (method === 'principal.list') return { principals: [guest] };
    return {};
  });
}

function settingReply(path: string, value: unknown) {
  return {
    value,
    definition: { path, type: 'boolean', defaultValue: false, label: path },
    origin: 'file',
    revision: 1,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function calls(method: string) {
  return mocks.request.mock.calls.filter(([m]) => m === method);
}

const createReply = (id = 'inv-2') => ({
  invite: { ...invite, id, pinLogin: 'dave', pinGithubUserId: 4, url: INVITE_URL },
  secret: SECRET_MARKER,
  url: INVITE_URL,
  hosts: ['example.test'],
  port: 5181,
  fingerprint: 'fp',
  version: 1,
});

describe('workspaceShareSaga', () => {
  const consoleSpies = { warn: vi.spyOn(console, 'warn'), error: vi.spyOn(console, 'error') };
  beforeEach(() => {
    clearInviteLinks();
    __resetSettingsReadCacheForTests();
    consoleSpies.warn.mockImplementation(() => {});
    consoleSpies.error.mockImplementation(() => {});
  });
  afterEach(() => {
    mocks.request.mockReset();
    consoleSpies.warn.mockClear();
    consoleSpies.error.mockClear();
  });

  it('a capable member can pin GitLab without host-admin or repository-auth rights (#6392)', async () => {
    replyByMethod({ 'workspace.invite.create': createReply() });
    const h = harness(opened(), { 'ws-1': 'collaborator' }, (root) => {
      const state = withHostPrincipal(root, 'member');
      state.userPreferences = { ...state.userPreferences };
      state.workspace = {
        ...state.workspace,
        hasLoaded: true,
        loadedBackendId: state.connections.windowBackendId,
        workspaces: createCollection(
          'id',
          getItems(state.workspace.workspaces).map((ws) => ({ ...ws, canManage: true })),
        ),
        capabilityContext: selectPrincipalActionContext.select(state),
      };
      return state;
    });
    try {
      h.dispatch(
        shareInviteCreateRequested({
          pinLogin: 'sam',
          pin: { provider: 'gitlab', host: 'Other.Example:8443' },
        }),
      );
      await settle();
      expect(mocks.request).toHaveBeenCalledWith('workspace.invite.create', {
        workspaceId: 'ws-1',
        pinLogin: 'sam',
        pinProvider: 'gitlab',
        pinHost: 'other.example:8443',
      });
      expect(calls('sourceControl.authStatus')).toEqual([]);
      expect(calls('github.authStatus')).toEqual([]);
    } finally {
      h.task.cancel();
      await h.task.toPromise();
    }
  });

  /** A workspace manager on someone else's host, with or without the §5.49 projection. */
  function managerProject(role: 'member' | 'guest', execution: HostExecutionContext | null) {
    return (root: StoreState) => {
      const state = withHostPrincipal(root, role);
      state.workspace = {
        ...state.workspace,
        hasLoaded: true,
        loadedBackendId: state.connections.windowBackendId,
        workspaces: createCollection(
          'id',
          getItems(state.workspace.workspaces).map((ws) => ({ ...ws, canManage: true })),
        ),
        capabilityContext: selectPrincipalActionContext.select(state),
      };
      const connection = selectPrincipalConnectionContext.select(state);
      return {
        ...state,
        hostExecution: { ...(state.hostExecution ?? {}), connection, context: execution },
      } as StoreState;
    };
  }

  // A member reads the owner's repository connections from the host
  // execution projection (PROTOCOL §5.49), GitLab included.
  it.each([
    [[], { github: false, gitlab: false }],
    [
      [{ provider: 'gitlab' as const, host: 'gitlab.com', configured: true }],
      { github: false, gitlab: true },
    ],
    [
      [{ provider: 'github' as const, host: 'github.com', configured: true }],
      { github: true, gitlab: false },
    ],
  ])(
    "reads a member's owner forge status from the execution projection (%j)",
    async (connections, auth) => {
      const h = harness(
        opened(),
        { 'ws-1': 'collaborator' },
        managerProject('member', { ...HOST_EXECUTION_FIXTURE, repositoryConnections: connections }),
      );
      h.dispatch(shareIntegrationAuthRequested('ws-1'));
      await settle();
      expect(h.state().integrationAuth).toEqual(auth);
      h.task.cancel();
    },
  );

  it('marks the owner forge status unknown for a manager without the execution projection', async () => {
    const h = harness(opened(), { 'ws-1': 'collaborator' }, managerProject('guest', null));
    h.dispatch(shareIntegrationAuthRequested('ws-1'));
    await settle();
    expect(h.state().integrationAuth).toMatchObject({ known: false });
    h.task.cancel();
  });

  it('latches "owner has no forge" when an invite is refused with github-identity-required', async () => {
    replyByMethod({
      'workspace.invite.create': Object.assign(new Error('x'), {
        data: { code: 'github-identity-required' },
      }),
    });
    const h = harness(opened(), { 'ws-1': 'collaborator' }, managerProject('guest', null));
    expect(h.state().ownerForgeMissing).toBe(false);
    h.dispatch(shareInviteCreateRequested({ pinLogin: '' }));
    await settle();
    expect(h.state().ownerForgeMissing).toBe(true);
    h.task.cancel();
  });

  it('uses admission-owned status without warming either provider from Share', async () => {
    const h = harness(opened());
    h.dispatch(shareIntegrationAuthRequested('ws-1', 'forge.example'));
    await settle();
    expect(calls('github.authStatus')).toEqual([]);
    expect(calls('sourceControl.authStatus')).toEqual([]);
    expect(h.state().integrationAuth).toEqual({ github: false, gitlab: false });
    h.task.cancel();
    await h.task.toPromise();
  });

  it('does not treat a requested host string as a canonical GitLab status', async () => {
    const h = harness(opened());
    h.dispatch(shareIntegrationAuthRequested('ws-1', 'untrusted.example'));
    await settle();
    expect(h.state().integrationAuth.gitlab).toBe(false);
    expect(mocks.request).not.toHaveBeenCalled();
    h.task.cancel();
    await h.task.toPromise();
  });

  it('reads the roster and open invites for the target when the dialog opens', async () => {
    replyByMethod();
    const h = harness();

    h.dispatch(openShareDialog({ workspaceId: 'ws-1', workspaceTitle: 'My Space' }));
    await settle();

    expect(mocks.request).toHaveBeenCalledWith('workspace.members.list', { workspaceId: 'ws-1' });
    expect(mocks.request).toHaveBeenCalledWith('workspace.invite.list', { workspaceId: 'ws-1' });
    expect(mocks.request).toHaveBeenCalledWith('principal.list', {});
    expect(mocks.request).toHaveBeenCalledTimes(5);
    expect(calls('settings.get')).toEqual([
      ['settings.get', { path: 'server.wsApi.enabled' }],
      ['settings.get', { path: 'server.tunnel.enabled' }],
    ]);
    // The pin's default forge follows `identity.provider`: the identity slice is asked to read it.
    expect(h.dispatched).toContainEqual(initializeIdentity());
    expect(h.state().loadStatus).toBe('loaded');
    expect(getItems(h.state().members)).toEqual([owner]);
    expect(getItems(h.state().principals)).toEqual([guest]);
    // The row lands secret-free; its link is only readable from the vault.
    const { url, ...storedInvite } = invite;
    expect(getItems(h.state().invites)).toEqual([storedInvite]);
    expect(readInviteLink(invite.id)).toBe(url);
    h.task.cancel();
  });

  // Direct member add: a daemon that cannot list its guests (anything but a
  // -32003) still serves the roster and invites; the existing-guest rows
  // keep their previous value instead of failing the dialog.
  it('keeps the dialog loaded when only principal.list fails, and withholds on its -32003', async () => {
    replyByMethod({ 'principal.list': new Error('method not found') });
    const h = harness();

    h.dispatch(openShareDialog({ workspaceId: 'ws-1', workspaceTitle: 'My Space' }));
    await settle();

    expect(h.state()).toMatchObject({ loadStatus: 'loaded', withheld: false, loadError: null });
    expect(getItems(h.state().members)).toEqual([owner]);
    expect(getItems(h.state().principals)).toEqual([]);
    h.task.cancel();

    replyByMethod({ 'principal.list': forbidden() });
    const refused = harness();
    refused.dispatch(openShareDialog({ workspaceId: 'ws-2', workspaceTitle: 'Other' }));
    await settle();

    expect(refused.state()).toMatchObject({ withheld: true, loadStatus: 'loaded' });
    expect(getItems(refused.state().members)).toEqual([]);
    refused.task.cancel();
  });

  // Direct member add is reconciled by the daemon's `workspace:updated`
  // (`members`) event, which it emits to every client — this one included —
  // after committing, not by an action-side re-read: the dialog row appears
  // and the dropdown entry disappears once that event's read lands.
  it('adds an existing guest as a collaborator and lets the members event drive the roster', async () => {
    replyByMethod({ 'workspace.members.add': { added: true, memberCount: 2 } });
    const h = harness(loaded());
    expect(h.invitable()).toEqual([guest]);

    h.dispatch(shareMemberAddRequested('p-erin'));
    expect(h.state().addingPrincipalId).toBe('p-erin');
    await settle();

    expect(mocks.request).toHaveBeenCalledWith('workspace.members.add', {
      workspaceId: 'ws-1',
      principalId: 'p-erin',
    });
    expect(h.state()).toMatchObject({ addingPrincipalId: null, actionError: null });
    // No read of its own: the reply alone leaves the rows as they were.
    expect(calls('workspace.members.list')).toHaveLength(0);
    expect(calls('principal.list')).toHaveLength(0);
    expect(h.invitable()).toEqual([guest]);

    replyByMethod({ 'workspace.members.list': { members: [owner, guestAsMember] } });
    h.dispatch(shareMembershipChanged({ workspaceId: 'ws-1' }));
    await settle();

    expect(calls('workspace.members.list')).toHaveLength(1);
    expect(getItems(h.state().members)).toEqual([owner, guestAsMember]);
    expect(h.invitable()).toEqual([]);
    h.task.cancel();
  });

  // The daemon commits before it emits, so the event's read can start before
  // the add reply lands. That read is authoritative: settling the add must
  // not retire it as a pre-mutation snapshot.
  it('applies a members-event read that started before the add reply landed', async () => {
    let resolveAdd!: () => void;
    let resolveMembers!: () => void;
    mocks.request.mockImplementation((method: string) => {
      if (method === 'workspace.members.add') {
        return new Promise((resolve) => {
          resolveAdd = () => resolve({ added: true, memberCount: 2 });
        });
      }
      if (method === 'workspace.members.list') {
        return new Promise((resolve) => {
          resolveMembers = () => resolve({ members: [owner, guestAsMember] });
        });
      }
      if (method === 'workspace.invite.list') return Promise.resolve({ invites: [] });
      if (method === 'principal.list') return Promise.resolve({ principals: [guest] });
      return Promise.resolve({});
    });
    const h = harness(loaded());

    h.dispatch(shareMemberAddRequested('p-erin'));
    await settle();
    h.dispatch(shareMembershipChanged({ workspaceId: 'ws-1' }));
    await settle();
    expect(calls('workspace.members.list')).toHaveLength(1);
    expect(h.state().addingPrincipalId).toBe('p-erin');

    resolveAdd();
    await settle();
    expect(h.state()).toMatchObject({ addingPrincipalId: null, actionError: null });

    resolveMembers();
    await settle();
    expect(getItems(h.state().members)).toEqual([owner, guestAsMember]);
    expect(h.invitable()).toEqual([]);
    expect(h.state().loadStatus).toBe('loaded');
    expect(calls('workspace.members.list')).toHaveLength(1);
    h.task.cancel();
  });

  // `added: false` (already a member) emits no event. The roster the dialog
  // holds normally carries the row already (the earlier add's event landed);
  // only when it does not is the one read the event would have driven owed.
  it('re-reads after an idempotent add only when the loaded roster lacks the row', async () => {
    replyByMethod({ 'workspace.members.add': { added: false, memberCount: 2 } });
    const h = harness(loaded());

    h.dispatch(shareMemberAddRequested('p-erin'));
    await settle();

    expect(h.state()).toMatchObject({ addingPrincipalId: null, actionError: null });
    expect(calls('workspace.members.list')).toHaveLength(1);
    h.task.cancel();

    mocks.request.mockClear();
    replyByMethod({ 'workspace.members.add': { added: false, memberCount: 2 } });
    const already = harness(loaded([owner, guestAsMember]));
    already.dispatch(shareMemberAddRequested('p-erin'));
    await settle();

    expect(already.state()).toMatchObject({ addingPrincipalId: null, actionError: null });
    expect(calls('workspace.members.list')).toHaveLength(0);
    already.task.cancel();
  });

  it('localizes a failed add without a re-read or a daemon-message leak', async () => {
    replyByMethod({
      'workspace.members.add': Object.assign(new Error(`invalid ${LEAK_MARKER}`), {
        rpcCode: -32602,
      }),
    });
    const failed = harness(opened());
    failed.dispatch(shareMemberAddRequested('p-erin'));
    await settle();

    expect(failed.state().addingPrincipalId).toBeNull();
    expect(failed.state().actionError).toEqual(expect.any(String));
    expect(JSON.stringify(failed.dispatched)).not.toContain(LEAK_MARKER);
    expect(calls('workspace.members.list')).toHaveLength(0);
    failed.task.cancel();
  });

  it('maps the guest-limit code of a failed add onto the cap error, and withholds on -32003', async () => {
    replyByMethod({
      'workspace.members.add': Object.assign(new Error('guest limit'), {
        rpcCode: -32602,
        data: { code: 'guest-limit' },
      }),
    });
    const capped = harness(opened());
    capped.dispatch(shareMemberAddRequested('p-erin'));
    await settle();
    const capError = capped.state().actionError;
    expect(capError).toEqual(expect.any(String));
    capped.task.cancel();

    replyByMethod({
      'workspace.members.add': Object.assign(new Error('nope'), { rpcCode: -32602 }),
    });
    const generic = harness(opened());
    generic.dispatch(shareMemberAddRequested('p-erin'));
    await settle();
    expect(generic.state().actionError).toEqual(expect.any(String));
    expect(generic.state().actionError).not.toBe(capError);
    generic.task.cancel();

    replyByMethod({ 'workspace.members.add': forbidden() });
    const refused = harness(opened());
    refused.dispatch(shareMemberAddRequested('p-erin'));
    await settle();
    expect(refused.state()).toMatchObject({ withheld: true, addingPrincipalId: null });
    refused.task.cancel();
  });

  it('issues no add for a request the reducer declined while another mutation is in flight', async () => {
    let releaseRemove!: () => void;
    replyByMethod({
      'workspace.members.remove': () =>
        new Promise((resolve) => {
          releaseRemove = () => resolve({ removed: true });
        }),
      'workspace.members.add': { added: true, memberCount: 2 },
    });
    const h = harness(opened());

    h.dispatch(shareMemberRemoveRequested('p-bob'));
    await settle();
    h.dispatch(shareMemberAddRequested('p-erin'));
    await settle();

    expect(calls('workspace.members.add')).toHaveLength(0);
    expect(h.state()).toMatchObject({ removingPrincipalId: 'p-bob', addingPrincipalId: null });

    releaseRemove();
    await settle();
    h.dispatch(shareMemberAddRequested('p-erin'));
    await settle();
    expect(calls('workspace.members.add')).toHaveLength(1);
    h.task.cancel();
  });

  // Guest cap (intent-hq/intentd#1917): `workspace.members.list` carries the
  // spent/limit pair the dialog renders and gates Create on; a daemon that
  // predates the fields leaves both `null` so nothing is gated.
  it('records the guest cap the roster read reports, and null when the daemon omits it', async () => {
    replyByMethod({
      'workspace.members.list': { members: [owner], guestCount: 2, guestLimit: 5 },
    });
    const h = harness();

    h.dispatch(openShareDialog({ workspaceId: 'ws-1', workspaceTitle: 'My Space' }));
    await settle();

    expect(h.state().loadStatus).toBe('loaded');
    expect(h.state().guestCount).toBe(2);
    expect(h.state().guestLimit).toBe(5);
    h.task.cancel();

    replyByMethod();
    const legacy = harness();
    legacy.dispatch(openShareDialog({ workspaceId: 'ws-2', workspaceTitle: 'Old daemon' }));
    await settle();

    expect(legacy.state().loadStatus).toBe('loaded');
    expect(legacy.state().guestCount).toBeNull();
    expect(legacy.state().guestLimit).toBeNull();
    legacy.task.cancel();
  });

  it('records a localized load error when a read fails, without echoing the daemon message', async () => {
    replyByMethod({ 'workspace.invite.list': new Error('daemon unavailable') });
    const h = harness();

    h.dispatch(openShareDialog({ workspaceId: 'ws-1', workspaceTitle: 'My Space' }));
    await settle();

    expect(h.state().loadStatus).toBe('error');
    expect(h.state().loadError).toEqual(expect.any(String));
    expect(JSON.stringify(h.dispatched)).not.toContain('daemon unavailable');
    h.task.cancel();
  });

  // Regression (fe#2440 review P1 / verifier #7): a collaborator connection
  // never issues `workspace.invite.*` / `workspace.members.remove` — the
  // dialog is withheld before any RPC leaves.
  it('withholds the dialog without any RPC when the caller is not the owner', async () => {
    replyByMethod();
    const h = harness(initialState, { 'ws-1': 'collaborator' });

    h.dispatch(openShareDialog({ workspaceId: 'ws-1', workspaceTitle: 'My Space' }));
    await settle();
    expect(mocks.request).not.toHaveBeenCalled();
    expect(h.state()).toMatchObject({ open: true, withheld: true, loadStatus: 'loaded' });

    h.dispatch(shareInviteCreateRequested({ pinLogin: '' }));
    h.dispatch(shareInviteRevokeRequested('inv-1'));
    h.dispatch(shareMemberRemoveRequested('p-bob'));
    h.dispatch(shareMemberAddRequested('p-erin'));
    h.dispatch(shareMembershipChanged({ workspaceId: 'ws-1' }));
    await settle();
    expect(mocks.request).not.toHaveBeenCalled();
    h.task.cancel();
  });

  it('withholds the dialog when the workspace entity carries no role', async () => {
    replyByMethod();
    const h = harness(initialState, { 'ws-1': undefined });

    h.dispatch(openShareDialog({ workspaceId: 'ws-1', workspaceTitle: 'My Space' }));
    await settle();
    expect(mocks.request).not.toHaveBeenCalled();
    expect(h.state().withheld).toBe(false); // unknown is withheld by selectors, not a permanent denial
    h.task.cancel();
  });

  // Regression (fe#2440 review P1): a `-32003` Forbidden reply withholds the
  // dialog — rows and controls gone — instead of surfacing a raw error.
  it('withholds the dialog on a -32003 refusal of any owner-only method', async () => {
    replyByMethod({ 'workspace.invite.list': forbidden() });
    const h = harness();
    h.dispatch(openShareDialog({ workspaceId: 'ws-1', workspaceTitle: 'My Space' }));
    await settle();
    expect(h.state()).toMatchObject({ withheld: true, loadError: null });
    expect(getItems(h.state().members)).toEqual([]);
    h.task.cancel();

    for (const method of [
      'workspace.invite.create',
      'workspace.invite.revoke',
      'workspace.members.remove',
    ] as const) {
      mocks.request.mockReset();
      replyByMethod({ [method]: forbidden() });
      const loaded = workspaceShareReducer(
        opened(),
        shareDataLoaded({
          target: { workspaceId: 'ws-1', session: 1 },
          generation: 0,
          members: [owner],
          invites: [invite],
          guestCount: null,
          guestLimit: null,
        }),
      );
      const hh = harness(loaded);
      hh.dispatch(
        method === 'workspace.invite.create'
          ? shareInviteCreateRequested({ pinLogin: '' })
          : method === 'workspace.invite.revoke'
            ? shareInviteRevokeRequested('inv-1')
            : shareMemberRemoveRequested('p-bob'),
      );
      await settle();
      expect(hh.state()).toMatchObject({ withheld: true, actionError: null, createError: null });
      expect(getItems(hh.state().members)).toEqual([]);
      expect(getItems(hh.state().invites)).toEqual([]);
      expect(JSON.stringify(hh.dispatched)).not.toContain('capability denied');
      hh.task.cancel();
    }
  });

  /** `invite.create` reply plus a list that includes the new row (as the daemon would). */
  const createdReplies = () => ({
    'workspace.invite.create': createReply(),
    'workspace.invite.list': {
      invites: [invite, { ...invite, id: 'inv-2', pinLogin: 'dave', url: INVITE_URL }],
    },
  });

  it('creates a pinned invite, vaults its link, and re-reads the invites', async () => {
    replyByMethod(createdReplies());
    const h = harness(opened());

    h.dispatch(shareInviteCreateRequested({ pinLogin: ' dave ' }));
    await settle();

    expect(mocks.request).toHaveBeenCalledWith('workspace.invite.create', {
      workspaceId: 'ws-1',
      pinLogin: 'dave',
    });
    const { createdLink } = h.state();
    expect(h.state()).toMatchObject({ creating: false, createError: null, loadStatus: 'loaded' });
    expect(createdLink).toEqual({ inviteId: 'inv-2', pinLogin: 'dave' });
    expect(readInviteLink('inv-2')).toBe(INVITE_URL);
    expect(calls('workspace.invite.list')).toHaveLength(1);
    h.task.cancel();
  });

  // Regression (fe#2440 review P1 / verifier #6, re-found on fe#2483): the
  // invite url is a capability. It must not reach any Redux action (what the
  // action logger / devtools would echo), the state, or a console sink — not
  // on the create reply and not on the open `invite.list` rows either. The
  // vault is the only place it can be read from, keyed by invite id.
  it('keeps every invite link out of every action, the state, and the console', async () => {
    replyByMethod(createdReplies());
    const h = harness(opened());

    h.dispatch(shareInviteCreateRequested({ pinLogin: 'dave' }));
    await settle();

    // Both links are copyable through the vault …
    expect(readInviteLink('inv-2')).toBe(INVITE_URL);
    expect(readInviteLink('inv-1')).toBe(LISTED_URL);
    expect(getItems(h.state().invites).map((row) => row.id)).toEqual(['inv-1', 'inv-2']);
    // … and nowhere else: not in an action, not in any state the action
    // logger would print beside it, not in the final state.
    expect(JSON.stringify(h.dispatched)).not.toContain(SECRET_MARKER);
    expect(h.logged.length).toBeGreaterThan(2);
    expect(JSON.stringify(h.logged)).not.toContain(SECRET_MARKER);
    expect(JSON.stringify(h.state())).not.toContain(SECRET_MARKER);
    expect(JSON.stringify(h.state())).not.toContain('intent://');
    const consoleText = JSON.stringify([
      ...consoleSpies.warn.mock.calls,
      ...consoleSpies.error.mock.calls,
    ]);
    expect(consoleText).not.toContain(SECRET_MARKER);

    // Closing drops every vaulted url with the panel.
    h.dispatch(closeShareDialog());
    await settle();
    expect(h.state().createdLink).toBeNull();
    expect(readInviteLink('inv-2')).toBeNull();
    expect(readInviteLink('inv-1')).toBeNull();
    h.task.cancel();
  });

  it('parks nothing for a listed row the daemon sent without a url', async () => {
    replyByMethod({ 'workspace.invite.list': { invites: [{ ...invite, url: undefined }] } });
    const h = harness(opened());

    h.dispatch(shareDataRequested());
    await settle();

    expect(getItems(h.state().invites).map((row) => row.id)).toEqual(['inv-1']);
    expect(readInviteLink('inv-1')).toBeNull();
    expect(JSON.stringify(h.state())).not.toContain('url');
    h.task.cancel();
  });

  // Regression (fe#2715 review): a refresh whose row no longer carries a url
  // (Remote Access listener went down) must retire the link parked by an
  // earlier read — otherwise the dialog keeps offering the stale capability.
  it('drops a parked link when a later refresh lists the invite without a url', async () => {
    let listReads = 0;
    mocks.request.mockImplementation((method: string) => {
      if (method === 'workspace.members.list') return Promise.resolve({ members: [owner] });
      if (method === 'workspace.invite.list') {
        listReads += 1;
        return Promise.resolve({
          invites: [listReads === 1 ? invite : { ...invite, url: undefined }],
        });
      }
      return Promise.resolve({});
    });
    const h = harness(opened());

    h.dispatch(shareDataRequested());
    await settle();
    expect(readInviteLink('inv-1')).toBe(LISTED_URL);

    h.dispatch(shareDataRequested());
    await settle();
    expect(calls('workspace.invite.list')).toHaveLength(2);
    expect(getItems(h.state().invites).map((row) => row.id)).toEqual(['inv-1']);
    expect(readInviteLink('inv-1')).toBeNull();
    h.task.cancel();
  });

  it('logs only bounded codes when a mutation fails with a message carrying daemon material', async () => {
    const leaky = Object.assign(new Error(`invite ${LEAK_MARKER} rejected`), { rpcCode: -32602 });
    replyByMethod({ 'workspace.invite.revoke': leaky });
    const h = harness(opened());

    h.dispatch(shareInviteRevokeRequested('inv-1'));
    await settle();

    expect(h.state().actionError).toEqual(expect.any(String));
    const sinks = JSON.stringify([
      h.dispatched,
      h.state(),
      consoleSpies.warn.mock.calls,
      consoleSpies.error.mock.calls,
    ]);
    expect(sinks).not.toContain(LEAK_MARKER);
    expect(consoleSpies.warn).toHaveBeenCalled();
    h.task.cancel();
  });

  // Regression (fe#2440 review P1): a delayed `workspace.invite.create` for
  // workspace A that resolves after the dialog was closed and reopened for
  // workspace B must not attach A's link under B.
  it('drops a delayed create reply once the dialog has been retargeted', async () => {
    let resolveCreate!: (value: unknown) => void;
    replyByMethod({
      'workspace.invite.create': () => new Promise((resolve) => (resolveCreate = resolve)),
    });
    const h = harness(opened('ws-1'));

    h.dispatch(shareInviteCreateRequested({ pinLogin: '' }));
    await settle();
    expect(mocks.request).toHaveBeenCalledWith('workspace.invite.create', { workspaceId: 'ws-1' });

    h.dispatch(closeShareDialog());
    h.dispatch(openShareDialog({ workspaceId: 'ws-2', workspaceTitle: 'B' }));
    await settle();
    resolveCreate(createReply('inv-A'));
    await settle();

    expect(h.state()).toMatchObject({ workspaceId: 'ws-2', creating: false, createdLink: null });
    // A's reply was dropped outright: no created action carries its link.
    expect(h.dispatched.map((a) => (a as { type: string }).type)).not.toContain(
      shareInviteCreated.type,
    );
    expect(JSON.stringify(h.dispatched)).not.toContain(INVITE_URL);
    // Only B's own read went out after the retarget — no re-read for A's link.
    expect(calls('workspace.invite.list').map(([, params]) => params)).toEqual([
      { workspaceId: 'ws-2' },
    ]);
    h.task.cancel();
  });

  it('publishes the new invite without its secret even when the follow-up list fails', async () => {
    replyByMethod({
      'workspace.invite.create': createReply('inv-new'),
      'workspace.invite.list': new Error('read failed'),
    });
    const h = harness(opened());
    try {
      h.dispatch(shareInviteCreateRequested({ pinLogin: 'dave' }));
      await settle();
      expect(h.state().createdLink?.inviteId).toBe('inv-new');
      expect(getItems(h.state().invites)).toEqual([
        expect.objectContaining({ id: 'inv-new', pinLogin: 'dave' }),
      ]);
      expect(readInviteLink('inv-new')).toBe(INVITE_URL);
      expect(JSON.stringify(h.dispatched)).not.toContain(INVITE_URL);
      expect(JSON.stringify(h.dispatched)).not.toContain(SECRET_MARKER);
      expect(h.state().loadError).toBeTruthy();
    } finally {
      h.task.cancel();
    }
  });

  it('omits pinLogin from the wire for an open invite', async () => {
    replyByMethod({ 'workspace.invite.create': createReply() });
    const h = harness(opened());

    h.dispatch(shareInviteCreateRequested({ pinLogin: '' }));
    await settle();

    expect(mocks.request).toHaveBeenCalledWith('workspace.invite.create', { workspaceId: 'ws-1' });
    h.task.cancel();
  });

  it('maps the invite-pin-unknown daemon code onto the localized inline error', async () => {
    const unknown = Object.assign(new Error('unknown GitHub login'), {
      data: { code: 'invite-pin-unknown' },
    });
    replyByMethod({ 'workspace.invite.create': unknown });
    const h = harness(opened());

    h.dispatch(shareInviteCreateRequested({ pinLogin: 'nobody' }));
    await settle();

    expect(h.state().creating).toBe(false);
    expect(h.state().createError).toContain('@nobody');
    expect(h.state().createdLink).toBeNull();
    expect(calls('workspace.invite.list')).toHaveLength(0);
    h.task.cancel();
  });

  // The cap was spent between the dialog's read and the create (another
  // owner window, or a raced redeem): the daemon refuses with `guest-limit`
  // and the inline error names the cap rather than the generic failure.
  it('maps the guest-limit daemon code onto the localized cap error, distinct from the generic one', async () => {
    const capSpent = Object.assign(new Error('guest limit reached'), {
      data: { code: 'guest-limit' },
    });
    replyByMethod({ 'workspace.invite.create': capSpent });
    const h = harness(opened());

    h.dispatch(shareInviteCreateRequested({ pinLogin: '' }));
    await settle();

    expect(h.state().creating).toBe(false);
    const capError = h.state().createError;
    expect(capError).toEqual(expect.any(String));
    expect(capError).not.toContain('guest limit reached');
    expect(h.state().createdLink).toBeNull();
    h.task.cancel();

    replyByMethod({ 'workspace.invite.create': new Error('boom') });
    const generic = harness(opened());
    generic.dispatch(shareInviteCreateRequested({ pinLogin: '' }));
    await settle();

    expect(generic.state().createError).toEqual(expect.any(String));
    expect(generic.state().createError).not.toBe(capError);
    generic.task.cancel();
  });

  // The host has no connected owner forge: intentd refuses invite creation
  // with `github-identity-required` (provider-neutral despite its name): the inline error names the missing connection,
  // never the daemon text, and the forge status is re-read so the dialog
  // swaps to its connect box.
  it('maps the github-identity-required (no forge) daemon code onto its own error and re-reads the forge status', async () => {
    const noForge = Object.assign(new Error(LEAK_MARKER), {
      rpcCode: -32602,
      data: { code: 'github-identity-required' },
    });
    replyByMethod({ 'workspace.invite.create': noForge });
    const h = harness(opened());
    const before = h.dispatched.length;

    h.dispatch(shareInviteCreateRequested({ pinLogin: '' }));
    await settle();

    expect(h.state().creating).toBe(false);
    const forgeError = h.state().createError;
    expect(forgeError).toEqual(expect.any(String));
    expect(forgeError).not.toContain(LEAK_MARKER);
    expect(h.state().createdLink).toBeNull();
    // The daemon disagrees with the cached status: ask it again for both forges.
    const types = h.dispatched.slice(before).map((action) => (action as { type: string }).type);
    expect(types).toContain(checkGitHubAuthStatus.type);
    expect(types).toContain(checkGitLabAuthStatus.type);
    h.task.cancel();

    replyByMethod({ 'workspace.invite.create': new Error('boom') });
    const generic = harness(opened());
    generic.dispatch(shareInviteCreateRequested({ pinLogin: '' }));
    await settle();
    expect(generic.state().createError).not.toBe(forgeError);
    generic.task.cancel();
  });

  // A forge outage is retryable (intentd answers `github-unreachable` when no
  // forge could be confirmed only because one was unreachable): say so, and
  // don't send the owner to reconnect an account that is connected.
  it('maps github-unreachable onto a retry message, distinct from the no-forge one, without re-checking auth', async () => {
    const outage = Object.assign(new Error(LEAK_MARKER), {
      rpcCode: -32603,
      data: { code: 'github-unreachable' },
    });
    replyByMethod({ 'workspace.invite.create': outage });
    const h = harness(opened());
    const before = h.dispatched.length;
    h.dispatch(shareInviteCreateRequested({ pinLogin: '' }));
    await settle();
    const outageError = h.state().createError;
    expect(outageError).toEqual(expect.any(String));
    expect(outageError).not.toContain(LEAK_MARKER);
    const types = h.dispatched.slice(before).map((action) => (action as { type: string }).type);
    expect(types).not.toContain(checkGitHubAuthStatus.type);
    h.task.cancel();

    const others: (string | null | undefined)[] = [];
    for (const reply of [
      Object.assign(new Error('x'), { data: { code: 'github-identity-required' } }),
      new Error('boom'),
    ]) {
      replyByMethod({ 'workspace.invite.create': reply });
      const other = harness(opened());
      other.dispatch(shareInviteCreateRequested({ pinLogin: '' }));
      await settle();
      others.push(other.state().createError);
      other.task.cancel();
    }
    expect(others).not.toContain(outageError);
  });

  it.each(['listener-down', 'tunnel-down'])(
    'refreshes sharing prerequisites after %s without settings navigation guidance',
    async (code) => {
      replyByMethod({
        'workspace.invite.create': Object.assign(new Error('service unavailable'), {
          rpcCode: -32603,
          data: { code },
        }),
        'settings.get': ({ path }: { path: string }) => settingReply(path, false),
      });
      const h = harness(opened());
      try {
        h.dispatch(shareInviteCreateRequested({ pinLogin: '' }));
        await vi.waitFor(() => expect(h.state().sharingEnabled).toBe(false));
        expect(h.state().creating).toBe(false);
        expect(h.state().createdLink).toBeNull();
        expect(calls('settings.get')).toHaveLength(2);
        expect(h.state().createError).not.toMatch(/Settings|Remote Access|Tailcat/);
      } finally {
        h.task.cancel();
      }
    },
  );

  // Regression (fe#2440 review P2): revoking the just-created invite retires
  // its one-time link.
  it('revokes an invite then re-reads, retiring the created link, and localizes a rejected revoke', async () => {
    replyByMethod({
      'workspace.invite.create': createReply('inv-2'),
      'workspace.invite.list': { invites: [invite, { ...invite, id: 'inv-2' }] },
      'workspace.invite.revoke': { revoked: true },
    });
    const h = harness(opened());
    h.dispatch(shareInviteCreateRequested({ pinLogin: '' }));
    await settle();
    expect(h.state().createdLink?.inviteId).toBe('inv-2');

    replyByMethod({ 'workspace.invite.revoke': { revoked: true } });
    h.dispatch(shareInviteRevokeRequested('inv-2'));
    await settle();

    expect(mocks.request).toHaveBeenCalledWith('workspace.invite.revoke', {
      workspaceId: 'ws-1',
      inviteId: 'inv-2',
    });
    expect(h.state()).toMatchObject({
      revokingInviteId: null,
      actionError: null,
      createdLink: null,
    });

    replyByMethod({ 'workspace.invite.revoke': new Error('nope: raw daemon text') });
    h.dispatch(shareInviteRevokeRequested('inv-1'));
    await settle();

    expect(h.state().revokingInviteId).toBeNull();
    expect(h.state().actionError).toEqual(expect.any(String));
    expect(h.state().actionError).not.toContain('raw daemon text');
    h.task.cancel();
  });

  it('removes a collaborator then re-reads the roster', async () => {
    replyByMethod({ 'workspace.members.remove': { removed: true } });
    const h = harness(opened());

    h.dispatch(shareMemberRemoveRequested('p-bob'));
    await settle();

    expect(mocks.request).toHaveBeenCalledWith('workspace.members.remove', {
      workspaceId: 'ws-1',
      principalId: 'p-bob',
    });
    expect(h.state()).toMatchObject({ removingPrincipalId: null, actionError: null });
    expect(calls('workspace.members.list')).toHaveLength(1);
    h.task.cancel();
  });

  // Regression (fe#2440 Augment review): the reducer admits one dialog
  // mutation at a time; a request it declined while another was in flight
  // must never reach the daemon, and must not cancel the admitted worker.
  it('issues no RPC for a revoke or remove the reducer declined mid-flight', async () => {
    let releaseRevoke!: () => void;
    replyByMethod({
      'workspace.invite.revoke': () =>
        new Promise((resolve) => {
          releaseRevoke = () => resolve({ revoked: true });
        }),
      'workspace.members.remove': { removed: true },
    });
    const h = harness(opened());

    h.dispatch(shareInviteRevokeRequested('inv-1'));
    await settle();
    expect(h.state().revokingInviteId).toBe('inv-1');

    h.dispatch(shareInviteRevokeRequested('inv-2'));
    h.dispatch(shareMemberRemoveRequested('p-bob'));
    await settle();

    expect(calls('workspace.invite.revoke')).toEqual([
      ['workspace.invite.revoke', { workspaceId: 'ws-1', inviteId: 'inv-1' }],
    ]);
    expect(calls('workspace.members.remove')).toHaveLength(0);
    expect(h.state()).toMatchObject({ revokingInviteId: 'inv-1', removingPrincipalId: null });

    releaseRevoke();
    await settle();

    expect(h.state()).toMatchObject({ revokingInviteId: null, actionError: null });
    expect(calls('workspace.invite.revoke')).toHaveLength(1);
    expect(calls('workspace.members.remove')).toHaveLength(0);

    h.dispatch(shareMemberRemoveRequested('p-bob'));
    await settle();
    expect(calls('workspace.members.remove')).toEqual([
      ['workspace.members.remove', { workspaceId: 'ws-1', principalId: 'p-bob' }],
    ]);
    h.task.cancel();
  });

  // Regression (fe#2440 review P2 / verifier #8): a `workspace:updated`
  // membership delta from another client re-reads the open dialog's rows.
  it('re-reads on a membership change for the targeted workspace only', async () => {
    replyByMethod();
    const h = harness(opened());

    h.dispatch(shareMembershipChanged({ workspaceId: 'ws-other' }));
    await settle();
    expect(mocks.request).not.toHaveBeenCalled();

    replyByMethod({ 'workspace.invite.list': { invites: [] } });
    h.dispatch(shareMembershipChanged({ workspaceId: 'ws-1' }));
    await settle();
    expect(calls('workspace.members.list')).toHaveLength(1);
    expect(calls('workspace.invite.list')).toHaveLength(1);
    expect(getItems(h.state().invites)).toEqual([]);
    h.task.cancel();
  });

  it('does nothing when the dialog is closed', async () => {
    replyByMethod();
    const h = harness();

    h.dispatch(shareInviteCreateRequested({ pinLogin: '' }));
    h.dispatch(shareInviteRevokeRequested('inv-1'));
    h.dispatch(shareMemberRemoveRequested('p-bob'));
    h.dispatch(shareMembershipChanged({ workspaceId: 'ws-1' }));
    await settle();

    expect(mocks.request).not.toHaveBeenCalled();
    h.task.cancel();
  });

  // Regression (fe#2440 verifier, 6138cb4 round): a burst of membership
  // events while a read is on the wire must not fan out into N more reads —
  // one leading read, one trailing read once it settles, nothing else.
  it('coalesces a membership-event burst into one leading and one trailing read', async () => {
    const pending: Array<() => void> = [];
    mocks.request.mockImplementation(
      (method: string) =>
        new Promise((resolve) =>
          pending.push(() =>
            resolve(method === 'workspace.members.list' ? { members: [owner] } : { invites: [] }),
          ),
        ),
    );
    const h = harness();
    h.dispatch(openShareDialog({ workspaceId: 'ws-1', workspaceTitle: 'My Space' }));
    for (let i = 0; i < 10; i++) h.dispatch(shareMembershipChanged({ workspaceId: 'ws-1' }));
    await settle();
    expect(calls('workspace.invite.list')).toHaveLength(1);
    expect(calls('workspace.members.list')).toHaveLength(1);

    pending.splice(0).forEach((resolve) => resolve());
    await settle();
    expect(calls('workspace.invite.list')).toHaveLength(2);
    expect(calls('workspace.members.list')).toHaveLength(2);

    pending.splice(0).forEach((resolve) => resolve());
    await settle();
    expect(calls('workspace.invite.list')).toHaveLength(2);
    expect(h.state().loadStatus).toBe('loaded');
    h.task.cancel();
  });

  // Regression (fe#2440 review P2, f5f4a22): Create is permitted while the
  // initial read is deferred. The pre-create snapshot (an empty list) settling
  // after the create must not retire the created link; the trailing read is
  // the authoritative one and still lists the new invite.
  it('keeps the created link when a pre-create read settles after the create', async () => {
    let resolveInitialInvites!: () => void;
    let inviteReads = 0;
    mocks.request.mockImplementation((method: string) => {
      if (method === 'workspace.members.list') return Promise.resolve({ members: [owner] });
      if (method === 'workspace.invite.create') return Promise.resolve(createReply('inv-2'));
      if (method === 'workspace.invite.list') {
        inviteReads += 1;
        if (inviteReads === 1) {
          return new Promise((resolve) => (resolveInitialInvites = () => resolve({ invites: [] })));
        }
        return Promise.resolve({
          invites: [{ ...invite, id: 'inv-2', pinLogin: 'dave', url: INVITE_URL }],
        });
      }
      return Promise.resolve({});
    });
    const h = harness();
    h.dispatch(openShareDialog({ workspaceId: 'ws-1', workspaceTitle: 'My Space' }));
    await settle();
    expect(h.state().loadStatus).toBe('loading');

    h.dispatch(shareInviteCreateRequested({ pinLogin: 'dave' }));
    await settle();
    expect(h.state().createdLink).toMatchObject({ inviteId: 'inv-2' });
    expect(calls('workspace.invite.list')).toHaveLength(1);

    resolveInitialInvites();
    await settle();
    // The stale snapshot did not clear the link; the trailing read ran.
    expect(h.state().createdLink).toMatchObject({ inviteId: 'inv-2' });
    expect(calls('workspace.invite.list')).toHaveLength(2);
    expect(h.state().loadStatus).toBe('loaded');
    expect(getItems(h.state().invites).map((row) => row.id)).toEqual(['inv-2']);
    expect(readInviteLink('inv-2')).toBe(INVITE_URL);
    h.task.cancel();
  });

  // Regression (fe#2440 review P2, f5f4a22): one read rejecting while its
  // sibling is still outstanding must not release the single-flight guard —
  // later events would otherwise start a concurrent read per event.
  it('holds the flight until both reads settle when one of them rejects early', async () => {
    let resolveHungInvites!: () => void;
    let inviteReads = 0;
    mocks.request.mockImplementation((method: string) => {
      if (method === 'workspace.members.list') {
        return Promise.reject(new Error('members unavailable'));
      }
      if (method === 'workspace.invite.list') {
        inviteReads += 1;
        if (inviteReads === 1) {
          return new Promise((resolve) => (resolveHungInvites = () => resolve({ invites: [] })));
        }
        return Promise.resolve({ invites: [] });
      }
      return Promise.resolve({});
    });
    const h = harness();
    h.dispatch(openShareDialog({ workspaceId: 'ws-1', workspaceTitle: 'My Space' }));
    await settle();
    expect(h.state().loadStatus).toBe('loading');

    for (let i = 0; i < 10; i++) h.dispatch(shareMembershipChanged({ workspaceId: 'ws-1' }));
    await settle();
    expect(calls('workspace.invite.list')).toHaveLength(1);
    expect(calls('workspace.members.list')).toHaveLength(1);

    resolveHungInvites();
    await settle();
    // One trailing read for the whole burst; the failure is still reported.
    expect(calls('workspace.invite.list')).toHaveLength(2);
    expect(calls('workspace.members.list')).toHaveLength(2);
    expect(h.state().loadStatus).toBe('error');
    h.task.cancel();
  });

  // Regression (fe#2440 review, b070c36): a -32003 on either read is terminal
  // and withholds the moment it arrives — not once the sibling read settles —
  // while the flight stays held until the sibling does, so a burst still
  // coalesces and no owner mutation is issued after the refusal.
  it.each(['workspace.members.list', 'workspace.invite.list'])(
    'withholds immediately on a -32003 from %s while the sibling read is still pending',
    async (refusedMethod) => {
      replyByMethod();
      const h = harness();
      h.dispatch(openShareDialog({ workspaceId: 'ws-1', workspaceTitle: 'My Space' }));
      await settle();
      expect(getItems(h.state().invites)).toHaveLength(1);

      let settleSibling!: () => void;
      const siblingMethod =
        refusedMethod === 'workspace.members.list'
          ? 'workspace.invite.list'
          : 'workspace.members.list';
      mocks.request.mockImplementation((method: string) => {
        if (method === refusedMethod) return Promise.reject(forbidden());
        if (method === siblingMethod) {
          return new Promise((resolve) => {
            settleSibling = () =>
              resolve(
                siblingMethod === 'workspace.members.list'
                  ? { members: [owner] }
                  : { invites: [invite] },
              );
          });
        }
        return Promise.resolve({});
      });
      mocks.request.mockClear();
      h.dispatch(shareMembershipChanged({ workspaceId: 'ws-1' }));
      await settle();
      expect(h.state()).toMatchObject({ withheld: true, loadStatus: 'loaded', loadError: null });
      expect(getItems(h.state().invites)).toHaveLength(0);

      // Denied: nothing owner-only leaves, and the burst is held behind the pending sibling.
      h.dispatch(shareMemberRemoveRequested('p-bob'));
      h.dispatch(shareInviteRevokeRequested('inv-1'));
      h.dispatch(shareInviteCreateRequested({ pinLogin: 'dave' }));
      for (let i = 0; i < 5; i++) h.dispatch(shareMembershipChanged({ workspaceId: 'ws-1' }));
      await settle();
      expect(calls(refusedMethod)).toHaveLength(1);
      expect(calls(siblingMethod)).toHaveLength(1);

      settleSibling();
      await settle();
      expect(h.state().withheld).toBe(true);
      expect(calls('workspace.members.remove')).toHaveLength(0);
      expect(calls('workspace.invite.revoke')).toHaveLength(0);
      expect(calls('workspace.invite.create')).toHaveLength(0);
      h.task.cancel();
    },
  );

  it('reads the retargeted workspace after an in-flight read for the previous one settles', async () => {
    let resolveFirst!: () => void;
    let reads = 0;
    mocks.request.mockImplementation((method: string, params: { workspaceId: string }) => {
      if (method === 'workspace.invite.list') return Promise.resolve({ invites: [] });
      reads += 1;
      if (reads === 1) {
        return new Promise((resolve) => (resolveFirst = () => resolve({ members: [owner] })));
      }
      return Promise.resolve({ members: [{ ...owner, principalId: `p-${params.workspaceId}` }] });
    });
    const h = harness();
    h.dispatch(openShareDialog({ workspaceId: 'ws-1', workspaceTitle: 'A' }));
    await settle();
    h.dispatch(openShareDialog({ workspaceId: 'ws-2', workspaceTitle: 'B' }));
    await settle();
    resolveFirst();
    await settle();

    expect(calls('workspace.members.list').map(([, params]) => params)).toEqual([
      { workspaceId: 'ws-1' },
      { workspaceId: 'ws-2' },
    ]);
    expect(h.state().workspaceId).toBe('ws-2');
    expect(getItems(h.state().members).map((member) => member.principalId)).toEqual(['p-ws-2']);
    h.task.cancel();
  });

  describe('hover-card roster (keyed by workspace)', () => {
    const guest: WorkspaceMember = {
      ...owner,
      principalId: 'p-guest',
      login: 'guest',
      displayName: null,
      role: 'collaborator',
    };
    const rosterOf = (h: ReturnType<typeof harness>, workspaceId: string) =>
      getItems(getRosterState(h.state(), workspaceId).members).map((m) => m.principalId);

    it('reads workspace.members.list for the requested workspace only', async () => {
      replyByMethod({ 'workspace.members.list': { members: [owner, guest] } });
      const h = harness();

      h.dispatch(shareRosterRequested({ workspaceId: 'ws-1' }));
      await settle();

      expect(mocks.request).toHaveBeenCalledTimes(1);
      expect(mocks.request).toHaveBeenCalledWith('workspace.members.list', { workspaceId: 'ws-1' });
      expect(rosterOf(h, 'ws-1')).toEqual(['p-alice', 'p-guest']);
      expect(getRosterState(h.state(), 'ws-1').loadStatus).toBe('loaded');
      h.task.cancel();
    });

    // Regression (fe#2440 verifier, 6138cb4 round): the roster read failure
    // is logged as a bounded line — never the raw error, which may echo
    // whatever the daemon or transport put in its message.
    it('logs a bounded line, not the raw error, when the roster read fails', async () => {
      const marker = `leak-${Math.random().toString(36).slice(2)}`;
      replyByMethod({ 'workspace.members.list': new Error(`boom ${marker} ${LEAK_MARKER}`) });
      const h = harness();

      h.dispatch(shareRosterRequested({ workspaceId: 'ws-1' }));
      await settle();

      expect(getRosterState(h.state(), 'ws-1').loadStatus).toBe('error');
      const sinks = JSON.stringify([
        h.dispatched,
        h.state(),
        consoleSpies.warn.mock.calls,
        consoleSpies.error.mock.calls,
      ]);
      expect(sinks).not.toContain(marker);
      expect(sinks).not.toContain(LEAK_MARKER);
      h.task.cancel();
    });

    it('coalesces roster requests per workspace into one leading and one trailing read', async () => {
      const pending: Array<() => void> = [];
      mocks.request.mockImplementation(
        () => new Promise((resolve) => pending.push(() => resolve({ members: [owner] }))),
      );
      const h = harness();
      for (let i = 0; i < 10; i++) h.dispatch(shareRosterRequested({ workspaceId: 'ws-1' }));
      h.dispatch(shareRosterRequested({ workspaceId: 'ws-2' }));
      await settle();
      expect(calls('workspace.members.list').map(([, params]) => params)).toEqual([
        { workspaceId: 'ws-1' },
        { workspaceId: 'ws-2' },
      ]);

      pending.splice(0).forEach((resolve) => resolve());
      await settle();
      expect(calls('workspace.members.list').map(([, params]) => params)).toEqual([
        { workspaceId: 'ws-1' },
        { workspaceId: 'ws-2' },
        { workspaceId: 'ws-1' },
      ]);
      pending.splice(0).forEach((resolve) => resolve());
      await settle();
      expect(calls('workspace.members.list')).toHaveLength(3);
      h.task.cancel();
    });

    it('removes a collaborator for the owner, then re-reads that workspace only', async () => {
      replyByMethod({ 'workspace.members.remove': { removed: true } });
      const seeded = [
        shareRosterRequested({ workspaceId: 'ws-1' }),
        shareRosterLoaded({ workspaceId: 'ws-1', members: [owner, guest] }),
        shareRosterRequested({ workspaceId: 'ws-2' }),
        shareRosterLoaded({ workspaceId: 'ws-2', members: [owner, guest] }),
      ].reduce(workspaceShareReducer, initialState);
      const h = harness(seeded);

      h.dispatch(shareRosterMemberRemoveRequested({ workspaceId: 'ws-1', principalId: 'p-guest' }));
      await settle();

      expect(mocks.request).toHaveBeenCalledWith('workspace.members.remove', {
        workspaceId: 'ws-1',
        principalId: 'p-guest',
      });
      expect(calls('workspace.members.list').map(([, params]) => params)).toEqual([
        { workspaceId: 'ws-1' },
      ]);
      expect(getRosterState(h.state(), 'ws-1')).toMatchObject({
        removingPrincipalId: null,
        removeError: null,
      });
      expect(rosterOf(h, 'ws-1')).toEqual(['p-alice']);
      expect(rosterOf(h, 'ws-2')).toEqual(['p-alice', 'p-guest']);
      h.task.cancel();
    });

    // Regression (fe#2440 verifier, 6138cb4 round): a removal started for
    // workspace A settles under A even when the card has moved to B — B's
    // rows are never filtered by A's outcome.
    it('settles a delayed removal under its own workspace, leaving another workspace roster intact', async () => {
      let resolveRemove!: () => void;
      replyByMethod({
        'workspace.members.remove': () =>
          new Promise((resolve) => (resolveRemove = () => resolve({ removed: true }))),
        'workspace.members.list': { members: [owner] },
      });
      const seeded = [
        shareRosterRequested({ workspaceId: 'ws-1' }),
        shareRosterLoaded({ workspaceId: 'ws-1', members: [owner, guest] }),
      ].reduce(workspaceShareReducer, initialState);
      const h = harness(seeded);

      h.dispatch(shareRosterMemberRemoveRequested({ workspaceId: 'ws-1', principalId: 'p-guest' }));
      await settle();
      replyByMethod({
        'workspace.members.remove': () => new Promise(() => {}),
        'workspace.members.list': { members: [owner, guest] },
      });
      h.dispatch(shareRosterRequested({ workspaceId: 'ws-2' }));
      await settle();
      expect(rosterOf(h, 'ws-2')).toEqual(['p-alice', 'p-guest']);

      replyByMethod({ 'workspace.members.list': { members: [owner] } });
      resolveRemove();
      await settle();

      expect(rosterOf(h, 'ws-1')).toEqual(['p-alice']);
      expect(rosterOf(h, 'ws-2')).toEqual(['p-alice', 'p-guest']);
      expect(getRosterState(h.state(), 'ws-2').removingPrincipalId).toBeNull();
      h.task.cancel();
    });

    it('never issues the owner-only remove from a collaborator connection', async () => {
      replyByMethod();
      const seeded = [
        shareRosterRequested({ workspaceId: 'ws-1' }),
        shareRosterLoaded({ workspaceId: 'ws-1', members: [owner, guest] }),
      ].reduce(workspaceShareReducer, initialState);
      const h = harness(seeded, { 'ws-1': 'collaborator' });

      h.dispatch(shareRosterMemberRemoveRequested({ workspaceId: 'ws-1', principalId: 'p-guest' }));
      await settle();

      expect(calls('workspace.members.remove')).toHaveLength(0);
      expect(getRosterState(h.state(), 'ws-1').withheld).toBe(true);
      h.task.cancel();
    });

    // Regression (fe#2440 verifier, 6138cb4 round): a `-32003` on the hover
    // Remove withholds the card's owner controls for that workspace.
    it('withholds the workspace on a -32003 refusal and keeps the rows', async () => {
      replyByMethod({ 'workspace.members.remove': forbidden() });
      const seeded = [
        shareRosterRequested({ workspaceId: 'ws-1' }),
        shareRosterLoaded({ workspaceId: 'ws-1', members: [owner, guest] }),
      ].reduce(workspaceShareReducer, initialState);
      const h = harness(seeded);

      h.dispatch(shareRosterMemberRemoveRequested({ workspaceId: 'ws-1', principalId: 'p-guest' }));
      await settle();

      expect(getRosterState(h.state(), 'ws-1')).toMatchObject({
        withheld: true,
        removingPrincipalId: null,
        removeError: null,
      });
      expect(rosterOf(h, 'ws-1')).toEqual(['p-alice', 'p-guest']);
      // Withheld: a later request for that workspace is not issued either.
      h.dispatch(shareRosterMemberRemoveRequested({ workspaceId: 'ws-1', principalId: 'p-guest' }));
      await settle();
      expect(calls('workspace.members.remove')).toHaveLength(1);
      h.task.cancel();
    });

    it('localizes a rejected removal without echoing the daemon error', async () => {
      const leaky = Object.assign(new Error(`cannot remove ${LEAK_MARKER}`), { rpcCode: -32602 });
      replyByMethod({ 'workspace.members.remove': leaky });
      const seeded = [
        shareRosterRequested({ workspaceId: 'ws-1' }),
        shareRosterLoaded({ workspaceId: 'ws-1', members: [owner, guest] }),
      ].reduce(workspaceShareReducer, initialState);
      const h = harness(seeded);

      h.dispatch(shareRosterMemberRemoveRequested({ workspaceId: 'ws-1', principalId: 'p-guest' }));
      await settle();

      expect(getRosterState(h.state(), 'ws-1').removeError).toEqual(expect.any(String));
      expect(rosterOf(h, 'ws-1')).toEqual(['p-alice', 'p-guest']);
      const sinks = JSON.stringify([h.dispatched, h.state(), consoleSpies.warn.mock.calls]);
      expect(sinks).not.toContain(LEAK_MARKER);
      h.task.cancel();
    });

    it('re-reads a tracked roster on a membership change for that workspace only', async () => {
      replyByMethod({ 'workspace.members.list': { members: [owner] } });
      const seeded = [
        shareRosterRequested({ workspaceId: 'ws-1' }),
        shareRosterLoaded({ workspaceId: 'ws-1', members: [owner, guest] }),
      ].reduce(workspaceShareReducer, initialState);
      const h = harness(seeded);

      h.dispatch(shareMembershipChanged({ workspaceId: 'ws-2' }));
      await settle();
      expect(mocks.request).not.toHaveBeenCalled();

      h.dispatch(shareMembershipChanged({ workspaceId: 'ws-1' }));
      await settle();
      expect(calls('workspace.members.list').map(([, params]) => params)).toEqual([
        { workspaceId: 'ws-1' },
      ]);
      expect(rosterOf(h, 'ws-1')).toEqual(['p-alice']);
      h.task.cancel();
    });
  });
});

describe('inline sharing prerequisites', () => {
  beforeEach(() => {
    mocks.request.mockReset();
    __resetSettingsReadCacheForTests();
  });
  afterEach(() => {
    mocks.request.mockReset();
  });

  // Regression (cloudlands-fe#4084 review): a check that bailed after it
  // started left `sharingChecking` set, so every later request returned early
  // and the dialog stayed on its loading placeholder for good.
  it('lets a later request recheck after a check abandoned mid-read', async () => {
    const read = deferred<ReturnType<typeof settingReply>>();
    let first = true;
    replyByMethod({
      'settings.get': ({ path }: { path: string }) => {
        if (first) {
          first = false;
          return read.promise;
        }
        return settingReply(path, true);
      },
    });
    const roles: Record<string, WorkspaceRole | undefined> = { 'ws-1': 'owner' };
    const h = harness(loaded(), roles);
    try {
      h.dispatch(sharePrerequisitesRequested());
      expect(h.state().sharingChecking).toBe(true);
      roles['ws-1'] = 'collaborator';
      read.resolve(settingReply('server.wsApi.enabled', true));
      await vi.waitFor(() => expect(h.state().sharingChecking).toBe(false));
      roles['ws-1'] = 'owner';
      h.dispatch(sharePrerequisitesRequested());
      await vi.waitFor(() => expect(h.state().sharingEnabled).toBe(true));
      expect(h.state().sharingChecking).toBe(false);
    } finally {
      h.task.cancel();
    }
  });

  it.each([
    [false, false, false],
    [true, false, false],
    [false, true, false],
    [true, true, true],
  ])('reads effective listener=%s tunnel=%s on open', async (listener, tunnel, enabled) => {
    replyByMethod({
      'settings.get': ({ path }: { path: string }) =>
        settingReply(path, path === 'server.wsApi.enabled' ? listener : tunnel),
    });
    const h = harness();
    try {
      h.dispatch(openShareDialog({ workspaceId: 'ws-1', workspaceTitle: 'My Space' }));
      expect(h.state().sharingChecking).toBe(true);
      await vi.waitFor(() => expect(h.state().sharingEnabled).toBe(enabled));
      expect(h.state().sharingChecking).toBe(false);
      expect(h.state().sharingError).toBeNull();
      expect(calls('settings.update')).toEqual([]);
    } finally {
      h.task.cancel();
    }
  });

  it.each([
    [false, false, ['server.wsApi.enabled', 'server.tunnel.enabled']],
    [true, false, ['server.tunnel.enabled']],
    [false, true, ['server.wsApi.enabled']],
    [true, true, []],
  ] as const)(
    'enables only missing settings for listener=%s tunnel=%s',
    async (listener, tunnel, paths) => {
      const values: Record<string, boolean> = {
        'server.wsApi.enabled': listener,
        'server.tunnel.enabled': tunnel,
      };
      const write = deferred<{ applied: { path: string; value: boolean }[]; revision: number }>();
      replyByMethod({
        'settings.get': ({ path }: { path: string }) => settingReply(path, values[path]),
        'settings.update': () => write.promise,
      });
      const h = harness(loaded());
      try {
        h.dispatch(shareEnableRequested());
        h.dispatch(shareEnableRequested());
        expect(h.state().sharingEnabling).toBe(true);
        if (paths.length) {
          await vi.waitFor(() => expect(calls('settings.update')).toHaveLength(1));
          expect(calls('settings.update')).toEqual([
            ['settings.update', { changes: paths.map((path) => ({ path, value: true })) }],
          ]);
          expect(h.state().sharingEnabled).toBeNull();
          for (const path of paths) values[path] = true;
          write.resolve({ applied: paths.map((path) => ({ path, value: true })), revision: 2 });
        }
        await vi.waitFor(() => expect(h.state().sharingEnabled).toBe(true));
        expect(h.state().sharingEnabling).toBe(false);
        expect(h.state().sharingError).toBeNull();
        expect(h.state().open).toBe(true);
        expect(h.invitable()).toEqual([guest]);
        expect(getItems(h.state().members)).toEqual([owner]);
        expect(calls('settings.get')).toHaveLength(paths.length ? 4 : 2);
        expect(calls('settings.update')).toHaveLength(paths.length ? 1 : 0);
      } finally {
        h.task.cancel();
      }
    },
  );

  it.each(['missing', 'checking', 'enabling'])(
    'settles invite requests without a wire call while sharing is %s',
    async (phase) => {
      const pending = deferred<ReturnType<typeof settingReply>>();
      replyByMethod({
        'settings.get': ({ path }: { path: string }) =>
          phase === 'missing' ? settingReply(path, false) : pending.promise,
      });
      const h = harness(opened());
      try {
        h.dispatch(phase === 'enabling' ? shareEnableRequested() : sharePrerequisitesRequested());
        if (phase === 'missing')
          await vi.waitFor(() => expect(h.state().sharingEnabled).toBe(false));
        h.dispatch(shareInviteCreateRequested({ pinLogin: '' }));
        await settle();
        expect(calls('workspace.invite.create')).toHaveLength(0);
        expect(h.state().creating).toBe(false);
        expect(h.state().createError).toEqual(expect.any(String));
      } finally {
        h.task.cancel();
        pending.resolve(settingReply('unused', false));
      }
    },
  );

  it('allows invite creation after explicit setup clears the prior setup error', async () => {
    let enabled = false;
    replyByMethod({
      'settings.get': ({ path }: { path: string }) => settingReply(path, enabled),
      'settings.update': () => {
        enabled = true;
        return { applied: [], revision: 2 };
      },
      'workspace.invite.create': createReply(),
    });
    const h = harness(opened());
    try {
      h.dispatch(sharePrerequisitesRequested());
      await vi.waitFor(() => expect(h.state().sharingEnabled).toBe(false));
      h.dispatch(shareInviteCreateRequested({ pinLogin: '' }));
      await settle();
      expect(h.state().createError).not.toBeNull();
      h.dispatch(shareEnableRequested());
      expect(h.state().createError).toBeNull();
      await vi.waitFor(() => expect(h.state().sharingEnabled).toBe(true));
      expect(h.state().createError).toBeNull();
      h.dispatch(shareInviteCreateRequested({ pinLogin: '' }));
      await vi.waitFor(() => expect(calls('workspace.invite.create')).toHaveLength(1));
      expect(h.state().createError).toBeNull();
    } finally {
      h.task.cancel();
    }
  });

  it('does not claim success when the daemon returns unchanged effective settings', async () => {
    replyByMethod({
      'settings.get': ({ path }: { path: string }) => settingReply(path, false),
      'settings.update': { applied: [], revision: 1 },
    });
    const h = harness(opened());
    try {
      h.dispatch(shareEnableRequested());
      await vi.waitFor(() => expect(h.state().sharingEnabling).toBe(false));
      expect(h.state().sharingEnabled).toBe(false);
      expect(h.state().sharingError).toEqual(expect.any(String));
    } finally {
      h.task.cancel();
    }
  });

  it.each([null, 'true', undefined])(
    'keeps missing or invalid settings unknown (%s)',
    async (value) => {
      replyByMethod({ 'settings.get': ({ path }: { path: string }) => settingReply(path, value) });
      const h = harness(opened());
      try {
        h.dispatch(shareEnableRequested());
        await vi.waitFor(() => expect(h.state().sharingError).toEqual(expect.any(String)));
        expect(h.state().sharingEnabled).toBeNull();
        expect(h.state().sharingEnabling).toBe(false);
        expect(calls('settings.update')).toHaveLength(0);
      } finally {
        h.task.cancel();
      }
    },
  );

  it('allows a failed load to be retried without resetting the dialog', async () => {
    replyByMethod({ 'settings.get': new Error('offline') });
    const h = harness(loaded());
    try {
      h.dispatch(sharePrerequisitesRequested());
      await vi.waitFor(() => expect(h.state().sharingError).not.toBeNull());
      expect(h.state().sharingEnabled).toBeNull();
      replyByMethod();
      h.dispatch(sharePrerequisitesRequested());
      await vi.waitFor(() => expect(h.state().sharingEnabled).toBe(true));
      expect(h.state().sharingError).toBeNull();
      expect(h.invitable()).toEqual([guest]);
    } finally {
      h.task.cancel();
    }
  });

  it.each(['startup', 'missing-tailcat', 'forbidden'])(
    'retains a recoverable safe error after a %s write failure',
    async (failure) => {
      const error =
        failure === 'forbidden'
          ? forbidden()
          : new Error(
              failure === 'missing-tailcat'
                ? `cannot run tailcat genkey: binary was not found ${LEAK_MARKER}`
                : LEAK_MARKER,
            );
      replyByMethod({
        'settings.get': ({ path }: { path: string }) => settingReply(path, false),
        'settings.update': error,
      });
      const h = harness(loaded());
      try {
        h.dispatch(shareEnableRequested());
        await vi.waitFor(() => expect(h.state().sharingError).not.toBeNull());
        expect(h.state().sharingEnabled).not.toBe(true);
        expect(h.state().sharingEnabling).toBe(false);
        expect(h.invitable()).toEqual([guest]);
        expect(JSON.stringify([h.dispatched, h.state()])).not.toContain(LEAK_MARKER);
        if (failure === 'missing-tailcat') expect(h.state().sharingError).toContain('Tailcat');
        replyByMethod();
        h.dispatch(shareEnableRequested());
        await vi.waitFor(() => expect(h.state().sharingEnabled).toBe(true));
      } finally {
        h.task.cancel();
      }
    },
  );

  it('withholds enablement after the daemon refuses settings reads', async () => {
    replyByMethod({ 'settings.get': forbidden() });
    const h = harness(opened());
    try {
      h.dispatch(sharePrerequisitesRequested());
      await vi.waitFor(() => expect(h.state().sharingError).not.toBeNull());
      expect(h.state().sharingChecking).toBe(false);
      expect(h.state().sharingEnabled).toBeNull();
      expect(calls('settings.update')).toHaveLength(0);
    } finally {
      h.task.cancel();
    }
  });

  it.each(['guest', 'unresolved'])(
    'never reads or writes host settings for %s authority',
    async (role) => {
      replyByMethod();
      const h = harness(opened(), { 'ws-1': 'owner' }, (root) => {
        const state = withLegacyPrincipal(root, 'guest');
        if (role === 'unresolved')
          state.principal = { ...state.principal, status: 'loading', snapshot: null };
        return state;
      });
      try {
        h.dispatch(sharePrerequisitesRequested());
        h.dispatch(shareEnableRequested());
        await settle();
        expect(calls('settings.get')).toHaveLength(0);
        expect(calls('settings.update')).toHaveLength(0);
      } finally {
        h.task.cancel();
      }
    },
  );

  it.each(['backend', 'identity', 'authority', 'close', 'reopen'])(
    'drops a delayed read after %s changes and never writes',
    async (change) => {
      const pending = deferred<ReturnType<typeof settingReply>>();
      replyByMethod({ 'settings.get': () => pending.promise });
      let changed = false;
      const h = harness(opened(), { 'ws-1': 'owner' }, (root) => {
        if (!changed) return root;
        if (change === 'backend')
          return withLegacyPrincipal({
            ...root,
            connections: { ...root.connections, windowBackendId: 'other-host' },
          });
        if (change === 'authority') return withLegacyPrincipal(root, 'guest');
        if (change === 'identity')
          return { ...root, principal: { ...root.principal, invalidation: 1 } };
        return root;
      });
      try {
        h.dispatch(shareEnableRequested());
        expect(calls('settings.get')).toHaveLength(2);
        changed = true;
        if (change === 'close' || change === 'reopen') h.dispatch(closeShareDialog());
        if (change === 'reopen')
          h.dispatch(openShareDialog({ workspaceId: 'ws-2', workspaceTitle: 'Other' }));
        pending.resolve(settingReply('unused', false));
        await settle();
        await settle();
        expect(calls('settings.update')).toHaveLength(0);
        expect(h.state().sharingEnabled).not.toBe(true);
      } finally {
        h.task.cancel();
      }
    },
  );

  it('coalesces refreshes during a read into one fresh follow-up', async () => {
    const pending = deferred<ReturnType<typeof settingReply>>();
    let first = true;
    replyByMethod({
      'settings.get': ({ path }: { path: string }) =>
        first ? pending.promise : settingReply(path, false),
    });
    const h = harness(opened());
    try {
      h.dispatch(sharePrerequisitesRequested());
      for (let n = 0; n < 5; n++) h.dispatch(sharePrerequisitesRequested());
      expect(calls('settings.get')).toHaveLength(2);
      first = false;
      pending.resolve(settingReply('unused', true));
      await vi.waitFor(() => expect(h.state().sharingEnabled).toBe(false));
      expect(calls('settings.get')).toHaveLength(4);
      expect(calls('settings.update')).toHaveLength(0);
    } finally {
      h.task.cancel();
    }
  });

  it('explains who can fix unavailable sharing to a non-admin workspace owner', async () => {
    replyByMethod({
      'workspace.invite.create': Object.assign(new Error('down'), {
        rpcCode: -32603,
        data: { code: 'tunnel-down' },
      }),
    });
    const h = harness(opened(), { 'ws-1': 'owner' }, (root) => withLegacyPrincipal(root, 'guest'));
    try {
      h.dispatch(shareInviteCreateRequested({ pinLogin: '' }));
      await vi.waitFor(() => expect(h.state().createError).not.toBeNull());
      expect(calls('workspace.invite.create')).toHaveLength(1);
      expect(calls('settings.get')).toHaveLength(0);
      expect(calls('settings.update')).toHaveLength(0);
    } finally {
      h.task.cancel();
    }
  });

  it('drops a successful write reply after identity changes without confirming the new host', async () => {
    const write = deferred<object>();
    replyByMethod({
      'settings.get': ({ path }: { path: string }) => settingReply(path, false),
      'settings.update': () => write.promise,
    });
    let changed = false;
    const h = harness(opened(), { 'ws-1': 'owner' }, (root) =>
      changed ? { ...root, principal: { ...root.principal, invalidation: 1 } } : root,
    );
    try {
      h.dispatch(shareEnableRequested());
      await vi.waitFor(() => expect(calls('settings.update')).toHaveLength(1));
      changed = true;
      write.resolve({ applied: [], revision: 2 });
      await settle();
      expect(calls('settings.get')).toHaveLength(2);
      expect(h.state().sharingEnabled).not.toBe(true);
    } finally {
      h.task.cancel();
    }
  });
});

describe('guest role changes', () => {
  beforeEach(() => mocks.request.mockReset());
  function roleSupport(state: StoreState): StoreState {
    return {
      ...state,
      principal: {
        ...state.principal,
        snapshot: {
          ...state.principal.snapshot!,
          capabilities: { ...state.principal.snapshot!.capabilities, workspaceGuestRoles: true },
        },
      },
    };
  }
  it('holds confirmed roles until the server succeeds, coalesces duplicate clicks and reloads the roster', async () => {
    let complete!: (value: unknown) => void;
    replyByMethod({
      'workspace.members.setRole': () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
      'workspace.members.list': { members: [owner, { ...guestAsMember, role: 'manager' }] },
    });
    const h = harness(loaded([owner, guestAsMember]), undefined, roleSupport);
    try {
      h.dispatch(shareMemberRoleRequested({ principalId: guest.principalId, role: 'manager' }));
      h.dispatch(shareMemberRoleRequested({ principalId: guest.principalId, role: 'manager' }));
      await settle();
      expect(
        mocks.request.mock.calls.filter(([method]) => method === 'workspace.members.setRole'),
      ).toEqual([
        [
          'workspace.members.setRole',
          { workspaceId: 'ws-1', principalId: guest.principalId, role: 'manager' },
        ],
      ]);
      expect(
        getItems(h.state().members).find((row) => row.principalId === guest.principalId)?.role,
      ).toBe('collaborator');
      expect(h.state().pendingRolePrincipalIds).toEqual([guest.principalId]);
      complete({
        workspaceId: 'ws-1',
        principalId: guest.principalId,
        role: 'manager',
        changed: true,
      });
      await settle();
      expect(h.state().pendingRolePrincipalIds).toEqual([]);
      expect(
        getItems(h.state().members).find((row) => row.principalId === guest.principalId)?.role,
      ).toBe('manager');
    } finally {
      h.task.cancel();
    }
  });
  it('never sends role changes to an older daemon', async () => {
    const h = harness(loaded([owner, guestAsMember]));
    try {
      h.dispatch(shareMemberRoleRequested({ principalId: guest.principalId, role: 'manager' }));
      await settle();
      expect(mocks.request).not.toHaveBeenCalledWith(
        'workspace.members.setRole',
        expect.anything(),
      );
      expect(h.state().pendingRolePrincipalIds).toEqual([]);
      expect(h.state().roleErrors[guest.principalId]).toBeTruthy();
    } finally {
      h.task.cancel();
    }
  });
  it('keeps the confirmed role after failure and ignores a late reply after retargeting', async () => {
    let complete!: (value: unknown) => void;
    replyByMethod({
      'workspace.members.setRole': () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    });
    const h = harness(loaded([owner, guestAsMember]), undefined, roleSupport);
    try {
      h.dispatch(shareMemberRoleRequested({ principalId: guest.principalId, role: 'manager' }));
      await settle();
      complete({
        workspaceId: 'wrong',
        principalId: guest.principalId,
        role: 'manager',
        changed: true,
      });
      await settle();
      expect(h.state().roleErrors[guest.principalId]).toBeTruthy();
      expect(getItems(h.state().members)[1].role).toBe('collaborator');
      h.dispatch(shareMemberRoleRequested({ principalId: guest.principalId, role: 'manager' }));
      await settle();
      h.dispatch(closeShareDialog());
      complete({
        workspaceId: 'ws-1',
        principalId: guest.principalId,
        role: 'manager',
        changed: true,
      });
      await settle();
      expect(h.state().members.ids).toEqual([]);
      expect(h.state().pendingRolePrincipalIds).toEqual([]);
    } finally {
      h.task.cancel();
    }
  });
});

describe('People invite hydration independent of the dialog', () => {
  const pending = { ...invite, expiresAt: '2099-01-01T00:00:00Z' };
  const tabs = (root: StoreState): StoreState => ({
    ...root,
    tabState: { ...root.tabState, openTabs: { 'ws-1': true } },
  });
  beforeEach(() => {
    clearInviteLinks();
    __resetSettingsReadCacheForTests();
  });
  afterEach(() => {
    mocks.request.mockReset();
    vi.useRealTimers();
  });

  it('hydrates a solo open workspace without opening Share, vaulting links, or reading members again', async () => {
    replyByMethod({ 'workspace.invite.list': { invites: [pending] } });
    const h = harness(initialState, { 'ws-1': 'owner' }, tabs);
    try {
      await settle();
      expect(calls('workspace.invite.list')).toEqual([
        ['workspace.invite.list', { workspaceId: 'ws-1' }],
      ]);
      expect(calls('workspace.members.list')).toEqual([]);
      expect(calls('principal.list')).toEqual([]);
      expect(selectWorkspacePeopleInvites.select(h.root(), 'ws-1').map((row) => row.id)).toEqual([
        'inv-1',
      ]);
      expect(h.state().open).toBe(false);
      expect(readInviteLink('inv-1')).toBeNull();
      expect(JSON.stringify(h.logged)).not.toContain(SECRET_MARKER);
    } finally {
      h.task.cancel();
    }
  });

  it('hydrates already-open tabs through the configured Store runtime', async () => {
    replyByMethod({ 'workspace.invite.list': { invites: [pending] } });
    const dispose = store.init(tabs(rootState(initialState, { 'ws-1': 'owner' })));
    const cancel = store.runSaga(workspaceShareSaga);
    try {
      await settle();
      expect(mocks.request).toHaveBeenCalledWith('workspace.invite.list', { workspaceId: 'ws-1' });
      expect(selectWorkspacePeopleInvites.select(store.state, 'ws-1').map((row) => row.id)).toEqual(
        ['inv-1'],
      );
    } finally {
      cancel();
      dispose();
    }
  });

  it('never lists invites for collaborators or unknown management authority', async () => {
    replyByMethod();
    for (const role of ['collaborator', undefined] as const) {
      const h = harness(initialState, { 'ws-1': role }, tabs);
      await settle();
      expect(calls('workspace.invite.list')).toEqual([]);
      h.task.cancel();
    }
  });

  it('coalesces membership bursts and rejects the older list before the trailing read lands', async () => {
    const first = deferred<{ invites: WorkspaceInviteRow[] }>();
    const second = deferred<{ invites: WorkspaceInviteRow[] }>();
    let reads = 0;
    replyByMethod({
      'workspace.invite.list': () => (++reads === 1 ? first.promise : second.promise),
    });
    const h = harness(initialState, { 'ws-1': 'owner' }, tabs);
    try {
      for (let i = 0; i < 6; i++) h.dispatch(shareMembershipChanged({ workspaceId: 'ws-1' }));
      expect(reads).toBe(1);
      first.resolve({ invites: [pending] });
      await settle();
      expect(reads).toBe(2);
      expect(selectWorkspacePeopleInvites.select(h.root(), 'ws-1')).toEqual([]);
      second.resolve({ invites: [] });
      await settle();
      expect(reads).toBe(2);
      expect(getItems(h.state().invites)).toEqual([]);
    } finally {
      h.task.cancel();
    }
  });

  it('shares a pending wire read with Share and retains metadata after close', async () => {
    const first = deferred<{ invites: WorkspaceInviteRow[] }>();
    replyByMethod({ 'workspace.invite.list': first.promise });
    const h = harness(initialState, { 'ws-1': 'owner' }, tabs);
    try {
      h.dispatch(openShareDialog({ workspaceId: 'ws-1', workspaceTitle: 'Space' }));
      await settle();
      expect(calls('workspace.invite.list')).toHaveLength(1);
      first.resolve({ invites: [pending] });
      await settle();
      expect(readInviteLink('inv-1')).toBe(LISTED_URL);
      h.dispatch(closeShareDialog());
      expect(readInviteLink('inv-1')).toBeNull();
      expect(selectWorkspacePeopleInvites.select(h.root(), 'ws-1').map((row) => row.id)).toEqual([
        'inv-1',
      ]);
      expect(JSON.stringify(h.logged)).not.toContain(SECRET_MARKER);
    } finally {
      h.task.cancel();
    }
  });

  it.each(['close', 'retarget'] as const)(
    'keeps a People refresh alive when Share is abandoned by %s',
    async (abandon) => {
      const refresh = deferred<{ invites: WorkspaceInviteRow[] }>();
      let reads = 0;
      replyByMethod({
        'workspace.invite.list': ({ workspaceId }: { workspaceId: string }) => {
          if (workspaceId !== 'ws-1') return { invites: [] };
          return ++reads === 3 ? refresh.promise : { invites: [pending] };
        },
      });
      const h = harness(initialState, { 'ws-1': 'owner', 'ws-2': 'owner' }, tabs);
      try {
        await settle();
        h.dispatch(openShareDialog({ workspaceId: 'ws-1', workspaceTitle: 'Space' }));
        await settle();
        expect(reads).toBe(2);
        expect(readInviteLink('inv-1')).toBe(LISTED_URL);
        h.dispatch(shareMembershipChanged({ workspaceId: 'ws-1' }));
        await settle();
        expect(reads).toBe(3);
        if (abandon === 'close') h.dispatch(closeShareDialog());
        else h.dispatch(openShareDialog({ workspaceId: 'ws-2', workspaceTitle: 'Other' }));
        await settle();
        expect(readInviteLink('inv-1')).toBeNull();
        // The remote client revoked inv-1 and left another named invitation.
        refresh.resolve({ invites: [{ ...pending, id: 'remaining-invite' }] });
        await settle();
        expect(selectWorkspacePeopleInvites.select(h.root(), 'ws-1').map((row) => row.id)).toEqual([
          'remaining-invite',
        ]);
        expect(reads).toBe(3);
        expect(h.state().open).toBe(abandon === 'retarget');
        expect(h.state().workspaceId).toBe(abandon === 'retarget' ? 'ws-2' : null);
        expect(readInviteLink('inv-1')).toBeNull();
        expect(readInviteLink('remaining-invite')).toBeNull();
        expect(JSON.stringify(h.logged)).not.toContain(SECRET_MARKER);
      } finally {
        h.task.cancel();
      }
    },
  );

  it('a background denial withholds a dialog read still waiting for its member response', async () => {
    const members = deferred<{ members: WorkspaceMember[] }>();
    let reads = 0;
    replyByMethod({
      'workspace.members.list': members.promise,
      'workspace.invite.list': () => {
        if (++reads === 1) return { invites: [pending] };
        throw forbidden();
      },
    });
    const h = harness(opened(), { 'ws-1': 'owner' }, tabs);
    try {
      await settle();
      h.dispatch(sharePeopleInvitesRequested('ws-1'));
      await settle();
      expect(h.state().withheld).toBe(true);
      members.resolve({ members: [owner] });
      await settle();
      expect(getItems(h.state().invites)).toEqual([]);
      expect(getItems(h.state().members)).toEqual([]);
      expect(selectWorkspacePeopleInvites.select(h.root(), 'ws-1')).toEqual([]);
      expect(readInviteLink('inv-1')).toBeNull();
    } finally {
      h.task.cancel();
    }
  });

  it.each(['success', 'forbidden'] as const)(
    'drops a delayed %s from a previous authority and hydrates the new one',
    async (outcome) => {
      const first = deferred<{ invites: WorkspaceInviteRow[] }>();
      let invalidation = 0;
      let reads = 0;
      replyByMethod({
        'workspace.invite.list': () =>
          ++reads === 1 ? first.promise : { invites: [{ ...pending, id: 'new-authority' }] },
      });
      const h = harness(initialState, { 'ws-1': 'owner' }, (root) =>
        tabs({ ...root, principal: { ...root.principal, invalidation } }),
      );
      try {
        invalidation = 1;
        h.dispatch(shareMembershipChanged({ workspaceId: 'ws-1' }));
        if (outcome === 'success') first.resolve({ invites: [pending] });
        else first.reject(forbidden());
        await settle();
        expect(selectWorkspacePeopleInvites.select(h.root(), 'ws-1').map((row) => row.id)).toEqual([
          'new-authority',
        ]);
        expect(getRosterState(h.state(), 'ws-1').inviteWithheld).toBe(false);
      } finally {
        h.task.cancel();
      }
    },
  );

  it('drops cached rows on loss of management and prevents further owner reads', async () => {
    let allowed = true;
    replyByMethod({ 'workspace.invite.list': { invites: [pending] } });
    const h = harness(initialState, { 'ws-1': 'owner' }, (root) =>
      tabs({
        ...root,
        workspace: {
          ...root.workspace,
          workspaces: createCollection('id', [
            { id: 'ws-1', myRole: allowed ? 'owner' : 'collaborator' } as Workspace,
          ]),
        },
      }),
    );
    try {
      await settle();
      expect(selectWorkspacePeopleInvites.select(h.root(), 'ws-1')).toHaveLength(1);
      allowed = false;
      h.dispatch(shareMembershipChanged({ workspaceId: 'ws-1' }));
      await settle();
      h.dispatch(sharePeopleInvitesRequested('ws-1'));
      await settle();
      expect(getItems(h.state().invites)).toEqual([]);
      expect(calls('workspace.invite.list')).toHaveLength(1);
    } finally {
      h.task.cancel();
    }
  });

  it('expires a visible invite without a membership event or another render', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-23T12:00:00Z'));
    replyByMethod({
      'workspace.invite.list': { invites: [{ ...pending, expiresAt: '2026-10-23T12:00:01Z' }] },
    });
    const h = harness(initialState, { 'ws-1': 'owner' }, tabs);
    try {
      await settle();
      expect(selectWorkspacePeopleInvites.select(h.root(), 'ws-1')).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1000);
      expect(selectWorkspacePeopleInvites.select(h.root(), 'ws-1')).toEqual([]);
      expect(calls('workspace.invite.list')).toHaveLength(1);
    } finally {
      h.task.cancel();
    }
  });
});
