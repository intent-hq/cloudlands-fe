/** @vitest-environment jsdom */
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COLLABORATION_AUTH } from '../../../collaboration-auth/types';
import { INVITE_PROGRESS_CHANNELS as PROGRESS } from '../../../../shared/ipc/channels';

// Actual policy IPC, attempt capture, main progress and renderer progress service interact here.
// Only Electron transport, the local daemon, remote sockets and credential persistence are fixtures.
const state = vi.hoisted(() => ({
  handlers: new Map<string, (event: any, input?: any) => any>(),
  listeners: new Map<string, (input: any) => void>(),
  parent: null as any,
  focused: null as any,
  api: null as any,
  dial: vi.fn(),
  request: vi.fn(),
  add: vi.fn(),
  open: vi.fn(),
  find: vi.fn(),
  token: vi.fn(),
  remoteIdentity: vi.fn(),
  consent: vi.fn(),
  focusWindow: vi.fn(),
}));
vi.mock('electron', () => ({
  app: { isReady: () => true },
  BrowserWindow: {
    getFocusedWindow: () => state.focused,
    fromWebContents: () => state.parent,
  },
  ipcMain: { handle: (key: string, fn: any) => state.handlers.set(key, fn) },
  shell: { openExternal: vi.fn() },
  dialog: { showMessageBox: vi.fn() },
}));
vi.mock('../../../../main/state', () => ({ getMainWindow: () => state.parent }));
vi.mock('../../../../main/invite-window', () => ({
  getInviteWindow: () => state.parent,
  focusInviteWindow: () => state.focusWindow(),
}));
vi.mock('$lib/client/live/backend-transport', async () =>
  (await import('../../../../test/mocks/backend-transport-fake')).createBackendTransportFake({
    electronAPI: () => state.api,
  }),
);
vi.mock('../../../backend/main/backend.ipc', () => ({
  captureLocalIdentityConnection: () => ({
    supported: false,
    current: () => true,
    request: state.request,
  }),
  onBackendStatus: () => () => {},
  getConnectedDaemonProtocolVersion: () => '10.8', // fixture-protocol-version: controlled legacy fixture
  openBackendWindow: (...args: unknown[]) => state.open(...args),
}));
vi.mock('../../../backend/main/guest-sessions-store', () => ({
  findAllMatching: (...args: unknown[]) => state.find(...args),
  getDecryptedToken: (...args: unknown[]) => state.token(...args),
  add: (...args: unknown[]) => state.add(...args),
  GuestStoreCorruptError: class extends Error {},
  GuestEncryptionUnavailableError: class extends Error {},
}));
vi.mock('../../../backend/main/invited-principal', () => ({
  inspectPersonalCredential: (...args: unknown[]) => state.remoteIdentity(...args),
  invitedRole: () => 'guest',
}));
vi.mock('../../../backend/main/invite-connection', async (actual) => ({
  ...(await actual<object>()),
  openInviteConnection: (...args: unknown[]) => state.dial(...args),
}));
vi.mock('../../../../main/invite-consent', () => ({
  showInviteConsent: (...args: unknown[]) => state.consent(...args),
}));
vi.mock('../../../../main/invite-notice', () => ({ showInviteNotice: vi.fn() }));

const pin = 'ab'.repeat(32);
const uri = (id: string) =>
  `intent://invite?v=1&host=host.test&port=8443&fp=${pin}&inviteId=${id}&secret=private-invite-secret`;
const credential = {
  status: 'authorized',
  token: 'personal-bearer',
  principalId: 'gh:42',
  login: 'octocat',
  workspaceId: 'ws-1',
};
const challenge = {
  workspaceId: 'ws-1',
  workspaceTitle: 'Shared workspace',
  nonce: 'nonce-1',
  nonceExpiresAt: '2026-09-27T00:00:00Z',
};
const never = new Promise<never>(() => {});
let dispose: (() => void) | undefined;
let modal: any;
let disposeStore: (() => void) | undefined;
let stopPreferences: (() => void) | undefined;
function windowFixture(id: number) {
  const webContents = Object.assign(new EventEmitter(), {
    id,
    isDestroyed: () => false,
    send: vi.fn((channel: string, payload: unknown) => state.listeners.get(channel)?.(payload)),
  });
  return { webContents, isDestroyed: () => false };
}
async function flush() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}
async function invoke(channel: string, input: unknown, sender = state.parent.webContents) {
  return state.handlers.get(channel)?.({ sender }, input);
}
async function policy(multiplayer: boolean, sender = state.parent.webContents) {
  return invoke(COLLABORATION_AUTH.POLICY, { multiplayer }, sender);
}
function connection() {
  return {
    host: 'host.test',
    via: 'direct',
    close: vi.fn(),
    challenge: vi.fn(async () => challenge),
    inspect: vi.fn(async () => challenge),
    prove: vi.fn(async () => credential),
    accept: vi.fn(async () => credential),
  };
}
async function load() {
  const { store } = await import('$store/renderer/store');
  disposeStore = store.init();
  const { userPreferencesPersistenceSaga } =
    await import('$store/renderer/slices/user-preferences/sagas/user-preferences-persistence-saga');
  stopPreferences = store.runSaga(userPreferencesPersistenceSaga);
  const auth = await import('../../../collaboration-auth/main/collaboration-auth.ipc');
  auth.registerCollaborationAuthHandlers();
  const renderer = await import('../../../invite-progress/invite-progress-service');
  dispose = renderer.installInviteProgressService({
    onShow: (p) => {
      modal = p;
    },
    onUpdate: (p) => {
      modal = p;
    },
    onDismiss: () => {
      modal = null;
    },
  });
  return { ...renderer, ...(await import('../invite-deep-link')) };
}
/** The window reloaded (or is still booting): main holds no published policy for it yet. */
function unpublish() {
  state.parent.webContents.emit('did-navigate');
}
/** Keep the renderer's automatic readiness acknowledgement pending; optionally hide it from main. */
function holdPolicy(forward: boolean) {
  const ack = Promise.withResolvers<{ ok: boolean }>();
  state.api.invoke = async (channel: string, payload: unknown) => {
    if (channel !== COLLABORATION_AUTH.POLICY) return invoke(channel, payload);
    if (forward) await invoke(channel, payload);
    return ack.promise;
  };
  return ack;
}
beforeEach(() => {
  vi.resetModules();
  state.handlers.clear();
  state.listeners.clear();
  state.parent = windowFixture(41);
  state.focused = state.parent;
  state.focusWindow.mockReset().mockImplementation(async () => state.parent);
  modal = null;
  state.api = {
    on: (channel: string, handler: any) => {
      state.listeners.set(channel, handler);
      return channel;
    },
    offById: (channel: string) => state.listeners.delete(channel),
    invoke: (channel: string, payload: unknown) => invoke(channel, payload),
  };
  state.dial.mockReset();
  state.add.mockReset().mockResolvedValue({ id: 'saved-A', tokenEncrypted: true });
  state.open.mockReset().mockResolvedValue(undefined);
  state.find.mockReset().mockResolvedValue([]);
  state.token.mockReset().mockResolvedValue(credential.token);
  state.remoteIdentity.mockReset().mockResolvedValue({
    principal: { id: credential.principalId, login: 'octocat', isAdministrator: false },
  });
  state.consent.mockReset().mockImplementation(() => ({
    decision: Promise.resolve('open'),
    cancelledWhileWaiting: never,
    dismiss: vi.fn(),
  }));
  state.request.mockReset().mockImplementation(async (method: string) => {
    if (method === 'github.getUser') return { user: { id: 42, login: 'octocat' } };
    if (method === 'github.identityProof.create') return { gistId: 'gist-1', login: 'octocat' };
    if (method === 'github.identityProof.delete') return { ok: true };
    throw new Error('unexpected fixture RPC');
  });
});
afterEach(async () => {
  state.parent.webContents.emit('destroyed');
  await flush();
  dispose?.();
  stopPreferences?.();
  disposeStore?.();
});

describe('invitation lifetime across the actual main and renderer modules', () => {
  it('only joins the latest link when window preparation completes out of order', async () => {
    const flow = await load();
    const first = Promise.withResolvers<unknown>();
    const second = Promise.withResolvers<unknown>();
    state.focusWindow.mockImplementationOnce(() => first.promise);
    state.focusWindow.mockImplementationOnce(() => second.promise);
    const remote = connection();
    state.dial.mockResolvedValue(remote);
    const older = flow.handleInviteDeepLink(uri('older'));
    const latest = flow.handleInviteDeepLink(uri('latest'));
    second.resolve(state.parent);
    await latest;
    first.resolve(state.parent);
    await older;
    expect(state.dial).toHaveBeenCalledOnce();
    expect(remote.prove).toHaveBeenCalledWith('latest', 'private-invite-secret', expect.anything());
    expect(state.open).toHaveBeenCalledOnce();
  });

  it('joins directly when the original window has already published readiness', async () => {
    const flow = await load();
    state.dial.mockReturnValue(never);
    const joining = flow.handleInviteDeepLink(uri('enabled'));
    await flush();
    expect(state.dial).toHaveBeenCalledOnce();
    expect(modal?.phase).toBe('connecting');
    flow.cancelInviteProgress();
    await joining;
  });

  it('joins an invite that arrives before window readiness automatically and exactly once', async () => {
    const flow = await load();
    unpublish();
    const remote = connection();
    state.dial.mockResolvedValue(remote);
    await flow.handleInviteDeepLink(uri('direct'));
    expect(state.dial).toHaveBeenCalledOnce();
    expect(remote.prove).toHaveBeenCalledWith('direct', 'private-invite-secret', expect.anything());
    expect(state.open).toHaveBeenCalledOnce();
    expect(window.localStorage.getItem('labs:multiplayerEnabled')).toBeNull();
  });

  it.each(['cancel', 'replacement', 'reload', 'publication-failure'] as const)(
    'does not continue after %s during automatic policy acknowledgement',
    async (reason) => {
      const flow = await load();
      unpublish();
      state.dial.mockReturnValue(never);
      const ack = holdPolicy(true);
      const joining = flow.handleInviteDeepLink(uri('pending'));
      await flush();
      expect(modal?.phase).toBe('admission');
      expect(state.dial).not.toHaveBeenCalled();
      let replacement: Promise<void> | undefined;
      if (reason === 'cancel') flow.cancelInviteProgress();
      if (reason === 'replacement') replacement = flow.handleInviteDeepLink(uri('new'));
      if (reason === 'reload') state.parent.webContents.emit('did-navigate');
      ack.resolve({ ok: reason !== 'publication-failure' });
      await flush();
      // A replacement joins on its own; the superseded invitation never does.
      expect(state.dial).toHaveBeenCalledTimes(reason === 'replacement' ? 1 : 0);
      if (reason === 'publication-failure') {
        expect(modal?.phase).toBe('admission');
        flow.cancelInviteProgress();
      }
      state.parent.webContents.emit('destroyed');
      await joining;
      await replacement;
      expect(state.add).not.toHaveBeenCalled();
      expect(state.request).not.toHaveBeenCalled();
    },
  );

  it('expires the same recovery while the automatic acknowledgement is pending', async () => {
    const flow = await load();
    unpublish();
    const ack = holdPolicy(false);
    vi.useFakeTimers();
    try {
      const joining = flow.handleInviteDeepLink(uri('expiring'));
      await flush();
      expect(modal?.phase).toBe('admission');
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      await joining;
      ack.resolve({ ok: true });
      await flush();
      expect(modal).toBeNull();
      expect(state.dial).not.toHaveBeenCalled();
      expect(state.request).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps Try again available after a failed automatic acknowledgement, then joins', async () => {
    const flow = await load();
    unpublish();
    const passthrough = state.api.invoke;
    state.api.invoke = async (channel: string, payload: unknown) =>
      channel === COLLABORATION_AUTH.POLICY ? { ok: false } : passthrough(channel, payload);
    state.dial.mockReturnValue(never);
    const joining = flow.handleInviteDeepLink(uri('ack-failed'));
    await flush();
    expect(modal?.phase).toBe('admission');
    expect(state.dial).not.toHaveBeenCalled();
    state.api.invoke = passthrough;
    await flow.retryInviteProgress();
    await flush();
    expect(state.dial).toHaveBeenCalledOnce();
    expect(window.localStorage.getItem('labs:multiplayerEnabled')).toBeNull();
    flow.cancelInviteProgress();
    await joining;
  });

  it('continues after late renderer readiness acknowledges an unchanged enabled policy', async () => {
    const flow = await load();
    dispose?.();
    unpublish();
    state.dial.mockReturnValue(never);
    const joining = flow.handleInviteDeepLink(uri('original'));
    await flush();
    await policy(true);
    expect(state.dial).not.toHaveBeenCalled();
    expect(modal).toBeNull();
    dispose = flow.installInviteProgressService({
      onShow: (p) => {
        modal = p;
      },
      onUpdate: (p) => {
        modal = p;
      },
      onDismiss: () => {
        modal = null;
      },
    });
    await policy(true); // same policy, now with the original renderer listeners installed
    await flush();
    expect(modal?.phase).toBe('connecting');
    expect(state.dial).toHaveBeenCalledOnce();
    flow.cancelInviteProgress();
    await joining;
    expect(state.request).not.toHaveBeenCalled();
  });
  it('retains an unready invite until the same window acknowledges readiness', async () => {
    const flow = await load();
    unpublish();
    holdPolicy(false);
    const pendingDial = Promise.withResolvers<any>();
    state.dial.mockReturnValue(pendingDial.promise);
    const joining = flow.handleInviteDeepLink(uri('original'));
    await flush();
    expect(modal?.phase).toBe('admission');
    expect(state.dial).not.toHaveBeenCalled();
    expect(state.request).not.toHaveBeenCalled();
    expect(JSON.stringify(state.parent.webContents.send.mock.calls)).not.toMatch(
      /private-invite-secret|personal-bearer|intent:\/\/|original/,
    );
    const requestId = modal.requestId;
    await policy(true);
    await flush();
    expect(state.dial).not.toHaveBeenCalled();
    await invoke(PROGRESS.RESPONSE, { requestId, action: 'retry' });
    await flush();
    expect(state.dial).toHaveBeenCalledOnce();
    const remote = connection();
    pendingDial.resolve(remote);
    await joining;
    expect(remote.prove).toHaveBeenCalledWith(
      'original',
      'private-invite-secret',
      expect.anything(),
    );
    expect(state.open).toHaveBeenCalledOnce();
  });

  it('keeps recovery in the original window, ignores borrowed authority and retires a changed invite', async () => {
    const flow = await load();
    unpublish();
    holdPolicy(false);
    state.dial.mockReturnValue(never);
    const original = state.parent;
    const joiningA = flow.handleInviteDeepLink(uri('A'));
    await flush();
    const requestA = modal.requestId;
    await invoke(PROGRESS.RESPONSE, { requestId: requestA, action: 'retry' });
    expect(state.dial).not.toHaveBeenCalled();
    const other = windowFixture(99);
    state.focused = other;
    await policy(true, other.webContents);
    await invoke(PROGRESS.RESPONSE, { requestId: requestA, action: 'retry' }, other.webContents);
    expect(state.dial).not.toHaveBeenCalled();
    expect(other.webContents.send).not.toHaveBeenCalled();
    state.focused = original;
    const joiningB = flow.handleInviteDeepLink(uri('B'));
    await joiningA;
    await flush();
    expect(modal.requestId).not.toBe(requestA);
    await policy(true);
    await invoke(PROGRESS.RESPONSE, { requestId: requestA, action: 'retry' });
    expect(state.dial).not.toHaveBeenCalled();
    original.webContents.emit('destroyed');
    await joiningB;
    expect(state.request).not.toHaveBeenCalled();
    expect(state.add).not.toHaveBeenCalled();
  });

  it('expires recovery after five minutes without authenticating or opening', async () => {
    const flow = await load();
    unpublish();
    holdPolicy(false);
    vi.useFakeTimers();
    try {
      const joining = flow.handleInviteDeepLink(uri('A'));
      await flush();
      expect(modal.phase).toBe('admission');
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      await joining;
      expect(modal).toBeNull();
      expect(state.dial).not.toHaveBeenCalled();
      expect(state.request).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['flag', 'destroyed'] as const)(
    'saves a granted bearer without new UI after original %s cancellation',
    async (reason) => {
      const flow = await load();
      await policy(true);
      const grant = Promise.withResolvers<any>();
      const entered = Promise.withResolvers<void>();
      const remote = connection();
      remote.prove.mockImplementation(() => {
        entered.resolve();
        return grant.promise;
      });
      state.dial.mockResolvedValue(remote);
      const joining = flow.handleInviteDeepLink(uri('A'));
      await entered.promise;
      if (reason === 'flag') {
        await policy(false);
        await policy(true);
      } else state.parent.webContents.emit('destroyed');
      const before = state.parent.webContents.send.mock.calls.filter(
        ([channel]: unknown[]) => channel === PROGRESS.SHOW,
      ).length;
      grant.resolve(credential);
      await joining;
      expect(state.add).toHaveBeenCalledOnce();
      expect(state.open).not.toHaveBeenCalled();
      expect(
        state.parent.webContents.send.mock.calls.filter(
          ([channel]: unknown[]) => channel === PROGRESS.SHOW,
        ),
      ).toHaveLength(before);
    },
  );

  it.each(['accept', 'prove'] as const)(
    'saves a late %s grant without replacing B or its renderer cancel',
    async (method) => {
      const flow = await load();
      await policy(true);
      const granted = Promise.withResolvers<any>();
      const entered = Promise.withResolvers<void>();
      const a = connection();
      a[method].mockImplementation(() => {
        entered.resolve();
        return granted.promise;
      });
      if (method === 'accept')
        state.find.mockResolvedValue([
          { id: 'stored', principalId: credential.principalId, fingerprint: pin },
        ]);
      const bDial = Promise.withResolvers<any>();
      state.dial.mockResolvedValueOnce(a).mockReturnValueOnce(bDial.promise);
      const joiningA = flow.handleInviteDeepLink(uri('A'));
      await entered.promise;
      const joiningB = flow.handleInviteDeepLink(uri('B'));
      await flush();
      expect(modal?.phase).toBe('connecting');
      const bRequest = modal.requestId;
      const showsBefore = state.parent.webContents.send.mock.calls.filter(
        ([channel]: unknown[]) => channel === PROGRESS.SHOW,
      ).length;
      state.focused = windowFixture(99);
      granted.resolve(credential);
      await joiningA;
      expect(state.add).toHaveBeenCalledWith(expect.objectContaining({ token: credential.token }));
      expect(state.open).not.toHaveBeenCalled();
      expect(state.focused.webContents.send).not.toHaveBeenCalled();
      expect(
        state.parent.webContents.send.mock.calls.filter(
          ([channel]: unknown[]) => channel === PROGRESS.SHOW,
        ),
      ).toHaveLength(showsBefore);
      expect(modal?.requestId).toBe(bRequest);
      flow.cancelInviteProgress();
      await joiningB;
      const b = connection();
      bDial.resolve(b);
      await flush();
      expect(b.close).toHaveBeenCalledOnce();
      expect(b.challenge).not.toHaveBeenCalled();
      expect(state.add).toHaveBeenCalledOnce();
    },
  );
});
